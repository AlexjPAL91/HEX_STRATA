// The Hex agent, end to end: Hex listens on a real port, the real agent connects with its token, checks a real
// PostgreSQL through a login kept in its own config, sends host readings and parsed log lines.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setup, signIn } from './helpers.js';

let app, base, morgan, diego, db, agentId, token, tid, cfg, logFile, agent;
before(async () => {
  ({ app } = await setup());
  db = await import('../src/db.js');
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${app.server.address().port}`;
  morgan = await signIn(app, 'morgan.lee@strata.example');
  diego = await signIn(app, 'diego.alvarez@strata.example');
  await db.q("DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hex_monitor') THEN CREATE ROLE hex_monitor WITH LOGIN PASSWORD 'Monitor-pass-2026'; END IF; END $$");
  await db.q('GRANT pg_monitor TO hex_monitor');
});
after(async () => { agent?.stop(); await app.close(); await db.pool.end(); });

test('the agent copy of the PostgreSQL collector is the server’s', () => {
  const a = fs.readFileSync(new URL('../../agent/src/collectors/postgres.js', import.meta.url), 'utf8');
  const s = fs.readFileSync(new URL('../src/monitor/collectors/postgres.js', import.meta.url), 'utf8');
  assert.equal(a, s, 'copy server/src/monitor/collectors/postgres.js to agent/src/collectors/ after changing it');
});

test('add an agent: the token is shown once, with a config to start from', async () => {
  assert.equal((await diego.call('POST', '/api/monitor/agents', { name: 'x' })).status, 403);
  const r = (await morgan.call('POST', '/api/monitor/agents', { name: 'dc1-agent', note: 'Plant network' })).json;
  agentId = r.agent.id; token = r.token;
  assert.match(token, /^hexa_/); assert.equal(r.agent.status, 'never');
  assert.match(r.config, /"token": "hexa_/);
  assert.ok(!JSON.stringify((await morgan.call('GET', `/api/monitor/agents/${agentId}`)).json).includes(token), 'never shown again');
  const t = (await morgan.call('POST', '/api/monitor/targets', { name: 'plant-db', engine: 'postgres', mode: 'agent', agentId, interval: 60 })).json;
  tid = t.id; assert.equal(t.agentId, agentId); assert.equal(t.state, 'unknown', 'Hex doesn’t try to reach it itself');
  const zip = await morgan.call('GET', '/api/monitor/agents/download');
  assert.equal(zip.status, 200); assert.equal(zip.headers['content-type'], 'application/zip'); assert.ok(zip.raw.length > 2000);
});

test('the agent says hello, checks its database, and sends host readings and log lines', async () => {
  const url = new URL(process.env.DATABASE_URL);
  logFile = path.join(os.tmpdir(), `hex-agent-test-${process.pid}.log`);
  fs.writeFileSync(logFile, '2026-01-01 00:00:00 UTC [1] LOG:  old line before the agent started\n');
  cfg = { hexUrl: base, token, interval: 60, host: true, diskPath: os.tmpdir(),
    databases: [{ target: 'plant-db', url: `postgres://hex_monitor:Monitor-pass-2026@${url.hostname || 'localhost'}:${url.port || 5432}${url.pathname}` }, { target: 'not-in-hex', url: 'postgres://x@localhost/x' }],
    logs: [{ target: 'plant-db', path: logFile }] };
  const { createAgent } = await import('../../agent/src/agent.js');
  const lines = [];
  agent = createAgent(cfg, { log: (m) => lines.push(m) });
  const h = await agent.hello();
  assert.deepEqual(h.targets.map((t) => t.name), ['plant-db']); assert.deepEqual(h.unknown, ['not-in-hex']);
  await agent.cycle();
  const t = await db.one('SELECT state, last_error FROM mon_targets WHERE id = $1', [tid]);
  assert.equal(t.state, 'up', t.last_error);
  const pts = await db.many('SELECT DISTINCT metric FROM mon_points WHERE target_id = $1', [tid]);
  for (const m of ['up', 'connections', 'db_load', 'host_cpu_pct', 'host_mem_pct', 'host_disk_pct']) assert.ok(pts.some((p) => p.metric === m), `has ${m}`);
  // new log lines: an error with its statement, a slow statement, and ordinary LOG noise that's dropped
  fs.appendFileSync(logFile, [
    '2026-12-12 10:00:01.123 UTC [4242] orders_app@orders ERROR:  deadlock detected',
    '2026-12-12 10:00:01.123 UTC [4242] orders_app@orders DETAIL:  Process 4242 waits for ShareLock on transaction 991; blocked by process 4243.',
    '2026-12-12 10:00:01.124 UTC [4242] orders_app@orders STATEMENT:  UPDATE orders SET status = $1 WHERE id = $2',
    '2026-12-12 10:00:02.000 UTC [4250] LOG:  duration: 5321.402 ms  statement: SELECT * FROM big_table',
    '2026-12-12 10:00:03.000 UTC [4251] LOG:  connection authorized: user=x database=y',
    '2026-12-12 10:00:04.000 UTC [4252] FATAL:  password authentication failed for user "report_ro"', ''].join('\n'));
  assert.equal(await agent.sendLogs(), 3);
  const L = (await morgan.call('GET', `/api/monitor/targets/${tid}/logs?range=7d`)).json;
  assert.equal(L.items.length, 3);
  const dl = L.items.find((x) => /deadlock/.test(x.message));
  assert.equal(dl.level, 'ERROR'); assert.equal(dl.user, 'orders_app'); assert.match(dl.detail, /STATEMENT: UPDATE orders/);
  assert.equal(L.items.find((x) => x.level === 'SLOW').durationMs, 5321.402);
  assert.ok(L.top.length >= 3);
  const A = (await diego.call('GET', `/api/monitor/agents/${agentId}`)).json;
  assert.equal(A.status, 'online'); assert.equal(A.version, '1.0.0');
  assert.deepEqual(A.reported.databases.map((d) => d.target), ['plant-db', 'not-in-hex']);
  assert.equal(A.reported.logs[0].path, logFile);
  assert.ok(A.stats.reports >= 1 && A.stats.logLines === 3);
  assert.ok(A.activity.some((x) => x.kind === 'hello') && A.activity.some((x) => x.kind === 'error' && /not-in-hex/.test(x.message)), 'says what it can’t match');
  assert.ok(A.host?.cpus > 0);
});

test('the agent runs approved fixes with its fix login, and says when it has none', async () => {
  const priya = await signIn(app, 'priya.raman@strata.example'), alex = await signIn(app, 'alex.jackson@strata.example');
  const ask = async () => (await priya.call('POST', '/api/monitor/fixes', { targetId: tid, kind: 'analyze', params: { table: 'users' } })).json.id;
  const f1 = await ask();
  assert.equal((await alex.call('POST', `/api/monitor/fixes/${f1}/approve`)).json.status, 'approved', 'left for the agent');
  assert.equal(await agent.runFixes(), 0);
  assert.match((await db.one('SELECT status, result FROM mon_fixes WHERE id = $1', [f1])).result, /no fix login for plant-db/);
  cfg.databases[0].fixUrl = process.env.DATABASE_URL;
  const f2 = await ask();
  await alex.call('POST', `/api/monitor/fixes/${f2}/approve`);
  assert.equal(await agent.runFixes(), 1);
  const r = await db.one('SELECT status, result FROM mon_fixes WHERE id = $1', [f2]);
  assert.equal(r.status, 'done'); assert.match(r.result, /ANALYZE/);
});

test('a database the agent can’t reach is down; a rotated token locks the old one out', async () => {
  cfg.databases[0].url = 'postgres://hex_monitor:wrong@127.0.0.1:5999/nothing';
  await agent.checkDatabases();
  assert.equal((await db.one('SELECT state FROM mon_targets WHERE id = $1', [tid])).state, 'down');
  assert.ok((await db.one("SELECT 1 AS x FROM mon_incidents WHERE target_id = $1 AND metric = 'up' AND status = 'open'", [tid])), 'the down rule fired');
  const r = (await morgan.call('POST', `/api/monitor/agents/${agentId}/token`)).json;
  assert.notEqual(r.token, token);
  await assert.rejects(() => agent.hello(), /isn’t recognised/);
  const off = await fetch(`${base}/api/agent/report`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${r.token}` }, body: JSON.stringify({ targetId: 999999, error: 'x' }) });
  assert.equal(off.status, 403, 'an agent can only report on its own databases');
  fs.rmSync(logFile, { force: true });
});
