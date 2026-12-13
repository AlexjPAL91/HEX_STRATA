// MySQL and MariaDB collector (MySQL 5.7+, 8.x; MariaDB 10.5+; Amazon RDS / Aurora MySQL, Azure Database for MySQL).
// Top queries need performance_schema (on by default in MySQL; off by default in MariaDB). The login needs PROCESS,
// REPLICATION CLIENT and SELECT on performance_schema; SELECT on mysql.user for the security checks.
// the driver loads on first use: an agent only needs the drivers of the engines it checks
const driver = async () => (await import('mysql2/promise')).default;
import { TAG, rate, delta, num, clip, sampleLoad, statements, locksFrom, indexDef, soft } from './common.js';

export const engine = 'mysql';
export const label = 'MySQL / MariaDB';
export const defaultPort = 3306;

export const setupSql = (dbname = 'your_database') => `-- MySQL / MariaDB: run as an admin. Choose a long random password.
CREATE USER 'hex_monitor'@'%' IDENTIFIED BY 'change-me';
GRANT PROCESS, REPLICATION CLIENT ON *.* TO 'hex_monitor'@'%';   -- sessions, InnoDB status, replication
GRANT SELECT ON performance_schema.* TO 'hex_monitor'@'%';       -- top queries and index use
GRANT SELECT ON mysql.user TO 'hex_monitor'@'%';                  -- accounts, for the security checks
GRANT SELECT, SHOW VIEW ON \`${dbname}\`.* TO 'hex_monitor'@'%';     -- table and index sizes

-- MariaDB: top queries need performance_schema = ON in the server configuration (it's off by default).`;

export async function connect(t, password) {
  const mysql = await driver();
  const conn = await mysql.createConnection({ host: t.host, port: t.port || defaultPort, user: t.username, password, database: t.dbname || undefined, connectTimeout: 10000,
    ssl: t.ssl === 'disable' ? undefined : t.ssl === 'verify' ? { rejectUnauthorized: true } : t.ssl === 'require' ? { rejectUnauthorized: false } : undefined,
    connectAttributes: { program_name: 'Hex monitor' }, dateStrings: false, supportBigNumbers: true, bigNumberStrings: false, multipleStatements: false });
  await conn.query("SET SESSION sql_mode = ''").catch(() => {});
  return { query: async (q, p = []) => { const [rows] = await conn.query({ sql: `${TAG} ${q}`, timeout: 20000 }, p); return Array.isArray(rows) ? rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), v]))) : []; }, end: () => conn.end(), peerSocket: () => conn.connection?.stream };
}

export function waitClass(command, state, lockWait) {
  if (lockWait || /lock/i.test(state || '')) return 'Lock';
  if (/sending to client|writing to net|reading from net/i.test(state || '')) return 'Client';
  if (/tmp table|sort|filesort|copying|creating index|waiting for (handler|commit)/i.test(state || '')) return 'IO';
  if (/waiting for/i.test(state || '')) return 'IPC';
  if (/^(Query|Execute)$/.test(command || '')) return 'CPU';
  return 'Other';
}
const SLOW_EVERY_MS = 10 * 60e3;
const VARS = ['innodb_buffer_pool_size', 'max_connections', 'innodb_redo_log_capacity', 'innodb_log_file_size', 'innodb_flush_log_at_trx_commit', 'sync_binlog', 'long_query_time',
  'slow_query_log', 'require_secure_transport', 'have_ssl', 'default_authentication_plugin', 'transaction_isolation', 'tx_isolation', 'binlog_format', 'log_bin', 'gtid_mode',
  'local_infile', 'skip_name_resolve', 'performance_schema', 'innodb_file_per_table', 'max_allowed_packet', 'table_open_cache', 'wait_timeout', 'binlog_expire_logs_seconds', 'expire_logs_days'];
const STATUS = ['Threads_connected', 'Threads_running', 'Questions', 'Com_commit', 'Com_rollback', 'Innodb_buffer_pool_read_requests', 'Innodb_buffer_pool_reads', 'Innodb_row_lock_current_waits',
  'Innodb_row_lock_waits', 'Innodb_deadlocks', 'Created_tmp_disk_tables', 'Slow_queries', 'Aborted_connects', 'Innodb_rows_read', 'Innodb_rows_inserted', 'Innodb_rows_updated', 'Innodb_rows_deleted', 'Uptime'];

export async function collect(c, prev = null) {
  const now = Date.now(), q = c.query;
  const info = (await q(`SELECT VERSION() AS version, @@version_comment AS comment, @@hostname AS host, @@max_connections AS max_conns, DATABASE() AS db, @@read_only AS ro,
      CONNECTION_ID() AS me, (SELECT SUM(data_length + index_length) FROM information_schema.TABLES WHERE table_schema = DATABASE()) AS size`))[0];
  const mariadb = /mariadb/i.test(`${info.version} ${info.comment}`);
  const gs = Object.fromEntries((await q(`SHOW GLOBAL STATUS WHERE Variable_name IN (${STATUS.map((s) => `'${s}'`).join(', ')})`)).map((r) => [r.variable_name, num(r.value)]));
  if (gs.Innodb_deadlocks === undefined) gs.Innodb_deadlocks = num((await soft(q("SELECT count AS c FROM information_schema.INNODB_METRICS WHERE name = 'lock_deadlocks' AND status = 'enabled'"), [{}]))[0]?.c);
  const trx = await soft(q(`SELECT trx_id AS id, trx_mysql_thread_id AS tid, trx_state AS state, TIMESTAMPDIFF(SECOND, trx_started, NOW()) AS xact_sec FROM information_schema.INNODB_TRX`), []);
  const trxOf = new Map(trx.map((t) => [Number(t.tid), t]));
  // who blocks whom: MySQL 8 keeps it in performance_schema, MariaDB in information_schema
  const waits = (await soft(q(`SELECT r.trx_mysql_thread_id AS waiting, b.trx_mysql_thread_id AS blocking FROM performance_schema.data_lock_waits w
      JOIN information_schema.INNODB_TRX r ON r.trx_id = w.REQUESTING_ENGINE_TRANSACTION_ID JOIN information_schema.INNODB_TRX b ON b.trx_id = w.BLOCKING_ENGINE_TRANSACTION_ID`), null))
    || await soft(q(`SELECT r.trx_mysql_thread_id AS waiting, b.trx_mysql_thread_id AS blocking FROM information_schema.INNODB_LOCK_WAITS w
      JOIN information_schema.INNODB_TRX r ON r.trx_id = w.requesting_trx_id JOIN information_schema.INNODB_TRX b ON b.trx_id = w.blocking_trx_id`), []);
  const blockersOf = new Map();
  for (const w of waits) { const k = Number(w.waiting); blockersOf.set(k, [...new Set([...(blockersOf.get(k) || []), Number(w.blocking)])]); }

  const procList = async () => q(`SELECT id, user, host, db, command, time AS secs, state, LEFT(info, 2000) AS query FROM information_schema.PROCESSLIST
    WHERE id <> CONNECTION_ID() AND command NOT IN ('Daemon', 'Binlog Dump', 'Binlog Dump GTID') AND user NOT IN ('system user', 'event_scheduler')`);
  const { ash, sampleMs } = await sampleLoad(async () => (await procList()).filter((p) => p.command !== 'Sleep' && (!info.db || p.db === info.db))
    .map((p) => ({ qid: null, query: p.query, user: p.user, app: null, wait: waitClass(p.command, p.state, trxOf.get(Number(p.id))?.state === 'LOCK WAIT'), event: p.state || p.command })));
  const procs = (await procList()).filter((p) => !info.db || p.db === info.db || p.db === null);
  const sessions = procs.map((p) => {
    const t = trxOf.get(Number(p.id)), active = p.command !== 'Sleep';
    return { pid: Number(p.id), user: p.user, app: null, client: String(p.host || '').replace(/:\d+$/, ''), state: active ? 'active' : t ? 'idle in transaction' : 'idle',
      wait: active ? p.state || null : null, blockedBy: blockersOf.get(Number(p.id)) || [], querySec: active ? num(p.secs) : null, xactSec: t ? num(t.xact_sec) : null, stateSec: num(p.secs), query: clip(p.query, 2000) };
  });
  const active = sessions.filter((s) => s.state === 'active'), idleTx = sessions.filter((s) => s.state === 'idle in transaction');

  // top statements by digest (performance_schema)
  const dig = await soft(q(`SELECT digest AS id, LEFT(digest_text, 4000) AS query, count_star AS calls, sum_timer_wait / 1e9 AS total_ms, sum_rows_sent + sum_rows_affected AS rows_,
      sum_no_index_used AS no_index FROM performance_schema.events_statements_summary_by_digest WHERE schema_name = DATABASE() AND digest IS NOT NULL
      AND digest_text NOT LIKE '%performance_schema%' AND digest_text NOT LIKE '%information_schema%' AND digest_text NOT LIKE 'SHOW %' AND digest_text NOT LIKE 'SET %'
      ORDER BY sum_timer_wait DESC LIMIT 300`), null);
  const S = dig && dig.length ? statements(dig.map((r) => ({ id: r.id, query: r.query, calls: r.calls, totalMs: r.total_ms, rows: r.rows_ })), prev, now)
    : { queries: { available: false, reason: dig ? 'performance_schema has no statements for this database yet, or it is off (MariaDB: performance_schema = ON).' : 'The monitoring login can’t read performance_schema.', items: [] }, deltas: [], map: null };

  // replication: as a replica, how far behind; as a source, who is reading from it
  const rs = (await soft(q('SHOW REPLICA STATUS'), null)) ?? (await soft(q('SHOW SLAVE STATUS'), []));
  const r0 = rs?.[0];
  let replication;
  if (r0) {
    const lag = num(r0.seconds_behind_source ?? r0.seconds_behind_master);
    const io = r0.replica_io_running ?? r0.slave_io_running, sqlr = r0.replica_sql_running ?? r0.slave_sql_running;
    replication = { role: 'replica', standbys: [], slots: [], replica: { lag, upstream: r0.source_host ?? r0.master_host, receiver: `IO ${io}, SQL ${sqlr}${r0.last_error ? ` · ${r0.last_error}` : ''}`,
      received: r0.source_log_file ?? r0.master_log_file ?? '', replayed: r0.relay_source_log_file ?? r0.relay_master_log_file ?? '' } };
  } else {
    const dumps = (await soft(q("SELECT id, host, time AS secs FROM information_schema.PROCESSLIST WHERE command LIKE 'Binlog Dump%'"), []));
    replication = { role: 'primary', slots: [], replica: null, standbys: dumps.map((d) => ({ name: String(d.host).replace(/:\d+$/, ''), client: d.host, state: 'streaming', sync_state: 'async', write_lag: null, replay_lag: null, behind_bytes: null })) };
  }
  const vars = Object.fromEntries((await soft(q("SHOW GLOBAL VARIABLES WHERE Variable_name IN ('log_bin', 'binlog_expire_logs_seconds', 'expire_logs_days', 'gtid_mode', 'binlog_format')"), [])).map((r) => [r.variable_name, r.value]));
  const keepH = vars.binlog_expire_logs_seconds ? Number(vars.binlog_expire_logs_seconds) / 3600 : vars.expire_logs_days ? Number(vars.expire_logs_days) * 24 : null;
  const backups = { engine, title: 'Binary log and backups', facts: [
    { label: 'Binary log', value: vars.log_bin === 'ON' ? `On (${vars.binlog_format || ''}${vars.gtid_mode ? `, GTID ${vars.gtid_mode}` : ''})` : 'Off: only full restores are possible', status: vars.log_bin === 'ON' ? 'good' : 'warn' },
    { label: 'Binary logs kept', value: keepH ? `${Math.round(keepH)} hours` : 'Until removed by hand' },
    { label: 'Backup history', value: 'MySQL doesn’t record backups itself. Keep the schedule and last good backup under Hex › Backups and recovery, or let the backup tool post an event to Hex.' }], items: [], columns: [] };

  const secs = prev?.at ? (now - prev.at) / 1000 : null, p = prev?.gs || {};
  const reqs = delta(gs.Innodb_buffer_pool_read_requests, p.Innodb_buffer_pool_read_requests), disk = delta(gs.Innodb_buffer_pool_reads, p.Innodb_buffer_pool_reads);
  const commits = rate((gs.Com_commit || 0) + (gs.Com_rollback || 0), p.Com_commit === undefined ? undefined : (p.Com_commit || 0) + (p.Com_rollback || 0), secs);
  const slowDue = !prev?.slowAt || now - prev.slowAt >= SLOW_EVERY_MS;
  const slow = slowDue ? await soft(slowSnapshots(q, info), null) : null;
  const metrics = {
    up: 1,
    connections: sessions.length,
    server_connections: gs.Threads_connected,
    connections_pct: gs.Threads_connected !== undefined && info.max_conns ? (100 * gs.Threads_connected) / Number(info.max_conns) : null,
    active_sessions: active.length,
    idle_in_tx: idleTx.length,
    idle_in_tx_sec: idleTx.length ? Math.max(...idleTx.map((s) => s.stateSec || 0)) : 0,
    blocked_sessions: sessions.filter((s) => s.blockedBy.length).length || gs.Innodb_row_lock_current_waits || 0,
    longest_query_sec: active.length ? Math.max(...active.map((s) => s.querySec || 0)) : 0,
    longest_tx_sec: Math.max(0, ...sessions.map((s) => s.xactSec || 0)),
    db_size_bytes: num(info.size),
    tps: commits,
    queries_per_sec: rate(gs.Questions, p.Questions, secs),
    rows_read_per_sec: rate(gs.Innodb_rows_read, p.Innodb_rows_read, secs),
    rows_written_per_sec: rate((gs.Innodb_rows_inserted || 0) + (gs.Innodb_rows_updated || 0) + (gs.Innodb_rows_deleted || 0), p.Innodb_rows_read === undefined ? undefined : (p.Innodb_rows_inserted || 0) + (p.Innodb_rows_updated || 0) + (p.Innodb_rows_deleted || 0), secs),
    cache_hit_pct: reqs ? 100 * (1 - (disk || 0) / reqs) : null,
    deadlocks: delta(gs.Innodb_deadlocks, p.Innodb_deadlocks),
    slow_queries: delta(gs.Slow_queries, p.Slow_queries),
    tmp_disk_tables_per_sec: rate(gs.Created_tmp_disk_tables, p.Created_tmp_disk_tables, secs),
    replication_lag_sec: replication.role === 'replica' ? replication.replica.lag : null,
    replicas: replication.role === 'replica' ? null : replication.standbys.length,
    db_load: ash.load,
  };
  return {
    metrics,
    clientAddrs: [...new Set(sessions.map((s) => s.client).filter(Boolean))],
    snapshots: {
      ...(slow || {}),
      info: { engine, version: `${mariadb ? 'MariaDB' : 'MySQL'} ${String(info.version).split('-')[0]}`, versionFull: `${info.version} ${info.comment || ''}`.trim(), started: new Date(now - (gs.Uptime || 0) * 1000),
        role: replication.role, database: info.db, maxConnections: num(info.max_conns), readOnly: !!Number(info.ro), pgStatStatements: S.queries.available, waits: {}, serverConnections: gs.Threads_connected },
      sessions: { items: sessions.sort((a, b) => (b.state === 'active') - (a.state === 'active') || (b.querySec || 0) - (a.querySec || 0)).slice(0, 300), total: sessions.length },
      locks: locksFrom(sessions),
      queries: S.queries,
      replication,
      backups,
    },
    prev: { at: now, gs, statements: S.map, slowAt: slow ? now : prev?.slowAt || null },
    ash, statementDeltas: S.deltas, sampleMs,
  };
}

async function slowSnapshots(q, info) {
  const settings = Object.fromEntries((await soft(q(`SHOW GLOBAL VARIABLES WHERE Variable_name IN (${VARS.map((v) => `'${v}'`).join(', ')})`), [])).map((r) => [r.variable_name, String(r.value)]));
  if (settings.transaction_isolation === undefined && settings.tx_isolation !== undefined) settings.transaction_isolation = settings.tx_isolation;
  delete settings.tx_isolation;
  // the posture checks read these names
  settings.ssl = settings.require_secure_transport === 'ON' ? 'on' : settings.have_ssl === 'YES' || settings.have_ssl === 'ENABLED' ? 'available' : settings.have_ssl ? 'off' : settings.ssl;
  const users = await soft(q(`SELECT user, host, super_priv, create_user_priv, grant_priv, ${'account_locked'} AS locked, password_expired FROM mysql.user`), null)
    ?? await soft(q('SELECT user, host, super_priv, create_user_priv, grant_priv, password_expired FROM mysql.user'), []);
  const roles = users.filter((u) => !/^mysql\.|^mariadb\.sys$/.test(u.user)).map((u) => ({ name: `${u.user}@${u.host}`, super: u.super_priv === 'Y', createrole: u.create_user_priv === 'Y' || u.grant_priv === 'Y', createdb: false,
    login: u.locked !== 'Y', replication: false, bypassrls: false, valid_until: u.password_expired === 'Y' ? new Date(0).toISOString() : null, member_of: [] }));
  const tables = await soft(q(`SELECT table_schema AS schema_, table_name AS name, table_rows AS live, data_length AS heap, data_length + index_length AS size_, data_free AS free_, avg_row_length AS avg_row, update_time
    FROM information_schema.TABLES WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' ORDER BY data_length + index_length DESC LIMIT 200`), []);
  const io = await soft(q(`SELECT object_name AS t, index_name AS i, count_star AS n FROM performance_schema.table_io_waits_summary_by_index_usage WHERE object_schema = DATABASE()`), null);
  const usage = io ? new Map(io.map((r) => [`${r.t}|${r.i ?? ''}`, num(r.n)])) : null;
  const idx = await soft(q(`SELECT s.table_schema AS schema_, s.table_name AS table_, s.index_name AS name, MIN(s.non_unique) AS non_unique, GROUP_CONCAT(s.column_name ORDER BY s.seq_in_index) AS cols,
      (SELECT stat_value * @@innodb_page_size FROM mysql.innodb_index_stats x WHERE x.database_name = s.table_schema AND x.table_name = s.table_name AND x.index_name = s.index_name AND x.stat_name = 'size') AS size_
    FROM information_schema.STATISTICS s WHERE s.table_schema = DATABASE() GROUP BY s.table_schema, s.table_name, s.index_name`), []);
  const idx2 = idx.length ? idx : await soft(q(`SELECT table_schema AS schema_, table_name AS table_, index_name AS name, MIN(non_unique) AS non_unique, GROUP_CONCAT(column_name ORDER BY seq_in_index) AS cols, NULL AS size_
    FROM information_schema.STATISTICS WHERE table_schema = DATABASE() GROUP BY table_schema, table_name, index_name`), []);
  const reset = new Date(Date.now() - (num((await soft(q("SHOW GLOBAL STATUS LIKE 'Uptime'"), [{}]))[0]?.value) || 0) * 1000);
  return {
    settings, roles,
    // free space inside a table (data_free) is MySQL's version of dead rows: OPTIMIZE TABLE gives it back
    tables: { engine, items: tables.map((t) => { const avg = num(t.avg_row) || 0, dead = avg ? Math.round((num(t.free_) || 0) / avg) : 0;
      return { schema: t.schema_, name: t.name, live: num(t.live) || 0, dead, seq_scan: 0, seq_read: 0, idx_scan: 0, mod_since_analyze: 0, vacuumed: null, analyzed: t.update_time, autovacuums: 0, size: num(t.size_), heap: num(t.heap), xid_age: 0 }; }), statsReset: reset },
    indexes: { engine, statsReset: reset, items: idx2.map((i) => ({ schema: i.schema_, table: i.table_, name: i.name, unique: Number(i.non_unique) === 0, primary: i.name === 'PRIMARY',
      scans: usage ? usage.get(`${i.table_}|${i.name}`) ?? 0 : null, size: num(i.size_) || 0, def: indexDef(i.name, i.schema_, i.table_, String(i.cols || '').split(','), Number(i.non_unique) === 0) })) },
  };
}
