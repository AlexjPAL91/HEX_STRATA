// /api/monitor: monitored databases, their numbers and details, alert rules and incidents.
// Viewers see status, charts and incidents. Analysts and DBAs also see sessions, locks and query text, and can
// acknowledge and comment. DBAs add and change monitored databases and rules, and resolve incidents.
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, forbidden, notFound, badRequest } from '../lib/errors.js';
import { accessFor } from '../lib/access.js';
import { logActivity } from '../lib/activity.js';
import { seal, open, monitorKey } from './secrets.js';
import { touchProblem } from './insights.js';
import { loadSamples, removeSamples, sampleState } from './sample.js';
import { agentAdmin } from './agents.js';
import { COLLECTORS, ENGINES, METRICS, poll, probe, settings, fmt, fmtDur } from './index.js';
import { CHANNELS } from './channels.js';
import { config } from '../config.js';
import insightRoutes, { bandsFor } from './insights-routes.js';
import { scopeFor, assertTarget, allowedTargets, inScope, teamFilter } from './spaces.js';

const role = async (req) => (req.user.is_admin ? 'dba' : (await accessFor(req.user)).hex || null);
const need = (roles, msg) => async (req) => {
  const r = await role(req);
  if (!r) throw forbidden('Hex is off, or you haven’t been given access to it.');
  if (roles && !roles.includes(r)) throw forbidden(msg);
  req.hexRole = r;
};
const member = need(null);
const analyst = need(['analyst', 'dba'], 'Sessions, locks and query text are for Hex analysts and DBAs.');
const dba = need(['dba'], 'This needs the DBA role in Hex.');

const RANGES = { '1h': [3600, 60], '3h': [3 * 3600, 180], '6h': [6 * 3600, 300], '24h': [86400, 900], '7d': [7 * 86400, 3600], '14d': [14 * 86400, 7200], '30d': [30 * 86400, 6 * 3600], '90d': [90 * 86400, 12 * 3600], '1y': [365 * 86400, 3 * 86400] };
// ranges longer than the raw readings are kept read the hourly roll-ups
const LONG = new Set(['30d', '90d', '1y']);
const KEY = ['db_load', 'response_ms', 'connections', 'connections_pct', 'tps', 'cache_hit_pct', 'db_size_bytes', 'replication_lag_sec', 'active_sessions', 'blocked_sessions', 'longest_query_sec'];

const publicTarget = (t) => ({ id: t.id, name: t.name, engine: t.engine, mode: t.mode, host: t.host, port: t.port, dbname: t.dbname, username: t.username, ssl: t.ssl,
  hasPassword: !!t.secret, interval: t.interval_sec, enabled: t.enabled, state: t.state, lastPoll: t.last_poll, lastOk: t.last_ok, lastError: t.last_error, took: t.took_ms,
  estateId: t.estate_id, createdAt: t.created_at, sample: t.mode === 'sample', storageLimitGb: t.options?.storageLimitGb ?? null, agentId: t.agent_id ?? null, agentName: t.agent_name ?? undefined, fixUsername: t.fix_username || '', ownerGroup: t.owner_group ?? null, extra: t.options?.extra || {}, region: t.options?.region || null, tier: t.options?.tier || null, dependsOn: t.depends_on || [], tags: t.tags || [] });

/** Latest reading of each metric for some targets: { [targetId]: { metric: value } } */
async function latest(ids) {
  if (!ids.length) return {};
  const rows = await many(`SELECT DISTINCT ON (target_id, metric) target_id, metric, value, at FROM mon_points
    WHERE target_id = ANY($1) AND at > now() - interval '2 days' ORDER BY target_id, metric, at DESC`, [ids]);
  const out = {};
  for (const r of rows) (out[r.target_id] ||= {})[r.metric] = r.value;
  return out;
}

/** Live incidents by target: { [targetId]: { critical, warning, info } } */
async function liveCounts() {
  const out = {};
  for (const r of await many("SELECT target_id, severity, count(*)::int AS n FROM mon_incidents WHERE status <> 'resolved' GROUP BY 1, 2")) (out[r.target_id] ||= { critical: 0, warning: 0, info: 0 })[r.severity] = r.n;
  return out;
}

export function statusOf(t, open) {
  if (!t.enabled) return 'paused';
  if (t.state === 'down') return 'down';
  if (open?.critical) return 'critical';
  if (open?.warning) return 'warning';
  if (t.state === 'up') return 'ok';
  return 'unknown';
}

/** Monitoring status for the estate map: { [estate row id]: { status, target, open } } */
export async function estateStatus() {
  const ts = await many('SELECT id, name, estate_id, enabled, state FROM mon_targets WHERE estate_id IS NOT NULL');
  const live = await liveCounts();
  return Object.fromEntries(ts.map((t) => [t.estate_id, { status: statusOf(t, live[t.id]), target: t.id, open: live[t.id] || null }]));
}

async function series(id, metrics, range) {
  const [span, step] = RANGES[range] || RANGES['6h'];
  const agg = (m) => (m === 'up' ? 'min' : /^(longest|idle_in_tx_sec|blocked|deadlocks|archive_failures)/.test(m) ? 'max' : 'avg');
  const rows = LONG.has(range) ? await (await import('./rollups.js')).hourlySeries(id, metrics, span, step) : await many(`SELECT metric, date_bin(make_interval(secs => $3), at, TIMESTAMPTZ '2000-01-01') AS t,
      CASE WHEN metric = 'up' THEN min(value) WHEN metric ~ '^(longest|idle_in_tx_sec|blocked|deadlocks|archive_failures)' THEN max(value) ELSE avg(value) END AS v
    FROM mon_points WHERE target_id = $1 AND metric = ANY($2) AND at > now() - make_interval(secs => $4) GROUP BY 1, 2 ORDER BY 2`, [id, metrics, step, span]);
  const out = Object.fromEntries(metrics.map((m) => [m, []]));
  for (const r of rows) out[r.metric].push([r.t, r.v]);
  const to = Date.now(), from = to - span * 1000;
  return { range, step, from: new Date(from), to: new Date(to), agg: Object.fromEntries(metrics.map((m) => [m, agg(m)])), series: out, rollup: LONG.has(range), bands: LONG.has(range) ? {} : await bandsFor(id, metrics, from, to, step) };
}

async function incidentRows(where, params, limit = 200) {
  return many(`SELECT i.*, t.name AS target, t.engine, ua.name AS ack_name, ur.name AS resolved_name, us.name AS assigned_name, r.note AS rule_note, r.for_sec
    FROM mon_incidents i JOIN mon_targets t ON t.id = i.target_id LEFT JOIN users ua ON ua.id = i.ack_by LEFT JOIN users ur ON ur.id = i.resolved_by
    LEFT JOIN users us ON us.id = i.assigned_to LEFT JOIN mon_rules r ON r.id = i.rule_id
    ${where} ORDER BY CASE i.status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END, CASE i.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, i.opened_at DESC LIMIT ${limit}`, params);
}
const shapeIncident = (i) => ({ id: i.id, title: i.title, target: { id: i.target_id, name: i.target, engine: i.engine }, metric: i.metric, metricName: METRICS[i.metric]?.name || i.metric,
  severity: i.severity, status: i.status, value: i.value, valueText: fmt(i.metric, i.value), peak: i.peak, peakText: fmt(i.metric, i.peak), threshold: i.threshold,
  rule: i.rule_id ? { id: i.rule_id, op: i.op, threshold: i.threshold, text: i.kind === 'baseline' ? `${i.op === '<' ? 'below' : 'above'} normal${i.for_sec ? ` for ${fmtDur(i.for_sec)}` : ''}` : `${i.op} ${fmt(i.metric, i.threshold)}${i.for_sec ? ` for ${fmtDur(i.for_sec)}` : ''}`, note: i.rule_note } : null,
  openedAt: i.opened_at, lastSeen: i.last_seen, held: i.held_reason ? { by: i.held_by, reason: i.held_reason } : null, maint: i.maint_id ? { id: i.maint_id, action: i.maint_action } : null, ack: i.ack_at ? { at: i.ack_at, by: i.ack_name } : null, assigned: i.assigned_to ? { id: i.assigned_to, name: i.assigned_name } : null,
  resolved: i.resolved_at ? { at: i.resolved_at, by: i.resolved_name || null, auto: !i.resolved_by } : null,
  problemId: i.problem_id || null, kind: i.kind || 'threshold', normal: i.normal || null, normalText: i.normal ? `${fmt(i.metric, i.normal.lo)} to ${fmt(i.metric, i.normal.hi)}` : null, evidence: i.evidence || null });

const targetBody = z.object({
  name: z.string().trim().min(1).max(120),
  estateId: z.coerce.number().int().positive().nullable().optional(),
  engine: z.enum(ENGINES.map((e) => e.id)),
  mode: z.enum(['direct', 'agent']).default('direct'),
  host: z.string().trim().max(255).default(''),
  port: z.coerce.number().int().min(1).max(65535).nullable().optional(),
  dbname: z.string().trim().max(200).default(''),
  username: z.string().trim().max(200).default(''),
  password: z.string().max(8000).optional(), // Snowflake: a private key (PEM)
  ssl: z.enum(['disable', 'prefer', 'require', 'verify']).default('prefer'),
  interval: z.coerce.number().int().min(15).max(3600).default(60),
  enabled: z.boolean().default(true),
  storageLimitGb: z.coerce.number().positive().max(1e6).nullable().optional(),
  agentId: z.coerce.number().int().positive().nullable().optional(),
  extra: z.record(z.string().max(300)).default({}),
  region: z.string().max(8).nullable().optional(), // where it runs, for regional holiday freezes (US, MX, DE…) // engine-specific settings (MongoDB auth database, Snowflake warehouse…)
});
const ruleBody = z.object({
  name: z.string().trim().min(1).max(120),
  metric: z.enum(Object.keys(METRICS)),
  op: z.enum(['>', '>=', '<', '<=']),
  threshold: z.coerce.number(),
  forSec: z.coerce.number().int().min(0).max(86400).default(0),
  severity: z.enum(['critical', 'warning', 'info']).default('warning'),
  targetId: z.coerce.number().int().positive().nullable().optional(),
  engine: z.string().max(40).nullable().optional(),
  enabled: z.boolean().default(true),
  note: z.string().max(500).default(''),
  kind: z.enum(['threshold', 'baseline', 'logs']).default('threshold'),
  sensitivity: z.coerce.number().min(1).max(10).default(3),
  // log-count rules: the search and its window
  options: z.object({ q: z.string().max(500).optional(), windowSec: z.coerce.number().int().min(60).max(86400).optional() }).default({}),
  teamId: z.string().uuid().nullable().optional(),
}).refine((b) => b.kind !== 'logs' || (b.metric === 'log_matches' && b.options.q), { message: 'A log rule needs a search, and counts matching lines.' });
const shapeRule = (r) => ({ id: r.id, name: r.name, metric: r.metric, metricName: METRICS[r.metric]?.name || r.metric, op: r.op, threshold: r.threshold, thresholdText: fmt(r.metric, r.threshold),
  forSec: r.for_sec, severity: r.severity, targetId: r.target_id, target: r.target || null, engine: r.engine, enabled: r.enabled, note: r.note, live: r.live || 0,
  kind: r.kind || 'threshold', sensitivity: r.sensitivity ?? 3, options: r.options || {}, teamId: r.team_id || null });

export default async function monitorRoutes(app) {
  app.get('/api/monitor/meta', { preHandler: member }, async (req) => {
    const k = await monitorKey();
    return { engines: ENGINES, metrics: METRICS, ranges: Object.keys(RANGES), settings: await settings(), channels: CHANNELS.map((c) => ({ id: c.id, name: c.name })),
      keySource: req.user.is_admin ? k.source : undefined, role: req.hexRole,
      estate: await many('SELECT id, database, platform, where_ AS where FROM str_dbestate ORDER BY database'), sample: await sampleState() };
  });

  app.get('/api/monitor/overview', { preHandler: member }, async (req) => {
    const scope = await scopeFor(req);
    const ts = (await many('SELECT t.*, e.database AS estate_name, e.where_ AS estate_where, e.platform AS estate_platform FROM mon_targets t LEFT JOIN str_dbestate e ON e.id = t.estate_id ORDER BY t.name')).filter((t) => inScope(scope, t.id));
    const ids = ts.map((t) => t.id);
    const last = await latest(ids), live = await liveCounts();
    const spark = {};
    for (const r of await many(`SELECT target_id, metric, array_agg(value ORDER BY at) AS v FROM mon_points WHERE target_id = ANY($1) AND metric IN ('response_ms', 'tps', 'connections_pct') AND at > now() - interval '1 hour' GROUP BY 1, 2`, [ids]))
      (spark[r.target_id] ||= {})[r.metric] = r.v;
    const targets = ts.map((t) => ({ ...publicTarget(t), status: statusOf(t, live[t.id]), open: live[t.id] || { critical: 0, warning: 0, info: 0 },
      estate: t.estate_id ? { id: t.estate_id, name: t.estate_name, where: t.estate_where, platform: t.estate_platform } : null,
      latest: Object.fromEntries(KEY.map((k) => [k, last[t.id]?.[k] ?? null])), spark: spark[t.id] || {} }));
    const tally = { monitored: targets.length, ok: 0, warning: 0, critical: 0, down: 0, paused: 0, unknown: 0 };
    for (const t of targets) tally[t.status]++;
    const sc = scope ? ' AND i.target_id = ANY($1)' : '', sp = scope ? [scope] : [];
    const incidents = (await incidentRows(`WHERE i.status <> 'resolved'${sc}`, sp, 50)).map(shapeIncident);
    const recent = (await incidentRows(`WHERE i.status = 'resolved' AND i.resolved_at > now() - interval '7 days'${sc}`, sp, 10)).map(shapeIncident);
    return { at: new Date(), tally, targets, incidents, recent, space: req._hexSpace || null };
  });

  // ---- monitored databases
  app.get('/api/monitor/targets', { preHandler: member }, async (req) => { const scope = await allowedTargets(req.user); return (await many('SELECT * FROM mon_targets ORDER BY name')).filter((t) => inScope(scope, t.id)).map(publicTarget); });

  app.get('/api/monitor/targets/:id', { preHandler: member }, async (req) => {
    await assertTarget(req, req.params.id);
    const t = await one('SELECT t.*, e.database AS estate_name, e.where_ AS estate_where, e.platform AS estate_platform, e.runs AS estate_runs, ag.name AS agent_name FROM mon_targets t LEFT JOIN str_dbestate e ON e.id = t.estate_id LEFT JOIN mon_agents ag ON ag.id = t.agent_id WHERE t.id = $1', [Number(req.params.id) || 0]);
    if (!t) throw notFound('There’s no monitored database with that number.');
    const live = await liveCounts();
    const info = await one("SELECT data, at FROM mon_snapshots WHERE target_id = $1 AND kind = 'info'", [t.id]);
    const rules = await many(`SELECT r.*, (SELECT count(*)::int FROM mon_incidents i WHERE i.rule_id = r.id AND i.target_id = $1 AND i.status <> 'resolved') AS live
      FROM mon_rules r WHERE (r.target_id IS NULL OR r.target_id = $1) AND (r.engine IS NULL OR r.engine = $2) ORDER BY r.severity, r.name`, [t.id, t.engine]);
    const backupRow = t.estate_name ? await one('SELECT id, backup_method, last_backup, rpo_target_actual, rto_target, last_restore_test, status FROM str_dbbackups WHERE database = $1', [t.estate_name]).catch(() => null) : null;
    return { target: { ...publicTarget(t), status: statusOf(t, live[t.id]), open: live[t.id] || { critical: 0, warning: 0, info: 0 } },
      estate: t.estate_id ? { id: t.estate_id, name: t.estate_name, where: t.estate_where, platform: t.estate_platform, runs: t.estate_runs } : null,
      latest: (await latest([t.id]))[t.id] || {}, info: info?.data || null, infoAt: info?.at || null,
      incidents: (await incidentRows('WHERE i.target_id = $1', [t.id], 30)).map(shapeIncident), rules: rules.map(shapeRule), backupRecord: backupRow };
  });

  app.get('/api/monitor/targets/:id/series', { preHandler: member }, async (req) => {
    await assertTarget(req, req.params.id);
    const b = parse(z.object({ metrics: z.string().default(KEY.join(',')), range: z.enum(Object.keys(RANGES)).default('6h') }), req.query);
    const ms = b.metrics.split(',').map((x) => x.trim()).filter((x) => METRICS[x]);
    if (!ms.length) throw badRequest('Name at least one metric.');
    return series(Number(req.params.id) || 0, ms, b.range);
  });

  app.get('/api/monitor/targets/:id/detail/:kind', { preHandler: member }, async (req) => {
    await assertTarget(req, req.params.id);
    const kind = req.params.kind;
    if (!['sessions', 'locks', 'queries', 'replication', 'backups', 'engine'].includes(kind)) throw notFound();
    if (['sessions', 'locks', 'queries'].includes(kind)) await analyst(req);
    const s = await one('SELECT data, at FROM mon_snapshots WHERE target_id = $1 AND kind = $2', [Number(req.params.id) || 0, kind]);
    return { at: s?.at || null, data: s?.data || null };
  });

  app.post('/api/monitor/test', { preHandler: dba }, async (req) => {
    const b = parse(targetBody.extend({ id: z.coerce.number().int().optional(), name: z.string().optional() }), req.body);
    if (!COLLECTORS[b.engine]) throw badRequest(`Monitoring for ${ENGINES.find((e) => e.id === b.engine).name} is coming in a later release.`);
    let password = b.password;
    if (!password && b.id) password = await open((await one('SELECT secret FROM mon_targets WHERE id = $1', [b.id]))?.secret);
    try { return await probe({ ...b, port: b.port || null, options: { extra: b.extra } }, password || ''); }
    catch (e) { return { ok: false, error: String(e.message || e) }; }
  });

  app.post('/api/monitor/targets', { preHandler: dba }, async (req) => {
    const b = parse(targetBody, req.body);
    const t = await one(`INSERT INTO mon_targets (name, estate_id, engine, mode, host, port, dbname, username, secret, ssl, interval_sec, enabled, created_by, options)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING *`,
      [b.name, b.estateId || null, b.engine, b.mode, b.host, b.port || null, b.dbname, b.username, await seal(b.password), b.ssl, b.interval, b.enabled, req.user.id, JSON.stringify({ storageLimitGb: b.storageLimitGb || null, extra: b.extra, region: b.region || null })]);
    if (b.mode === 'agent') await q('UPDATE mon_targets SET agent_id = $2 WHERE id = $1', [t.id, b.agentId || null]);
    await logActivity(req, 'Hex', 'Started monitoring a database', b.name, { engine: b.engine, host: b.host });
    if (t.enabled && t.mode === 'direct' && COLLECTORS[t.engine]) await poll(t.id).catch(() => {});
    return publicTarget(await one('SELECT * FROM mon_targets WHERE id = $1', [t.id]));
  });

  app.put('/api/monitor/targets/:id', { preHandler: dba }, async (req) => {
    const b = parse(targetBody, req.body);
    const id = Number(req.params.id) || 0;
    const old = await one('SELECT * FROM mon_targets WHERE id = $1', [id]);
    if (!old) throw notFound();
    const secret = b.password ? await seal(b.password) : old.secret;
    await q(`UPDATE mon_targets SET name = $2, estate_id = $3, engine = $4, mode = $5, host = $6, port = $7, dbname = $8, username = $9, secret = $10, ssl = $11,
      interval_sec = $12, enabled = $13, state = CASE WHEN $13 THEN state ELSE 'unknown' END, options = options || $14::jsonb WHERE id = $1`,
      [id, b.name, b.estateId || null, b.engine, b.mode, b.host, b.port || null, b.dbname, b.username, secret, b.ssl, b.interval, b.enabled, JSON.stringify({ storageLimitGb: b.storageLimitGb || null, extra: b.extra, region: b.region || null })]);
    await q('UPDATE mon_targets SET agent_id = $2 WHERE id = $1', [id, b.mode === 'agent' ? b.agentId || null : null]);
    await logActivity(req, 'Hex', b.enabled === old.enabled ? 'Changed a monitored database' : b.enabled ? 'Resumed monitoring a database' : 'Paused monitoring a database', b.name);
    return publicTarget(await one('SELECT * FROM mon_targets WHERE id = $1', [id]));
  });

  app.delete('/api/monitor/targets/:id', { preHandler: dba }, async (req) => {
    const t = await one('DELETE FROM mon_targets WHERE id = $1 RETURNING name', [Number(req.params.id) || 0]);
    if (!t) throw notFound();
    await logActivity(req, 'Hex', 'Stopped monitoring a database (its history was removed)', t.name);
    return { ok: true };
  });

  app.post('/api/monitor/targets/:id/poll', { preHandler: dba }, async (req) => poll(Number(req.params.id) || 0));

  app.get('/api/monitor/setup-sql', { preHandler: member }, async (req) => {
    const b = parse(z.object({ engine: z.string().default('postgres'), db: z.string().max(200).default('') }), req.query);
    const c = COLLECTORS[b.engine];
    if (!c) throw badRequest('Monitoring for that engine is coming in a later release.');
    return { engine: b.engine, sql: c.setupSql((b.db || 'your_database').replace(/[^\w$]/g, '_')) };
  });

  // ---- alert rules
  app.get('/api/monitor/rules', { preHandler: member }, async (req) => {
    const scope = await scopeFor(req);
    const { space, restrictedTeams } = await teamFilter(req);
    // in a team's space: everyone's rules plus that team's own; a restricted team sees no other team's rules
    const teamOk = (r) => !r.team_id || (space ? r.team_id === space : restrictedTeams ? restrictedTeams.includes(r.team_id) : true);
    return (await many(`SELECT r.*, t.name AS target,
      (SELECT count(*)::int FROM mon_incidents i WHERE i.rule_id = r.id AND i.status <> 'resolved') AS live
    FROM mon_rules r LEFT JOIN mon_targets t ON t.id = r.target_id ORDER BY CASE r.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, r.name`)).filter((r) => teamOk(r) && (!r.target_id || inScope(scope, r.target_id))).map(shapeRule);
  });

  const saveRule = async (req, id) => {
    const b = parse(ruleBody, req.body);
    const v = [b.name, b.metric, b.op, b.threshold, b.forSec, b.severity, b.targetId || null, b.engine || null, b.enabled, b.note, b.kind, b.sensitivity,
      JSON.stringify(b.kind === 'logs' ? { q: b.options.q, windowSec: b.options.windowSec || 300 } : {}), b.teamId || null];
    const r = id ? await one(`UPDATE mon_rules SET name = $2, metric = $3, op = $4, threshold = $5, for_sec = $6, severity = $7, target_id = $8, engine = $9, enabled = $10, note = $11, kind = $12, sensitivity = $13, options = options || $14::jsonb, team_id = $15 WHERE id = $1 RETURNING *`, [id, ...v])
      : await one(`INSERT INTO mon_rules (name, metric, op, threshold, for_sec, severity, target_id, engine, enabled, note, kind, sensitivity, options, team_id, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) RETURNING *`, [...v, req.user.id]);
    if (!r) throw notFound();
    await q('DELETE FROM mon_rule_state WHERE rule_id = $1', [r.id]); // start timing afresh under the new terms
    await logActivity(req, 'Hex', id ? 'Changed an alert rule' : 'Added an alert rule', r.name, { metric: r.metric, op: r.op, threshold: r.threshold });
    return shapeRule(r);
  };
  app.post('/api/monitor/rules', { preHandler: dba }, async (req) => saveRule(req, null));
  app.put('/api/monitor/rules/:id', { preHandler: dba }, async (req) => saveRule(req, Number(req.params.id) || 0));
  app.delete('/api/monitor/rules/:id', { preHandler: dba }, async (req) => {
    const r = await one('DELETE FROM mon_rules WHERE id = $1 RETURNING name', [Number(req.params.id) || 0]);
    if (!r) throw notFound();
    await logActivity(req, 'Hex', 'Removed an alert rule', r.name);
    return { ok: true };
  });

  // ---- incidents
  app.get('/api/monitor/incidents', { preHandler: member }, async (req) => {
    const b = parse(z.object({ status: z.enum(['live', 'open', 'acknowledged', 'resolved', 'all']).default('live'), target: z.coerce.number().int().optional(), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), req.query);
    const where = [], p = [];
    if (b.status === 'live') where.push("i.status <> 'resolved'");
    else if (b.status !== 'all') { p.push(b.status); where.push(`i.status = $${p.length}`); }
    if (b.target) { p.push(b.target); where.push(`i.target_id = $${p.length}`); }
    const scope = await scopeFor(req);
    if (scope) { p.push(scope); where.push(`i.target_id = ANY($${p.length})`); }
    if (b.day) { p.push(b.day, config.timezone); where.push(`to_char(i.opened_at AT TIME ZONE $${p.length}, 'YYYY-MM-DD') = $${p.length - 1}`); }
    const counts = await one(`SELECT count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE status = 'acknowledged')::int AS acknowledged,
      count(*) FILTER (WHERE status = 'resolved')::int AS resolved, count(*)::int AS all FROM mon_incidents`);
    return { counts: { ...counts, live: counts.open + counts.acknowledged }, items: (await incidentRows(where.length ? 'WHERE ' + where.join(' AND ') : '', p, 300)).map(shapeIncident) };
  });

  app.get('/api/monitor/incidents/:id', { preHandler: member }, async (req) => {
    const id = Number(req.params.id) || 0;
    const [i] = await incidentRows('WHERE i.id = $1', [id], 1);
    if (!i) throw notFound('There’s no incident with that number.');
    await assertTarget(req, i.target_id);
    const events = await many('SELECT e.at, e.kind, e.text, u.name AS who FROM mon_incident_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.incident_id = $1 ORDER BY e.at, e.id', [id]);
    // the metric from an hour before it opened until an hour after it closed (or now)
    const from = new Date(new Date(i.opened_at).getTime() - 3600e3), to = i.resolved_at ? new Date(new Date(i.resolved_at).getTime() + 3600e3) : new Date();
    const pts = await many('SELECT at, value FROM mon_points WHERE target_id = $1 AND metric = $2 AND at BETWEEN $3 AND $4 ORDER BY at', [i.target_id, i.metric, from, to]);
    const people = await many(`SELECT DISTINCT u.id, u.name FROM users u LEFT JOIN user_access a ON a.user_id = u.id AND a.area = 'hex'
      WHERE u.status = 'active' AND (u.is_admin OR a.role IN ('dba', 'analyst')) ORDER BY u.name`);
    return { incident: shapeIncident(i), events, points: pts.map((x) => [x.at, x.value]), from, to, people };
  });

  const event = (id, req, kind, text = '') => q('INSERT INTO mon_incident_events (incident_id, user_id, kind, text) VALUES ($1, $2, $3, $4)', [id, req.user.id, kind, text]);
  const getLive = async (req) => {
    const i = await one('SELECT * FROM mon_incidents WHERE id = $1', [Number(req.params.id) || 0]);
    if (!i) throw notFound();
    return i;
  };
  app.post('/api/monitor/incidents/:id/ack', { preHandler: analyst }, async (req) => {
    const i = await getLive(req);
    if (i.status !== 'open') throw badRequest(i.status === 'resolved' ? 'This incident is already resolved.' : 'Someone has already acknowledged this.');
    const note = parse(z.object({ note: z.string().max(2000).default('') }), req.body || {}).note;
    await q("UPDATE mon_incidents SET status = 'acknowledged', ack_at = now(), ack_by = $2, assigned_to = coalesce(assigned_to, $2) WHERE id = $1", [i.id, req.user.id]);
    await event(i.id, req, 'acknowledged', note);
    await logActivity(req, 'Hex', 'Acknowledged an incident', i.title);
    return { ok: true };
  });
  app.post('/api/monitor/incidents/:id/resolve', { preHandler: dba }, async (req) => {
    const i = await getLive(req);
    if (i.status === 'resolved') throw badRequest('This incident is already resolved.');
    const note = parse(z.object({ note: z.string().max(2000).default('') }), req.body || {}).note;
    await q("UPDATE mon_incidents SET status = 'resolved', resolved_at = now(), resolved_by = $2 WHERE id = $1", [i.id, req.user.id]);
    // if the problem is still there, the rule opens a new incident once its time has passed again
    if (i.rule_id) await q('DELETE FROM mon_rule_state WHERE rule_id = $1 AND target_id = $2', [i.rule_id, i.target_id]);
    await event(i.id, req, 'resolved', note);
    await touchProblem(i.id);
    await logActivity(req, 'Hex', 'Resolved an incident', i.title);
    return { ok: true };
  });
  app.post('/api/monitor/incidents/:id/note', { preHandler: analyst }, async (req) => {
    const i = await getLive(req);
    const b = parse(z.object({ text: z.string().trim().min(1).max(4000) }), req.body);
    await event(i.id, req, 'note', b.text);
    return { ok: true };
  });
  app.post('/api/monitor/incidents/:id/assign', { preHandler: dba }, async (req) => {
    const i = await getLive(req);
    const b = parse(z.object({ userId: z.string().uuid().nullable() }), req.body);
    const u = b.userId ? await one('SELECT id, name FROM users WHERE id = $1', [b.userId]) : null;
    if (b.userId && !u) throw notFound('No such person.');
    await q('UPDATE mon_incidents SET assigned_to = $2 WHERE id = $1', [i.id, u?.id || null]);
    await event(i.id, req, 'assigned', u ? `Assigned to ${u.name}` : 'Unassigned');
    if (u && u.id !== req.user.id) await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', 'assigned', $2, $3, $4)", [u.id, `${req.user.name} assigned you an incident`, i.title, `/hex/incidents/${i.id}`]);
    return { ok: true };
  });

  await insightRoutes(app, { member, analyst, dba });
  await agentAdmin(app, { member, dba });
  await (await import('./wave4-routes.js')).default(app, { member, analyst, dba });
  await (await import('./maintenance.js')).default(app, { member, analyst, dba });
  await (await import('./slo.js')).default(app, { member, analyst, dba });
  await (await import('./notify.js')).default(app, { member, analyst, dba });
  await (await import('./report.js')).default(app, { member, analyst, dba });
  await (await import('./ops-routes.js')).default(app, { member, analyst, dba });
  await (await import('./oncall.js')).default(app, { member, analyst, dba });
  await (await import('./reliability.js')).default(app, { member, analyst, dba });
  await (await import('./intel.js')).default(app, { member, analyst, dba });
  await (await import('./keyring.js')).default(app, { member, analyst, dba });
  await (await import('./estate.js')).default(app, { member, analyst, dba });
  await (await import('./govern.js')).default(app, { member, analyst, dba });
  await (await import('./spaces.js')).default(app, { member, analyst, dba });

  // sample monitoring data: five pretend databases with a week of history, kept live by a simulator
  app.post('/api/monitor/sample', { preHandler: dba }, async (req, reply) => {
    if (!req.user.is_admin) throw forbidden('Only admins can load or remove sample data.');
    const st = await sampleState();
    if (st.state === 'loading' && Date.now() - new Date(st.at) < 10 * 60e3) return { state: 'loading' };
    loadSamples((m) => req.log.info(m)).catch((e) => req.log.error({ err: e }, 'sample data failed'));
    await logActivity(req, 'Hex', 'Loaded sample monitoring data');
    reply.status(202);
    return { state: 'loading' };
  });
  app.delete('/api/monitor/sample', { preHandler: dba }, async (req) => {
    if (!req.user.is_admin) throw forbidden('Only admins can load or remove sample data.');
    const r = await removeSamples();
    await logActivity(req, 'Hex', 'Removed sample monitoring data', `${r.removed} databases`);
    return r;
  });

  app.put('/api/monitor/settings', { preHandler: dba }, async (req) => {
    if (!req.user.is_admin) throw forbidden('Only admins can change how long Hex keeps its readings.');
    const b = parse(z.object({ retentionDays: z.coerce.number().int().min(1).max(400), rollupDays: z.coerce.number().int().min(30).max(1100).optional() }), req.body);
    await q(`INSERT INTO app_settings (key, value, updated_by) VALUES ('monitor', $1, $2) ON CONFLICT (key) DO UPDATE SET value = app_settings.value || $1, updated_at = now(), updated_by = $2`, [JSON.stringify(b), req.user.id]);
    await logActivity(req, 'Hex', 'Changed how long monitoring readings are kept', `${b.retentionDays} days`);
    return settings();
  });
}
