// Automate with Dex: alert routing by owner, runbooks, fixes with approval, Dex's daily digest and incident write-ups.
import crypto from 'node:crypto';
import { one, many, q } from '../db.js';
import { config } from '../config.js';
import { open } from './secrets.js';
import { COLLECTORS, METRICS, fmt, fmtDur } from './index.js';
import { pickRoot } from './insights.js';

export const SEV_RANK = { info: 0, warning: 1, critical: 2 };

/* ---------- routing ---------- */
const DBAS = `SELECT DISTINCT u.id FROM users u LEFT JOIN user_access a ON a.user_id = u.id AND a.area = 'hex' WHERE u.status = 'active' AND (u.is_admin OR a.role = 'dba')`;

/**
 * Who hears about an alert on a database: the routes that match it (each sends to a user group, or the database's owner
 * group, and may add the DBAs), then each person's own settings (lowest severity, muted databases). Nobody matched: the DBAs.
 */
export async function recipients(t, severity, metric = '') {
  const routes = await many('SELECT * FROM mon_routes WHERE enabled ORDER BY position, id');
  const ids = new Set(), why = [];
  for (const r of routes) {
    if (r.target_ids.length && !r.target_ids.includes(t.id)) continue;
    if (SEV_RANK[severity] < SEV_RANK[r.min_severity]) continue;
    if (r.metrics.length && !r.metrics.some((m) => metric === m || metric.startsWith(m))) continue;
    const g = r.group_id || t.owner_group;
    if (g) for (const m of await many('SELECT m.user_id FROM user_group_members m JOIN users u ON u.id = m.user_id WHERE m.group_id = $1 AND u.status = $2', [g, 'active'])) ids.add(m.user_id);
    if (r.also_dbas) for (const m of await many(DBAS)) ids.add(m.id);
    why.push(r.name);
  }
  if (!ids.size) for (const m of await many(DBAS)) ids.add(m.id);
  const prefs = await many('SELECT * FROM mon_user_prefs WHERE user_id = ANY($1)', [[...ids]]);
  const out = [...ids].filter((id) => { const p = prefs.find((x) => x.user_id === id); return !p || (SEV_RANK[severity] >= SEV_RANK[p.min_severity] && !p.muted_targets.includes(t.id)); });
  return { users: out, routes: why };
}

/** A notification to whoever the routes say should hear about it. */
export async function notifyRouted(t, severity, metric, title, body, link) {
  const { users } = await recipients(t, severity, metric);
  for (const id of users) await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', 'alert', $2, $3, $4)", [id, String(title).slice(0, 200), String(body || '').slice(0, 300), link]);
  // and the same people's email, text and call choices, plus the shared destinations
  if (t.mode !== 'sample') {
    const { deliverPersonal, deliverShared } = await import('./notify.js');
    const a = { event: metric === 'security' ? 'security' : 'opened', severity, title, body, metric, target: { id: t.id, name: t.name }, link, at: new Date() };
    await deliverPersonal(users, a).catch(() => {});
    await deliverShared(a, t).catch(() => {});
  }
  return users.length;
}

/* ---------- runbooks ---------- */
export async function runbooksFor(incident) {
  const rbs = await many('SELECT * FROM mon_runbooks WHERE $1 = ANY(metrics) ORDER BY id', [incident.metric]);
  const done = await many('SELECT s.runbook_id, s.step, s.done_at, u.name FROM mon_incident_steps s LEFT JOIN users u ON u.id = s.done_by WHERE s.incident_id = $1', [incident.id]);
  return rbs.map((r) => ({ id: r.id, name: r.name, summary: r.summary, steps: r.steps.map((s, i) => ({ ...s, n: i, done: done.find((d) => d.runbook_id === r.id && d.step === i) || null })) }));
}

/* ---------- fixes ---------- */
const IDENT = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/;
const qi = (s) => (/^[a-z_][a-z0-9_]*$/.test(s) ? s : `"${s.replace(/"/g, '""')}"`);
const rel = (schema, name) => `${schema && schema !== 'public' ? `${qi(schema)}.` : ''}${qi(name)}`;
export const FIXES = {
  cancel_query: { name: 'Cancel a query', about: 'Stops the session’s current query; the session stays connected.', sql: (p) => `SELECT pg_cancel_backend(${p.pid});` },
  end_session: { name: 'End a session', about: 'Disconnects the session and rolls back its open transaction.', sql: (p) => `SELECT pg_terminate_backend(${p.pid});` },
  analyze: { name: 'Refresh statistics', about: 'ANALYZE: gives the planner current row counts. Safe at any time.', sql: (p) => `ANALYZE ${rel(p.schema, p.table)};` },
  vacuum: { name: 'Vacuum a table', about: 'Reclaims dead rows for reuse and refreshes statistics. Doesn’t lock out reads or writes.', sql: (p) => `VACUUM (ANALYZE) ${rel(p.schema, p.table)};` },
  create_index: { name: 'Create an index', about: 'Built concurrently, so reads and writes carry on while it builds.', sql: (p) => `CREATE INDEX CONCURRENTLY ON ${rel(p.schema, p.table)} (${p.columns.map(qi).join(', ')});` },
  drop_index: { name: 'Drop an unused index', about: 'Dropped concurrently. Writes to the table get a little faster and the space is freed.', sql: (p) => `DROP INDEX CONCURRENTLY ${rel(p.schema, p.name)};` },
  reindex: { name: 'Rebuild an index', about: 'REINDEX CONCURRENTLY: rebuilds a bloated index without blocking writes.', sql: (p) => `REINDEX INDEX CONCURRENTLY ${rel(p.schema, p.name)};` },
};
// the same fixes in each engine's own SQL; a missing entry means Hex can't run that fix on that engine
const bq = (s) => `[${String(s).replace(/]/g, ']]')}]`, mq = (s) => `\`${String(s).replace(/`/g, '``')}\``, oq = (s) => `"${String(s).toUpperCase()}"`;
const ENGINE_FIXES = {
  sqlserver: {
    cancel_query: (p) => `KILL ${p.pid};`, end_session: (p) => `KILL ${p.pid};`,
    analyze: (p) => `UPDATE STATISTICS ${bq(p.schema || 'dbo')}.${bq(p.table)};`,
    create_index: (p) => `CREATE INDEX ${bq(`ix_${p.table}_${p.columns.join('_')}`.slice(0, 120))} ON ${bq(p.schema || 'dbo')}.${bq(p.table)} (${p.columns.map(bq).join(', ')}) WITH (ONLINE = ON);`,
    drop_index: (p) => `DROP INDEX ${bq(p.name)} ON ${bq(p.schema || 'dbo')}.${bq(p.table)};`,
    reindex: (p) => `ALTER INDEX ${bq(p.name)} ON ${bq(p.schema || 'dbo')}.${bq(p.table)} REBUILD WITH (ONLINE = ON);`,
  },
  mysql: {
    cancel_query: (p) => `KILL QUERY ${p.pid};`, end_session: (p) => `KILL ${p.pid};`,
    analyze: (p) => `ANALYZE TABLE ${p.schema ? `${mq(p.schema)}.` : ''}${mq(p.table)};`, vacuum: (p) => `OPTIMIZE TABLE ${p.schema ? `${mq(p.schema)}.` : ''}${mq(p.table)};`,
    create_index: (p) => `ALTER TABLE ${p.schema ? `${mq(p.schema)}.` : ''}${mq(p.table)} ADD INDEX (${p.columns.map(mq).join(', ')}), ALGORITHM = INPLACE, LOCK = NONE;`,
    drop_index: (p) => `ALTER TABLE ${p.schema ? `${mq(p.schema)}.` : ''}${mq(p.table)} DROP INDEX ${mq(p.name)}, ALGORITHM = INPLACE, LOCK = NONE;`,
  },
  oracle: {
    cancel_query: (p) => `ALTER SYSTEM CANCEL SQL '${p.pid}, ${p.serial}'`, end_session: (p) => `ALTER SYSTEM KILL SESSION '${p.pid},${p.serial}' IMMEDIATE`,
    analyze: (p) => `BEGIN DBMS_STATS.GATHER_TABLE_STATS('${String(p.schema).toUpperCase()}', '${String(p.table).toUpperCase()}'); END;`,
    create_index: (p) => `CREATE INDEX ${oq(p.schema)}.${oq(`IX_${p.table}_${p.columns.join('_')}`.slice(0, 120))} ON ${oq(p.schema)}.${oq(p.table)} (${p.columns.map(oq).join(', ')}) ONLINE`,
    drop_index: (p) => `DROP INDEX ${oq(p.schema)}.${oq(p.name)} ONLINE`,
    reindex: (p) => `ALTER INDEX ${oq(p.schema)}.${oq(p.name)} REBUILD ONLINE`,
  },
};
const ENGINE_NAMES = { sqlserver: 'SQL Server', mysql: 'MySQL', oracle: 'Oracle', mongodb: 'MongoDB', snowflake: 'Snowflake' };

/** Check a fix's parameters strictly (whole numbers for sessions, plain identifiers for everything else) and build its SQL for the engine. */
export function fixSql(kind, p = {}, engine = 'postgres') {
  const f = FIXES[kind];
  if (!f) throw new Error('Hex doesn’t know that fix.');
  const okId = (v) => typeof v === 'string' && IDENT.test(v);
  if (['cancel_query', 'end_session'].includes(kind) && !(Number.isInteger(p.pid) && p.pid > 0)) throw new Error('Name the session by its process number.');
  if (engine === 'oracle' && ['cancel_query', 'end_session'].includes(kind) && !(Number.isInteger(p.serial) && p.serial > 0)) throw new Error('Oracle needs the session’s serial number as well.');
  if (['analyze', 'vacuum', 'create_index'].includes(kind) && !okId(p.table)) throw new Error('Name the table.');
  if (['drop_index', 'reindex'].includes(kind) && !okId(p.name)) throw new Error('Name the index.');
  if (['drop_index', 'reindex'].includes(kind) && engine !== 'postgres' && engine !== 'oracle' && !okId(p.table)) throw new Error('Name the table the index is on.');
  if (engine === 'oracle' && ['analyze', 'create_index', 'drop_index', 'reindex'].includes(kind) && !okId(p.schema)) throw new Error('Name the schema (the table’s owner).');
  if (p.schema !== undefined && p.schema !== null && p.schema !== '' && !okId(p.schema)) throw new Error('That schema name isn’t valid.');
  if (kind === 'create_index' && !(Array.isArray(p.columns) && p.columns.length && p.columns.length <= 5 && p.columns.every(okId))) throw new Error('Name one to five columns.');
  if (engine === 'postgres') return f.sql(p);
  const e = ENGINE_FIXES[engine]?.[kind];
  if (!e) throw new Error(`Hex can’t run “${f.name.toLowerCase()}” on ${ENGINE_NAMES[engine] || engine}. Do it in the database’s own tools.`);
  return e(p);
}

/** Run an approved fix: simulated on a sample, with the fix login on a direct database, or left for the agent. */
export async function runFix(fix) {
  const t = await one('SELECT * FROM mon_targets WHERE id = $1', [fix.target_id]);
  const set = (status, result) => one('UPDATE mon_fixes SET status = $2, result = $3, ran_at = CASE WHEN $2 IN (\'done\', \'failed\') THEN now() ELSE ran_at END WHERE id = $1 RETURNING *', [fix.id, status, String(result).slice(0, 2000)]);
  if (t.mode === 'sample') return set('done', 'Done (sample database: simulated).');
  if (t.mode === 'agent') return set('approved', 'Waiting for the database’s Hex agent to run it.');
  if (!t.fix_username || !t.fix_secret) return set('approved', 'No fix login is set for this database, so run the SQL by hand, then mark it done.');
  if (!COLLECTORS[t.engine]?.connect || t.engine === 'mongodb') return set('approved', 'Run it by hand, then mark it done.');
  const col = COLLECTORS[t.engine];
  await set('running', 'Running…');
  let c;
  try {
    c = await col.connect({ ...t, username: t.fix_username }, await open(t.fix_secret));
    if (t.engine === 'postgres') await c.query("SET statement_timeout = '30min'");
    const r = await c.query(fix.sql);
    const v = r.rows?.[0] ? Object.values(r.rows[0])[0] : null;
    return set('done', v === false ? 'PostgreSQL ran it but the session had already gone.' : `Done${r.command ? ` (${r.command})` : ''}.`);
  } catch (e) { return set('failed', e.message); }
  finally { if (c) await c.end().catch(() => {}); }
}

/* ---------- incident write-ups ---------- */
const when = (d) => new Date(d).toLocaleString('en-US', { timeZone: config.timezone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const clock = (d) => new Date(d).toLocaleTimeString('en-US', { timeZone: config.timezone, hour: 'numeric', minute: '2-digit' });

/** A write-up of a problem: summary, impact, timeline, root cause, what changed before it, how it ended, follow-ups. */
export async function buildWriteup(problemId) {
  const p = await one('SELECT p.*, t.name AS target FROM mon_problems p JOIN mon_targets t ON t.id = p.target_id WHERE p.id = $1', [problemId]);
  if (!p) return null;
  const incs = await many('SELECT i.*, u.name AS resolver FROM mon_incidents i LEFT JOIN users u ON u.id = i.resolved_by WHERE i.problem_id = $1 ORDER BY i.opened_at, i.id', [p.id]);
  if (!incs.length) return null;
  const root = pickRoot(incs);
  const end = p.resolved_at || new Date();
  const evs = await many('SELECT e.*, u.name AS who FROM mon_events e LEFT JOIN users u ON u.id = e.created_by WHERE (e.target_id = $1 OR e.target_id IS NULL) AND e.at BETWEEN $2 AND $3 ORDER BY e.at', [p.target_id, new Date(new Date(p.opened_at) - 24 * 3600e3), end]);
  const notes = await many(`SELECT e.at, e.kind, e.text, u.name FROM mon_incident_events e JOIN mon_incidents i ON i.id = e.incident_id LEFT JOIN users u ON u.id = e.user_id WHERE i.problem_id = $1 AND e.kind IN ('note', 'acknowledged', 'resolved', 'assigned') ORDER BY e.at`, [p.id]).catch(() => []);
  const fixes = await many(`SELECT f.*, u.name AS asker, d.name AS decider FROM mon_fixes f LEFT JOIN users u ON u.id = f.requested_by LEFT JOIN users d ON d.id = f.decided_by WHERE f.incident_id = ANY($1) ORDER BY f.requested_at`, [incs.map((i) => i.id)]);
  const steps = await many(`SELECT s.*, r.steps, r.name AS runbook, u.name FROM mon_incident_steps s JOIN mon_runbooks r ON r.id = s.runbook_id LEFT JOIN users u ON u.id = s.done_by WHERE s.incident_id = ANY($1) ORDER BY s.done_at`, [incs.map((i) => i.id)]);
  // the same kind of problem: the same lead title, whatever else came with it
  const similar = (await one(`SELECT count(*)::int AS n FROM mon_problems WHERE target_id = $1 AND id <> $2 AND split_part(title, ' on ', 1) = split_part($3, ' on ', 1) AND opened_at > $4::timestamptz - interval '7 days' AND opened_at <= $4`, [p.target_id, p.id, p.title, p.opened_at])).n;
  const bare = (s) => String(s).replace(` on ${p.target}`, '').replace(/\s*\(\+\d+ related\)/, '');
  const mins = Math.max(1, Math.round((new Date(end) - new Date(p.opened_at)) / 60000));
  const name = (i) => METRICS[i.metric]?.name || i.metric;
  const L = [];
  L.push('## Summary');
  L.push(`**${p.target}** had **${bare(p.title)}** for ${fmtDur(mins * 60)}, from ${when(p.opened_at)}${p.resolved_at ? ` to ${clock(p.resolved_at)}` : ' (still open)'}. ${incs.length} ${incs.length === 1 ? 'alert' : 'alerts'} fired together; the likely cause was **${bare(root.title)}**${p.cause ? ` — ${p.cause.replace(/\.+$/, '')}` : ''}.`);
  L.push('## Impact');
  for (const i of incs.slice(0, 6)) L.push(`- ${name(i)} reached ${fmt(i.metric, i.peak ?? i.value)}${i.threshold != null && i.kind !== 'baseline' ? ` (alert at ${fmt(i.metric, i.threshold)})` : ''}, for ${fmtDur(Math.max(60, Math.round((new Date(i.resolved_at || end) - new Date(i.opened_at)) / 1000)))}.`);
  L.push('## Timeline');
  const tl = [];
  for (const e of evs) tl.push([e.at, `**${e.kind === 'deploy' ? 'Deploy' : e.kind === 'config' ? 'Change' : e.kind === 'restart' ? 'Restart' : 'Event'}:** ${e.title}${e.who ? ` (${e.who})` : ''}`]);
  for (const i of incs) { tl.push([i.opened_at, `${bare(i.title)} opened; worst ${fmt(i.metric, i.peak ?? i.value)}`]); if (i.resolved_at) tl.push([i.resolved_at, `${bare(i.title)} ${i.resolved_by ? `resolved by ${i.resolver}` : 'cleared by itself'}`]); }
  for (const n of notes) if ((n.kind === 'note' || n.kind === 'acknowledged') && n.text) tl.push([n.at, `${n.name || 'Someone'} ${n.kind === 'acknowledged' ? 'acknowledged' : 'noted'}: ${String(n.text).slice(0, 160)}`]);
  for (const f of fixes) tl.push([f.decided_at || f.requested_at, `Fix: ${FIXES[f.kind]?.name || f.kind}, ${f.status === 'done' ? 'done' : f.status}${f.decider ? ` (approved by ${f.decider})` : ''}`]);
  for (const s of steps) tl.push([s.done_at, `Runbook step done by ${s.name || 'someone'}: ${s.steps[s.step]?.text?.slice(0, 120) || ''}`]);
  for (const [at, text] of tl.sort((a, b) => new Date(a[0]) - new Date(b[0])).slice(0, 25)) L.push(`- ${clock(at)} · ${text}`);
  L.push('## Root cause');
  L.push(`${bare(root.title)} came first, and nothing else in the problem explains it. ${root.evidence?.text || ''}`.trim());
  const before = evs.filter((e) => new Date(e.at) <= new Date(p.opened_at));
  if (before.length) L.push(`Changes in the day before: ${before.slice(-3).map((e) => `${e.title} (${when(e.at)})`).join('; ')}.`);
  L.push('## How it ended');
  const byHand = incs.filter((i) => i.resolved_by);
  L.push(!p.resolved_at ? 'It is still open.' : byHand.length ? `Resolved by ${[...new Set(byHand.map((i) => i.resolver))].join(' and ')}${fixes.some((f) => f.status === 'done') ? `, after ${fixes.filter((f) => f.status === 'done').map((f) => FIXES[f.kind]?.name.toLowerCase() || f.kind).join(', ')}` : ''}.` : `Everything cleared by itself${fixes.some((f) => f.status === 'done') ? `, after ${fixes.filter((f) => f.status === 'done').map((f) => FIXES[f.kind]?.name.toLowerCase()).join(', ')}` : ''}.`);
  L.push('## Follow-ups');
  const fu = [];
  if (similar) fu.push(`This has happened ${similar + 1} times on ${p.target} in the last 7 days: look for the schedule or job behind it.`);
  if (before.some((e) => e.kind === 'deploy')) fu.push(`Check the deploy “${before.filter((e) => e.kind === 'deploy').at(-1).title}” with its team.`);
  const rb = await one('SELECT name FROM mon_runbooks WHERE $1 = ANY(metrics) LIMIT 1', [root.metric]);
  if (rb) fu.push(`Work through the “${rb.name}” runbook steps not yet done.`);
  if (!fu.length) fu.push('Nothing obvious: watch for it happening again.');
  for (const f of fu) L.push(`- ${f}`);
  return { text: L.join('\n'), data: { problemId: p.id, root: root.id, incidents: incs.length, minutes: mins, similar } };
}

/** Write-ups for problems resolved in the last week that don't have one yet. */
export async function writeupsDue() {
  const due = await many("SELECT p.id FROM mon_problems p WHERE p.status = 'resolved' AND p.resolved_at > now() - interval '7 days' AND NOT EXISTS (SELECT 1 FROM dex_writeups w WHERE w.problem_id = p.id) ORDER BY p.resolved_at DESC LIMIT 200");
  for (const { id } of due) { const w = await buildWriteup(id); if (w) await q('INSERT INTO dex_writeups (problem_id, text, data) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id, w.text, JSON.stringify(w.data)]); }
  return due.length;
}

/* ---------- the daily digest ---------- */
/** Read Hex as a person from a job: a two-minute session that's removed afterwards. */
export async function asUser(app, userId, fn) {
  const token = crypto.randomBytes(24).toString('base64url'), hash = crypto.createHash('sha256').update(token).digest('hex');
  await q("INSERT INTO sessions (token_hash, user_id, expires_at, ip, user_agent, method) VALUES ($1, $2, now() + interval '2 minutes', 'internal', 'Hex digest', 'internal')", [hash, userId]);
  try {
    const { apiFor } = await import('../dex/tools.js');
    return await fn(apiFor(app, { headers: { cookie: `axis_session=${token}` } }));
  } finally { await q('DELETE FROM sessions WHERE token_hash = $1', [hash]); }
}

/** Build one person's digest: the last day, what's open, what's unusual, what to watch. */
export async function buildDigest(app, userId) {
  const { TOOL } = await import('../dex/tools.js');
  const prefs = await one('SELECT * FROM mon_user_prefs WHERE user_id = $1', [userId]);
  return asUser(app, userId, async (get) => {
    const parts = [], links = [], used = [];
    const add = async (name, args = {}, keep = () => true) => {
      const r = await TOOL[name].run(get, args).catch((e) => ({ error: e.message }));
      used.push(name);
      if (r.error || !keep(r)) return null;
      parts.push(r.text); for (const l of r.links || []) if (!links.some((x) => x.to === l.to)) links.push(l);
      return r;
    };
    const ov = await add('estate_overview');
    await add('what_changed', { hours: 24 });
    await add('open_problems');
    await add('top_queries', {}, (r) => (r.data || []).some((d) => d.regressions?.length));
    await add('capacity', {}, (r) => (r.data || []).some((d) => d.daysToFull != null && d.daysToFull < 90));
    await add('agents_status', {}, (r) => (r.data || []).some((a) => a.status !== 'online' || a.outdated));
    await add('security_signals', { days: 1 }, (r) => (r.data?.items || []).length > 0);
    const scope = prefs?.digest_scope?.length ? ` (your databases: ${prefs.digest_scope.length})` : '';
    const day = new Date().toLocaleDateString('en-US', { timeZone: config.timezone, weekday: 'long', month: 'long', day: 'numeric' });
    const text = `# Your Hex digest for ${day}${scope}\n\n${parts.join('\n\n')}`;
    return { text, links: links.slice(0, 8), tools: used, overview: ov?.data?.tally || null };
  });
}

/** Hourly: send the digest to everyone whose digest hour it is (in Hex's time zone) and who hasn't had today's. */
export async function digestsDue(app, now = new Date()) {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: config.timezone, hour: 'numeric', hourCycle: 'h23' }).format(now));
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone }).format(now);
  const due = await many(`SELECT p.user_id FROM mon_user_prefs p JOIN users u ON u.id = p.user_id WHERE p.digest AND p.digest_hour = $1 AND u.status = 'active'
    AND NOT EXISTS (SELECT 1 FROM dex_digests d WHERE d.user_id = p.user_id AND d.day = $2)`, [hour, day]);
  for (const { user_id } of due) await sendDigest(app, user_id, day);
  return due.length;
}
export async function sendDigest(app, userId, day = new Intl.DateTimeFormat('en-CA', { timeZone: config.timezone }).format(new Date())) {
  const d = await buildDigest(app, userId);
  const r = await one(`INSERT INTO dex_digests (user_id, day, text, data) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, day) DO UPDATE SET text = $3, data = $4, at = now() RETURNING id`, [userId, day, d.text, JSON.stringify({ links: d.links, tools: d.tools, overview: d.overview })]);
  const t = d.overview;
  await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', 'info', 'Your Dex digest is ready', $2, $3)", [userId, t ? `${t.monitored} databases: ${t.ok} healthy${t.warning + t.critical ? `, ${t.warning + t.critical} with alerts` : ''}${t.down ? `, ${t.down} down` : ''}.` : '', `/hex/digest?id=${r.id}`]);
  return r.id;
}
