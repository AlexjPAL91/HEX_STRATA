// Hex agents. Two sets of routes:
//  - /api/agent/*: what an agent calls, with its token (Authorization: Bearer hexa_…). It never sends database passwords:
//    those stay in the agent's own config file. It sends readings, host metrics and log lines for the databases assigned to it.
//  - /api/monitor/agents*: for people, to add agents, see what each does and is doing, and rotate or revoke tokens.
import crypto from 'node:crypto';
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound, unauthorized, forbidden, badRequest } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';
import { record, evaluate, METRICS } from './index.js';

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const newToken = () => 'hexa_' + crypto.randomBytes(24).toString('base64url');
export const AGENT_VERSION = '1.1.0';
const LEVELS = ['PANIC', 'FATAL', 'ERROR', 'WARNING', 'SLOW', 'LOG'];

/** Online if heard from within three intervals (at least 3 minutes). */
export function agentStatus(a) {
  if (!a.enabled) return 'disabled';
  if (!a.last_seen) return 'never';
  const every = Number(a.reported?.interval || 60);
  return Date.now() - new Date(a.last_seen).getTime() < Math.max(180, 3 * every) * 1000 ? 'online' : 'offline';
}
const activity = (agentId, kind, message, targetId = null) => q('INSERT INTO mon_agent_activity (agent_id, kind, message, target_id) VALUES ($1, $2, $3, $4)', [agentId, kind, String(message).slice(0, 500), targetId]);
const bump = (agentId, field, n = 1) => q(`UPDATE mon_agents SET last_seen = now(), stats = jsonb_set(jsonb_set(stats, $2, to_jsonb(coalesce((stats #>> $2)::bigint, 0) + $3)), '{lastAt}', to_jsonb(now())) WHERE id = $1`, [agentId, [field], n]);

async function agentAuth(req) {
  const h = String(req.headers.authorization || '');
  const m = h.match(/^Bearer\s+(hexa_[\w-]+)$/);
  if (!m) throw unauthorized('Send the agent token as: Authorization: Bearer hexa_…');
  const a = await one('SELECT * FROM mon_agents WHERE token_hash = $1', [sha(m[1])]);
  if (!a) throw unauthorized('That agent token isn’t recognised. It may have been rotated or the agent removed.');
  if (!a.enabled) throw forbidden('This agent is switched off in Hex.');
  req.agent = a;
}
const ownTarget = async (req, targetId) => {
  const t = await one("SELECT * FROM mon_targets WHERE id = $1 AND agent_id = $2 AND mode = 'agent'", [targetId, req.agent.id]);
  if (!t) throw forbidden('That database isn’t assigned to this agent in Hex.');
  return t;
};

/** Normalise a log message so repeats group together: numbers, quoted values and hex become placeholders. */
export const logPattern = (m) => String(m).replace(/"[^"]*"/g, '"…"').replace(/'[^']*'/g, "'…'").replace(/\b0x[0-9a-f]+\b/gi, '#').replace(/\b\d+(\.\d+)?\b/g, '#').slice(0, 200);

/** Store log lines for a target and return how many errors were among them. */
export async function storeLogs(targetId, lines) {
  const L = lines.slice(0, 2000).map((l) => ({ ...l, level: LEVELS.includes(String(l.level).toUpperCase()) ? String(l.level).toUpperCase() : 'LOG' }));
  if (!L.length) return 0;
  await q(`INSERT INTO mon_logs (target_id, at, level, message, detail, user_name, app, duration_ms)
    SELECT $1, * FROM unnest($2::timestamptz[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::float8[])`,
  [targetId, L.map((l) => l.at || new Date()), L.map((l) => l.level), L.map((l) => String(l.message || '').slice(0, 4000)), L.map((l) => String(l.detail || '').slice(0, 4000)),
    L.map((l) => String(l.user || '').slice(0, 100)), L.map((l) => String(l.app || '').slice(0, 100)), L.map((l) => (l.durationMs == null ? null : Number(l.durationMs)))]);
  return L.filter((l) => ['ERROR', 'FATAL', 'PANIC'].includes(l.level)).length;
}

/** Host readings for the databases on that host: kept as their metrics, and checked against the host rules. */
export async function storeHost(targets, at, h) {
  const metrics = { host_cpu_pct: h.cpuPct, host_mem_pct: h.memPct, host_disk_pct: h.diskPct, host_load1: h.load1, host_disk_free_bytes: h.diskFreeBytes };
  const keys = Object.keys(metrics).filter((k) => Number.isFinite(Number(metrics[k])));
  for (const t of targets) {
    if (keys.length) await q(`INSERT INTO mon_points (target_id, metric, at, value) SELECT $1, m, $2, v FROM unnest($3::text[], $4::float8[]) AS x(m, v) ON CONFLICT DO NOTHING`,
      [t.id, at, keys, keys.map((k) => Number(metrics[k]))]);
    await evaluate(t, Object.fromEntries(keys.map((k) => [k, Number(metrics[k])])), at, null, null, { quiet: t.mode === 'sample' });
  }
}

/** What an agent calls. */
export async function agentApi(app) {
  const pre = { preHandler: agentAuth, config: { rateLimit: { max: 600, timeWindow: '1 minute' } } };

  app.post('/api/agent/hello', pre, async (req) => {
    const b = parse(z.object({ version: z.string().max(40), hostname: z.string().max(200).default(''), os: z.string().max(200).default(''), startedAt: z.coerce.date().optional(),
      interval: z.coerce.number().int().min(15).max(3600).default(60), databases: z.array(z.object({ target: z.string().max(200), engine: z.string().max(40).default('postgres'), synthetic: z.boolean().default(false) })).max(200).default([]),
      logs: z.array(z.object({ target: z.string().max(200), path: z.string().max(1000), format: z.string().max(20).default('stderr') })).max(200).default([]), host: z.boolean().default(true) }), req.body);
    const a = req.agent;
    // match the databases in its config to monitored databases set to "through an agent": this agent's, or unclaimed ones by name
    const targets = [];
    const unknown = [];
    for (const d of b.databases) {
      // a database it only runs synthetic checks against, from this site: it must exist in Hex, but another agent (or Hex) checks it
      if (d.synthetic) { if (!(await one('SELECT 1 FROM mon_targets WHERE name = $1', [d.target]))) unknown.push(d.target); continue; }
      let t = await one("SELECT * FROM mon_targets WHERE name = $1 AND mode = 'agent' AND (agent_id = $2 OR agent_id IS NULL)", [d.target, a.id]);
      if (!t) { unknown.push(d.target); continue; }
      if (!t.agent_id) { await q('UPDATE mon_targets SET agent_id = $2 WHERE id = $1', [t.id, a.id]); await activity(a.id, 'config', `Took on ${t.name}`, t.id); }
      targets.push({ id: t.id, name: t.name, engine: t.engine, interval: t.interval_sec, enabled: t.enabled });
    }
    const changed = JSON.stringify(a.reported?.databases || []) !== JSON.stringify(b.databases) || JSON.stringify(a.reported?.logs || []) !== JSON.stringify(b.logs);
    await q(`UPDATE mon_agents SET last_seen = now(), version = $2, hostname = $3, os = $4, ip = $5, started_at = $6, reported = $7 WHERE id = $1`,
      [a.id, b.version, b.hostname, b.os, req.ip, b.startedAt || new Date(), JSON.stringify({ interval: b.interval, databases: b.databases, logs: b.logs, host: b.host })]);
    await activity(a.id, 'hello', `Started: version ${b.version} on ${b.hostname || 'unknown host'} (${b.os || 'unknown OS'}), ${targets.length} of ${b.databases.length} databases recognised`);
    if (changed && a.reported?.databases) await activity(a.id, 'config', 'Its configuration changed');
    for (const n of unknown) await activity(a.id, 'error', `“${n}” isn’t a monitored database set to “through an agent” in Hex. Add it under Monitored databases with the same name.`);
    return { agentId: a.id, name: a.name, serverVersion: AGENT_VERSION, targets, unknown };
  });

  app.post('/api/agent/report', pre, async (req) => {
    const b = parse(z.object({ targetId: z.coerce.number().int(), at: z.coerce.date().optional(), took: z.coerce.number().min(0).default(0), result: z.any().optional(), error: z.string().max(1000).nullable().optional() }), req.body);
    const t = await ownTarget(req, b.targetId);
    if (!t.enabled) return { ok: true, paused: true };
    const at = b.at && Math.abs(Date.now() - b.at) < 3600e3 ? b.at : new Date();
    if (!b.error && (!b.result || !b.result.metrics || !b.result.snapshots)) throw badRequest('A report needs result.metrics and result.snapshots, or an error.');
    await record(t, at, b.took, b.error ? null : b.result, b.error || null);
    await bump(req.agent.id, 'reports');
    if (b.error) { await bump(req.agent.id, 'errors'); await activity(req.agent.id, 'error', `Couldn’t check ${t.name}: ${b.error}`, t.id); }
    else if (t.state === 'down') await activity(req.agent.id, 'report', `${t.name} is reachable again`, t.id);
    return { ok: true };
  });

  app.post('/api/agent/host', pre, async (req) => {
    const b = parse(z.object({ at: z.coerce.date().optional(), cpuPct: z.number().nullable().optional(), memPct: z.number().nullable().optional(), diskPct: z.number().nullable().optional(),
      diskFreeBytes: z.number().nullable().optional(), load1: z.number().nullable().optional(), cpus: z.number().int().optional(), memBytes: z.number().optional(), uptimeSec: z.number().optional() }), req.body);
    const targets = await many("SELECT * FROM mon_targets WHERE agent_id = $1 AND mode IN ('agent', 'sample') AND enabled", [req.agent.id]);
    await q('UPDATE mon_agents SET last_seen = now(), host = $2 WHERE id = $1', [req.agent.id, JSON.stringify({ ...b, at: b.at || new Date() })]);
    await storeHost(targets, b.at || new Date(), b);
    await bump(req.agent.id, 'hostReports');
    return { ok: true, targets: targets.length };
  });

  // approved fixes for this agent's databases: it runs each with the fix connection in its own config, and reports back
  app.post('/api/agent/fixes', pre, async (req) => {
    const rows = await many(`SELECT f.id, f.target_id, t.name AS target, f.kind, f.sql FROM mon_fixes f JOIN mon_targets t ON t.id = f.target_id
      WHERE f.status = 'approved' AND t.agent_id = $1 AND t.mode = 'agent' ORDER BY f.decided_at LIMIT 10`, [req.agent.id]);
    for (const f of rows) await q("UPDATE mon_fixes SET status = 'running', result = 'The agent is running it…' WHERE id = $1 AND status = 'approved'", [f.id]);
    return { fixes: rows.map((f) => ({ id: f.id, targetId: f.target_id, target: f.target, kind: f.kind, sql: f.sql })) };
  });
  app.post('/api/agent/fixes/:id', pre, async (req) => {
    const b = parse(z.object({ ok: z.boolean(), result: z.string().max(2000).default('') }), req.body);
    const f = await one(`UPDATE mon_fixes f SET status = $3, result = $4, ran_at = now() FROM mon_targets t WHERE f.id = $1 AND t.id = f.target_id AND t.agent_id = $2 AND f.status = 'running'
      RETURNING f.id, f.target_id, f.incident_id, f.requested_by`, [Number(req.params.id) || 0, req.agent.id, b.ok ? 'done' : 'failed', b.result || (b.ok ? 'Done by the agent.' : 'Failed.')]);
    if (!f) throw notFound('That fix isn’t waiting for this agent.');
    await activity(req.agent.id, b.ok ? 'report' : 'error', `${b.ok ? 'Ran' : 'Couldn’t run'} fix #${f.id}${b.result ? `: ${b.result}` : ''}`, f.target_id);
    if (f.requested_by) await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', 'info', $2, $3, '/hex/fixes')", [f.requested_by, b.ok ? 'Your fix ran' : 'Your fix failed', b.result.slice(0, 300)]);
    return { ok: true };
  });

  app.post('/api/agent/logs', pre, async (req) => {
    const b = parse(z.object({ targetId: z.coerce.number().int(), lines: z.array(z.object({ at: z.coerce.date().optional(), level: z.string().max(20), message: z.string().max(8000),
      detail: z.string().max(8000).optional(), user: z.string().max(200).optional(), app: z.string().max(200).optional(), durationMs: z.number().nullable().optional() })).max(2000) }), req.body);
    const t = await ownTarget(req, b.targetId);
    const errors = await storeLogs(t.id, b.lines);
    await (await import('./governance.js')).fromLogs(t, b.lines).catch(() => {});
    await bump(req.agent.id, 'logLines', b.lines.length);
    if (errors >= 25) await activity(req.agent.id, 'logs', `${errors} errors in ${t.name}’s log in one batch`, t.id);
    const fresh = await (await import('./search.js')).learnPatterns(t.id, b.lines).catch(() => []);
    if (fresh.length) await activity(req.agent.id, 'logs', `${fresh.length} new kind${fresh.length === 1 ? '' : 's'} of error in ${t.name}’s log`, t.id);
    return { ok: true, stored: b.lines.length };
  });

  // synthetic checks this agent runs from its site, for databases in its own config (matched by name)
  app.post('/api/agent/synthetics', pre, async (req) => {
    const rows = await many(`SELECT s.id, s.name, s.sql, s.expect, s.every_sec, t.name AS target, t.engine,
        (SELECT max(at) FROM mon_synthetic_runs r WHERE r.check_id = s.id AND r.site = $1) AS last
      FROM mon_synthetics s JOIN mon_targets t ON t.id = s.target_id WHERE s.enabled AND t.enabled AND $1 = ANY(s.sites)`, [`agent:${req.agent.id}`]);
    return { checks: rows.filter((r) => !r.last || Date.now() - new Date(r.last) >= (r.every_sec - 5) * 1000).map((r) => ({ id: r.id, name: r.name, target: r.target, engine: r.engine, sql: r.sql, expect: r.expect })) };
  });
  app.post('/api/agent/synthetics/:id', pre, async (req) => {
    const b = parse(z.object({ ok: z.boolean(), ms: z.number().min(0).nullable().optional(), value: z.string().max(200).nullable().optional(), error: z.string().max(900).nullable().optional() }), req.body);
    const s = await one('SELECT * FROM mon_synthetics WHERE id = $1 AND $2 = ANY(sites)', [Number(req.params.id) || 0, `agent:${req.agent.id}`]);
    if (!s) throw forbidden('That check isn’t assigned to this agent.');
    const { recordRun } = await import('./estate.js');
    await recordRun(s, `agent:${req.agent.id}`, b, new Date());
    await bump(req.agent.id, 'synthetics');
    return { ok: true };
  });

  // server host keys (SFTP servers) this agent watches from inside its network; it reports the public key it was shown
  app.post('/api/agent/hostkeys', pre, async (req) => ({ keys: await (await import('./keyring.js')).hostKeysForAgent(req.agent.id) }));
  app.post('/api/agent/hostkeys/:id', pre, async (req) => {
    const b = parse(z.object({ key: z.string().max(4000).nullable().optional(), error: z.string().max(300).nullable().optional() }), req.body);
    const r = await (await import('./keyring.js')).agentObserved(req.agent.id, Number(req.params.id) || 0, b);
    await bump(req.agent.id, 'hostKeys');
    if (r.state === 'mismatch') await activity(req.agent.id, 'hostkeys', `A server showed a different SSH key from the one in the Keyring`);
    return r;
  });

  // network discovery scans assigned to this agent, run inside its network
  app.post('/api/agent/discovery', pre, async (req) => {
    const rows = await many("UPDATE mon_discovery_scans SET status = 'running', started_at = now() WHERE agent_id = $1 AND status = 'queued' AND kind = 'network' RETURNING id, name, cidrs, ports", [req.agent.id]);
    for (const r of rows) await activity(req.agent.id, 'config', `Started the discovery scan “${r.name}”`);
    return { scans: rows };
  });
  app.post('/api/agent/discovery/:id', pre, async (req) => {
    const b = parse(z.object({ found: z.array(z.object({ host: z.string().max(200), port: z.coerce.number().int(), engine: z.string().max(40), version: z.string().max(200).default(''), detail: z.record(z.any()).default({}) })).max(5000).default([]),
      error: z.string().max(900).nullable().optional() }), req.body);
    const s = await one("SELECT * FROM mon_discovery_scans WHERE id = $1 AND agent_id = $2", [Number(req.params.id) || 0, req.agent.id]);
    if (!s) throw forbidden('That scan isn’t assigned to this agent.');
    if (b.error) { await q("UPDATE mon_discovery_scans SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1", [s.id, b.error]); return { ok: true }; }
    const { saveFoundFor } = await import('./estate.js');
    const n = await saveFoundFor(s, b.found.map((f) => ({ ...f, name: '', where_: `${s.name} (from agent ${req.agent.name})` })));
    await q("UPDATE mon_discovery_scans SET status = 'done', finished_at = now(), found = $2 WHERE id = $1", [s.id, n]);
    await activity(req.agent.id, 'config', `Finished the discovery scan “${s.name}”: ${n} found`);
    return { ok: true, found: n };
  });
}

/** For people: add, review, rotate and remove agents. */
export async function agentAdmin(app, { member, dba }) {
  const shape = (a, targets = []) => ({ id: a.id, name: a.name, status: agentStatus(a), enabled: a.enabled, sample: a.sample, note: a.note, tokenHint: a.token_hint, createdAt: a.created_at, lastSeen: a.last_seen,
    version: a.version, hostname: a.hostname, os: a.os, ip: a.ip, startedAt: a.started_at, reported: a.reported, host: a.host, stats: a.stats, outdated: !!a.version && a.version !== AGENT_VERSION,
    targets: targets.map((t) => ({ id: t.id, name: t.name, engine: t.engine, state: t.state, lastPoll: t.last_poll, enabled: t.enabled })) });

  app.get('/api/monitor/agents', { preHandler: member }, async () => {
    const agents = await many('SELECT * FROM mon_agents ORDER BY name');
    const ts = await many('SELECT id, name, engine, state, last_poll, enabled, agent_id FROM mon_targets WHERE agent_id IS NOT NULL ORDER BY name');
    return { version: AGENT_VERSION, items: agents.map((a) => shape(a, ts.filter((t) => t.agent_id === a.id))) };
  });

  app.get('/api/monitor/agents/:id', { preHandler: member }, async (req) => {
    const a = await one('SELECT * FROM mon_agents WHERE id = $1', [Number(req.params.id) || 0]);
    if (!a) throw notFound('There’s no agent with that number.');
    const ts = await many('SELECT id, name, engine, state, last_poll, enabled, agent_id FROM mon_targets WHERE agent_id = $1 ORDER BY name', [a.id]);
    const act = await many('SELECT a.at, a.kind, a.message, t.name AS target FROM mon_agent_activity a LEFT JOIN mon_targets t ON t.id = a.target_id WHERE a.agent_id = $1 ORDER BY a.at DESC LIMIT 100', [a.id]);
    const host = await many(`SELECT metric, date_bin('5 minutes', at, TIMESTAMPTZ '2000-01-01') AS t, avg(value) AS v FROM mon_points
      WHERE target_id = $1 AND metric IN ('host_cpu_pct', 'host_mem_pct', 'host_disk_pct') AND at > now() - interval '24 hours' GROUP BY 1, 2 ORDER BY 2`, [ts[0]?.id || 0]);
    const logs = await one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE level IN ('ERROR', 'FATAL', 'PANIC'))::int AS errors FROM mon_logs WHERE target_id = ANY($1) AND at > now() - interval '24 hours'`, [ts.map((t) => t.id)]);
    return { ...shape(a, ts), activity: act, hostSeries: { cpu: host.filter((h) => h.metric === 'host_cpu_pct').map((h) => [h.t, h.v]), mem: host.filter((h) => h.metric === 'host_mem_pct').map((h) => [h.t, h.v]), disk: host.filter((h) => h.metric === 'host_disk_pct').map((h) => [h.t, h.v]) }, logs24h: logs };
  });

  const config = (name, token, publicUrl) => JSON.stringify({ hexUrl: publicUrl, token, name, interval: 60, host: true,
    databases: [{ target: 'name-of-the-database-in-Hex', engine: 'postgres', url: 'postgres://hex_monitor:PASSWORD@db-host:5432/dbname' }],
    logs: [{ target: 'name-of-the-database-in-Hex', path: '/var/log/postgresql/postgresql-16-main.log', format: 'stderr' }] }, null, 2);

  app.post('/api/monitor/agents', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(80), note: z.string().max(500).default('') }), req.body);
    const token = newToken();
    const a = await one('INSERT INTO mon_agents (name, note, token_hash, token_hint, created_by) VALUES ($1, $2, $3, $4, $5) RETURNING *', [b.name, b.note, sha(token), token.slice(-4), req.user.id]);
    await activity(a.id, 'created', `Added by ${req.user.name}`);
    await logActivity(req, 'Hex', 'Added a Hex agent', a.name);
    const { config: c } = await import('../config.js');
    return { agent: shape(a), token, config: config(a.name, token, c.publicUrl) };
  });

  app.post('/api/monitor/agents/:id/token', { preHandler: dba }, async (req) => {
    const token = newToken();
    const a = await one('UPDATE mon_agents SET token_hash = $2, token_hint = $3 WHERE id = $1 RETURNING *', [Number(req.params.id) || 0, sha(token), token.slice(-4)]);
    if (!a) throw notFound();
    await activity(a.id, 'token', `New token issued by ${req.user.name}; the old one stopped working`);
    await logActivity(req, 'Hex', 'Issued a new token for a Hex agent', a.name);
    const { config: c } = await import('../config.js');
    return { token, config: config(a.name, token, c.publicUrl) };
  });

  app.put('/api/monitor/agents/:id', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(80), note: z.string().max(500).default(''), enabled: z.boolean() }), req.body);
    const a = await one('UPDATE mon_agents SET name = $2, note = $3, enabled = $4 WHERE id = $1 RETURNING *', [Number(req.params.id) || 0, b.name, b.note, b.enabled]);
    if (!a) throw notFound();
    await activity(a.id, 'config', b.enabled ? `Changed by ${req.user.name}` : `Switched off by ${req.user.name}`);
    return shape(a);
  });

  // the agent itself, as a zip: package.json, src, Dockerfile, the service file and an example config
  app.get('/api/monitor/agents/download', { preHandler: dba }, async (req, reply) => {
    const path = await import('node:path'), fs = await import('node:fs'), { fileURLToPath } = await import('node:url');
    const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../agent');
    if (!fs.existsSync(path.join(dir, 'package.json'))) throw notFound('The agent files aren’t on this server.');
    const AdmZip = (await import('adm-zip')).default;
    const zip = new AdmZip();
    for (const f of ['package.json', 'Dockerfile', 'hex-agent.service', 'README.md']) if (fs.existsSync(path.join(dir, f))) zip.addLocalFile(path.join(dir, f), 'hex-agent');
    zip.addLocalFolder(path.join(dir, 'src'), 'hex-agent/src');
    reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="hex-agent-${AGENT_VERSION}.zip"`);
    return zip.toBuffer();
  });

  app.delete('/api/monitor/agents/:id', { preHandler: dba }, async (req) => {
    const a = await one('DELETE FROM mon_agents WHERE id = $1 RETURNING name', [Number(req.params.id) || 0]);
    if (!a) throw notFound();
    await logActivity(req, 'Hex', 'Removed a Hex agent', a.name);
    return { ok: true };
  });

  // logs for one database: an error-rate series, the most common messages and the latest lines
  app.get('/api/monitor/targets/:id/logs', { preHandler: member }, async (req) => {
    const b = parse(z.object({ range: z.enum(['1h', '6h', '24h', '7d']).default('24h'), level: z.enum(['all', 'errors', 'WARNING', 'SLOW']).default('all'), q: z.string().max(200).default('') }), req.query);
    const span = { '1h': 3600, '6h': 21600, '24h': 86400, '7d': 604800 }[b.range], step = { '1h': 60, '6h': 300, '24h': 1800, '7d': 3 * 3600 }[b.range];
    const tid = Number(req.params.id) || 0;
    const lv = b.level === 'all' ? null : b.level === 'errors' ? ['ERROR', 'FATAL', 'PANIC'] : [b.level];
    const where = `target_id = $1 AND at > now() - make_interval(secs => $2) AND ($3::text[] IS NULL OR level = ANY($3)) AND ($4 = '' OR message ILIKE '%' || $4 || '%' OR detail ILIKE '%' || $4 || '%')`;
    const counts = await many(`SELECT date_bin(make_interval(secs => $5), at, TIMESTAMPTZ '2000-01-01') AS t, level, count(*)::int AS n FROM mon_logs WHERE ${where} GROUP BY 1, 2 ORDER BY 1`, [tid, span, lv, b.q, step]);
    const items = await many(`SELECT at, level, message, detail, user_name AS "user", app, duration_ms AS "durationMs" FROM mon_logs WHERE ${where} ORDER BY at DESC LIMIT 300`, [tid, span, lv, b.q]);
    const all = await many(`SELECT level, message FROM mon_logs WHERE ${where} ORDER BY at DESC LIMIT 5000`, [tid, span, lv, b.q]);
    const groups = new Map();
    for (const r of all) { const k = `${r.level}|${logPattern(r.message)}`; const g = groups.get(k) || { level: r.level, pattern: logPattern(r.message), example: r.message, n: 0 }; g.n++; groups.set(k, g); }
    const series = new Map();
    for (const c of counts) { const k = c.t.toISOString(); if (!series.has(k)) series.set(k, { t: c.t, errors: 0, warnings: 0, slow: 0, other: 0 }); const s = series.get(k); s[['ERROR', 'FATAL', 'PANIC'].includes(c.level) ? 'errors' : c.level === 'WARNING' ? 'warnings' : c.level === 'SLOW' ? 'slow' : 'other'] += c.n; }
    const hasAgent = !!(await one("SELECT 1 FROM mon_targets WHERE id = $1 AND (agent_id IS NOT NULL OR mode = 'sample')", [tid]));
    return { range: b.range, step, from: new Date(Date.now() - span * 1000), to: new Date(), series: [...series.values()], top: [...groups.values()].sort((a, c) => c.n - a.n).slice(0, 12), items, hasAgent };
  });
}

/** Host metrics in the metric catalog. */
Object.assign(METRICS, {
  host_cpu_pct: { name: 'Host CPU', unit: 'pct', group: 'Host', about: 'CPU in use on the server the database runs on (from its Hex agent).' },
  host_mem_pct: { name: 'Host memory', unit: 'pct', group: 'Host', about: 'Memory in use on the server.' },
  host_disk_pct: { name: 'Host disk used', unit: 'pct', group: 'Host', about: 'How full the disk holding the database is.' },
  host_disk_free_bytes: { name: 'Host disk free', unit: 'bytes', group: 'Host' },
  host_load1: { name: 'Host load average', unit: 'aas', group: 'Host', about: 'Processes running or waiting for CPU, averaged over a minute.' },
});
