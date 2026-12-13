// SQL Server, Oracle, MySQL, MongoDB and Snowflake collectors.
// MySQL runs against a real MariaDB when MYSQL_TEST_HOST is set (default 127.0.0.1:3306, logins hex_monitor / hex_fix); the others
// run against stand-ins that answer each query the way the real system views do, since their servers can't run here.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import net from 'node:net';
import fs from 'node:fs';
import { setup, signIn } from './helpers.js';
import * as sqlserver from '../src/monitor/collectors/sqlserver.js';
import * as oracle from '../src/monitor/collectors/oracle.js';
import * as mongodb from '../src/monitor/collectors/mongodb.js';
import * as snowflake from '../src/monitor/collectors/snowflake.js';
import { fixSql } from '../src/monitor/automate.js';
import { postureOf } from '../src/monitor/governance.js';

test('the agent’s copies of the collectors are Hex’s', () => {
  for (const f of ['common', 'sqlserver', 'oracle', 'mysql', 'mongodb', 'snowflake']) {
    const a = fs.readFileSync(new URL(`../../agent/src/collectors/${f}.js`, import.meta.url), 'utf8');
    const s = fs.readFileSync(new URL(`../src/monitor/collectors/${f}.js`, import.meta.url), 'utf8');
    assert.equal(a, s, `copy server/src/monitor/collectors/${f}.js to agent/src/collectors/ after changing it`);
  }
});

test('security checks give each engine its own fix', () => {
  const roles = ['a', 'b', 'c'].map((name) => ({ name, super: true, login: true }));
  const pg = postureOf({ ssl: 'off' }, roles), my = postureOf({ ssl: 'off' }, roles, 'mysql'), ms = postureOf({}, roles, 'sqlserver');
  assert.match(pg.find((c) => c.id === 'ssl').fix, /ALTER SYSTEM SET ssl/);
  assert.match(my.find((c) => c.id === 'ssl').fix, /my\.cnf/); assert.doesNotMatch(my.find((c) => c.id === 'supers').fix, /NOSUPERUSER/);
  assert.match(ms.find((c) => c.id === 'supers').fix, /sysadmin/);
});

/** An adapter that answers SQL by the first pattern that matches it; anything else returns no rows. */
const fake = (routes) => { const seen = []; return { seen, query: async (sql) => { seen.push(sql); for (const [re, rows] of routes) if (re.test(sql)) return typeof rows === 'function' ? rows(sql) : rows; return []; }, end: async () => {} }; };
const ago = (s) => new Date(Date.now() - s * 1000);

test('SQL Server: counters become rates; blocking, backups, Always On, files and SQL Server’s own index wishes', async () => {
  let batches = 10_000;
  const c = fake([
    [/@@VERSION/, [{ version: 'Microsoft SQL Server 2022 (RTM) - 16.0.1000.6\nCopyright', pv: '16.0.1000.6', edition: 'Enterprise Edition', ee: 3, db: 'Sales', spid: 55, max_conns: 32767, size: 5e9, data_used: 3e9, recovery: 'FULL' }]],
    [/dm_os_sys_info/, [{ s: ago(86400 * 3), cpus: 8 }]],
    [/FROM sys\.dm_exec_requests r JOIN/, [{ session_id: 61, status: 'suspended', wait_type: 'LCK_M_X', usr: 'app', app: 'orders-api', qid: '0xABC', query: 'UPDATE dbo.orders SET status = @p1' }]],
    [/FROM sys\.dm_exec_sessions s LEFT JOIN sys\.dm_exec_connections/, [
      { pid: 60, db: 'Sales', usr: 'etl', app: 'SSIS', client: '10.0.0.5', status: 'sleeping', rstatus: null, open_tx: 1, idle_sec: 600, xact_sec: 640, query: 'BEGIN TRAN; UPDATE dbo.orders …' },
      { pid: 61, db: 'Sales', usr: 'app', app: 'orders-api', client: '10.0.0.9', status: 'running', rstatus: 'suspended', wait_type: 'LCK_M_X', wait_resource: 'KEY: 7:7205759', blocker: 60, query_sec: 42, open_tx: 1, xact_sec: 42, query: 'UPDATE dbo.orders SET status = @p1' }]],
    [/COUNT\(\*\) AS n FROM sys\.dm_exec_sessions/, [{ n: 40 }]],
    [/dm_os_performance_counters/, () => [{ n: 'Batch Requests/sec', i: '', v: batches }, { n: 'Transactions/sec', i: 'Sales', v: batches / 2 }, { n: 'Page life expectancy', i: '', v: 1200 },
      { n: 'Buffer cache hit ratio', i: '', v: 990 }, { n: 'Buffer cache hit ratio base', i: '', v: 1000 }, { n: 'Number of Deadlocks/sec', i: '_Total', v: 3 }, { n: 'Percent Log Used', i: 'Sales', v: 93 }]],
    [/dm_exec_query_stats/, [{ id: '0xABC', calls: 500, total_ms: 9000, rows: 500, lreads: 1000, preads: 10, query: 'UPDATE dbo.orders SET status = @p1' }]],
    [/dm_hadr_database_replica_states/, [{ ag: 'ag1', name: 'SQL1', role: 'PRIMARY', is_local: true, state: 'SYNCHRONIZED', health: 'HEALTHY', mode: 'SYNCHRONOUS_COMMIT' },
      { ag: 'ag1', name: 'SQL2', role: 'SECONDARY', is_local: false, state: 'SYNCHRONIZING', health: 'HEALTHY', lag: 12, send_kb: 4, redo_kb: 8, mode: 'ASYNCHRONOUS_COMMIT' }]],
    [/MAX\(backup_finish_date\)/, [{ type: 'D', last: ago(30 * 3600) }, { type: 'L', last: ago(600) }]],
    [/TOP 12 CASE type/, [{ kind: 'Log', finished: ago(600), size: 1e6, took: 2, device: 'https://backups/log1.trn' }]],
    [/FROM sys\.database_files`?$|physical_name AS path/, [{ name: 'Sales', kind: 'ROWS', path: 'D:\\data\\Sales.mdf', size: 4e9, used: 3e9, max: null, growth: '256 MB' }, { name: 'Sales_log', kind: 'LOG', path: 'L:\\Sales_log.ldf', size: 1e9, used: 9.3e8, max: 2e9, growth: '10%' }]],
    [/dm_db_missing_index_details/, [{ schema: 'dbo', table: 'orders', eq: '[customer_id]', ineq: '[created_at]', inc: '[status], [total]', uses: 1800, impact: 87.5, cost: 40 }]],
    [/sys\.indexes i JOIN/, [{ schema: 'dbo', table: 'orders', name: 'ix_orders_old', uq: false, pk: false, scans: 0, size: 64 * 2 ** 20, cols: 'legacy_code' }]],
  ]);
  const r1 = await sqlserver.collect(c, null);
  batches += 6000;
  const r2 = await sqlserver.collect(c, { ...r1.prev, at: r1.prev.at - 60_000 });
  const m = r2.metrics;
  assert.ok(Math.abs(m.queries_per_sec - 100) < 5, `6000 batches in ~60 s is ~100 a second (got ${m.queries_per_sec})`);
  assert.equal(m.cache_hit_pct, 99); assert.equal(m.page_life_sec, 1200); assert.equal(m.log_used_pct, 93);
  assert.equal(m.blocked_sessions, 1); assert.equal(m.idle_in_tx, 1); assert.equal(m.replication_lag_sec, 12); assert.equal(m.replicas, 1);
  assert.ok(m.backup_full_age_sec > 29 * 3600 && m.backup_log_age_sec < 700);
  const L = r2.snapshots.locks;
  assert.equal(L.blockers[0].pid, 60); assert.equal(L.blockers[0].state, 'idle in transaction'); assert.equal(L.blocked[0].blockedBy[0], 60);
  assert.equal(r2.ash.waits.Lock > 0, true, 'LCK_M_* waits count as Lock');
  assert.equal(r2.snapshots.backups.facts.find((f) => f.label === 'Last full').status, 'bad', 'over 26 hours');
  assert.equal(r2.snapshots.engine.panels[0].title, 'Database files'); assert.equal(r2.snapshots.engine.panels[0].rows[1][1], 'Log');
  assert.deepEqual(r1.snapshots.indexes.missing[0].columns, ['customer_id', 'created_at']); assert.deepEqual(r1.snapshots.indexes.missing[0].include, ['status', 'total']);
  assert.equal(r2.snapshots.indexes, undefined, 'slow snapshots wait 10 minutes');
  assert.equal(r1.snapshots.queries.available, true);
  assert.ok(c.seen.every((s) => !/\bKILL\b|UPDATE STATISTICS|INSERT|DELETE FROM/i.test(s)), 'the monitor only reads');
});

test('Oracle: tablespaces, Data Guard standby lag, RMAN history and blocking with serial numbers', async () => {
  const c = fake([
    [/FROM v\$instance i, v\$database d/, [{ banner: 'Oracle Database 19c Enterprise Edition', version: '19.21.0.0.0', instance_name: 'ORCL', startup_time: ago(86400), name: 'ORCL', database_role: 'PHYSICAL STANDBY',
      open_mode: 'READ ONLY WITH APPLY', log_mode: 'ARCHIVELOG', force_logging: 'YES', flashback_on: 'NO', con: 'SALESPDB', processes: '300', size_bytes: 2e10 }]],
    [/s\.status = 'ACTIVE' AND s\.wait_class <> 'Idle'/, [{ sid: 101, state: 'WAITING', wait_class: 'User I/O', event: 'db file sequential read', usr: 'APP', qid: 'a1b2c3', query: 'SELECT * FROM orders WHERE id = :1' }]],
    [/s\.serial# AS serial/, [{ pid: 90, serial: 4411, usr: 'BATCH', status: 'INACTIVE', wait_class: 'Idle', last_call_et: 900, xact_sec: 950, query: 'UPDATE stock SET qty = qty - 1' },
      { pid: 101, serial: 77, usr: 'APP', status: 'ACTIVE', state: 'WAITING', wait_class: 'Application', event: 'enq: TX - row lock contention', blocker: 90, last_call_et: 30, xact_sec: 30, query: 'UPDATE stock SET qty = 0' }]],
    [/FROM v\$sysstat/, [{ name: 'user commits', value: 1000 }, { name: 'session logical reads', value: 5000 }, { name: 'physical reads', value: 50 }, { name: 'enqueue deadlocks', value: 0 }]],
    [/FROM v\$sqlarea WHERE parsing_schema_name/, [{ id: 'a1b2c3', query: 'SELECT * FROM orders WHERE id = :1', calls: 9000, total_ms: 4500, rows_: 9000, buffer_gets: 27000, disk_reads: 300 }]],
    [/dba_tablespace_usage_metrics/, [{ name: 'USERS', pct: 96.2, used: 9.6e9, max_bytes: 1e10, contents: 'PERMANENT' }, { name: 'TEMP', pct: 99, used: 1e9, max_bytes: 1e9, contents: 'TEMPORARY' }]],
    [/v\$dataguard_stats/, [{ name: 'apply lag', value: '+00 00:02:30' }, { name: 'transport lag', value: '+00 00:00:04' }]],
    [/v\$rman_backup_job_details/, [{ input_type: 'ARCHIVELOG', status: 'COMPLETED', end_time: ago(3600), output_bytes: 1e8, elapsed_seconds: 40 }, { input_type: 'DB INCR', status: 'COMPLETED', end_time: ago(20 * 3600), output_bytes: 5e9, elapsed_seconds: 900 }]],
  ]);
  const r = await oracle.collect(c, null);
  assert.equal(r.snapshots.info.role, 'replica');
  assert.equal(r.metrics.replication_lag_sec, 150, 'apply lag +00 00:02:30');
  assert.equal(r.metrics.tablespace_used_pct, 96.2, 'TEMP isn’t counted');
  assert.equal(r.metrics.blocked_sessions, 1);
  assert.equal(r.snapshots.locks.blockers[0].serial, 4411, 'Oracle needs the serial to end a session');
  assert.ok(r.metrics.backup_full_age_sec > 19 * 3600 && r.metrics.backup_full_age_sec < 21 * 3600);
  assert.ok(r.metrics.backup_log_age_sec < 3700);
  assert.equal(r.snapshots.engine.panels[0].title, 'Tablespaces');
  assert.equal(r.ash.waits.IO > 0, true, 'User I/O waits count as IO');
  assert.equal(fixSql('end_session', { pid: 90, serial: 4411 }, 'oracle'), "ALTER SYSTEM KILL SESSION '90,4411' IMMEDIATE");
  assert.throws(() => fixSql('end_session', { pid: 90 }, 'oracle'), /serial/);
});

test('MongoDB: opcounters become a rate; WiredTiger cache, replica set lag and profiler shapes', async () => {
  let ops = 1000;
  const cmd = (o) => {
    if (o.serverStatus) return { version: '7.0.5', uptime: 3600, storageEngine: { name: 'wiredTiger' }, connections: { current: 80, available: 720 }, opcounters: { query: ops, insert: ops / 2, command: 0 },
      globalLock: { currentQueue: { total: 2 } }, wiredTiger: { cache: { 'maximum bytes configured': 1e9, 'bytes currently in the cache': 9.7e8, 'pages requested from the cache': ops * 10, 'pages read into cache': ops / 10 } } };
    if (o.dbStats) return { storageSize: 4e9, indexSize: 1e9 };
    if (o.replSetGetStatus) return { set: 'rs0', members: [{ name: 'm1:27017', stateStr: 'PRIMARY', self: true, health: 1, optimeDate: ago(0) }, { name: 'm2:27017', stateStr: 'SECONDARY', health: 1, optimeDate: ago(45) }] };
    throw new Error('not allowed');
  };
  const cursor = (rows) => ({ toArray: async () => rows });
  const c = { db: { databaseName: 'shop', command: async (o) => cmd(o), collection: () => ({ aggregate: () => cursor([{ _id: { ns: 'shop.orders', op: 'query', h: 'ABCD' }, calls: 40, ms: 8000, rows: 40, example: { filter: { status: 'open' } } }]) }),
    listCollections: () => cursor([]) }, admin: { command: async (o) => cmd(o), aggregate: () => cursor([{ opid: 7, op: 'query', ns: 'shop.orders', secs_running: 12, appName: 'orders-api', client: '10.0.0.4:5512', planSummary: 'COLLSCAN', command: { filter: { status: 'open' } } }]) }, end: async () => {} };
  const r1 = await mongodb.collect(c, null);
  ops += 3000;
  const r2 = await mongodb.collect(c, { ...r1.prev, at: r1.prev.at - 30_000 });
  assert.ok(Math.abs(r2.metrics.queries_per_sec - 150) < 8, `4500 operations in ~30 s (got ${r2.metrics.queries_per_sec})`);
  assert.equal(r2.metrics.cache_used_pct, 97); assert.equal(r2.metrics.connections_pct, 10); assert.equal(r2.metrics.blocked_sessions, 2);
  assert.ok(r2.metrics.replication_lag_sec >= 44 && r2.metrics.replication_lag_sec <= 46);
  assert.equal(r2.metrics.longest_query_sec, 12);
  assert.ok(r1.snapshots.queries.items[0].query.includes('shop.orders'));
  assert.equal(mongodb.uriFor({ host: 'cluster0.ab1cd.mongodb.net', username: 'hex', dbname: 'shop', options: {} }, 'p@ss').startsWith('mongodb+srv://hex:p%40ss@cluster0.ab1cd.mongodb.net/'), true);
  assert.match(mongodb.uriFor({ host: 'm1, m2:27018', port: 27017, username: 'hex', dbname: 'shop', ssl: 'require', options: { extra: { replicaSet: 'rs0', authSource: 'admin' } } }, 'x'), /^mongodb:\/\/hex:x@m1:27017,m2:27018\/\?.*authSource=admin.*replicaSet=rs0.*tls=true/);
  assert.throws(() => fixSql('vacuum', { table: 'orders' }, 'mongodb'), /can’t run/);
});

test('Snowflake: signs in with a key pair, never wakes a warehouse between history reads', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  // the JWT Snowflake checks: issuer carries the public key's fingerprint, and it verifies with the public key
  const jwt = snowflake.keyPairJwt('myorg-acct1.east-us-2', 'hex_monitor', pem);
  const [h, p, sig] = jwt.split('.');
  const claims = JSON.parse(Buffer.from(p, 'base64url'));
  const fp = 'SHA256:' + crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  assert.equal(claims.iss, `MYORG-ACCT1.HEX_MONITOR.${fp}`); assert.equal(claims.sub, 'MYORG-ACCT1.HEX_MONITOR'); assert.ok(claims.exp - claims.iat <= 3600);
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig, 'base64url')));

  const calls = [];
  const result = (cols, rows) => ({ status: 200, ok: true, json: async () => ({ resultSetMetaData: { rowType: cols.map((name) => ({ name })) }, data: rows }) });
  snowflake.setFetch(async (url, o) => {
    const b = JSON.parse(o.body); calls.push({ url, warehouse: b.warehouse || null, sql: b.statement, auth: o.headers.authorization, kind: o.headers['x-snowflake-authorization-token-type'] });
    if (/CURRENT_VERSION/.test(b.statement)) return result(['VERSION', 'ACCOUNT', 'REGION', 'ROLE', 'DB'], [['8.45.1', 'ACCT1', 'AZURE_EASTUS2', 'HEX_MONITOR', 'SALES']]);
    if (/SHOW WAREHOUSES/.test(b.statement)) return result(['name', 'state', 'size', 'running', 'queued', 'started_clusters', 'max_cluster_count', 'auto_suspend'], [['BI_WH', 'STARTED', 'Medium', '6', '9', '1', '1', '600'], ['HEX_MONITOR_WH', 'SUSPENDED', 'X-Small', '0', '0', '0', '1', '60']]);
    if (/QUERY_HISTORY/.test(b.statement)) { const t = Date.now() / 1000;
      return result(['QUERY_ID', 'QUERY_TEXT', 'USER_NAME', 'WAREHOUSE_NAME', 'EXECUTION_STATUS', 'START_TIME', 'END_TIME', 'TOTAL_ELAPSED_TIME', 'ROWS_PRODUCED'], [
        ['q1', "SELECT * FROM sales WHERE region = 'EU'", 'BI', 'BI_WH', 'SUCCESS', String(t - 120), String(t - 100), '20000', '50'],
        ['q2', "SELECT * FROM sales WHERE region = 'US'", 'BI', 'BI_WH', 'SUCCESS', String(t - 90), String(t - 60), '30000', '70'],
        ['q3', 'SELECT bad', 'BI', 'BI_WH', 'FAILED_WITH_ERROR', String(t - 50), String(t - 49), '100', '0'],
        ['q4', 'SELECT big_join', 'BI', 'BI_WH', 'RUNNING', String(t - 400), null, null, null]]); }
    if (/WAREHOUSE_METERING_HISTORY/.test(b.statement)) return result(['WAREHOUSE_NAME', 'CREDITS'], [['BI_WH', '4.0'], ['HEX_MONITOR_WH', '0.07']]);
    if (/DATABASE_STORAGE_USAGE_HISTORY/.test(b.statement)) return result(['B'], [['2.5e12']]);
    if (/SHOW PARAMETERS/.test(b.statement)) return result(['key', 'value'], [['DATA_RETENTION_TIME_IN_DAYS', '1'], ['NETWORK_POLICY', '']]);
    return result([], []);
  });
  try {
    const t = { host: 'myorg-acct1.east-us-2', username: 'hex_monitor', dbname: 'SALES', options: { extra: { warehouse: 'HEX_MONITOR_WH', role: 'HEX_MONITOR' } } };
    await assert.rejects(snowflake.connect(t, 'a password'), /private key/);
    const c = await snowflake.connect(t, pem);
    const r1 = await snowflake.collect(c, null, t);
    assert.ok(calls.every((x) => x.url.startsWith('https://myorg-acct1.east-us-2.snowflakecomputing.com/api/v2/statements') && x.kind === 'KEYPAIR_JWT'));
    assert.ok(calls.filter((x) => x.warehouse).every((x) => /QUERY_HISTORY|METERING|STORAGE_USAGE/.test(x.sql)), 'only the history reads name a warehouse');
    assert.equal(r1.metrics.queued_queries, 9); assert.equal(r1.metrics.warehouses_running, 1); assert.equal(r1.metrics.credits_per_hour, 4.07);
    assert.equal(r1.metrics.failed_queries, 1); assert.equal(r1.metrics.db_size_bytes, 2.5e12);
    assert.ok(r1.metrics.longest_query_sec >= 399, 'q4 has run for 400 s');
    assert.equal(r1.snapshots.queries.items.length, 2, 'EU and US differ only in a literal: one shape; the running one isn’t counted yet');
    assert.equal(r1.snapshots.queries.items.find((x) => /region/.test(x.query)).calls, 2);
    assert.equal(r1.snapshots.engine.panels[0].rows[0][0], 'BI_WH');
    assert.equal(r1.snapshots.backups.facts[0].value, '1 day (account default)');
    // a minute later: queues read again, history not (no warehouse is woken)
    calls.length = 0;
    const r2 = await snowflake.collect(c, r1.prev, t);
    assert.ok(calls.every((x) => !x.warehouse), 'nothing ran on a warehouse');
    assert.equal(r2.metrics.failed_queries, null); assert.equal(r2.metrics.queued_queries, 9);
    assert.equal(r2.snapshots.queries.items.length, 2, 'the last history read is kept');
  } finally { snowflake.setFetch(null); }
});

/* ---------- MySQL / MariaDB, for real, through Hex ---------- */
const MY = { host: process.env.MYSQL_TEST_HOST || '127.0.0.1', port: Number(process.env.MYSQL_TEST_PORT || 3306) };
const reachable = await new Promise((ok) => { const s = net.connect(MY.port, MY.host); s.on('connect', () => { s.end(); ok(true); }); s.on('error', () => ok(false)); setTimeout(() => ok(false), 1000); });
let app, alex, morgan, priya, db, base;
before(async () => {
  if (!reachable) return;
  ({ app } = await setup());
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${app.server.address().port}`;
  db = await import('../src/db.js');
  [alex, morgan, priya] = await Promise.all(['alex.jackson', 'morgan.lee', 'priya.raman'].map((u) => signIn(app, `${u}@strata.example`)));
});
after(async () => { if (app) { await app.close(); await db.pool.end(); } });

test('MySQL (real MariaDB): Hex checks it, reads its queries, tables and indexes, and runs an approved fix with the fix login', { skip: !reachable && 'no MySQL or MariaDB at MYSQL_TEST_HOST' }, async () => {
  const meta = (await alex.call('GET', '/api/monitor/meta')).json;
  assert.ok(meta.engines.every((e) => e.ready), 'every engine is ready');
  const base = { name: 'shop-mysql', engine: 'mysql', mode: 'direct', host: MY.host, port: MY.port, dbname: 'shop', username: 'hex_monitor', password: process.env.MYSQL_TEST_PASSWORD || 'mon-pass-1', ssl: 'disable', interval: 60, enabled: true };
  const test1 = (await alex.call('POST', '/api/monitor/test', base)).json;
  assert.equal(test1.ok, true, test1.error); assert.match(test1.version, /MariaDB|MySQL/);
  const t = (await alex.call('POST', '/api/monitor/targets', base)).json;
  assert.equal(t.state, 'up', t.lastError);
  await alex.call('POST', `/api/monitor/targets/${t.id}/poll`);
  const d = (await priya.call('GET', `/api/monitor/targets/${t.id}`)).json;
  assert.ok(d.latest.queries_per_sec > 0, 'a rate after two checks'); assert.equal(d.latest.up, 1);
  const bk = (await priya.call('GET', `/api/monitor/targets/${t.id}/detail/backups`)).json.data;
  assert.equal(bk.engine, 'mysql'); assert.ok(bk.facts.some((f) => f.label === 'Binary log'));
  const dr = (await priya.call('GET', '/api/monitor/drift')).json;
  assert.equal(dr.databases.find((x) => x.id === t.id).group, 'mysql:primary', 'compared only with MySQL primaries');
  const qs = (await priya.call('GET', `/api/monitor/targets/${t.id}/detail/queries`)).json.data;
  assert.equal(qs.available, true);
  const vac = (await priya.call('GET', `/api/monitor/targets/${t.id}/tuning/vacuum`)).json;
  assert.equal(vac.engine, 'mysql'); assert.ok(vac.items.some((x) => x.name === 'orders'));
  const ix = (await priya.call('GET', `/api/monitor/targets/${t.id}/tuning/indexes`)).json;
  assert.equal(ix.engine, 'mysql');
  for (const u of ix.unused) assert.match(u.sql, /^ALTER TABLE .* DROP INDEX/);
  // a fix, in MySQL's own SQL, run with the separate fix login once another DBA approves it
  await alex.call('PUT', `/api/monitor/targets/${t.id}/fix-login`, { username: 'hex_fix', password: process.env.MYSQL_TEST_FIX_PASSWORD || 'fix-pass-1' });
  const f = (await priya.call('POST', '/api/monitor/fixes', { targetId: t.id, kind: 'analyze', params: { schema: 'shop', table: 'orders' }, reason: 'Statistics out of date' })).json;
  assert.equal(f.sql, 'ANALYZE TABLE `shop`.`orders`;');
  const done = (await morgan.call('POST', `/api/monitor/fixes/${f.id}/approve`)).json;
  assert.equal(done.status, 'done', done.result);
  const bad = (await priya.call('POST', '/api/monitor/fixes', { targetId: t.id, kind: 'reindex', params: { name: 'ix_status', table: 'orders' } }));
  assert.equal(bad.status, 400, 'MySQL has no rebuild-index fix'); assert.match(bad.json.error, /can’t run/);
  await alex.call('DELETE', `/api/monitor/targets/${t.id}`);
});

test('the Hex agent checks MySQL (real MariaDB) from its own config, and runs an approved fix with its own fix login', { skip: !reachable && 'no MySQL or MariaDB at MYSQL_TEST_HOST' }, async () => {
  const r = (await alex.call('POST', '/api/monitor/agents', { name: 'shop-agent' })).json;
  const t = (await alex.call('POST', '/api/monitor/targets', { name: 'shop-behind-agent', engine: 'mysql', mode: 'agent', agentId: r.agent.id, interval: 60 })).json;
  process.env.SHOP_TEST_PASSWORD = process.env.MYSQL_TEST_PASSWORD || 'mon-pass-1';
  const cfg = { hexUrl: base, token: r.token, interval: 60, host: false, databases: [{ target: 'shop-behind-agent', engine: 'mysql', host: MY.host, port: MY.port, database: 'shop', user: 'hex_monitor',
    password: process.env.SHOP_TEST_PASSWORD, fixUser: 'hex_fix', fixPassword: process.env.MYSQL_TEST_FIX_PASSWORD || 'fix-pass-1' }] };
  const { createAgent } = await import('../../agent/src/agent.js');
  const agent = createAgent(cfg, { log: () => {} });
  try {
    await agent.hello();
    await agent.cycle();
    const row = await db.one('SELECT state, last_error FROM mon_targets WHERE id = $1', [t.id]);
    assert.equal(row.state, 'up', row.last_error);
    const bk = (await priya.call('GET', `/api/monitor/targets/${t.id}/detail/backups`)).json.data;
    assert.equal(bk.engine, 'mysql');
    const f = (await priya.call('POST', '/api/monitor/fixes', { targetId: t.id, kind: 'analyze', params: { schema: 'shop', table: 'orders' } })).json;
    assert.equal((await morgan.call('POST', `/api/monitor/fixes/${f.id}/approve`)).json.status, 'approved', 'left for the agent');
    await agent.cycle();
    const done = await db.one('SELECT status, result FROM mon_fixes WHERE id = $1', [f.id]);
    assert.equal(done.status, 'done', done.result);
  } finally { agent.stop?.(); }
});
