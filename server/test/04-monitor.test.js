// Monitoring, end to end against a real PostgreSQL: the test database watches itself through a hex_monitor login.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, signIn } from './helpers.js';

let app, alex, morgan, priya, diego, db, url;
const target = () => ({ name: 'Test PostgreSQL', engine: 'postgres', host: url.hostname || 'localhost', port: Number(url.port || 5432), dbname: url.pathname.slice(1),
  username: 'hex_monitor', password: 'Monitor-pass-2026', ssl: 'prefer', interval: 60 });

before(async () => {
  ({ app } = await setup());
  db = await import('../src/db.js');
  url = new URL(process.env.DATABASE_URL);
  // the monitoring login exactly as the setup script makes it
  const { sql } = (await (await signIn(app, 'alex.jackson@strata.example')).call('GET', `/api/monitor/setup-sql?engine=postgres&db=${url.pathname.slice(1)}`)).json;
  await db.q("DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hex_monitor') THEN EXECUTE 'DROP OWNED BY hex_monitor'; DROP ROLE hex_monitor; END IF; END $$");
  for (const stmt of sql.split(';').map((s) => s.replace(/--.*$/gm, '').trim()).filter(Boolean)) await db.q(stmt.replace("'change-me'", "'Monitor-pass-2026'"));
  alex = await signIn(app, 'alex.jackson@strata.example');
  morgan = await signIn(app, 'morgan.lee@strata.example');
  priya = await signIn(app, 'priya.raman@strata.example');
  diego = await signIn(app, 'diego.alvarez@strata.example');
});
after(async () => { await app.close(); await db.pool.end(); });

let tid;
test('monitoring pages are in the menu; only DBAs add databases', async () => {
  const me = (await diego.call('GET', '/api/me')).json, h = me.areas.find((a) => a.id === 'hex');
  assert.deepEqual(h.nav[1], ['MONITORING', [['monitor', 'Live monitoring'], ['search', 'Search and logs'], ['dashboards', 'Dashboards'], ['problems', 'Problems'], ['incidents', 'Incidents'], ['oncall', 'On call'], ['slo', 'SLOs'], ['weekly', 'Weekly report'], ['statusPage', 'Status pages'], ['topology', 'Topology'], ['tuning', 'Tuning'], ['fixes', 'Fixes']]]);
  assert.deepEqual(h.nav.find(([g]) => g === 'MONITORING SETUP')[1].map(([id]) => id), ['alertRules', 'monTargets', 'hexHealth', 'monAgents', 'discovery', 'spaces', 'runbooks', 'routing', 'channels', 'chatApps']);
  assert.deepEqual(h.nav.at(-1)[0], 'CONFIGURE');
  const m = (await diego.call('GET', '/api/monitor/meta')).json;
  assert.ok(m.engines.find((e) => e.id === 'postgres').ready);
  assert.equal(m.keySource, undefined, 'only admins see where the key comes from');
  assert.equal((await alex.call('GET', '/api/monitor/meta')).json.keySource, 'database');
  assert.equal((await diego.call('POST', '/api/monitor/targets', target())).status, 403);
  assert.equal((await priya.call('POST', '/api/monitor/targets', target())).status, 403);
  assert.equal((await diego.call('GET', '/api/monitor/overview')).json.targets.length, 0);
});

test('test connection, then add: checked straight away, password encrypted and never returned', async () => {
  const t = (await morgan.call('POST', '/api/monitor/test', target())).json;
  assert.equal(t.ok, true, t.error); assert.equal(t.role, 'primary'); assert.match(t.version, /PostgreSQL 1\d/);
  const bad = (await morgan.call('POST', '/api/monitor/test', { ...target(), port: 5999 })).json;
  assert.equal(bad.ok, false); assert.ok(bad.error);
  // the wrong engine for the port: the driver gets no answer it understands, and Hex gives up rather than hang
  process.env.HEX_CONNECT_TIMEOUT_MS = '1500';
  const wrong = (await morgan.call('POST', '/api/monitor/test', { ...target(), engine: 'oracle' })).json;
  assert.equal(wrong.ok, false); assert.ok(wrong.error);
  delete process.env.HEX_CONNECT_TIMEOUT_MS;
  assert.equal((await morgan.call('POST', '/api/monitor/test', { ...target(), engine: 'db2' })).status, 400, 'not an engine Hex knows');

  const r = await morgan.call('POST', '/api/monitor/targets', target());
  assert.equal(r.status, 200, JSON.stringify(r.json));
  tid = r.json.id;
  assert.equal(r.json.state, 'up', r.json.lastError);
  assert.equal(r.json.hasPassword, true);
  assert.ok(!JSON.stringify(r.json).includes('Monitor-pass-2026'));
  const row = await db.one('SELECT secret FROM mon_targets WHERE id = $1', [tid]);
  assert.ok(row.secret && !row.secret.includes('Monitor-pass'), 'stored encrypted');
  const { open } = await import('../src/monitor/secrets.js');
  assert.equal(await open(row.secret), 'Monitor-pass-2026');
});

test('readings, rates on the second check, sessions and top queries', async () => {
  await db.q('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
  await db.q('SELECT count(*) FROM pg_class');
  const p = await morgan.call('POST', `/api/monitor/targets/${tid}/poll`);
  assert.equal(p.json.ok, true, p.json.error);
  const d = (await diego.call('GET', `/api/monitor/targets/${tid}`)).json;
  assert.equal(d.target.status, 'ok');
  for (const k of ['up', 'response_ms', 'connections', 'connections_pct', 'db_size_bytes', 'tps', 'cache_hit_pct', 'xid_age_pct', 'blocked_sessions']) assert.ok(d.latest[k] !== undefined, `has ${k}`);
  assert.equal(d.latest.up, 1);
  assert.ok(d.latest.tps >= 0, 'rate worked out from the first check');
  assert.equal(d.info.role, 'primary'); assert.ok(d.info.maxConnections > 0);
  assert.ok(d.rules.some((r) => r.metric === 'idle_in_tx_sec'), 'PostgreSQL rules apply');

  assert.equal((await diego.call('GET', `/api/monitor/targets/${tid}/detail/sessions`)).status, 403, 'viewers don’t see query text');
  const s = (await priya.call('GET', `/api/monitor/targets/${tid}/detail/sessions`)).json;
  assert.ok(s.data.items.length >= 1);
  const qy = (await priya.call('GET', `/api/monitor/targets/${tid}/detail/queries`)).json;
  assert.equal(qy.data.available, true);
  assert.ok(qy.data.items.length > 0 && qy.data.items[0].query);
  assert.ok(qy.data.items.some((x) => x.recent), 'change since the last check');
  const rep = (await diego.call('GET', `/api/monitor/targets/${tid}/detail/replication`)).json;
  assert.equal(rep.data.role, 'primary');
  const bk = (await diego.call('GET', `/api/monitor/targets/${tid}/detail/backups`)).json;
  assert.ok(['on', 'off', 'always'].includes(bk.data.archiveMode));

  const sr = (await diego.call('GET', `/api/monitor/targets/${tid}/series?metrics=response_ms,tps,up&range=1h`)).json;
  assert.ok(sr.series.response_ms.length >= 1); assert.equal(sr.agg.up, 'min');
});

test('blocked sessions are seen, with the session holding the lock', async () => {
  const pg = (await import('pg')).default;
  const a = new pg.Client({ connectionString: process.env.DATABASE_URL }), b = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await a.connect(); await b.connect();
  await a.query('CREATE TABLE IF NOT EXISTS mon_lock_test (id int PRIMARY KEY)');
  await a.query('BEGIN'); await a.query('LOCK TABLE mon_lock_test IN ACCESS EXCLUSIVE MODE');
  const waiting = b.query('SELECT * FROM mon_lock_test').catch(() => {});
  await new Promise((r) => setTimeout(r, 300));
  await morgan.call('POST', `/api/monitor/targets/${tid}/poll`);
  const l = (await priya.call('GET', `/api/monitor/targets/${tid}/detail/locks`)).json.data;
  assert.equal(l.blocked.length, 1);
  assert.equal(l.blockers.length, 1); assert.equal(l.blockers[0].root, true); assert.equal(l.blockers[0].blocking, 1);
  assert.equal((await diego.call('GET', `/api/monitor/targets/${tid}`)).json.latest.blocked_sessions, 1);
  await a.query('ROLLBACK'); await waiting;
  await a.end(); await b.end();
});

test('alert rules open incidents, people acknowledge, note and resolve them, and they clear by themselves', async () => {
  assert.equal((await priya.call('POST', '/api/monitor/rules', { name: 'x', metric: 'tps', op: '>', threshold: 1 })).status, 403);
  const rule = (await morgan.call('POST', '/api/monitor/rules', { name: 'Any connection at all', metric: 'connections', op: '>', threshold: 0, severity: 'critical', targetId: tid, note: 'A test rule.' })).json;
  assert.equal(rule.thresholdText, '0');
  await morgan.call('POST', `/api/monitor/targets/${tid}/poll`);
  let list = (await diego.call('GET', '/api/monitor/incidents')).json;
  const inc = list.items.find((i) => i.rule?.id === rule.id);
  assert.ok(inc, 'opened'); assert.equal(inc.status, 'open'); assert.equal(inc.severity, 'critical'); assert.equal(inc.title, 'Any connection at all on Test PostgreSQL');
  assert.equal((await diego.call('GET', `/api/monitor/targets/${tid}`)).json.target.status, 'critical');
  const note = await db.one("SELECT n.title FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.email = 'morgan.lee@strata.example' AND n.link = $1", [`/hex/incidents/${inc.id}`]);
  assert.match(note.title, /^Critical: /, 'DBAs told in Hex');
  assert.equal(await db.one("SELECT 1 AS x FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.email = 'diego.alvarez@strata.example' AND n.link = $1", [`/hex/incidents/${inc.id}`]), null, 'viewers aren’t');

  // a second breaching check updates the same incident rather than opening another
  await morgan.call('POST', `/api/monitor/targets/${tid}/poll`);
  assert.equal((await db.one('SELECT count(*)::int AS n FROM mon_incidents WHERE rule_id = $1', [rule.id])).n, 1);

  assert.equal((await diego.call('POST', `/api/monitor/incidents/${inc.id}/ack`, {})).status, 403);
  assert.equal((await priya.call('POST', `/api/monitor/incidents/${inc.id}/ack`, { note: 'Looking' })).status, 200);
  assert.equal((await priya.call('POST', `/api/monitor/incidents/${inc.id}/ack`, {})).status, 400, 'once');
  await priya.call('POST', `/api/monitor/incidents/${inc.id}/note`, { text: 'It’s only the test.' });
  const ppl = (await morgan.call('GET', `/api/monitor/incidents/${inc.id}`)).json.people;
  await morgan.call('POST', `/api/monitor/incidents/${inc.id}/assign`, { userId: ppl.find((p) => p.name === 'Ravi Shah').id });
  assert.equal((await priya.call('POST', `/api/monitor/incidents/${inc.id}/resolve`, {})).status, 403, 'resolving is for DBAs');
  assert.equal((await morgan.call('POST', `/api/monitor/incidents/${inc.id}/resolve`, { note: 'Done' })).status, 200);
  const full = (await diego.call('GET', `/api/monitor/incidents/${inc.id}`)).json;
  assert.deepEqual(full.events.map((e) => e.kind), ['opened', 'acknowledged', 'note', 'assigned', 'resolved']);
  assert.equal(full.incident.resolved.auto, false); assert.equal(full.incident.resolved.by, 'Morgan Lee');
  assert.equal(full.incident.assigned.name, 'Ravi Shah');
  assert.ok(full.points.length >= 1);

  // still breaching, so the next check opens a fresh one; then the rule is changed and it clears by itself
  await morgan.call('POST', `/api/monitor/targets/${tid}/poll`);
  const again = (await diego.call('GET', '/api/monitor/incidents')).json.items.find((i) => i.rule?.id === rule.id);
  assert.ok(again && again.id !== inc.id);
  await morgan.call('PUT', `/api/monitor/rules/${rule.id}`, { ...rule, threshold: 100000, forSec: 0 });
  await morgan.call('POST', `/api/monitor/targets/${tid}/poll`);
  const cleared = (await diego.call('GET', `/api/monitor/incidents/${again.id}`)).json;
  assert.equal(cleared.incident.status, 'resolved'); assert.equal(cleared.incident.resolved.auto, true);
  assert.equal(cleared.events.at(-1).kind, 'cleared');
  await morgan.call('DELETE', `/api/monitor/rules/${rule.id}`);
});

test('a database Hex can’t reach is down, opens a critical incident, and shows on the estate map', async () => {
  const estate = await db.one("SELECT id FROM str_dbestate WHERE database = 'TRSDB'");
  const r = (await morgan.call('POST', '/api/monitor/targets', { ...target(), name: 'Unreachable', port: 5999, estateId: estate.id })).json;
  assert.equal(r.state, 'down'); assert.ok(r.lastError);
  const inc = (await diego.call('GET', '/api/monitor/incidents')).json.items.find((i) => i.target.id === r.id);
  assert.equal(inc.title, 'Unreachable is down'); assert.equal(inc.severity, 'critical');
  const e = (await diego.call('GET', '/api/strata/estate')).json.databases.find((d) => d.name === 'TRSDB');
  assert.equal(e.live.status, 'down'); assert.equal(e.tone, 'bad'); assert.equal(e.status, 'Down');
  assert.equal(e.live.link, `/hex/monDb/${r.id}`);
  const ov = (await diego.call('GET', '/api/monitor/overview')).json;
  assert.equal(ov.tally.monitored, 2); assert.equal(ov.tally.down, 1);
  // pausing stops the checks; the scheduler only picks up what is due
  await morgan.call('PUT', `/api/monitor/targets/${r.id}`, { ...target(), password: undefined, name: 'Unreachable', port: 5999, estateId: estate.id, enabled: false });
  await db.q('UPDATE mon_targets SET last_poll = now() - interval \'1 hour\'');
  const { tick } = await import('../src/monitor/index.js');
  assert.equal(await tick(), 'Checked 1 database');
  assert.equal((await diego.call('GET', '/api/strata/estate')).json.databases.find((d) => d.name === 'TRSDB').live.status, 'paused');
  assert.equal((await morgan.call('DELETE', `/api/monitor/targets/${r.id}`)).status, 200);
});

test('clean-up keeps readings for the retention period', async () => {
  await db.q("INSERT INTO mon_points (target_id, metric, at, value) VALUES ($1, 'tps', now() - interval '30 days', 1)", [tid]);
  assert.equal((await priya.call('PUT', '/api/monitor/settings', { retentionDays: 7 })).status, 403);
  assert.equal((await alex.call('PUT', '/api/monitor/settings', { retentionDays: 7 })).json.retentionDays, 7);
  const { cleanUp } = await import('../src/monitor/index.js');
  assert.match(await cleanUp(), /emoved 1 readings/);
});

test('workspace alerts for the top tabs, by role', async () => {
  const { tick } = await import('../src/monitor/index.js');
  const r = (await morgan.call('POST', '/api/monitor/targets', { ...target(), name: 'Gone', port: 5999 })).json;
  const v = (await diego.call('GET', '/api/hex/alerts')).json;
  assert.deepEqual(Object.keys(v).sort(), ['estate', 'governance', 'monitoring'], 'viewers: no Hex database or Admin');
  assert.equal(v.monitoring.level, 'bad'); assert.match(v.monitoring.text, /critical alert.*1 down/);
  assert.equal(v.estate.level, 'bad'); assert.ok(v.estate.count > 0);
  const a = (await alex.call('GET', '/api/hex/alerts')).json;
  assert.ok(a.appdb && a.admin, 'admins see every workspace');
  assert.ok(['bad', 'warn', 'ok'].includes(a.appdb.level));
  await morgan.call('DELETE', `/api/monitor/targets/${r.id}`);
  await morgan.call('POST', `/api/monitor/targets/${tid}/poll`);
  assert.notEqual((await diego.call('GET', '/api/hex/alerts')).json.monitoring.level, 'bad');
  void tick;
});
