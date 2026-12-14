// Hex's own-database pages: a map of every table and how they link, database health,
// data checks and the jobs and changes that touch the data. Added to the generated Hex module.
import { z } from 'zod';
import { one, many } from '../../db.js';
import { parse, forbidden, notFound } from '../../lib/errors.js';
import { accessFor } from '../../lib/access.js';
import { allDatasets, datasetById, moduleById, MODULES } from '../registry.js';
import { catalog } from './catalog.js';
import { estate, catalogFor, loadCatalog, isAxis, CATALOG_QUERIES } from './estate.js';
import { logActivity } from '../../lib/activity.js';
import { one as oneRow } from '../../db.js';
import { lookRoutes } from './look.js';
import monitorRoutes from '../../monitor/routes.js';
import { toneOf } from '../generated/factory.js';

const ROLES = ['analyst', 'dba'];
async function guard(req) {
  if (req.user.is_admin) return;
  const acc = await accessFor(req.user);
  if (!acc.hex) throw forbidden('Hex is off, or you haven’t been given access to it.');
  if (!ROLES.includes(acc.hex)) throw forbidden('The pages about Hex’s own database are for Hex analysts and DBAs.');
}
async function member(req) {
  if (req.user.is_admin) return;
  if (!(await accessFor(req.user)).hex) throw forbidden('Hex is off, or you haven’t been given access to it.');
}
async function dba(req) {
  if (req.user.is_admin) return;
  if ((await accessFor(req.user)).hex !== 'dba') throw forbidden('Loading a catalog needs the DBA role in Hex.');
}
const LINKY = ['users', 'import_jobs', 'files']; // links almost every table has; hidden on the map unless asked for

/** Last write time from a table's own timestamp column, where it has one. */
async function lastWrite(t) {
  const col = ['updated_at', 'created_at', 'at', 'started', 'uploaded_at', 'added_at', 'applied_at', 'granted_at', 'decided_at'].find((c) => t.columns.some((x) => x.name === c && /timestamp/.test(x.type)));
  if (!col || !t.rows) return null;
  return (await one(`SELECT max("${col}") AS at FROM "${t.name}"`)).at;
}
let lwCache = { at: 0, map: {} };

export async function health() {
  const c = await catalog();
  if (Date.now() - lwCache.at > 300e3) { const map = {}; for (const t of c.tables) map[t.name] = await lastWrite(t); lwCache = { at: Date.now(), map }; }
  const srv = await one(`SELECT version() AS version, pg_database_size(current_database())::bigint AS size, pg_postmaster_start_time() AS started,
    (SELECT count(*)::int FROM pg_stat_activity WHERE datname = current_database()) AS conns, current_setting('max_connections')::int AS max_conns,
    (SELECT round(100.0 * sum(blks_hit) / nullif(sum(blks_hit) + sum(blks_read), 0), 2) FROM pg_stat_database WHERE datname = current_database()) AS cache_hit,
    (SELECT coalesce(max(extract(epoch FROM now() - query_start)), 0)::int FROM pg_stat_activity WHERE datname = current_database() AND state = 'active' AND pid <> pg_backend_pid()) AS longest,
    (SELECT count(*)::int FROM pg_stat_activity WHERE datname = current_database() AND state = 'active' AND now() - query_start > interval '5 seconds' AND pid <> pg_backend_pid()) AS slow`);
  const mig = await one('SELECT id, applied_at FROM schema_migrations ORDER BY applied_at DESC, id DESC LIMIT 1');
  const sizes = await many('SELECT day, size_bytes::bigint AS size, rows::bigint AS rows FROM strata_db_stats ORDER BY day DESC LIMIT 60');
  const base = await many(`SELECT DISTINCT ON (tbl) tbl, day, inserts::bigint AS ins FROM strata_table_stats WHERE day <= current_date - 7 ORDER BY tbl, day DESC`);
  const first = await many(`SELECT DISTINCT ON (tbl) tbl, day, inserts::bigint AS ins FROM strata_table_stats ORDER BY tbl, day`);
  const b = Object.fromEntries(base.map((x) => [x.tbl, x])), f = Object.fromEntries(first.map((x) => [x.tbl, x]));
  const tables = c.tables.map((t) => {
    const ref = b[t.name] || f[t.name];
    const added = ref && t.writes.ins >= Number(ref.ins) ? t.writes.ins - Number(ref.ins) : null;
    const deadPct = t.live + t.dead ? Math.round((100 * t.dead) / (t.live + t.dead)) : 0;
    const status = !t.pk.length ? 'no_key' : t.dead > 1000 && deadPct > 20 ? 'vacuum' : t.rows === 0 ? 'empty' : 'ok';
    return { name: t.name, area: t.area, holds: t.page?.dataset || t.note, rows: t.rows, size: t.size, added, addedSince: ref ? ref.day : null, writes: t.writes.ins + t.writes.upd + t.writes.del,
      lastWrite: lwCache.map[t.name] || null, deadPct, status, link: t.page?.link || null };
  });
  const days = sizes.length > 1 ? (new Date(sizes[0].day) - new Date(sizes[sizes.length - 1].day)) / 864e5 : 0;
  const perWeek = days ? Math.round(((Number(sizes[0].size) - Number(sizes[sizes.length - 1].size)) / days) * 7) : null;
  return {
    at: c.at, server: { version: srv.version.split(' on ')[0], size: Number(srv.size), started: srv.started, conns: srv.conns, maxConns: srv.max_conns, cacheHit: srv.cache_hit === null ? null : Number(srv.cache_hit), longest: srv.longest, slow: srv.slow },
    lastMigration: mig, growth: { perWeek, history: sizes.reverse().map((x) => ({ day: x.day, size: Number(x.size) })) },
    totals: { tables: c.tables.length, rows: c.tables.reduce((n, t) => n + t.rows, 0), links: c.links.length, writes: tables.reduce((n, t) => n + t.writes, 0) },
    areas: c.areas, tables,
  };
}

/** Checks on the data itself, each with the rows behind it. */
export async function checks() {
  const c = await catalog();
  const out = [];
  const add = (id, title, area, severity, items, fix) => out.push({ id, title, area, severity, count: items.length, items: items.slice(0, 25), fix });
  add('no-key', 'Tables without a primary key', 'Database', 'medium', c.tables.filter((t) => !t.pk.length).map((t) => ({ label: t.name, detail: `${t.rows} rows`, link: '/hex/dbSchema?t=' + t.name })),
    'Every table should have a primary key so rows can be told apart, edited and replicated.');
  const dupes = [];
  for (const ds of allDatasets().filter((d) => d.editable)) {
    const k = ds.editable.columns[0];
    for (const r of await many(`SELECT ${k} AS v, count(*)::int AS n FROM ${ds.editable.table} WHERE ${k} <> '' GROUP BY ${k} HAVING count(*) > 1 LIMIT 5`))
      dupes.push({ label: `${r.v}`, detail: `${r.n} rows in ${moduleById(ds.area).name} › ${ds.name}`, link: Object.entries(moduleById(ds.area).pages).find(([, p]) => p.dataset === ds.id)?.[0] ? `/${ds.area}/${Object.entries(moduleById(ds.area).pages).find(([, p]) => p.dataset === ds.id)[0]}` : '' });
  }
  add('dupes', 'Record IDs used more than once', 'Records', 'high', dupes, 'Each record’s ID (its first column) should be unique. Merge or renumber the duplicates.');
  const offFlow = [];
  for (const w of await many('SELECT dataset, states FROM workflows WHERE enabled')) {
    const ds = datasetById(w.dataset); if (!ds?.editable?.status) continue;
    const names = w.states.map((s) => s.name);
    for (const r of await many(`SELECT id, ${ds.editable.columns[0]} AS label, ${ds.editable.status} AS st FROM ${ds.editable.table} WHERE NOT (${ds.editable.status} = ANY($1)) LIMIT 25`, [names]))
      offFlow.push({ label: r.label, detail: `“${r.st || 'blank'}” isn’t a status in the ${ds.name} workflow`, link: `/${ds.area}/${Object.entries(moduleById(ds.area).pages).find(([, p]) => p.dataset === ds.id)?.[0]}/${r.id}` });
  }
  add('workflow', 'Records in a status their workflow doesn’t have', 'Workflows', 'medium', offFlow, 'These were set before the workflow existed, or the status was renamed. Move each to a real status, or add the status to the workflow.');
  add('imports', 'Imports that failed or had warnings, last 30 days', 'Imports', 'medium',
    (await many(`SELECT j.id, j.file_name, j.status, j.created_at, u.name AS who FROM import_jobs j LEFT JOIN users u ON u.id = j.created_by WHERE j.status IN ('failed', 'imported_with_warnings') AND j.created_at > now() - interval '30 days' ORDER BY j.created_at DESC`).catch(() => []))
      .map((j) => ({ label: j.file_name, detail: `${j.status === 'failed' ? 'Failed' : 'Imported with warnings'} · ${j.who || ''}`, link: '/admin/impHistory' })),
    'Open each import to see the rows that were skipped or flagged, fix the file and import again.');
  add('outbox', 'Emails not sent', 'Email', 'low',
    (await many(`SELECT id, to_email, subject, status, error, created_at FROM outbox WHERE status <> 'sent' ORDER BY created_at DESC LIMIT 100`).catch(() => []))
      .map((m) => ({ label: m.subject, detail: `${m.to_email} · ${m.status === 'logged' ? 'kept, no SMTP set up' : m.status}${m.error ? ' · ' + m.error : ''}`, link: '' })),
    'Without SMTP settings, emails are kept here instead of sent. Add the SMTP settings, or pass the links on by hand.');
  add('automations', 'Automation runs that failed, last 7 days', 'Automations', 'high',
    (await many(`SELECT r.message, r.at, a.name FROM automation_runs r JOIN automations a ON a.id = r.automation_id WHERE NOT r.ok AND r.at > now() - interval '7 days' ORDER BY r.at DESC`)).map((r) => ({ label: r.name, detail: r.message, link: '/admin/auto' })),
    'Open the automation’s runs to see what failed; usually a person or field it points at no longer exists.');
  add('jobs', 'Background jobs whose last run failed', 'Jobs', 'high',
    (await many('SELECT name, result FROM jobs WHERE ok = false')).map((j) => ({ label: j.name, detail: j.result, link: '/hex/dbJobs' })), 'See Jobs and change log for the error.');
  add('invites', 'Invitations not accepted after 14 days', 'People', 'low',
    (await many(`SELECT name, email, created_at FROM users WHERE status = 'invited' AND created_at < now() - interval '14 days' ORDER BY created_at`)).map((u) => ({ label: u.name, detail: u.email, link: '/admin/users' })),
    'Resend the invitation from Admin › Users, or remove the account.');
  add('vacuum', 'Tables with many dead rows', 'Database', 'low',
    c.tables.filter((t) => t.dead > 1000 && t.dead / Math.max(1, t.live + t.dead) > 0.2).map((t) => ({ label: t.name, detail: `${t.dead.toLocaleString('en-US')} dead rows`, link: '/hex/dbHealth' })),
    'PostgreSQL normally cleans these up by itself (autovacuum). If they stay high, ask whoever runs the database host to run VACUUM.');
  return out;
}

export async function jobsAndChanges(kind) {
  const jobs = await many('SELECT * FROM jobs ORDER BY name');
  const runs = await many(`SELECT * FROM (SELECT r.*, row_number() OVER (PARTITION BY job ORDER BY started DESC) AS n FROM job_runs r) x WHERE n <= 10 ORDER BY started DESC`);
  const mig = (await many('SELECT id, applied_at FROM schema_migrations ORDER BY applied_at DESC, id DESC LIMIT 200')).map((m) => ({ at: m.applied_at, who: 'Hex', kind: 'structure', what: ((w) => `Database change: ${w.charAt(0).toUpperCase()}${w.slice(1)}`)(m.id.split('/')[1].replace(/\.sql$/, '').replace(/^\d+_/, '').replace(/_/g, ' ')), record: m.id, detail: 'Applied when Hex started' }));
  const act = (await many(`SELECT a.at, coalesce(u.name, 'Hex') AS who, a.app, a.action, a.record FROM activity a LEFT JOIN users u ON u.id = a.user_id
    WHERE a.app IN ('Workflows', 'Automations', 'Scorecards') OR a.action ILIKE ANY (ARRAY['%module%', '%access%', 'Imported%', 'Undid an import%', 'Set a baseline%', 'Created an admin%'])
    ORDER BY a.at DESC LIMIT 300`)).map((a) => ({ at: a.at, who: a.who, kind: ['Workflows', 'Automations', 'Scorecards'].includes(a.app) ? 'rules' : /access|module/i.test(a.action) ? 'access' : 'data', what: a.action, record: a.record, detail: a.app }));
  const log = [...mig, ...act].filter((x) => !kind || kind === 'all' || x.kind === kind).sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, 200);
  return { jobs: jobs.map((j) => ({ ...j, runs: Number(j.runs), failures: Number(j.failures), next: j.last_start ? new Date(new Date(j.last_start).getTime() + j.every_sec * 1000) : null, recent: runs.filter((r) => r.job === j.name) })), log };
}

/**
 * Each workspace's alert level for the top tabs: { level: bad | warn | ok | none, count, text }.
 * Monitoring: critical incidents and unreachable databases are bad, warnings warn.
 * Estate and Governance: records whose status needs action are bad, needs a look warn.
 * Hex database: failing data checks by severity (analysts and DBAs). Admin: failed jobs and automations, stale invitations (admins).
 */
let appdbCache = { at: 0, v: null };
export async function workspaceAlerts(user, role) {
  const say = (bad, warn, badText, warnText, okText, none = false) => ({
    level: none ? 'none' : bad ? 'bad' : warn ? 'warn' : 'ok', count: bad || warn || 0,
    text: [bad ? badText(bad) : '', warn ? warnText(warn) : ''].filter(Boolean).join(' · ') || okText });
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const out = {};

  const mon = await one(`SELECT (SELECT count(*)::int FROM mon_targets) AS targets,
      (SELECT count(*)::int FROM mon_targets WHERE enabled AND state = 'down') AS down,
      (SELECT count(*)::int FROM mon_incidents WHERE status <> 'resolved' AND severity = 'critical') AS crit,
      (SELECT count(*)::int FROM mon_incidents WHERE status <> 'resolved' AND severity = 'warning') AS warn`);
  out.monitoring = say(mon.crit, mon.warn, (n) => plural(n, 'critical alert', 'critical alerts') + (mon.down ? `, ${mon.down} down` : ''), (n) => plural(n, 'warning', 'warnings'),
    `All ${plural(mon.targets, 'database', 'databases')} within their rules`, !mon.targets);
  if (!mon.targets) out.monitoring.text = 'Nothing monitored yet';

  const tally = async (tables) => {
    let bad = 0, warn = 0;
    for (const t of tables) for (const r of await many(`SELECT status FROM ${t}`).catch(() => [])) { const x = toneOf(r.status); if (x === 'bad') bad++; else if (x === 'warn') warn++; }
    return [bad, warn];
  };
  const [eb, ew] = await tally(['str_dbestate', 'str_dbpipes', 'str_dbbackups']);
  // a monitored database that is down counts against the estate too
  out.estate = say(eb, ew, (n) => `${n} need action`, (n) => `${n} need a look`, 'Nothing needs attention');
  let [gb, gw] = await tally(['str_dbquality', 'str_dbaccess']);
  // security signals nobody has reviewed yet count too
  const sec = await one("SELECT count(*) FILTER (WHERE severity = 'critical')::int AS crit, count(*) FILTER (WHERE severity = 'warning')::int AS warn FROM mon_security WHERE reviewed_at IS NULL AND at > now() - interval '30 days'").catch(() => ({ crit: 0, warn: 0 }));
  gb += sec.crit; gw += sec.warn;
  out.governance = say(gb, gw, (n) => `${n} failing or flagged`, (n) => `${n} to review`, 'All rules passing');

  if (role === 'analyst' || role === 'dba') {
    if (Date.now() - appdbCache.at > 60e3) {
      const c = await checks().catch(() => []);
      appdbCache = { at: Date.now(), v: [c.filter((x) => x.severity === 'high' && x.count).reduce((n, x) => n + x.count, 0), c.filter((x) => x.severity === 'medium' && x.count).reduce((n, x) => n + x.count, 0)] };
    }
    const [hb, hw] = appdbCache.v;
    out.appdb = say(hb, hw, (n) => plural(n, 'serious problem', 'serious problems'), (n) => plural(n, 'thing to check', 'things to check'), 'Healthy');
  }
  if (role === 'dba') {
    const s = await one(`SELECT (SELECT count(*)::int FROM mon_fixes WHERE status = 'requested') AS fixes,
        (SELECT count(*)::int FROM mon_agents WHERE enabled AND last_seen < now() - interval '10 minutes') AS agents`).catch(() => ({ fixes: 0, agents: 0 }));
    out.admin = say(0, s.fixes + s.agents, () => '', () => [s.fixes && plural(s.fixes, 'fix to approve', 'fixes to approve'), s.agents && plural(s.agents, 'agent not reporting', 'agents not reporting')].filter(Boolean).join(' · '), 'All in order');
  }
  if (user.is_admin) {
    const a = await one(`SELECT (SELECT count(*)::int FROM jobs WHERE ok = false) AS jobs,
        (SELECT count(*)::int FROM automation_runs WHERE NOT ok AND at > now() - interval '7 days') AS autos,
        (SELECT count(*)::int FROM users WHERE status = 'invited' AND created_at < now() - interval '14 days') AS invites`);
    const prev = out.admin || { count: 0, level: 'ok', text: '' };
    out.admin = say(a.jobs + a.autos, a.invites + (prev.level === 'warn' ? prev.count : 0), (n) => plural(n, 'failed job or automation', 'failed jobs or automations'), (n) => plural(n, 'stale invitation', 'stale invitations'), 'All in order');
  }
  return out;
}

async function routes(app) {
  app.get('/api/hex/alerts', { preHandler: member }, async (req) => workspaceAlerts(req.user, req.user.is_admin ? 'dba' : (await accessFor(req.user)).hex));
  const pre = { preHandler: guard };
  // any Hex role can see the estate and the catalogs of other databases; Hex’s own live database needs analyst or DBA
  app.get('/api/strata/estate', { preHandler: member }, async () => estate());
  app.get('/api/strata/catalog-queries', { preHandler: member }, async () => CATALOG_QUERIES);
  app.get('/api/strata/map', { preHandler: member }, async (req) => {
    const db = String(req.query?.db || '').trim();
    if (!db || isAxis(db)) { await guard(req); const c = await catalog(); return { ...c, source: 'live', db: db || null, hiddenTargets: LINKY }; }
    const row = await oneRow('SELECT id, database, platform, where_, status FROM str_dbestate WHERE database = $1', [db]);
    if (!row) throw notFound('There’s no database by that name in Hex › Databases.');
    const c = await catalogFor(db);
    return { ...(c || { at: null, source: null, areas: [], tables: [], links: [] }), db, estate: { id: row.id, platform: row.platform, where: row.where_, status: row.status }, hiddenTargets: [] };
  });
  app.post('/api/strata/estate/catalog', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ database: z.string().min(1).max(200), text: z.string().max(4_500_000) }), req.body);
    if (isAxis(b.database)) throw forbidden('Hex’s own database is read live; there’s nothing to load.');
    if (!(await oneRow('SELECT 1 FROM str_dbestate WHERE database = $1', [b.database]))) throw notFound('Add the database under Hex › Databases first.');
    const r = await loadCatalog(b.database, b.text, req.user.id);
    await logActivity(req, 'Hex', `Loaded the table catalog for ${b.database}`, b.database, r);
    return r;
  });
  app.delete('/api/strata/estate/catalog', { preHandler: dba }, async (req) => {
    const name = String(req.query?.db || '');
    await oneRow('DELETE FROM strata_catalogs WHERE database = $1 RETURNING 1', [name]);
    await logActivity(req, 'Hex', `Removed the loaded table catalog for ${name}`, name);
    return { ok: true };
  });
  app.get('/api/strata/health', pre, async () => health());
  app.get('/api/strata/checks', pre, async () => checks());
  app.get('/api/strata/jobs', pre, async (req) => jobsAndChanges(parse(z.object({ kind: z.enum(['all', 'structure', 'rules', 'access', 'data']).default('all') }), req.query).kind));
  app.get('/api/strata/tables/:name/sample', pre, async (req) => {
    const c = await catalog(), t = c.tables.find((x) => x.name === req.params.name);
    if (!t) throw notFound();
    // a peek at the first rows, with secrets and personal data columns masked
    const hide = /password|secret|token|hash|ciphertext|data$|code_verifier|nonce|body$/i;
    const cols = t.columns.map((x) => x.name);
    const rows = await many(`SELECT ${cols.map((x) => `"${x}"`).join(', ')} FROM "${t.name}" LIMIT 20`);
    return { columns: cols, masked: cols.filter((x) => hide.test(x)), rows: rows.map((r) => Object.fromEntries(cols.map((x) => [x, hide.test(x) ? (r[x] === null ? null : '•••') : r[x] instanceof Buffer ? `(${r[x].length} bytes)` : r[x]]))) };
  });
}

/** Add the database pages to the Hex module. */
export function extendStrata(m) {
  if (!m) return;
  m.pages = { ...m.pages,
    [m.landing]: { ...m.pages[m.landing], component: 'StrataBedrock' },
    // the estate's databases as a table, cards or a size map (the dataset stays, so each row still opens its record)
    ...(m.pages.dbEstate ? { dbEstate: { ...m.pages.dbEstate, component: 'StrataDatabases' } } : {}),
    // governance pages open on a visual (scorecard, exposure board, timeline), with the table a click away
    ...Object.fromEntries([['dbQuality', 'StrataQuality'], ['dbAccess', 'StrataAccess'], ['dbAudit', 'StrataActivity']].filter(([id]) => m.pages[id]).map(([id, c]) => [id, { ...m.pages[id], component: c }])),
    dbHealth: { title: ['How the database', 'is doing'], sub: 'Hex’s own database right now: size, connections, every table with its rows, growth and last write.', component: 'StrataHealth' },
    dbSchema: { title: ['How the tables', 'fit together'], sub: 'Every table in a database, grouped by the area or schema that owns it, with its keys and the tables it links to. Drag to move around; select a table for its columns and links.', component: 'StrataMap' },
    dbChecks: { title: ['Data', 'checks'], sub: 'Problems in the data itself: duplicate IDs, records outside their workflow, failed imports, unsent email and failed jobs.', component: 'StrataChecks' },
    dbJobs: { title: ['Jobs and', 'change log'], sub: 'Every job Hex runs in the background, and every change to the database’s structure, rules and access.', component: 'StrataJobs' },
  };
  // monitoring: live status of every monitored database, its numbers and details, incidents and alert rules
  Object.assign(m.pages, {
    monitor: { title: ['Live', 'monitoring'], sub: 'Every database Hex watches, checked on its own interval: up or down, how busy, how fast, and anything that’s crossed an alert rule.', component: 'MonitorHome' },
    monDb: { title: ['Inteli-Board', ''], sub: '', component: 'MonitorDatabase' },
    problems: { title: ['Problems and', 'their causes'], sub: 'Incidents on one database that open close together are one problem. Hex names the likely root cause: the incident nothing else in the problem can explain.', component: 'MonitorProblems' },
    topology: { title: ['Live', 'topology'], sub: 'The applications connected to each monitored database, the databases themselves coloured by live health, their replicas and the pipelines between them. Select anything to see what it’s connected to.', component: 'MonitorTopology' },
    incidents: { title: ['Incidents', 'and alerts'], sub: 'Each time a database crosses an alert rule for long enough, an incident opens. It closes by itself when things are back to normal, or a DBA resolves it.', component: 'MonitorIncidents' },
    alertRules: { title: ['Alert', 'rules'], sub: 'What counts as a problem: a metric, a threshold and how long it has to last. Rules apply to every monitored database unless they name one.', component: 'MonitorRules' },
    dashboards: { title: ['Your', 'dashboards'], sub: 'Build boards from tiles: charts, numbers, the fleet, alerts and problems. Keep them to yourself or share them; open any in wall mode for a big screen.', component: 'MonitorDashboards' },
    tuning: { title: ['Find and', 'fix faster'], sub: 'For one database: indexes to add or drop, tables that need vacuum, queries whose plans changed, deadlocks, and what each query waits on.', component: 'MonitorTuning' },
    fixes: { title: ['Fixes with', 'approval'], sub: 'Changes asked for from incidents, runbooks and the tuning pages. A DBA other than the person who asked approves each one; then Hex or the database’s agent runs it.', component: 'MonitorFixes' },
    drift: { title: ['Config', 'drift'], sub: 'Each database’s settings side by side. A setting that differs from most databases of the same engine and role (PostgreSQL primaries, MySQL replicas…) is marked.', component: 'MonitorDrift' },
    security: { title: ['Security', 'signals'], sub: 'New superusers, privilege changes, bursts of failed sign-ins and first connections from new addresses, with each database’s security checks.', component: 'MonitorSecurity' },
    runbooks: { title: ['Runbooks', ''], sub: 'The steps for each kind of alert. They appear on matching incidents, where people tick them off; a step can offer a fix.', component: 'MonitorRunbooks' },
    routing: { title: ['Alert', 'routing'], sub: 'Who hears about which databases. Each database can have an owner group; routes send alerts to owners, to a group, or to the DBAs. Each person can still mute databases for themselves.', component: 'MonitorRouting' },
    chatApps: { title: ['Dex in Teams', 'and Slack'], sub: 'Let people ask Dex from Microsoft Teams and Slack. Set up once here; each person links their own chat account under Configure.', component: 'MonitorChatApps' },
    myAlerts: { title: ['Your alerts', 'and digest'], sub: 'Which alerts reach you, which databases you’ve muted, and Dex’s morning digest.', component: 'ConfigAlerts' },
    digest: { title: ['Your daily', 'digests'], sub: 'Dex’s summary of the last day: what changed, what’s open, what’s unusual and what to watch.', component: 'ConfigDigest' },
    dexChat: { title: ['Dex in Teams', 'and Slack'], sub: 'Link your Teams or Slack account to ask Dex from there. Dex answers as you, from what your Hex role lets you see.', component: 'ConfigDexChat' },
    monAgents: { title: ['Hex', 'agents'], sub: 'Small programs inside networks Hex can’t reach. Each checks the databases there with logins kept on its own machine, measures its server and reads the database logs. Here’s what each one does and how it’s doing.', component: 'MonitorAgents' },
    channels: { title: ['Notification', 'channels'], sub: 'Where alerts go besides the bell: Microsoft Teams, Slack, PagerDuty and webhooks for everyone, and email, text messages and phone calls that each person chooses for themselves.', component: 'MonitorChannels' },
    weekly: { title: ['Weekly', 'report'], sub: 'Monday to Sunday at a glance: incidents and how fast they were handled, downtime, SLOs, problems and their causes, maintenance done and coming, releases, storage and security, against the week before.', component: 'MonitorWeekly' },
    slo: { title: ['Service level', 'objectives'], sub: 'For each database: is it up, and does it answer fast enough, against its tier’s targets over a rolling window. The error budget is how much it may still fall short before it misses; burn-rate alerts warn when it’s going too fast.', component: 'MonitorSlo' },
    maint: { title: ['Planned', 'maintenance'], sub: 'Work planned on the databases, as cards and on a calendar, with change freezes from regional holidays and the business calendar. A DBA schedules each window and another approves it; each window decides which alerts still go out while it runs.', component: 'MonitorMaintenance' },
    search: { title: ['Search', 'and logs'], sub: 'One box for logs, events, incidents, queries, security signals, structure changes and job runs. Save a search to chart it or alert on it; see error messages never seen before and who is busiest.', component: 'MonitorSearch' },
    statusPage: { title: ['Status', 'pages'], sub: 'How each business service is doing, for people outside the DBA team: written updates, 90 days of uptime and planned work. Never database names or incident detail.', component: 'MonitorStatus' },
    services: { title: ['Services and', 'availability'], sub: 'The databases behind each service people use. Uptime month by month, with planned maintenance left out, ready to share.', component: 'MonitorServices' },
    jobs: { title: ['Scheduled', 'jobs'], sub: 'SQL Agent, pg_cron and Oracle Scheduler jobs, and ETL tools that report their runs: what failed, what is running long, and how each usually goes.', component: 'MonitorJobs' },
    versions: { title: ['Versions and', 'support'], sub: 'Each database’s version and patch level against the vendor’s support dates, and builds behind the newest of the same version in your estate.', component: 'MonitorVersions' },
    synthetics: { title: ['Synthetic', 'checks'], sub: 'A known read-only query on a schedule, from Hex and from agents in other sites. When it fails from one site and not another, the problem is the route, not the database.', component: 'MonitorSynthetics' },
    dependencies: { title: ['Dependencies', ''], sub: 'What each database depends on. When one of those is down, alerts that follow from it are held back and sent only if they outlast it.', component: 'MonitorDependencies' },
    discovery: { title: ['Auto-discovery', ''] , sub: 'Find database servers: scan address ranges from Hex or from an agent inside the network, and read cloud subscriptions. Add what you find with one click.', component: 'MonitorDiscovery' },
    schema: { title: ['Schema', 'history'], sub: 'What changed in each database’s structure, and when: tables, columns and indexes, checked hourly with the monitoring login.', component: 'MonitorSchema' },
    compliance: { title: ['Compliance', 'reports'], sub: 'For SOX and PCI audits: who has privileged access, who was given it, who reviewed it, and which changes were approved by someone other than the person who asked.', component: 'MonitorCompliance' },
    costs: { title: ['Cloud', 'cost'], sub: 'What each database costs a month beside how much it’s used, with hints where it could be smaller (or needs to be bigger).', component: 'MonitorCosts' },
    spaces: { title: ['Team', 'spaces'], sub: 'Each team’s own databases, rules and dashboards. Anyone can switch to a team’s space; an admin can restrict a team to only its own.', component: 'MonitorSpaces' },
    freshness: { title: ['Data', 'freshness'], sub: 'Is the data there when it should be? A freshness check says when data is due (prior-day statements by 6:00 AM, say); a volume check notices when far fewer rows arrive than the same weekday and hour usually has.', component: 'MonitorFreshness' },
    oncall: { title: ['On', 'call'], sub: 'Who is on call now and next, the rotation for the next four weeks, and how an alert nobody acknowledges moves up: from whoever is on call to the next person, then a lead or a team.', component: 'MonitorOnCall' },
    expiries: { title: ['Expiry', 'dates'], sub: 'Certificates, keys and passwords that stop things working when they lapse. Hex reads TLS and database certificates and login passwords from each database; add SFTP and PGP keys, API secrets and licences by hand. Warnings go out 30, 14, 7 and 1 days before.', component: 'MonitorExpiries' },
    keyring: { title: ['The', 'Keyring'], sub: 'The SSH, PGP and certificate keys and API secrets your pipelines depend on: what each protects, where its private half is kept, when it expires or is due for rotation, and whether the SFTP servers still show the key on record. Only public keys and fingerprints are kept here, never private keys.', component: 'MonitorKeyring' },
    hexHealth: { title: ['Hex', 'health'], sub: 'Is Hex itself working? Its scheduler, checks done and overdue, background jobs, alert deliveries and its heartbeat to an outside service, so someone hears if Hex stops.', component: 'MonitorHexHealth' },
    monTargets: { title: ['Monitored', 'databases'], sub: 'The databases Hex connects to, how, and how often. Use a read-only monitoring login; the password is encrypted and never shown again.', component: 'MonitorTargets' },
  });
  const nav = m.nav.map(([g, items]) => [g, items.filter(([id]) => id !== 'dbSchema')]).filter(([, items]) => items.length);
  nav.splice(1, 0, ['THIS APP’S DATABASE', [['dbHealth', 'Database health'], ['dbSchema', 'Table map'], ['dbChecks', 'Data checks'], ['dbJobs', 'Jobs and change log']]]);
  nav.splice(1, 0, ['MONITORING', [['monitor', 'Live monitoring'], ['search', 'Search and logs'], ['dashboards', 'Dashboards'], ['problems', 'Problems'], ['incidents', 'Incidents'], ['oncall', 'On call'], ['slo', 'SLOs'], ['weekly', 'Weekly report'], ['statusPage', 'Status pages'], ['topology', 'Topology'], ['tuning', 'Tuning'], ['fixes', 'Fixes']]]);
  const est = nav.find(([g]) => g === 'ESTATE');
  if (est) est[1].push(['maint', 'Maintenance'], ['services', 'Services and availability'], ['jobs', 'Scheduled jobs'], ['synthetics', 'Synthetic checks'], ['freshness', 'Data freshness'], ['expiries', 'Expiry dates'], ['keyring', 'Keyring'], ['versions', 'Versions and support'], ['dependencies', 'Dependencies']);
  const gov = nav.find(([g]) => g === 'GOVERNANCE');
  if (gov) gov[1].push(['drift', 'Config drift'], ['security', 'Security signals'], ['schema', 'Schema history'], ['compliance', 'Compliance reports'], ['costs', 'Cloud cost']);
  // the Admin tab (admins and DBAs) and the Configure tab (everyone's own settings)
  nav.push(['MONITORING SETUP', [['alertRules', 'Alert rules'], ['monTargets', 'Monitored databases'], ['hexHealth', 'Hex health'], ['monAgents', 'Hex agents'], ['discovery', 'Auto-discovery'], ['spaces', 'Team spaces'], ['runbooks', 'Runbooks'], ['routing', 'Alert routing'], ['channels', 'Notification channels'], ['chatApps', 'Dex in Teams and Slack']]]);
  nav.push(['CONFIGURE', [['prefs', 'Preferences'], ['notifications', 'Notifications'], ['myAlerts', 'Alerts and digest'], ['digest', 'Daily digests'], ['dexChat', 'Dex in Teams and Slack']]]);
  m.nav = nav;
  m.pages.notifications = { title: ['Your', 'notifications'], sub: 'Alerts and updates from Hex.', component: 'Notifications' };
  m.pages.prefs = { title: ['Your', 'preferences'], sub: 'Light or dark, colours and layout, just for you.', component: 'Preferences' };
  // on its own, Hex is the main area rather than an add-on module
  Object.assign(m, { kind: 'area', order: 1, name: 'Hex' });
  const prev = m.routes;
  m.routes = async (app) => { if (prev) await prev(app); await routes(app); await lookRoutes(app); await monitorRoutes(app); await (await import('../../dex/routes.js')).default(app); };
  return m;
}
export { MODULES };
