// Database load, learned baselines, problems with root cause, query intelligence and topology, against a real PostgreSQL.
process.env.HEX_ASH_SAMPLES = '3';
process.env.HEX_ASH_SPACING_MS = '30';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { setup, signIn } from './helpers.js';

let app, alex, morgan, priya, diego, db, url, tid, t;
const target = () => ({ name: 'Test PostgreSQL', engine: 'postgres', host: url.hostname || 'localhost', port: Number(url.port || 5432), dbname: url.pathname.slice(1),
  username: 'hex_monitor', password: 'Monitor-pass-2026', ssl: 'prefer', interval: 60 });
const poll = () => morgan.call('POST', `/api/monitor/targets/${tid}/poll`);

before(async () => {
  ({ app } = await setup());
  db = await import('../src/db.js');
  url = new URL(process.env.DATABASE_URL);
  await db.q("DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hex_monitor') THEN EXECUTE 'DROP OWNED BY hex_monitor'; DROP ROLE hex_monitor; END IF; END $$");
  await db.q("CREATE ROLE hex_monitor WITH LOGIN PASSWORD 'Monitor-pass-2026'");
  await db.q('GRANT pg_monitor TO hex_monitor');
  await db.q('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
  alex = await signIn(app, 'alex.jackson@strata.example');
  morgan = await signIn(app, 'morgan.lee@strata.example');
  priya = await signIn(app, 'priya.raman@strata.example');
  diego = await signIn(app, 'diego.alvarez@strata.example');
  await db.q('UPDATE mon_rules SET enabled = false'); // only the rules each test adds
  tid = (await morgan.call('POST', '/api/monitor/targets', target())).json.id;
  t = await db.one('SELECT * FROM mon_targets WHERE id = $1', [tid]);
});
after(async () => { await app.close(); await db.pool.end(); });

/** Hold a lock and queue a few sessions behind it; returns a release function. */
async function blockSome(n = 3) {
  const holder = new pg.Client({ connectionString: process.env.DATABASE_URL, application_name: 'nightly-batch' });
  await holder.connect();
  await holder.query('CREATE TABLE IF NOT EXISTS ins_lock (id int)');
  await holder.query('BEGIN'); await holder.query('LOCK TABLE ins_lock IN ACCESS EXCLUSIVE MODE');
  const waiters = [];
  for (let i = 0; i < n; i++) {
    const w = new pg.Client({ connectionString: process.env.DATABASE_URL, application_name: 'orders-api' });
    await w.connect(); waiters.push(w); w.query('SELECT count(*) FROM ins_lock').catch(() => {});
  }
  await new Promise((r) => setTimeout(r, 300));
  return async () => { await holder.query('ROLLBACK'); await holder.end(); await new Promise((r) => setTimeout(r, 100)); for (const w of waiters) await w.end().catch(() => {}); };
}

test('database load: sessions sampled by what they wait on, and the busiest work in any window', async () => {
  await poll();
  const release = await blockSome(3);
  try {
  const r = (await poll()).json;
  assert.equal(r.ok, true, r.error);
  const a = await db.one('SELECT * FROM mon_ash WHERE target_id = $1 ORDER BY at DESC LIMIT 1', [tid]);
  assert.equal(a.samples, 3);
  assert.ok(a.waits.Lock >= 3, `three sessions waiting on a lock: ${JSON.stringify(a.waits)}`);
  assert.ok(a.load >= 3);
  const L = (await diego.call('GET', `/api/monitor/targets/${tid}/load?range=1h`)).json;
  assert.deepEqual(L.waits, ['CPU', 'IO', 'Lock', 'LWLock', 'IPC', 'Client', 'Other']);
  assert.ok(L.points.some((p) => p.Lock > 0), 'shows on the chart (averaged per minute)');
  assert.equal((await diego.call('GET', `/api/monitor/targets/${tid}/load/top?from=${new Date(Date.now() - 60e3).toISOString()}&to=${new Date().toISOString()}`)).status, 403, 'query text is for analysts');
  const top = (await priya.call('GET', `/api/monitor/targets/${tid}/load/top?from=${new Date(Date.now() - 60e3).toISOString()}&to=${new Date().toISOString()}`)).json;
  const it = top.items.find((x) => x.wait === 'Lock');
  assert.ok(it && /ins_lock/.test(it.query) && it.app === 'orders-api', JSON.stringify(top.items));
  assert.ok((await db.one("SELECT value FROM mon_points WHERE target_id = $1 AND metric = 'db_load' ORDER BY at DESC LIMIT 1", [tid])).value >= 3);
  } finally { await release(); }
});

test('response time leaves out the pauses between load samples', async () => {
  process.env.HEX_ASH_SPACING_MS = '500';
  try { await poll(); } finally { process.env.HEX_ASH_SPACING_MS = '30'; }
  const r = await db.one("SELECT value FROM mon_points WHERE target_id = $1 AND metric = 'response_ms' ORDER BY at DESC LIMIT 1", [tid]);
  assert.ok(r.value < 900, `two 500 ms pauses aren’t counted as slowness: ${r.value} ms`);
});

test('problems: related incidents grouped, the lock holder named as the likely root cause, and closed together', async () => {
  const rules = [];
  for (const [name, metric] of [['Busy', 'db_load'], ['Long query', 'longest_query_sec'], ['Blocked', 'blocked_sessions']])
    rules.push((await morgan.call('POST', '/api/monitor/rules', { name, metric, op: '>', threshold: 0, forSec: 0, severity: metric === 'blocked_sessions' ? 'critical' : 'warning', targetId: tid })).json.id);
  const release = await blockSome(2);
  let released = false;
  try {
  await poll();
  const list = (await diego.call('GET', '/api/monitor/problems')).json;
  assert.equal(list.counts.open, 1, JSON.stringify(list));
  const p = list.items[0];
  assert.equal(p.severity, 'critical');
  assert.match(p.title, /^Blocked on Test PostgreSQL \(\+2 related\)$/);
  assert.match(p.cause, /Session \d+ \(postgres · nightly-batch\) is idle in a transaction and holding locks that block 2 sessions/);
  const d = (await diego.call('GET', `/api/monitor/problems/${p.id}`)).json;
  assert.equal(d.incidents.length, 3);
  const root = d.incidents.find((i) => i.id === d.rootId);
  assert.equal(root.metric, 'blocked_sessions');
  assert.ok(d.edges.some(([a, b]) => a === root.id && d.incidents.find((i) => i.id === b).metric === 'db_load'), 'blocked → load');
  assert.ok(root.evidence.query && /LOCK TABLE/i.test(root.evidence.query));
  assert.ok(d.series.blocked_sessions.length >= 1 && d.load.length >= 1);
  const inc = (await diego.call('GET', `/api/monitor/incidents/${root.id}`)).json.incident;
  assert.equal(inc.problemId, p.id);
  await release(); released = true;
  await poll();
  const after = (await diego.call('GET', `/api/monitor/problems/${p.id}`)).json.problem;
  assert.equal(after.status, 'resolved', 'closes when every incident has cleared');
  } finally { if (!released) await release(); for (const r of rules) await morgan.call('DELETE', `/api/monitor/rules/${r}`); }
});

test('learned baselines: normal per hour of the week, bands on charts, and anomaly rules', async () => {
  // steady connections in this hour of the week, for the last three weeks: about 5 (inside the hour, whatever minute the test runs)
  await db.q(`INSERT INTO mon_points (target_id, metric, at, value)
    SELECT $1, 'connections', date_trunc('hour', now() - make_interval(days => d * 7)) + make_interval(mins => m), 5 + (m % 3) - 1 FROM generate_series(1, 3) d, generate_series(0, 20) m ON CONFLICT DO NOTHING`, [tid]);
  const { learnBaselines, baselinesOf, normalAt } = await import('../src/monitor/insights.js');
  assert.ok(await learnBaselines(tid) > 0);
  const n = normalAt(await baselinesOf(tid), 'connections', new Date(), 3);
  assert.ok(n && n.hourly && n.mean > 4 && n.mean < 6, JSON.stringify(n));
  const s = (await diego.call('GET', `/api/monitor/targets/${tid}/series?metrics=connections&range=1h`)).json;
  assert.ok(s.bands.connections?.length > 0, 'the normal band comes with the chart');
  assert.equal((await priya.call('POST', '/api/monitor/rules', { name: 'x', metric: 'connections', op: '>', threshold: 0, kind: 'baseline' })).status, 403);
  const rule = (await morgan.call('POST', '/api/monitor/rules', { name: 'Unusual connections', metric: 'connections', op: '>', threshold: 0, forSec: 0, severity: 'warning', kind: 'baseline', sensitivity: 3, targetId: tid })).json;
  assert.equal(rule.kind, 'baseline');
  const { evaluate } = await import('../src/monitor/index.js');
  await evaluate(t, { connections: 40 }, new Date());
  const inc = await db.one('SELECT * FROM mon_incidents WHERE rule_id = $1', [rule.id]);
  assert.equal(inc.kind, 'baseline'); assert.ok(inc.normal.hi < 40 && inc.normal.lo >= 0);
  const shown = (await diego.call('GET', `/api/monitor/incidents/${inc.id}`)).json;
  assert.match(shown.events[0].text, /normal at this time is/);
  assert.match(shown.incident.rule.text, /above normal/);
  await evaluate(t, { connections: 5 }, new Date());
  assert.equal((await db.one('SELECT status FROM mon_incidents WHERE id = $1', [inc.id])).status, 'resolved', 'back inside the band');
  await morgan.call('DELETE', `/api/monitor/rules/${rule.id}`);
});

test('query intelligence: history per query, slow-downs flagged, and plans', async () => {
  await db.q('SELECT count(*) FROM pg_class'); await poll(); await db.q('SELECT count(*) FROM pg_class'); await poll();
  assert.ok((await db.one('SELECT count(*)::int AS n FROM mon_queries WHERE target_id = $1', [tid])).n > 0, 'texts kept');
  assert.ok((await db.one('SELECT count(*)::int AS n FROM mon_query_stats WHERE target_id = $1', [tid])).n > 0, 'costs kept');
  // a query that was 1 ms a call last week and 12 ms today
  await db.q("INSERT INTO mon_queries (target_id, queryid, query) VALUES ($1, 'q-slow', 'SELECT count(*) FROM pg_class WHERE relname = $1')", [tid]);
  await db.q(`INSERT INTO mon_query_stats (target_id, queryid, bucket, calls, total_ms, rows) VALUES
    ($1, 'q-slow', date_bin('5 minutes', now() - interval '3 days', TIMESTAMPTZ '2000-01-01'), 100, 100, 100),
    ($1, 'q-slow', date_bin('5 minutes', now() - interval '1 hour', TIMESTAMPTZ '2000-01-01'), 100, 1200, 100)`, [tid]);
  assert.equal((await diego.call('GET', `/api/monitor/targets/${tid}/queries`)).status, 403);
  const L = (await priya.call('GET', `/api/monitor/targets/${tid}/queries`)).json;
  const slow = L.items.find((x) => x.id === 'q-slow');
  assert.ok(slow && Math.round(slow.slower) === 12, JSON.stringify(slow));
  assert.ok(L.regressions >= 1);
  const d = (await priya.call('GET', `/api/monitor/targets/${tid}/queries/q-slow?range=24h`)).json;
  assert.ok(d.series.meanMs.some(([, v]) => v === 12));
  const plan = (await priya.call('POST', `/api/monitor/targets/${tid}/queries/q-slow/plan`)).json;
  assert.equal(plan.ok, true, plan.error);
  assert.ok(plan.plan.Plan && plan.plan.Plan['Node Type']);
  assert.ok((await priya.call('GET', `/api/monitor/targets/${tid}/queries/q-slow`)).json.plan.Plan, 'kept');
  await db.q("INSERT INTO mon_queries (target_id, queryid, query) VALUES ($1, 'q-users', 'SELECT * FROM users WHERE id = $1')", [tid]);
  const denied = (await priya.call('POST', `/api/monitor/targets/${tid}/queries/q-users/plan`)).json;
  assert.equal(denied.ok, false); assert.match(denied.error, /GRANT pg_read_all_data TO hex_monitor/);
});

test('topology: databases, the applications connected to them, and pipelines', async () => {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL, application_name: 'billing-service' });
  await c.connect();
  await poll();
  const T = (await diego.call('GET', '/api/monitor/topology')).json;
  const node = T.nodes.find((n) => n.id === `db:${tid}`);
  assert.equal(node.kind, 'db'); assert.equal(node.status, 'ok'); assert.equal(node.role, 'primary');
  assert.ok(T.nodes.some((n) => n.id === 'app:billing-service'));
  assert.ok(T.links.some((l) => l.from === 'app:billing-service' && l.to === `db:${tid}` && l.connections >= 1));
  await c.end();
});
