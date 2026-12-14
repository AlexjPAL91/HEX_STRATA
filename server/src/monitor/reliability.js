// Hex watching itself (a heartbeat to an outside service, and a health page), expiry dates, and the command palette's data.
import os from 'node:os';
import { z } from 'zod';
import { one, many, q, pool } from '../db.js';
import { parse, notFound, badRequest, forbidden } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';
import { seal, open } from './secrets.js';
import { scopeFor, inScope } from './spaces.js';

const started = new Date();

// ======================================================================= health and heartbeat
/** How Hex itself is doing. Each problem is a plain sentence; `state` is the worst of them. */
export async function healthView(now = new Date()) {
  const problems = [];
  let dbOk = true, dbMs = null;
  const t0 = Date.now();
  try { await one('SELECT 1'); dbMs = Date.now() - t0; } catch { dbOk = false; problems.push({ level: 'bad', text: 'Hex can’t reach its own database.' }); }
  if (!dbOk) return { state: 'bad', problems, at: now };
  const jobs = await many('SELECT name, description, schedule, every_sec, last_start, took_ms, ok, result, runs, failures FROM jobs ORDER BY name');
  const mon = jobs.find((j) => j.name === 'Database monitoring');
  const monAge = mon?.last_start ? (now - new Date(mon.last_start)) / 1000 : null;
  if (!mon || monAge === null) problems.push({ level: 'warn', text: 'The monitoring scheduler hasn’t run yet.' });
  else if (monAge > 90) problems.push({ level: 'bad', text: `The monitoring scheduler last ran ${Math.round(monAge / 60)} min ago; it should run every 15 s.` });
  else if (mon.ok === false) problems.push({ level: 'warn', text: `The monitoring scheduler’s last run failed: ${mon.result}` });
  const late = jobs.filter((j) => j.last_start && j.every_sec >= 3600 && (now - new Date(j.last_start)) / 1000 > 2.5 * j.every_sec);
  for (const j of late) problems.push({ level: 'warn', text: `“${j.name}” last ran ${Math.round((now - new Date(j.last_start)) / 3600e3)} h ago (${j.schedule.toLowerCase()}).` });
  for (const j of jobs.filter((x) => x.ok === false && x.name !== 'Database monitoring')) problems.push({ level: 'warn', text: `“${j.name}” failed last time: ${j.result}` });
  // checks that are overdue: more than three intervals since their last check
  const overdue = await many(`SELECT id, name, mode, interval_sec, last_poll FROM mon_targets WHERE enabled AND mode IN ('direct', 'sample', 'agent')
    AND (last_poll IS NULL OR last_poll < $1::timestamptz - make_interval(secs => greatest(3 * interval_sec, 180))) ORDER BY name`, [now]);
  if (overdue.length) problems.push({ level: overdue.some((t) => t.mode !== 'agent') ? 'bad' : 'warn', text: `${overdue.length} ${overdue.length === 1 ? 'database hasn’t' : 'databases haven’t'} been checked on time: ${overdue.slice(0, 4).map((t) => t.name).join(', ')}${overdue.length > 4 ? '…' : ''}.` });
  const agents = await many('SELECT * FROM mon_agents WHERE enabled ORDER BY name');
  const { agentStatus } = await import('./agents.js');
  const quiet = agents.filter((a) => agentStatus(a) !== 'online');
  if (quiet.length) problems.push({ level: 'warn', text: `${quiet.length} ${quiet.length === 1 ? 'agent has' : 'agents have'} gone quiet: ${quiet.map((a) => a.name).join(', ')}.` });
  const deliveries = await many(`SELECT channel, count(*) FILTER (WHERE status = 'sent')::int AS sent, count(*) FILTER (WHERE status = 'failed')::int AS failed, count(*) FILTER (WHERE status = 'logged')::int AS logged
    FROM mon_deliveries WHERE at > $1::timestamptz - interval '24 hours' GROUP BY 1 ORDER BY 1`, [now]);
  const failedD = deliveries.reduce((a, d) => a + d.failed, 0);
  if (failedD) problems.push({ level: 'warn', text: `${failedD} alert ${failedD === 1 ? 'delivery' : 'deliveries'} failed in the last 24 hours.` });
  const hb = await heartbeatState();
  if (hb.configured && hb.lastError) problems.push({ level: 'warn', text: `The heartbeat couldn’t reach its service: ${hb.lastError}` });
  // checks done per minute over the last hour, from the "up" readings
  const perMin = await many(`SELECT date_trunc('minute', at) AS m, count(*)::int AS n FROM mon_points WHERE metric = 'up' AND at > $1::timestamptz - interval '60 minutes' GROUP BY 1 ORDER BY 1`, [now]);
  const size = await one('SELECT pg_database_size(current_database())::bigint AS b');
  const mem = process.memoryUsage();
  const state = problems.some((p) => p.level === 'bad') ? 'bad' : problems.length ? 'warn' : 'good';
  return {
    at: now, state, problems,
    scheduler: { lastRun: mon?.last_start || null, ageSec: monAge, tookMs: mon?.took_ms ?? null, ok: mon?.ok ?? null, result: mon?.result || '' },
    checks: { perMinute: perMin.map((r) => ({ at: r.m, n: r.n })), overdue: overdue.map((t) => ({ id: t.id, name: t.name, mode: t.mode, lastCheck: t.last_poll })),
      targets: (await one('SELECT count(*)::int AS n FROM mon_targets WHERE enabled')).n },
    agents: { total: agents.length, quiet: quiet.map((a) => ({ id: a.id, name: a.name, lastSeen: a.last_seen })) },
    jobs: jobs.map((j) => ({ name: j.name, about: j.description, schedule: j.schedule, everySec: j.every_sec, lastStart: j.last_start, tookMs: j.took_ms, ok: j.ok, result: j.result, runs: Number(j.runs), failures: Number(j.failures),
      late: !!late.find((x) => x.name === j.name) })),
    deliveries,
    database: { ok: dbOk, ms: dbMs, sizeBytes: Number(size.b), pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount } },
    process: { startedAt: started, uptimeSec: Math.round(process.uptime()), rssBytes: mem.rss, heapBytes: mem.heapUsed, node: process.version, host: os.hostname(), version: process.env.npm_package_version || '1.1.0' },
    heartbeat: hb,
  };
}

async function heartbeatSettings() {
  const v = (await one("SELECT value FROM app_settings WHERE key = 'heartbeat'"))?.value || {};
  const env = process.env.HEX_HEARTBEAT_URL;
  return { url: env || (v.url ? await open(v.url) : ''), failUrl: process.env.HEX_HEARTBEAT_FAIL_URL || (v.failUrl ? await open(v.failUrl) : ''), fromEnv: !!env };
}
export async function heartbeatState() {
  const S = await heartbeatSettings();
  const st = (await one("SELECT value FROM app_settings WHERE key = 'heartbeat_state'"))?.value || {};
  const host = (u) => { try { return new URL(u).host; } catch { return ''; } };
  return { configured: !!S.url, host: host(S.url), failHost: host(S.failUrl), fromEnv: S.fromEnv, lastAt: st.at || null, lastOk: st.ok ?? null, lastState: st.state || null, lastError: st.error || null };
}

let pingFetch = null;
export const setHeartbeatFetch = (fn) => { pingFetch = fn; };
/**
 * Every minute, from its own timer: tell the outside service Hex is alive. When Hex is up but unwell (the scheduler stalled,
 * checks overdue) it pings the failure address if there is one, and otherwise stays silent so the service raises the alarm.
 */
export async function heartbeat(now = new Date()) {
  const S = await heartbeatSettings();
  if (!S.url) return 'Not set up';
  let h;
  try { h = await healthView(now); } catch (e) { h = { state: 'bad', problems: [{ level: 'bad', text: e.message }] }; }
  const bad = h.state === 'bad';
  const target = bad ? S.failUrl : S.url;
  let ok = true, error = null;
  if (target) {
    try {
      const body = bad ? h.problems.map((p) => p.text).join('\n').slice(0, 2000) : `ok ${h.checks?.targets ?? ''} databases`;
      const res = await (pingFetch || globalThis.fetch)(target, { method: 'POST', headers: { 'content-type': 'text/plain' }, body, signal: AbortSignal.timeout(10000) });
      if (!res.ok) { ok = false; error = `answered ${res.status}`; }
    } catch (e) { ok = false; error = String(e.message || e).slice(0, 200); }
  }
  await q(`INSERT INTO app_settings (key, value) VALUES ('heartbeat_state', $1) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now()`,
    [JSON.stringify({ at: now, ok, state: h.state, error, sent: target ? (bad ? 'fail' : 'alive') : 'held back' })]);
  return bad ? (target ? 'Reported a problem' : 'Held back: Hex is unwell') : ok ? 'Sent' : `Couldn’t send: ${error}`;
}

// ======================================================================= expiry dates
export const EXPIRY_KIND = { tls: 'TLS certificate', db_cert: 'Database certificate', password: 'Login password', sftp_key: 'SFTP key', pgp_key: 'PGP key', api_secret: 'API secret', licence: 'Licence', other: 'Other' };
const THRESHOLDS = [30, 14, 7, 1, 0];

/** What a check found: upsert by key, and drop this database's found items that have gone (a login removed, say). */
export async function storeExpiries(t, list, at = new Date()) {
  if (!Array.isArray(list)) return;
  const keys = [];
  for (const x of list.slice(0, 200)) {
    if (!x.expiresAt || Number.isNaN(new Date(x.expiresAt).getTime())) continue;
    const key = `${t.id}:${x.key}`;
    keys.push(key);
    await q(`INSERT INTO mon_expiries (key, kind, name, target_id, expires_at, source, detail, owner_group, seen_at) VALUES ($1, $2, $3, $4, $5, 'found', $6, $7, $8)
      ON CONFLICT (key) DO UPDATE SET name = $3, expires_at = $5, detail = $6, seen_at = $8`, [key, x.kind, String(x.name).slice(0, 200), t.id, new Date(x.expiresAt), String(x.detail || '').slice(0, 400), t.owner_group || null, at]);
  }
  await q("DELETE FROM mon_expiries WHERE target_id = $1 AND source = 'found' AND NOT (key = ANY($2))", [t.id, keys]);
}
/** The metric: this database's items expiring within 14 days (or already expired). */
export async function expiringCount(targetId, at = new Date()) {
  return (await one("SELECT count(*)::int AS n FROM mon_expiries WHERE target_id = $1 AND expires_at < $2::timestamptz + interval '14 days'", [targetId, at])).n;
}

/** Daily: tell people at 30, 14, 7 and 1 days before, and on the day; each once per expiry date. */
export async function expiryTick(now = new Date()) {
  const due = await many("SELECT e.*, t.name AS db, t.mode FROM mon_expiries e LEFT JOIN mon_targets t ON t.id = e.target_id WHERE e.expires_at < $1::timestamptz + make_interval(days => e.warn_days) AND NOT e.sample", [now]);
  let n = 0;
  for (const e of due) {
    if (e.mode === 'sample') continue;
    const days = Math.ceil((new Date(e.expires_at) - now) / 86400e3);
    const th = THRESHOLDS.find((x) => days <= x && (x === 0 || days > (THRESHOLDS[THRESHOLDS.indexOf(x) + 1] ?? -1))) ?? (days <= 0 ? 0 : null);
    if (th === null || th > e.warn_days) continue;
    const claimed = await one('INSERT INTO mon_expiry_notices (expiry_id, threshold, expires_at) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING 1', [e.id, th, e.expires_at]);
    if (!claimed) continue;
    const people = (await many(`SELECT DISTINCT u.id FROM users u LEFT JOIN user_access x ON x.user_id = u.id AND x.area = 'hex' LEFT JOIN user_group_members m ON m.user_id = u.id AND m.group_id = $1
      WHERE u.status = 'active' AND (u.is_admin OR x.role = 'dba' OR m.group_id IS NOT NULL)`, [e.owner_group])).map((r) => r.id);
    const when = days < 0 ? `expired ${-days} ${-days === 1 ? 'day' : 'days'} ago` : days === 0 ? 'expires today' : `expires in ${days} ${days === 1 ? 'day' : 'days'}`;
    const title = `${EXPIRY_KIND[e.kind]}: ${e.name} ${when}`;
    for (const u of people) await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', $2, $3, $4, '/hex/expiries')", [u, th <= 7 ? 'alert' : 'info', title.slice(0, 200), `${e.db ? `${e.db}. ` : ''}${e.detail}`.slice(0, 300)]);
    n++;
  }
  return n;
}

// ======================================================================= routes
export default async function reliabilityRoutes(app, { member, analyst, dba }) {
  app.get('/api/hex/health', { preHandler: dba }, async () => healthView());
  app.put('/api/hex/heartbeat', { preHandler: dba }, async (req) => {
    if (!req.user.is_admin) throw forbidden('Only admins set up the heartbeat.');
    const b = parse(z.object({ url: z.string().max(500).default(''), failUrl: z.string().max(500).default('') }), req.body);
    for (const u of [b.url, b.failUrl]) if (u && !/^https:\/\/[^\s]+$/.test(u)) throw badRequest('Use an https address from your monitoring service.');
    await q(`INSERT INTO app_settings (key, value, updated_by) VALUES ('heartbeat', $1, $2) ON CONFLICT (key) DO UPDATE SET value = $1, updated_at = now(), updated_by = $2`,
      [JSON.stringify({ url: b.url ? await seal(b.url) : '', failUrl: b.failUrl ? await seal(b.failUrl) : '' }), req.user.id]);
    await logActivity(req, 'Hex', b.url ? 'Set up the heartbeat' : 'Turned the heartbeat off', b.url ? new URL(b.url).host : '');
    return heartbeatState();
  });
  app.post('/api/hex/heartbeat/test', { preHandler: dba }, async () => ({ result: await heartbeat(), state: await heartbeatState() }));

  // ---- expiry dates
  app.get('/api/expiries', { preHandler: member }, async (req) => {
    const scope = await scopeFor(req);
    const rows = await many(`SELECT e.*, t.name AS db, g.name AS team FROM mon_expiries e LEFT JOIN mon_targets t ON t.id = e.target_id LEFT JOIN user_groups g ON g.id = e.owner_group ORDER BY e.expires_at`);
    const now = Date.now();
    return { kinds: EXPIRY_KIND, groups: await many('SELECT id, name FROM user_groups ORDER BY name'), targets: (await many('SELECT id, name FROM mon_targets ORDER BY name')).filter((t) => inScope(scope, t.id)),
      items: rows.filter((e) => !e.target_id || inScope(scope, e.target_id)).map((e) => ({ id: e.id, kind: e.kind, name: e.name, targetId: e.target_id, db: e.db, expiresAt: e.expires_at, source: e.source, detail: e.detail,
        warnDays: e.warn_days, ownerGroup: e.owner_group, team: e.team, seenAt: e.seen_at, daysLeft: Math.ceil((new Date(e.expires_at) - now) / 86400e3) })) };
  });
  const body = z.object({ kind: z.enum(Object.keys(EXPIRY_KIND)), name: z.string().trim().min(1).max(200), expiresAt: z.coerce.date(), targetId: z.coerce.number().int().nullable().optional(),
    detail: z.string().max(400).default(''), warnDays: z.coerce.number().int().min(1).max(365).default(30), ownerGroup: z.string().uuid().nullable().optional() });
  app.post('/api/expiries', { preHandler: analyst }, async (req) => {
    const b = parse(body, req.body);
    const e = await one('INSERT INTO mon_expiries (kind, name, target_id, expires_at, detail, warn_days, owner_group, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id',
      [b.kind, b.name, b.targetId || null, b.expiresAt, b.detail, b.warnDays, b.ownerGroup || null, req.user.id]);
    await logActivity(req, 'Hex', 'Added an expiry date', `${b.name}: ${b.expiresAt.toISOString().slice(0, 10)}`);
    return { id: e.id };
  });
  // change one you entered; for one Hex found, only how early to warn and whose it is (the date comes from the database)
  app.put('/api/expiries/:id', { preHandler: analyst }, async (req) => {
    const e = await one('SELECT * FROM mon_expiries WHERE id = $1', [Number(req.params.id) || 0]);
    if (!e) throw notFound();
    if (e.source !== 'manual') {
      const b = parse(z.object({ warnDays: z.coerce.number().int().min(1).max(365), ownerGroup: z.string().uuid().nullable().optional() }), req.body);
      await q('UPDATE mon_expiries SET warn_days = $2, owner_group = $3 WHERE id = $1', [e.id, b.warnDays, b.ownerGroup || null]);
    } else {
      const b = parse(body, req.body);
      await q('UPDATE mon_expiries SET kind = $2, name = $3, target_id = $4, expires_at = $5, detail = $6, warn_days = $7, owner_group = $8 WHERE id = $1', [e.id, b.kind, b.name, b.targetId || null, b.expiresAt, b.detail, b.warnDays, b.ownerGroup || null]);
      if (+b.expiresAt !== +new Date(e.expires_at)) await logActivity(req, 'Hex', 'Renewed', `${b.name}: now ${b.expiresAt.toISOString().slice(0, 10)}`);
    }
    return { ok: true };
  });
  app.delete('/api/expiries/:id', { preHandler: analyst }, async (req) => {
    const e = await one("DELETE FROM mon_expiries WHERE id = $1 AND source = 'manual' RETURNING name", [Number(req.params.id) || 0]);
    if (!e) throw badRequest('Only dates entered by hand can be removed here. Hex keeps the ones it finds up to date, and keys come and go in the Keyring.');
    return { ok: true };
  });

  // ---- the command palette: what it can jump to, as the person may see it
  app.get('/api/palette', { preHandler: member }, async (req) => {
    const scope = await scopeFor(req);
    const targets = (await many('SELECT id, name, engine, state FROM mon_targets ORDER BY name')).filter((t) => inScope(scope, t.id));
    const incidents = (await many(`SELECT i.id, i.title, i.severity, i.status, i.target_id, t.name AS db FROM mon_incidents i JOIN mon_targets t ON t.id = i.target_id WHERE i.status <> 'resolved' ORDER BY i.opened_at DESC LIMIT 60`)).filter((i) => inScope(scope, i.target_id));
    const searches = await many('SELECT id, name, q FROM mon_searches WHERE owner = $1 OR shared ORDER BY name LIMIT 60', [req.user.id]);
    const services = (await many('SELECT id, name, target_ids FROM mon_services ORDER BY position, name')).filter((s) => !scope || s.target_ids.some((id) => scope.includes(id)));
    const { teamsOf } = await import('./spaces.js');
    const { restricted, teams } = await teamsOf(req.user);
    const groups = restricted ? teams.filter((t) => t.restricted) : await many('SELECT g.id, g.name FROM user_groups g WHERE EXISTS (SELECT 1 FROM mon_targets t WHERE t.owner_group = g.id) ORDER BY g.name');
    return { role: req.hexRole, targets, incidents: incidents.map((i) => ({ id: i.id, title: i.title, severity: i.severity, status: i.status, db: i.db })),
      searches, services: services.map((s) => ({ id: s.id, name: s.name })), teams: groups.map((g) => ({ id: g.id, name: g.name })) };
  });
}
