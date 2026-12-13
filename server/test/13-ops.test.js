// Search and logs, running the estate, governing and sharing: the eighteen ideas from the roadmap's "more ideas" boards.
// Real PostgreSQL and MariaDB where it matters (jobs and structure, synthetic checks, network discovery on this machine);
// the cloud and push services are replaced by recorders.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { setup, signIn } from './helpers.js';

process.env.HEX_ARCHIVE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hex-archive-'));
let app, db, alex, morgan, ravi, priya, diego, lena, url;
const H = 3600e3, D = 86400e3;
const mk = async (name, extra = {}) => db.one(`INSERT INTO mon_targets (name, engine, mode, state, options, depends_on, tags) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
  [name, extra.engine || 'postgres', extra.mode || 'agent', extra.state || 'up', JSON.stringify(extra.options || {}), extra.depends || [], extra.tags || []]);

before(async () => {
  ({ app } = await setup());
  db = await import('../src/db.js');
  url = new URL(process.env.DATABASE_URL);
  [alex, morgan, ravi, priya, diego, lena] = await Promise.all(['alex.jackson', 'morgan.lee', 'ravi.shah', 'priya.raman', 'diego.alvarez', 'lena.fischer'].map((u) => signIn(app, `${u}@strata.example`).catch(() => null)));
  const { sql } = (await alex.call('GET', `/api/monitor/setup-sql?engine=postgres&db=${url.pathname.slice(1)}`)).json;
  await db.q("DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hex_monitor') THEN EXECUTE 'DROP OWNED BY hex_monitor'; DROP ROLE hex_monitor; END IF; END $$");
  for (const stmt of sql.split(';').map((s) => s.replace(/--.*$/gm, '').trim()).filter(Boolean)) await db.q(stmt.replace("'change-me'", "'Monitor-pass-2026'"));
});
after(async () => { await app.close(); await db.pool.end(); });

// ======================================================================= search and logs
test('one search box: words, phrases, exclusions, db:, level:, user: and kind:, across logs, events and incidents', async () => {
  const { parseQuery } = await import('../src/monitor/search.js');
  const P = parseQuery('db:gtp level:error "would be truncated" remittance -warmup kind:logs ORA-00060:');
  assert.deepEqual(P.db, ['gtp']); assert.deepEqual(P.level, ['ERROR']); assert.deepEqual(P.phrases, ['would be truncated']);
  assert.deepEqual(P.words, ['remittance', 'ORA-00060:']); assert.deepEqual(P.not, ['warmup']); assert.deepEqual(P.kind, ['logs']);
  const a = await mk('s-gtp'), b = await mk('s-orders');
  const now = Date.now();
  const log = (t, mins, level, message, user = '', app = '') => db.q('INSERT INTO mon_logs (target_id, at, level, message, user_name, app) VALUES ($1, $2, $3, $4, $5, $6)', [t.id, new Date(now - mins * 60e3), level, message, user, app]);
  await log(a, 5, 'ERROR', "String or binary data would be truncated in table 'GTP.paymap.cleansed_payment', column 'remittance_info'.", 'svc_gtp_cleanse', 'gtp-cleanse');
  await log(a, 6, 'ERROR', "String or binary data would be truncated in table 'GTP.paymap.cleansed_payment', column 'remittance_info'. warmup", 'svc_gtp_cleanse', 'gtp-cleanse');
  await log(a, 7, 'ERROR', "Login failed for user 'svc_jde_sftp'.", 'svc_jde_sftp');
  await log(b, 8, 'ERROR', 'canceling statement due to lock timeout', 'orders_app', 'orders-api');
  await db.q("INSERT INTO mon_events (target_id, at, kind, title, detail) VALUES ($1, now() - interval '9 minutes', 'deploy', 'GTP 2.14', 'remittance info carried to Kyriba')", [a.id]);
  const r = (await priya.call('GET', `/api/search?q=${encodeURIComponent('db:s-gtp "would be truncated" -warmup')}&range=1h`)).json;
  assert.equal(r.counts.logs, 1, JSON.stringify(r.counts)); assert.equal(r.items[0].db, 's-gtp'); assert.match(r.items[0].link, /tab=logs/);
  const r2 = (await priya.call('GET', `/api/search?q=remittance&range=1h`)).json;
  assert.equal(r2.counts.logs, 2); assert.equal(r2.counts.events, 1, 'the deploy note matches too');
  assert.ok(r2.histogram.length >= 1);
  assert.equal((await priya.call('GET', `/api/search?q=${encodeURIComponent('user:orders_app')}&range=1h`)).json.counts.logs, 1);
  assert.deepEqual(Object.keys((await priya.call('GET', `/api/search?q=${encodeURIComponent('level:ERROR lock')}&range=1h`)).json.counts), ['logs'], 'a level only applies to logs');
  // viewers search everything but query text
  await db.q("INSERT INTO mon_queries (target_id, queryid, query, first_seen, last_seen) VALUES ($1, 'q1', 'SELECT remittance_info FROM paymap.cleansed_payment', now(), now())", [a.id]);
  assert.equal((await priya.call('GET', '/api/search?q=remittance&range=1h')).json.counts.queries, 1);
  assert.equal((await diego.call('GET', '/api/search?q=remittance&range=1h')).json.counts.queries, undefined);
});

test('saved searches chart a week, and a DBA can make one alert; the log-count rule opens an incident', async () => {
  const s = (await priya.call('POST', '/api/searches', { name: 'Relay sign-ins', q: 'db:s-gtp "Login failed"', shared: true })).json;
  const list = (await diego.call('GET', '/api/searches')).json;
  const mine = list.find((x) => x.id === s.id);
  assert.ok(mine && mine.shared && !mine.mine); assert.equal(mine.week.total, 1);
  assert.equal((await diego.call('PUT', `/api/searches/${s.id}`, { name: 'x', q: 'y', shared: false })).status, 403, 'not their search');
  assert.equal((await priya.call('PUT', `/api/searches/${s.id}/alert`, { on: true, threshold: 2, windowSec: 600 })).status, 403, 'rules are for DBAs');
  assert.equal((await morgan.call('PUT', `/api/searches/${s.id}/alert`, { on: true, threshold: 2, windowSec: 600, severity: 'warning' })).status, 200);
  const rule = await db.one("SELECT * FROM mon_rules WHERE kind = 'logs' AND options->>'searchId' = $1", [String(s.id)]);
  assert.equal(rule.metric, 'log_matches'); assert.equal(rule.options.windowSec, 600);
  const t = await db.one("SELECT * FROM mon_targets WHERE name = 's-gtp'");
  const { evaluate } = await import('../src/monitor/index.js');
  await evaluate(t, { up: 1 }, new Date(), null, null, { quiet: true });
  assert.equal(await db.one("SELECT 1 FROM mon_incidents WHERE rule_id = $1 AND status <> 'resolved'", [rule.id]), null, 'one line is under the limit');
  for (let i = 0; i < 3; i++) await db.q("INSERT INTO mon_logs (target_id, at, level, message) VALUES ($1, now() - interval '1 minute', 'ERROR', 'Login failed for user ''svc_jde_sftp''.')", [t.id]);
  await evaluate(t, { up: 1 }, new Date(), null, null, { quiet: true });
  const inc = await db.one("SELECT * FROM mon_incidents WHERE rule_id = $1 AND status <> 'resolved'", [rule.id]);
  assert.equal(inc.value, 4); assert.match(inc.title, /Search: Relay sign-ins on s-gtp/);
  // host-only readings don't count logs (no "up" in them)
  const { countLogs } = await import('../src/monitor/search.js');
  assert.equal(await countLogs(t.id, '"Login failed"', 600), 4);
  assert.equal(await countLogs(t.id, 'db:s-orders "Login failed"', 600), 0, 'a db: term for another database matches nothing');
  // a rule made by hand needs a search
  assert.equal((await morgan.call('POST', '/api/monitor/rules', { name: 'x', metric: 'log_matches', op: '>', threshold: 1, kind: 'logs', options: {} })).status, 400);
  assert.equal((await morgan.call('POST', '/api/monitor/rules', { name: 'Lock timeouts', metric: 'log_matches', op: '>', threshold: 10, kind: 'logs', options: { q: '"lock timeout"', windowSec: 300 } })).status, 200);
  await priya.call('DELETE', `/api/searches/${s.id}`);
  assert.equal(await db.one('SELECT 1 FROM mon_rules WHERE id = $1', [rule.id]), null, 'its rule goes with it');
});

test('new error messages: learned for a day, then a never-seen error opens an incident until marked as known', async () => {
  const { learnPatterns, newErrorCount, fingerprint } = await import('../src/monitor/search.js');
  assert.equal(fingerprint("Login failed for user 'a'. [CLIENT: 10.1.2.3]"), fingerprint("Login failed for user 'b'. [CLIENT: 10.9.8.7]"));
  const t = await mk('patterns-db');
  const now = Date.now();
  const at = (h) => new Date(now - h * H);
  // the first day is learning: nothing is new
  const first = await learnPatterns(t.id, [{ at: at(48), level: 'ERROR', message: 'deadlock detected' }, { at: at(40), level: 'ERROR', message: 'duplicate key value violates unique constraint "x"' }]);
  assert.equal(first.length, 0);
  assert.equal((await learnPatterns(t.id, [{ at: at(10), level: 'ERROR', message: 'duplicate key value violates unique constraint "y"' }])).length, 0, 'the same kind of message, other values');
  const fresh = await learnPatterns(t.id, [{ at: new Date(now - 5 * 60e3), level: 'ERROR', message: "String or binary data would be truncated in table 'T', column 'c'." }, { at: new Date(), level: 'LOG', message: 'checkpoint starting: time' }]);
  assert.equal(fresh.length, 1, 'only errors count as new');
  assert.equal(await newErrorCount(t.id), 1);
  const { evaluate } = await import('../src/monitor/index.js');
  await evaluate(t, { new_errors: await newErrorCount(t.id) }, new Date(), null, null, { quiet: true });
  assert.ok(await db.one("SELECT 1 FROM mon_incidents WHERE target_id = $1 AND metric = 'new_errors' AND status <> 'resolved'", [t.id]));
  const P = (await priya.call('GET', `/api/logs/patterns?target=${t.id}`)).json;
  const p = P.find((x) => x.isNew);
  assert.match(p.sample, /would be truncated/);
  assert.equal((await diego.call('POST', '/api/logs/patterns/known', { targetId: t.id, fp: p.fp })).status, 403);
  assert.equal((await priya.call('POST', '/api/logs/patterns/known', { targetId: t.id, fp: p.fp })).status, 200);
  assert.equal(await newErrorCount(t.id), 0);
  await evaluate(t, { new_errors: 0 }, new Date(), null, null, { quiet: true });
  assert.equal(await db.one("SELECT 1 FROM mon_incidents WHERE target_id = $1 AND metric = 'new_errors' AND status <> 'resolved'", [t.id]), null);
});

test('top talkers: busiest users, apps and client addresses from logs and sessions', async () => {
  const t = await db.one("SELECT * FROM mon_targets WHERE name = 's-gtp'");
  await db.q("INSERT INTO mon_snapshots (target_id, kind, data) VALUES ($1, 'sessions', $2) ON CONFLICT (target_id, kind) DO UPDATE SET data = $2",
    [t.id, JSON.stringify({ items: [{ user: 'svc_gtp_cleanse', app: 'gtp-cleanse', client: '10.40.2.60', state: 'active' }, { user: 'svc_gtp_cleanse', app: 'gtp-cleanse', client: '10.40.2.60', state: 'idle' }, { user: 'bi', app: 'power-bi', client: '10.61.4.9', state: 'idle' }] })]);
  const T = (await priya.call('GET', `/api/logs/talkers?target=${t.id}&hours=24`)).json;
  const u = T.users.find((x) => x.name === 'svc_gtp_cleanse');
  assert.equal(u.lines, 2); assert.equal(u.errors, 2); assert.equal(u.sessions, 2); assert.equal(u.active, 1);
  assert.equal(T.clients[0].name, '10.40.2.60'); assert.equal(T.clients[0].sessions, 2);
  assert.equal((await diego.call('GET', '/api/logs/talkers')).status, 403, 'who connects from where is for analysts and DBAs');
});

test('archive tier: whole days past retention go to storage before clean-up removes them, and stay searchable', async () => {
  const t = await mk('archive-db');
  const old = new Date(Math.floor((Date.now() - 20 * D) / D) * D + 10 * H);
  await db.q("INSERT INTO mon_logs (target_id, at, level, message, detail) VALUES ($1, $2, 'ERROR', 'ORA-00060: deadlock detected while waiting for resource', ''), ($1, $3, 'LOG', 'checkpoint complete', '')", [t.id, old, new Date(old.getTime() + H)]);
  await db.q("INSERT INTO mon_points (target_id, metric, at, value) VALUES ($1, 'tps', $2, 42)", [t.id, old]);
  await alex.call('PUT', '/api/monitor/settings', { retentionDays: 14 });
  const { cleanUp } = await import('../src/monitor/index.js');
  const msg = await cleanUp();
  assert.match(msg, /^Archived/);
  assert.equal((await db.one('SELECT count(*)::int AS n FROM mon_logs WHERE target_id = $1', [t.id])).n, 0, 'removed from the live table');
  const day = old.toISOString().slice(0, 10);
  assert.ok(fs.existsSync(path.join(process.env.HEX_ARCHIVE_DIR, 'logs', day.slice(0, 4), day.slice(5, 7), `${day}.jsonl.gz`)));
  const r = (await priya.call('GET', `/api/search/archive?q=${encodeURIComponent('db:archive "deadlock detected"')}&from=${day}&to=${day}`)).json;
  assert.equal(r.total, 1); assert.equal(r.items[0].db, 'archive-db'); assert.ok(r.items[0].archived);
  assert.equal((await diego.call('GET', `/api/search/archive?q=x&from=${day}&to=${day}`)).status, 403);
  assert.equal((await priya.call('GET', `/api/search/archive?q=x&from=2026-01-01&to=2026-03-01`)).status, 400, 'a month at a time');
  const pts = (await diego.call('GET', `/api/archive/series?target=${t.id}&metric=tps&from=${day}&to=${day}`)).json.points;
  assert.equal(pts.length, 1); assert.equal(pts[0][1], 42);
  assert.equal((await diego.call('GET', '/api/archive')).json.kinds.logs.days >= 1, true);
});

// ======================================================================= running the estate
test('dependency-aware alerts: held while what it depends on is down, then sent if it outlasts it', async () => {
  const sent = [];
  const ch = await import('../src/monitor/channels.js');
  ch.CHANNELS.push({ id: 'rec', name: 'recorder', send: async (event, inc) => sent.push([event, inc.title]) });
  try {
    const a = await mk('dep-primary'), b = await mk('dep-replica', { depends: [a.id] });
    assert.equal((await morgan.call('PUT', `/api/monitor/targets/${a.id}/depends`, { dependsOn: [b.id] })).status, 400, 'no loops');
    assert.equal((await morgan.call('PUT', `/api/monitor/targets/${b.id}/depends`, { dependsOn: [b.id] })).status, 400);
    const { evaluate } = await import('../src/monitor/index.js');
    const at = new Date();
    await db.q("UPDATE mon_targets SET state = 'down' WHERE id = $1", [a.id]);
    await evaluate({ ...a, state: 'down' }, { up: 0 }, at, 'connection refused');
    const B = await db.one('SELECT * FROM mon_targets WHERE id = $1', [b.id]);
    await evaluate(B, { replication_lag_sec: 900 }, at);
    await evaluate(B, { replication_lag_sec: 900 }, new Date(at.getTime() + 121e3));
    const held = await db.one("SELECT * FROM mon_incidents WHERE target_id = $1 AND metric = 'replication_lag_sec' AND status <> 'resolved'", [b.id]);
    assert.ok(held, 'it opens'); assert.equal(held.held_reason, 'dep-primary is down');
    assert.ok(held.held_by, 'linked to the primary’s incident');
    assert.deepEqual(sent.map((x) => x[1]), ['dep-primary is down'], 'only the cause was sent');
    const D2 = (await priya.call('GET', '/api/monitor/dependencies')).json;
    assert.ok(D2.held.some((h) => h.id === held.id));
    // the primary recovers; the replica is still behind: now it is sent
    await db.q("UPDATE mon_targets SET state = 'up' WHERE id = $1", [a.id]);
    await evaluate({ ...a, state: 'up' }, { up: 1 }, new Date(at.getTime() + 200e3));
    const after1 = await db.one('SELECT * FROM mon_incidents WHERE id = $1', [held.id]);
    assert.equal(after1.held_reason, null);
    assert.ok(sent.some(([e, t]) => e === 'opened' && t === 'Replication lag on dep-replica'), 'released and sent');
    const inc = (await priya.call('GET', `/api/monitor/incidents/${held.id}`)).json;
    assert.ok(inc.events.some((e) => /Held: dep-primary is down/.test(e.text)) && inc.events.some((e) => /recovered/.test(e.text)));
  } finally { ch.CHANNELS.pop(); }
});

test('synthetic checks: read-only by rule, run against a real database, alert after two failures from a site', async () => {
  const { checkSql } = await import('../src/monitor/estate.js');
  for (const bad of ['DELETE FROM t', 'SELECT 1; DROP TABLE t', 'select * into x from t', 'WITH a AS (DELETE FROM t RETURNING *) SELECT * FROM a', 'SELECT 1 -- hi', "EXEC sp_who", 'SELECT pg_sleep(1) FOR UPDATE'])
    assert.throws(() => checkSql('postgres', bad), undefined, bad);
  assert.equal(checkSql('postgres', "SELECT count(*) FROM orders WHERE note = 'update later'"), "SELECT count(*) FROM orders WHERE note = 'update later'", 'words inside quotes are fine');
  assert.throws(() => checkSql('mongodb', '{"insert":"x"}'));
  checkSql('mongodb', '{"count":"payments"}');
  const t = (await morgan.call('POST', '/api/monitor/targets', { name: 'syn-db', engine: 'postgres', host: url.hostname || 'localhost', port: Number(url.port || 5432), dbname: url.pathname.slice(1),
    username: 'hex_monitor', password: 'Monitor-pass-2026', ssl: 'prefer', interval: 60 })).json;
  assert.equal((await morgan.call('POST', '/api/synthetics', { name: 'x', targetId: t.id, sql: 'UPDATE users SET name = 1' })).status, 400);
  assert.equal((await priya.call('POST', '/api/synthetics', { name: 'x', targetId: t.id, sql: 'SELECT 1' })).status, 403);
  const c = (await morgan.call('POST', '/api/synthetics', { name: 'Answers', targetId: t.id, sql: 'SELECT 1 AS one', expect: { equals: '1', maxMs: 5000 }, everySec: 60, sites: ['hex'] })).json;
  const run = (await morgan.call('POST', `/api/synthetics/${c.id}/run`)).json;
  assert.equal(run[0].ok, true, JSON.stringify(run)); assert.equal(run[0].value, '1');
  // a check that expects the wrong value fails; two in a row open a critical incident
  const bad = (await morgan.call('POST', '/api/synthetics', { name: 'Wrong', targetId: t.id, sql: 'SELECT 2', expect: { equals: '3' }, everySec: 60, sites: ['hex'] })).json;
  await morgan.call('POST', `/api/synthetics/${bad.id}/run`);
  await morgan.call('POST', `/api/synthetics/${bad.id}/run`);
  const inc = await db.one("SELECT * FROM mon_incidents WHERE target_id = $1 AND metric = 'synthetic_failures' AND status <> 'resolved'", [t.id]);
  assert.equal(inc.severity, 'critical'); assert.match(inc.evidence.text, /Wrong/);
  // the read-only transaction holds even if a write got past the check
  const { runCheck } = await import('../src/monitor/collectors/synthetic.js');
  const pg = (await import('pg')).default;
  const cl = new pg.Client({ host: url.hostname || 'localhost', port: Number(url.port || 5432), database: url.pathname.slice(1), user: 'hex_monitor', password: 'Monitor-pass-2026' });
  await cl.connect();
  await assert.rejects(runCheck('postgres', cl, { sql: 'CREATE TABLE should_not_exist (x int)', expect: {} }), /read-only/);
  await cl.end();
  const L = (await diego.call('GET', '/api/synthetics')).json.items.find((x) => x.id === bad.id);
  assert.equal(L.sql, undefined, 'viewers don’t see the query'); assert.equal(L.last[0].fails, 2);
  // Snowflake: once an hour at most, so a warehouse isn't kept awake
  const sf = await mk('syn-snow', { engine: 'snowflake' });
  assert.equal((await morgan.call('POST', '/api/synthetics', { name: 'x', targetId: sf.id, sql: 'SELECT 1', everySec: 300 })).status, 400);
});

test('synthetic checks from an agent’s site, and discovery scans it runs inside its network', async () => {
  const a = (await morgan.call('POST', '/api/monitor/agents', { name: 'site-b' })).json;
  const t = (await morgan.call('POST', '/api/monitor/targets', { name: 'agent-db', engine: 'postgres', mode: 'agent', agentId: a.agent.id, interval: 60 })).json;
  const c = (await morgan.call('POST', '/api/synthetics', { name: 'From site B', targetId: t.id, sql: 'SELECT 1', everySec: 60, sites: [`agent:${a.agent.id}`] })).json;
  const call = (p, body) => app.inject({ method: 'POST', url: p, payload: body, headers: { authorization: `Bearer ${a.token}` } });
  // a database it only runs checks against is listed as such, not claimed and not reported as unknown
  const hello = (await call('/api/agent/hello', { version: '1.1.0', databases: [{ target: 'agent-db', engine: 'postgres' }, { target: 'syn-db', engine: 'postgres', synthetic: true }, { target: 'nope', engine: 'postgres', synthetic: true }] })).json();
  assert.deepEqual(hello.targets.map((x) => x.name), ['agent-db']); assert.deepEqual(hello.unknown, ['nope']);
  assert.equal((await db.one("SELECT agent_id FROM mon_targets WHERE name = 'syn-db'")).agent_id, null);
  const got = (await call('/api/agent/synthetics', {})).json();
  assert.equal(got.checks.length, 1); assert.equal(got.checks[0].target, 'agent-db');
  assert.equal((await call(`/api/agent/synthetics/${c.id}`, { ok: false, error: 'timeout' })).statusCode, 200);
  assert.equal((await call('/api/agent/synthetics', {})).json().checks.length, 0, 'not due again yet');
  const r = await db.one('SELECT * FROM mon_synthetic_runs WHERE check_id = $1', [c.id]);
  assert.equal(r.site, `agent:${a.agent.id}`); assert.equal(r.ok, false);
  // another agent can't report for it
  const other = (await morgan.call('POST', '/api/monitor/agents', { name: 'site-c' })).json;
  assert.equal((await app.inject({ method: 'POST', url: `/api/agent/synthetics/${c.id}`, payload: { ok: true }, headers: { authorization: `Bearer ${other.token}` } })).statusCode, 403);
  // discovery queued for the agent
  const sc = (await morgan.call('POST', '/api/discovery/scans', { name: 'Site B', cidrs: ['10.9.0.0/30'], agentId: a.agent.id })).json;
  assert.deepEqual((await morgan.call('POST', `/api/discovery/scans/${sc.id}/run`)).json, { queued: true });
  const q = (await call('/api/agent/discovery', {})).json();
  assert.equal(q.scans.length, 1); assert.deepEqual(q.scans[0].cidrs, ['10.9.0.0/30']);
  assert.equal((await call(`/api/agent/discovery/${sc.id}`, { found: [{ host: '10.9.0.2', port: 1433, engine: 'sqlserver', version: 'SQL Server 2025 (17.0.4015)' }] })).statusCode, 200);
  const Dv = (await morgan.call('GET', '/api/discovery')).json;
  assert.equal(Dv.scans.find((s) => s.id === sc.id).status, 'done');
  assert.ok(Dv.found.some((f) => f.host === '10.9.0.2' && /from agent site-b/.test(f.where)));
});

test('network discovery: ranges, real probes on this machine, and adding what it found', async () => {
  const { expand, scan } = await import('../src/monitor/collectors/discover.js');
  assert.equal(expand(['10.0.4.0/30']).length, 2); assert.deepEqual(expand(['10.0.4.7']), ['10.0.4.7']); assert.equal(expand(['10.0.4.10-10.0.4.13']).length, 4);
  assert.throws(() => expand(['10.0.0.0/16']), /\/20 or smaller/); assert.throws(() => expand(['10.0.0.300']));
  // a fake SQL Server and MongoDB, to check the replies are read right
  const fake = (reply) => new Promise((res) => { const s = net.createServer((c) => c.once('data', () => c.end(reply))); s.listen(0, '127.0.0.1', () => res(s)); });
  const tds = Buffer.from([0x04, 0x01, 0x00, 0x1a, 0, 0, 1, 0, 0x00, 0x00, 0x0b, 0x00, 0x06, 0x01, 0x00, 0x11, 0x00, 0x01, 0xff, 17, 0, 0x0f, 0xaf, 0, 0, 0x00]);
  const sq = await fake(tds);
  const doc = Buffer.from([0x1d, 0, 0, 0, 0x10, ...Buffer.from('maxWireVersion'), 0, 25, 0, 0, 0, 0]);
  const reply = Buffer.concat([Buffer.alloc(16), Buffer.alloc(20), doc]); reply.writeInt32LE(reply.length, 0); reply.writeInt32LE(1, 12);
  const mg = await fake(reply);
  const sqPort = sq.address().port, mgPort = mg.address().port;
  const r = await scan({ cidrs: ['127.0.0.1'], ports: [Number(url.port || 5432), 3306, sqPort, mgPort, 1], timeoutMs: 800 });
  sq.close(); mg.close();
  const by = Object.fromEntries(r.found.map((f) => [f.port, f]));
  assert.equal(by[Number(url.port || 5432)]?.engine, 'postgres');
  if (by[3306]) assert.equal(by[3306].engine, 'mysql');
  assert.equal(by[sqPort].engine, 'sqlserver'); assert.match(by[sqPort].version, /SQL Server 2025 \(17\.0\.4015\)/);
  assert.equal(by[mgPort].engine, 'mongodb');
  assert.equal(by[1], undefined, 'nothing listening');
  // through the routes, from Hex
  assert.equal((await priya.call('POST', '/api/discovery/scans', { name: 'x', cidrs: ['127.0.0.1'] })).status, 403);
  assert.equal((await morgan.call('POST', '/api/discovery/scans', { name: 'x', cidrs: ['10.0.0.0/8'] })).status, 400);
  const sc = (await morgan.call('POST', '/api/discovery/scans', { name: 'This machine', cidrs: ['127.0.0.1'], ports: [Number(url.port || 5432)] })).json;
  const { runScan } = await import('../src/monitor/estate.js');
  assert.equal((await runScan(sc.id)).found, 1);
  const f = (await morgan.call('GET', '/api/discovery')).json.found.find((x) => x.host === '127.0.0.1' && x.engine === 'postgres');
  const add = (await morgan.call('POST', `/api/discovery/found/${f.id}/monitor`, { name: 'found-pg' })).json;
  const T = await db.one('SELECT * FROM mon_targets WHERE id = $1', [add.targetId]);
  assert.equal(T.enabled, false, 'paused until a DBA adds the login'); assert.equal(T.host, '127.0.0.1');
  assert.equal((await morgan.call('POST', `/api/discovery/found/${f.id}/monitor`, { name: 'again' })).status, 400);
});

test('cloud discovery and cost: Azure and AWS answers read right; secrets sealed; spend matched to databases', async () => {
  const { setCloudHttp } = await import('../src/monitor/cloud.js');
  const calls = [];
  setCloudHttp(async (u, o = {}) => {
    calls.push({ u, o });
    const json = (j) => ({ ok: true, status: 200, json: async () => j, text: async () => JSON.stringify(j) });
    if (/login\.microsoftonline/.test(u)) return json({ access_token: 'tok' });
    if (/ResourceGraph/.test(u)) return json({ data: [{ id: '/subscriptions/s1/resourceGroups/rg/providers/Microsoft.Sql/servers/gtp-archive-sql/databases/gtp-archive', name: 'gtp-archive', type: 'microsoft.sql/servers/databases', location: 'eastus2', resourceGroup: 'rg', properties: {}, sku: { name: 'GP_S_Gen5_2' } },
      { id: '/x/master', name: 'master', type: 'microsoft.sql/servers/databases', properties: {} }].filter((r) => r.name !== 'master') });
    if (/CostManagement/.test(u)) return json({ properties: { columns: [{ name: 'Cost' }, { name: 'BillingMonth' }, { name: 'ResourceId' }, { name: 'Currency' }],
      rows: [[812.5, '2026-12-01', '/subscriptions/s1/resourcegroups/rg/providers/microsoft.sql/servers/gtp-archive-sql/databases/gtp-archive', 'USD']] } });
    if (/rds\./.test(u)) return { ok: true, status: 200, text: async () => '<DescribeDBInstancesResponse><DescribeDBInstancesResult><DBInstances><DBInstance><DBInstanceIdentifier>orders-aurora</DBInstanceIdentifier><Engine>aurora-postgresql</Engine><EngineVersion>16.4</EngineVersion><Endpoint><Address>orders.cluster.rds.amazonaws.com</Address><Port>5432</Port></Endpoint><DBInstanceClass>db.r6g.large</DBInstanceClass></DBInstance></DBInstances></DescribeDBInstancesResult></DescribeDBInstancesResponse>' };
    return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
  });
  try {
    const a = (await morgan.call('POST', '/api/discovery/accounts', { provider: 'azure', name: 'Treasury', tenant: 't1', scope: 's1', clientId: 'c1', secret: 'very-secret-value' })).json;
    assert.ok(!(await db.one('SELECT secret FROM mon_cloud_accounts WHERE id = $1', [a.id])).secret.includes('very-secret'), 'sealed');
    assert.ok(!JSON.stringify((await morgan.call('GET', '/api/discovery')).json).includes('very-secret'));
    const sc = await db.one('SELECT id FROM mon_discovery_scans WHERE account_id = $1', [a.id]);
    assert.equal((await morgan.call('POST', `/api/discovery/scans/${sc.id}/run`)).json.found, 1);
    const f = (await morgan.call('GET', '/api/discovery')).json.found.find((x) => x.name === 'gtp-archive');
    assert.equal(f.engine, 'sqlserver'); assert.equal(f.host, 'gtp-archive-sql.database.windows.net'); assert.equal(f.version, 'Azure SQL Database');
    const add = (await morgan.call('POST', `/api/discovery/found/${f.id}/monitor`, { name: 'gtp-archive' })).json;
    assert.equal((await db.one('SELECT dbname FROM mon_targets WHERE id = $1', [add.targetId])).dbname, 'gtp-archive');
    const { syncAzureCosts } = await import('../src/monitor/govern.js');
    assert.equal(await syncAzureCosts('2026-12'), 1);
    assert.equal(Number((await db.one("SELECT amount FROM mon_costs WHERE target_id = $1 AND source = 'azure'", [add.targetId])).amount), 812.5);
    const { awsRdsInstances, sigv4 } = await import('../src/monitor/cloud.js');
    const rds = await awsRdsInstances({ region: 'us-east-1', accessKey: 'AK', secretKey: 'SK' });
    assert.deepEqual([rds[0].engine, rds[0].host, rds[0].port, rds[0].name], ['postgres', 'orders.cluster.rds.amazonaws.com', 5432, 'orders-aurora']);
    assert.match(calls.find((c) => /rds\./.test(c.u)).o.headers.authorization, /^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/us-east-1\/rds\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
    // the same request signed twice at the same moment gives the same signature, and a different key a different one
    const at = new Date('2026-12-13T12:00:00Z'), args = { url: 'https://s3.us-east-1.amazonaws.com/b/k', region: 'us-east-1', service: 's3', accessKey: 'AK', now: at };
    assert.equal(sigv4({ ...args, secretKey: 'S1' }).authorization, sigv4({ ...args, secretKey: 'S1' }).authorization);
    assert.notEqual(sigv4({ ...args, secretKey: 'S1' }).authorization, sigv4({ ...args, secretKey: 'S2' }).authorization);
  } finally { setCloudHttp(null); }
});

test('versions and support: vendor dates, patch level against the estate, and admin-only corrections', async () => {
  const { versionOf } = await import('../src/monitor/estate.js');
  assert.deepEqual(versionOf('sqlserver', { versionFull: 'Microsoft SQL Server 2025 (RTM-CU2) - 17.0.4015.4 (X64)' }), { major: '17', build: '17.0.4015.4', cu: 'RTM-CU2' });
  assert.equal(versionOf('sqlserver', { version: 'SQL Server 12.0.2000.8 (Azure SQL Database)' }).major, 'azure');
  assert.equal(versionOf('postgres', { version: 'PostgreSQL 16.4' }).major, '16');
  assert.equal(versionOf('oracle', { version: 'Oracle Database 19c Enterprise Edition Release 19.0.0.0.0' }).major, '19');
  const info = (v) => JSON.stringify({ version: v, versionFull: v });
  const ids = {};
  for (const [n, e, v] of [['v-2025a', 'sqlserver', 'Microsoft SQL Server 2025 (RTM-CU2) - 17.0.4015.4'], ['v-2025b', 'sqlserver', 'Microsoft SQL Server 2025 (RTM-CU1) - 17.0.4005.7'],
    ['v-2016', 'sqlserver', 'Microsoft SQL Server 2016 (SP3) - 13.0.6300.2'], ['v-pg13', 'postgres', 'PostgreSQL 13.16'], ['v-pg17', 'postgres', 'PostgreSQL 17.2']]) {
    const t = await mk(n, { engine: e });
    ids[n] = t.id;
    await db.q("INSERT INTO mon_snapshots (target_id, kind, data) VALUES ($1, 'info', $2)", [t.id, info(v)]);
  }
  const V = (await diego.call('GET', '/api/versions')).json;
  const by = Object.fromEntries(V.items.map((x) => [x.name, x]));
  assert.equal(by['v-2025a'].status, 'supported'); assert.equal(by['v-2025a'].product, 'SQL Server 2025');
  assert.equal(by['v-2025b'].behind, true, 'an older build than the newest 2025 in the estate'); assert.equal(by['v-2025a'].behind, false);
  assert.equal(by['v-2016'].status, 'unsupported', 'extended support ended July 2026');
  assert.equal(by['v-pg13'].status, 'unsupported'); assert.equal(by['v-pg17'].status, 'supported');
  assert.equal((await morgan.call('PUT', '/api/versions/lifecycle', { engine: 'postgres', major: '17', name: 'PostgreSQL 17', mainstreamEnd: '2027-01-01', extendedEnd: '2027-01-01' })).status, 403, 'admins only');
  assert.equal((await alex.call('PUT', '/api/versions/lifecycle', { engine: 'postgres', major: '17', name: 'PostgreSQL 17', mainstreamEnd: '2027-01-01', extendedEnd: '2027-01-01' })).status, 200);
  assert.equal((await diego.call('GET', '/api/versions')).json.items.find((x) => x.name === 'v-pg17').status, 'ending');
});

test('jobs and structure, read with the monitoring login from real PostgreSQL and MariaDB', async () => {
  const { extras } = await import('../src/monitor/collectors/extras.js');
  const pg = (await import('pg')).default;
  const cl = new pg.Client({ host: url.hostname || 'localhost', port: Number(url.port || 5432), database: url.pathname.slice(1), user: 'hex_monitor', password: 'Monitor-pass-2026' });
  await cl.connect();
  const ex = await extras('postgres', cl, null);
  await cl.end();
  assert.equal(ex.jobs, undefined, 'no pg_cron here');
  assert.ok(ex.schema.tables['public.mon_targets'], 'the structure, as the monitoring login sees it');
  assert.match(ex.schema.tables['public.mon_targets'].cols.name, /text not null/);
  assert.ok(Object.values(ex.schema.tables['public.mon_targets'].idx).some((d) => /UNIQUE/.test(d)));
  // the next check within the hour doesn't read the structure again
  assert.equal((await extras('postgres', { query: async () => ({ rows: [{ ok: false }] }) }, ex.prev)).schema, undefined);
  // MariaDB, if it's running here
  try {
    const my = await import('../src/monitor/collectors/mysql.js');
    const c = await my.connect({ host: '127.0.0.1', port: 3306, username: 'hex_monitor', dbname: 'shop', ssl: 'disable' }, 'mon-pass-1');
    const ex2 = await extras('mysql', c, null);
    await c.end();
    assert.ok(Object.keys(ex2.schema.tables).some((k) => k.startsWith('shop.')), JSON.stringify(Object.keys(ex2.schema.tables)));
  } catch (e) { if (!/ECONNREFUSED|Access denied/.test(e.message)) throw e; }
});

test('jobs: failing and long-running jobs open incidents; ETL tools report runs with the jobs secret', async () => {
  const t = await mk('jobs-db', { engine: 'sqlserver' });
  const { storeJobs } = await import('../src/monitor/estate.js');
  const now = Date.now();
  const runs = [];
  for (let i = 10; i >= 1; i--) runs.push({ source: 'sqlagent', name: 'Nightly load', started: new Date(now - i * D), ended: new Date(now - i * D + 600e3), status: 'succeeded', durationSec: 600 });
  runs.push({ source: 'sqlagent', name: 'Nightly load', started: new Date(now - 50 * 60e3), ended: null, status: 'running', durationSec: null });
  runs.push({ source: 'sqlagent', name: 'BIC refresh', started: new Date(now - 30 * H), ended: new Date(now - 30 * H + 300e3), status: 'failed', durationSec: 300, message: 'file not found' });
  const m = await storeJobs(t, { jobs: [{ source: 'sqlagent', name: 'Nightly load', schedule: 'Daily' }, { source: 'sqlagent', name: 'BIC refresh', schedule: 'Weekly' }], runs });
  assert.deepEqual(m, { jobs_failing: 1, jobs_long: 1 });
  const { evaluate } = await import('../src/monitor/index.js');
  await evaluate(t, m, new Date(), null, null, { quiet: true });
  assert.equal((await db.one("SELECT count(*)::int AS n FROM mon_incidents WHERE target_id = $1 AND metric IN ('jobs_failing', 'jobs_long') AND status <> 'resolved'", [t.id])).n, 2);
  const J = (await diego.call('GET', `/api/jobs?target=${t.id}`)).json;
  assert.equal(J.items.find((j) => j.name === 'BIC refresh').state, 'failed'); assert.equal(J.items.find((j) => j.name === 'Nightly load').state, 'long');
  assert.equal(J.items.find((j) => j.name === 'Nightly load').avgSec, 600);
  // the run that was running finishes: replaced, not duplicated
  await storeJobs(t, { runs: [{ source: 'sqlagent', name: 'Nightly load', started: runs.at(-2).started, ended: new Date(), status: 'succeeded', durationSec: 3000 }] });
  assert.equal((await db.one("SELECT count(*)::int AS n FROM mon_job_runs r JOIN mon_jobs j ON j.id = r.job_id WHERE j.name = 'Nightly load' AND r.status = 'running'")).n, 0);
  // the hook
  const hook = (body, token) => app.inject({ method: 'POST', url: '/api/hooks/job', payload: body, headers: token ? { authorization: `Bearer ${token}` } : {} });
  delete process.env.JOBS_WEBHOOK_SECRET; delete process.env.DEPLOY_WEBHOOK_SECRET;
  assert.equal((await hook({ database: 'jobs-db', job: 'ADF export', status: 'failed', startedAt: new Date() })).statusCode, 401);
  process.env.JOBS_WEBHOOK_SECRET = 'jobs-secret-123';
  try {
    assert.equal((await hook({ database: 'jobs-db', job: 'ADF export', status: 'failed', startedAt: new Date() }, 'wrong-secret-12')).statusCode, 401);
    assert.equal((await hook({ database: 'nope', job: 'x', status: 'failed', startedAt: new Date() }, 'jobs-secret-123')).statusCode, 404);
    assert.equal((await hook({ database: 'jobs-db', job: 'ADF export', status: 'failed', startedAt: new Date(now - 60e3), endedAt: new Date(), message: 'Copy activity failed' }, 'jobs-secret-123')).statusCode, 200);
    const j = await db.one("SELECT * FROM mon_jobs WHERE name = 'ADF export'");
    assert.equal(j.source, 'push');
  } finally { delete process.env.JOBS_WEBHOOK_SECRET; }
});

test('services and availability: downtime from outages, planned work left out, monthly; status pages show no internal detail', async () => {
  const a = await mk('svc-a', { tags: ['SOX'] }), b = await mk('svc-b');
  const now = new Date();
  const month = now.toISOString().slice(0, 7);
  const dayStart = new Date(Math.max(new Date(`${month}-01T00:00:00Z`).getTime() + 6 * H, now.getTime() - 3 * D));
  const outage = async (t, startMs, mins) => db.q("INSERT INTO mon_incidents (target_id, title, metric, severity, status, opened_at, last_seen, resolved_at) VALUES ($1, 'x is down', 'up', 'critical', 'resolved', $2, $3, $3)",
    [t.id, new Date(startMs), new Date(startMs + mins * 60e3)]);
  await outage(a, dayStart.getTime(), 30);
  await outage(b, dayStart.getTime() + 20 * 60e3, 20);  // overlaps a's last 10 minutes
  const all = (await morgan.call('POST', '/api/services', { name: 'Payments', targetIds: [a.id, b.id], needs: 'all', statusPage: 'public' })).json;
  const any = (await morgan.call('POST', '/api/services', { name: 'Reporting', targetIds: [a.id, b.id], needs: 'any', statusPage: 'internal' })).json;
  assert.equal((await priya.call('POST', '/api/services', { name: 'x' })).status, 403);
  const A1 = (await diego.call('GET', `/api/services/${all.id}/availability?month=${month}`)).json.report;
  assert.equal(A1.downMin, 40, 'either down: 30 + the 10 minutes after'); assert.equal(A1.outages, 1);
  const A2 = (await diego.call('GET', `/api/services/${any.id}/availability?month=${month}`)).json.report;
  assert.equal(A2.downMin, 10, 'both down at once');
  // planned maintenance over the outage doesn't count against availability
  await db.q("INSERT INTO mon_maint (title, target_ids, starts_at, minutes, status) VALUES ('Patch', $1, $2, 15, 'approved')", [[a.id], new Date(dayStart.getTime())]);
  const A3 = (await diego.call('GET', `/api/services/${all.id}/availability?month=${month}`)).json.report;
  assert.equal(A3.downMin, 25); assert.equal(A3.plannedMin, 15);
  assert.ok(A3.pct < 100 && A3.pct > 99);
  // the public page: no sign-in, no database names
  const slug = (await db.one('SELECT slug FROM mon_services WHERE id = $1', [all.id])).slug;
  await priya.call('POST', `/api/services/${all.id}/updates`, { state: 'monitoring', impact: 'degraded', text: 'Files from one ERP are slower than usual; <b>nothing</b> lost.' });
  const html = await app.inject({ method: 'GET', url: `/status/${slug}` });
  assert.equal(html.statusCode, 200); assert.match(html.headers['content-type'], /text\/html/);
  assert.match(html.body, /Payments/); assert.doesNotMatch(html.body, /svc-a|svc-b/);
  assert.match(html.body, /&lt;b&gt;nothing&lt;\/b&gt;/, 'what people write is escaped');
  const j = (await app.inject({ method: 'GET', url: `/api/public/status/${slug}` })).json();
  assert.doesNotMatch(JSON.stringify(j), /svc-a|svc-b|target/);
  const internalSlug = (await db.one('SELECT slug FROM mon_services WHERE id = $1', [any.id])).slug;
  assert.equal(internalSlug, null, 'internal pages have no public address');
  assert.equal((await app.inject({ method: 'GET', url: '/status/not-a-page' })).statusCode, 404);
  const S = (await diego.call('GET', '/api/status')).json;
  assert.deepEqual(S.services.map((s) => s.name).sort(), ['Payments', 'Reporting']);
});

// ======================================================================= govern and share
test('schema history: tables, columns and indexes compared hour to hour, with a marker on the charts', async () => {
  const t = await mk('schema-db');
  const { schemaDiff } = await import('../src/monitor/govern.js');
  const before = { hash: 'a', tables: { 'p.pay': { cols: { id: 'int not null', note: 'nvarchar(140)' }, idx: { pk: 'UNIQUE (id)' } }, 'p.old': { cols: { x: 'int' }, idx: {} } } };
  const after = { hash: 'b', tables: { 'p.pay': { cols: { id: 'int not null', note: 'nvarchar(70)', ref: 'char(30)' }, idx: { pk: 'UNIQUE (id)', ix_ref: '(ref)' } }, 'p.new': { cols: { y: 'int' }, idx: {} } } };
  const c = await schemaDiff(t, new Date(), before, after);
  assert.deepEqual(c.map((x) => x.kind).sort(), ['column_added', 'column_changed', 'index_added', 'table_added', 'table_dropped']);
  assert.equal(c.find((x) => x.kind === 'column_changed').detail, 'nvarchar(140) → nvarchar(70)');
  assert.deepEqual(await schemaDiff(t, new Date(), after, { ...after }), [], 'same hash, nothing to do');
  const ev = await db.one("SELECT * FROM mon_events WHERE target_id = $1 AND kind = 'schema'", [t.id]);
  assert.match(ev.title, /1 table added, 1 table dropped, 1 column added, 1 column changed, 1 index added/);
  const S = (await diego.call('GET', `/api/schema/${t.id}`)).json;
  assert.equal(S.changes.length, 5);
  assert.ok((await diego.call('GET', '/api/schema')).json.recent.some((r) => r.db === 'schema-db'));
  // through record(): the hourly snapshot is compared with the one before
  const { record } = await import('../src/monitor/index.js');
  const res = (tables) => ({ metrics: { up: 1 }, responseMs: 5, snapshots: { info: {}, schema: { hash: JSON.stringify(tables).length + 'h', tables } }, prev: {} });
  await record(t, new Date(), 5, res({ 'p.a': { cols: { x: 'int' }, idx: {} } }), null, { quiet: true });
  await record(t, new Date(), 5, res({ 'p.a': { cols: { x: 'int', y: 'int' }, idx: {} } }), null, { quiet: true });
  assert.ok(await db.one("SELECT 1 FROM mon_schema_changes WHERE target_id = $1 AND object = 'p.a.y'", [t.id]));
});

test('compliance: privilege changes and who reviewed them, self-approved changes, CSV safe for spreadsheets, sign-off', async () => {
  const t = await db.one("SELECT * FROM mon_targets WHERE name = 'svc-a'");
  const users = Object.fromEntries((await db.many('SELECT id, email FROM users')).map((u) => [u.email.split('@')[0], u.id]));
  await db.q("INSERT INTO mon_security (target_id, at, kind, severity, title, detail) VALUES ($1, now() - interval '2 days', 'privilege', 'warning', 'svc_etl added to db_owner', '=HYPERLINK(\"http://x\")')", [t.id]);
  await db.q("INSERT INTO mon_security (target_id, at, kind, severity, title, detail, reviewed_at, reviewed_by) VALUES ($1, now() - interval '3 days', 'superuser', 'critical', 'New sysadmin', '', now(), $2)", [t.id, users['morgan.lee']]);
  await db.q("INSERT INTO mon_fixes (target_id, kind, sql, status, requested_by, decided_by, decided_at, requested_at) VALUES ($1, 'analyze', 'ANALYZE x', 'done', $2, $2, now(), now() - interval '1 day')", [t.id, users['ravi.shah']]);
  const from = new Date(Date.now() - 7 * D).toISOString().slice(0, 10), to = new Date().toISOString().slice(0, 10);
  assert.equal((await diego.call('GET', `/api/compliance?framework=SOX&from=${from}&to=${to}`)).status, 403, 'for analysts and DBAs');
  const R = (await priya.call('GET', `/api/compliance?framework=SOX&from=${from}&to=${to}`)).json.report;
  assert.deepEqual(R.databases.map((d) => d.name), ['svc-a'], 'the databases tagged SOX');
  assert.equal(R.summary.privilegeChanges, 2); assert.equal(R.summary.unreviewed, 1);
  assert.ok(R.findings.some((f) => /not reviewed/.test(f.text))); assert.ok(R.findings.some((f) => /approved by the person who asked/.test(f.text)));
  const csv = await priya.call('GET', `/api/compliance/csv?framework=SOX&from=${from}&to=${to}&part=privileges`);
  assert.match(csv.headers['content-type'], /text\/csv/);
  const text = csv.raw.toString();
  assert.match(text, /"'=HYPERLINK\(""http:\/\/x""\)"/, 'a formula is neutralised');
  assert.equal((await priya.call('POST', '/api/compliance/sign', { framework: 'SOX', from, to, targetIds: [t.id] })).status, 403);
  assert.equal((await morgan.call('POST', '/api/compliance/sign', { framework: 'SOX', from, to, targetIds: [t.id], note: 'Reviewed with audit.' })).status, 200);
  assert.equal((await priya.call('GET', `/api/compliance?framework=SOX&from=${from}&to=${to}`)).json.report.reviews.length, 1);
});

test('cost: entered, computed and pulled; rightsizing hints from 30 days of use', async () => {
  const { hintsFor } = await import('../src/monitor/govern.js');
  const quiet = hintsFor({ engine: 'postgres', options: { storageLimitGb: 1000 } }, { cpu_pct: { avg: 6, p95: 12, hours: 720 }, connections_pct: { avg: 10, p95: 20, hours: 720 }, db_size_bytes: { avg: 200 * 1024 ** 3, p95: 0, hours: 720 } }, 1000);
  assert.deepEqual(quiet.map((h) => h.kind), ['smaller', 'storage']); assert.equal(quiet[0].saving, 400);
  assert.deepEqual(hintsFor({ engine: 'postgres', options: {} }, { host_cpu_pct: { avg: 70, p95: 93, hours: 720 } }, 0).map((h) => h.kind), ['bigger']);
  assert.deepEqual(hintsFor({ engine: 'postgres', options: {} }, { cpu_pct: { avg: 5, p95: 9, hours: 20 } }, 100), [], 'not enough history to say');
  const t = await db.one("SELECT * FROM mon_targets WHERE name = 'svc-a'");
  assert.equal((await priya.call('PUT', `/api/costs/${t.id}`, { month: '2026-12', amount: 900 })).status, 403);
  assert.equal((await morgan.call('PUT', `/api/costs/${t.id}`, { month: '2026-12', amount: 900, detail: 'licence' })).status, 200);
  const C = (await diego.call('GET', '/api/costs?month=2026-12')).json;
  assert.equal(C.items.find((i) => i.name === 'svc-a').total, 900);
  // Snowflake: credits × the contract price
  const sf = await mk('cost-snow', { engine: 'snowflake' });
  for (let h = 0; h < 10; h++) await db.q("INSERT INTO mon_points_hourly (target_id, metric, hour, avg, min, max, n) VALUES ($1, 'credits_per_hour', $2, 2, 2, 2, 12)", [sf.id, new Date(Date.UTC(2026, 11, 1, h))]);
  assert.equal((await diego.call('GET', '/api/costs?month=2026-12')).json.items.find((i) => i.name === 'cost-snow').total, 60, '20 credits at 3 USD');
});

test('mobile push: a device subscribes; critical alerts arrive with an Acknowledge button that works once, by POST, for that person', async () => {
  const pushed = [];
  const gov = await import('../src/monitor/govern.js');
  gov.setPushSender(async (s, payload) => { pushed.push({ s, p: JSON.parse(payload) }); });
  try {
    const k = (await priya.call('GET', '/api/push/key')).json;
    assert.match(k.publicKey, /^[A-Za-z0-9_-]{80,}$/); assert.equal(k.min, 'critical');
    assert.equal((await priya.call('POST', '/api/push/subscribe', { endpoint: 'http://not-https.example/x', keys: { p256dh: 'x'.repeat(30), auth: 'y'.repeat(10) } })).status, 400);
    assert.equal((await priya.call('POST', '/api/push/subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) }, label: 'Pixel' })).status, 200);
    assert.equal((await diego.call('POST', '/api/push/subscribe', { endpoint: 'https://web.push.apple.com/xyz', keys: { p256dh: 'B'.repeat(87), auth: 'a'.repeat(22) } })).status, 200);
    const t = await mk('push-db');
    const users = Object.fromEntries((await db.many('SELECT id, email FROM users')).map((u) => [u.email.split('@')[0], u.id]));
    const inc = await db.one("INSERT INTO mon_incidents (target_id, title, metric, severity) VALUES ($1, 'push-db is down', 'up', 'critical') RETURNING *", [t.id]);
    await gov.deliverPush([users['priya.raman'], users['diego.alvarez']], { event: 'opened', severity: 'critical', title: inc.title, incidentId: inc.id, target: { name: 'push-db' } });
    assert.equal(pushed.length, 2);
    const forPriya = pushed.find((x) => x.s.user_id === users['priya.raman']).p, forDiego = pushed.find((x) => x.s.user_id === users['diego.alvarez']).p;
    assert.ok(forPriya.ack, 'analysts get the button'); assert.equal(forDiego.ack, null, 'viewers can’t acknowledge');
    assert.equal(forPriya.url, `/hex/incidents/${inc.id}`);
    // warnings don't push unless someone asks for them
    await gov.deliverPush([users['priya.raman']], { event: 'opened', severity: 'warning', title: 'meh', incidentId: inc.id });
    assert.equal(pushed.length, 2);
    // the button: never on GET; a forged token fails; the real one acknowledges as Priya, once
    assert.equal((await app.inject({ method: 'GET', url: `/api/push/ack?token=${forPriya.ack}` })).statusCode, 404);
    const [body, sig] = forPriya.ack.split('.');
    const forged = Buffer.from(JSON.stringify({ i: inc.id, u: users['alex.jackson'], e: 9999999999 })).toString('base64url') + '.' + sig;
    assert.equal((await app.inject({ method: 'POST', url: '/api/push/ack', payload: { token: forged } })).statusCode, 401);
    void body;
    assert.equal((await app.inject({ method: 'POST', url: '/api/push/ack', payload: { token: forPriya.ack } })).statusCode, 200);
    const i2 = await db.one('SELECT * FROM mon_incidents WHERE id = $1', [inc.id]);
    assert.equal(i2.status, 'acknowledged'); assert.equal(i2.ack_by, users['priya.raman']);
    assert.equal((await app.inject({ method: 'POST', url: '/api/push/ack', payload: { token: forPriya.ack } })).json().already, 'acknowledged');
    // gone from the phone's push service: forgotten
    gov.setPushSender(async () => { throw Object.assign(new Error('Gone'), { statusCode: 410 }); });
    await gov.deliverPush([users['priya.raman']], { event: 'test', severity: 'critical', title: 'x' });
    assert.equal((await priya.call('GET', '/api/push/key')).json.devices.length, 0);
  } finally { gov.setPushSender(null); }
});

test('team spaces: switch to a team’s space; a restricted team only ever sees its own databases, rules and boards', async () => {
  const g = await db.one("INSERT INTO user_groups (name) VALUES ('Treasury Systems') RETURNING id");
  const users = Object.fromEntries((await db.many('SELECT id, email FROM users')).map((u) => [u.email.split('@')[0], u.id]));
  await db.q('INSERT INTO user_group_members (group_id, user_id) VALUES ($1, $2), ($1, $3)', [g.id, users['lena.fischer'], users['ravi.shah']]);
  const mine = await mk('team-gtp'), other = await mk('team-orders');
  await db.q('UPDATE mon_targets SET owner_group = $2 WHERE id = $1', [mine.id, g.id]);
  await db.q("INSERT INTO mon_incidents (target_id, title, metric, severity) VALUES ($1, 'orders thing', 'up', 'warning'), ($2, 'gtp thing', 'up', 'warning')", [other.id, mine.id]);
  await morgan.call('POST', '/api/monitor/rules', { name: 'Treasury only', metric: 'response_ms', op: '>', threshold: 999, teamId: g.id });
  // switching space (not restricted): only that team's databases on the overview, but other pages still open
  assert.equal((await ravi.call('PUT', '/api/me/space', { space: g.id })).status, 200);
  const ov = (await ravi.call('GET', '/api/monitor/overview')).json;
  assert.deepEqual(ov.targets.map((t) => t.name), ['team-gtp']);
  assert.equal((await ravi.call('GET', `/api/monitor/targets/${other.id}`)).status, 200, 'a space narrows the view; it doesn’t lock anything');
  assert.ok((await ravi.call('GET', '/api/monitor/rules')).json.some((r) => r.name === 'Treasury only'));
  assert.ok(!(await morgan.call('GET', '/api/monitor/rules')).json.some((r) => r.name === 'Treasury only') === false, 'everyone else sees all rules too');
  await ravi.call('PUT', '/api/me/space', { space: null });
  // restricted: Lena (a viewer in the team) sees only the team's databases everywhere
  assert.equal((await morgan.call('PUT', `/api/spaces/${g.id}`, { restricted: true })).status, 403, 'admins only');
  assert.equal((await alex.call('PUT', `/api/spaces/${g.id}`, { restricted: true, colour: '#2f8f6b' })).status, 200);
  const names = (await lena.call('GET', '/api/monitor/targets')).json.map((t) => t.name);
  assert.deepEqual(names, ['team-gtp']);
  assert.equal((await lena.call('GET', `/api/monitor/targets/${other.id}`)).status, 404);
  const inc = (await lena.call('GET', '/api/monitor/incidents?status=all')).json.items;
  assert.ok(inc.every((i) => i.target.name === 'team-gtp') && inc.length >= 1);
  const orderInc = await db.one("SELECT id FROM mon_incidents WHERE title = 'orders thing'");
  assert.equal((await lena.call('GET', `/api/monitor/incidents/${orderInc.id}`)).status, 404);
  assert.equal((await lena.call('GET', `/api/search?q=thing&range=1h`)).json.items.every((x) => x.db === 'team-gtp'), true);
  assert.equal((await lena.call('PUT', '/api/me/space', { space: null })).status, 200);
  const og = await db.one("INSERT INTO user_groups (name) VALUES ('Other team') RETURNING id");
  assert.equal((await lena.call('PUT', '/api/me/space', { space: og.id })).status, 403);
  const S = (await lena.call('GET', '/api/spaces')).json;
  assert.equal(S.restricted, true); assert.deepEqual(S.teams.map((t) => t.name), ['Treasury Systems']);
  // boards: a team board shows in its space; a restricted member doesn't see other shared boards
  await morgan.call('POST', '/api/dashboards', { name: 'Everyone', shared: true, tiles: [] });
  await morgan.call('POST', '/api/dashboards', { name: 'GTP board', shared: true, tiles: [], teamId: g.id });
  assert.deepEqual((await lena.call('GET', '/api/dashboards')).json.map((d) => d.name), ['GTP board']);
  assert.ok((await diego.call('GET', '/api/dashboards')).json.some((d) => d.name === 'Everyone'));
  assert.equal((await diego.call('POST', '/api/dashboards', { name: 'x', teamId: g.id })).status, 403, 'only into your own team');
});
