// Oracle collector (12.2+, including Autonomous Database and Oracle Cloud). Reads v$ views and the data dictionary with
// SELECT_CATALOG_ROLE. It samples v$session itself for database load, so it never touches ASH or AWR and needs no
// Diagnostics Pack licence. Uses node-oracledb in Thin mode: no Oracle Client install.
// the driver loads on first use: an agent only needs the drivers of the engines it checks
const driver = async () => (await import('oracledb')).default;
import { TAG, rate, delta, num, clip, sampleLoad, statements, locksFrom, indexDef, soft } from './common.js';

export const engine = 'oracle';
export const label = 'Oracle';
export const defaultPort = 1521;

export const setupSql = (service = 'YOUR_SERVICE') => `-- Oracle: run as a DBA in the database (or PDB) to monitor, service ${service}. Choose a long random password.
CREATE USER hex_monitor IDENTIFIED BY "change-me";
GRANT CREATE SESSION TO hex_monitor;
GRANT SELECT_CATALOG_ROLE TO hex_monitor;   -- v$ views and the data dictionary, read-only
-- Hex samples v$session itself; it never reads ASH or AWR, so no Diagnostics Pack licence is needed.`;

/** Connect; the adapter returns rows with lower-case column names. */
export async function connect(t, password) {
  const oracledb = await driver();
  const conn = await oracledb.getConnection({ user: t.username, password, connectString: `${t.host}:${t.port || defaultPort}/${t.dbname}`, connectTimeout: 10 });
  conn.module = 'Hex monitor';
  conn.callTimeout = 20000;
  const lower = (r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.toLowerCase(), v]));
  return { query: async (q, binds = []) => ((await conn.execute(`${TAG} ${q}`, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT, maxRows: 2000 })).rows || []).map(lower), end: () => conn.close() };
}

export function waitClass(state, cls) {
  if (state !== 'WAITING') return 'CPU';
  return { 'User I/O': 'IO', 'System I/O': 'IO', Application: 'Lock', Concurrency: 'LWLock', Network: 'Client', Commit: 'IPC', Cluster: 'IPC', Configuration: 'Other', Scheduler: 'CPU' }[cls] || 'Other';
}
/** "+00 00:00:05" (v$dataguard_stats) → seconds */
export const dgSeconds = (v) => { const m = String(v || '').match(/([+-])?(\d+) (\d+):(\d+):(\d+)/); return m ? Number(m[2]) * 86400 + Number(m[3]) * 3600 + Number(m[4]) * 60 + Number(m[5]) : null; };
const SLOW_EVERY_MS = 10 * 60e3;
const PARAMS = ['memory_target', 'sga_target', 'pga_aggregate_target', 'processes', 'sessions', 'open_cursors', 'optimizer_mode', 'cursor_sharing', 'undo_retention',
  'db_recovery_file_dest_size', 'audit_trail', 'remote_login_passwordfile', 'parallel_max_servers', 'statistics_level', 'control_management_pack_access', 'sec_max_failed_login_attempts', 'sql92_security'];
const SESS = `SELECT s.sid AS pid, s.serial# AS serial, s.username AS usr, s.program AS app, s.machine AS client, s.status, s.state, s.wait_class, s.event, s.blocking_session AS blocker,
    s.sql_id, s.last_call_et, ROUND((SYSDATE - t.start_date) * 86400) AS xact_sec, (SELECT SUBSTR(q.sql_text, 1, 2000) FROM v$sqlarea q WHERE q.sql_id = s.sql_id) AS query
  FROM v$session s LEFT JOIN v$transaction t ON t.addr = s.taddr
  WHERE s.type = 'USER' AND s.sid <> SYS_CONTEXT('USERENV', 'SID') AND NVL(s.module, ' ') <> 'Hex monitor'`;

export async function collect(c, prev = null) {
  const now = Date.now(), q = c.query;
  const info = (await q(`SELECT (SELECT banner FROM v$version WHERE ROWNUM = 1) AS banner, i.version, i.instance_name, i.host_name, i.startup_time, d.name, d.database_role, d.open_mode,
      d.log_mode, d.force_logging, d.flashback_on, SYS_CONTEXT('USERENV', 'CON_NAME') AS con, (SELECT value FROM v$parameter WHERE name = 'processes') AS processes,
      (SELECT SUM(bytes) FROM v$datafile) AS size_bytes FROM v$instance i, v$database d`))[0];
  const role = /STANDBY/.test(info.database_role) ? 'replica' : 'primary';

  const { ash, sampleMs } = await sampleLoad(async () => (await q(`SELECT s.sid, s.state, s.wait_class, s.event, s.username AS usr, s.program AS app, s.sql_id AS qid,
      (SELECT SUBSTR(q.sql_text, 1, 400) FROM v$sqlarea q WHERE q.sql_id = s.sql_id) AS query FROM v$session s
      WHERE s.type = 'USER' AND s.status = 'ACTIVE' AND s.wait_class <> 'Idle' AND s.sid <> SYS_CONTEXT('USERENV', 'SID') AND NVL(s.module, ' ') <> 'Hex monitor'`))
    .map((r) => ({ qid: r.qid, query: r.query, user: r.usr, app: r.app, wait: waitClass(r.state, r.wait_class), event: r.state === 'WAITING' ? r.event : 'CPU' })));

  const sess = await q(SESS);
  const sessions = sess.map((s) => {
    const active = s.status === 'ACTIVE' && s.wait_class !== 'Idle';
    return { pid: num(s.pid), serial: num(s.serial), user: s.usr, app: s.app, client: s.client, state: active ? 'active' : s.xact_sec !== null ? 'idle in transaction' : 'idle',
      wait: active && s.state === 'WAITING' ? `${s.wait_class}: ${s.event}` : null, blockedBy: s.blocker ? [num(s.blocker)] : [], querySec: active ? num(s.last_call_et) : null,
      xactSec: num(s.xact_sec), stateSec: num(s.last_call_et), query: clip(s.query, 2000) };
  });
  const active = sessions.filter((s) => s.state === 'active'), idleTx = sessions.filter((s) => s.state === 'idle in transaction');

  const st = Object.fromEntries((await q(`SELECT name, value FROM v$sysstat WHERE name IN ('user commits', 'user rollbacks', 'execute count', 'session logical reads', 'physical reads',
      'physical reads direct', 'redo size', 'enqueue deadlocks', 'parse count (hard)')`)).map((r) => [r.name, num(r.value)]));
  const secs = prev?.at ? (now - prev.at) / 1000 : null, p = prev?.st || {};
  const dl = delta(st['session logical reads'], p['session logical reads']), dp = delta(st['physical reads'], p['physical reads']), dd = delta(st['physical reads direct'], p['physical reads direct']);
  const commits = rate(st['user commits'], p['user commits'], secs), rollbacks = rate(st['user rollbacks'], p['user rollbacks'], secs);

  const sql = await soft(q(`SELECT sql_id AS id, SUBSTR(sql_text, 1, 4000) AS query, executions AS calls, elapsed_time / 1000 AS total_ms, rows_processed AS rows_, buffer_gets, disk_reads
    FROM v$sqlarea WHERE parsing_schema_name NOT IN ('SYS', 'SYSTEM', USER) AND sql_text NOT LIKE '%hex-monitor%' AND executions > 0 ORDER BY elapsed_time DESC FETCH FIRST 300 ROWS ONLY`), null);
  const S = sql ? statements(sql.map((r) => ({ id: r.id, query: r.query, calls: r.calls, totalMs: r.total_ms, rows: r.rows_, hitPct: Number(r.buffer_gets) ? 100 * (1 - Number(r.disk_reads) / Number(r.buffer_gets)) : null })), prev, now)
    : { queries: { available: false, reason: 'The monitoring login can’t read v$sqlarea: GRANT SELECT_CATALOG_ROLE TO hex_monitor.', items: [] }, deltas: [], map: null };

  // tablespaces: how full each is, counting how far it can still autoextend
  const ts = await soft(q(`SELECT m.tablespace_name AS name, m.used_percent AS pct, m.used_space * t.block_size AS used, m.tablespace_size * t.block_size AS max_bytes, t.contents
    FROM dba_tablespace_usage_metrics m JOIN dba_tablespaces t ON t.tablespace_name = m.tablespace_name ORDER BY m.used_percent DESC`), []);
  const permTs = ts.filter((x) => x.contents === 'PERMANENT');

  // Data Guard
  let replication = { role, standbys: [], slots: [], replica: null };
  if (role === 'replica') {
    const dg = Object.fromEntries((await soft(q("SELECT name, value FROM v$dataguard_stats WHERE name IN ('transport lag', 'apply lag')"), [])).map((r) => [r.name, dgSeconds(r.value)]));
    replication.replica = { lag: dg['apply lag'] ?? null, upstream: null, receiver: dg['transport lag'] !== undefined ? `transport lag ${dg['transport lag']} s` : 'unknown', received: '', replayed: '' };
  } else {
    replication.standbys = (await soft(q(`SELECT d.dest_name, d.destination, d.status, d.error, s.db_unique_name, s.gap_status, s.synchronization_status AS sync FROM v$archive_dest d
      JOIN v$archive_dest_status s ON s.dest_id = d.dest_id WHERE d.target = 'STANDBY' AND d.status <> 'INACTIVE'`), []))
      .map((r) => ({ name: r.db_unique_name || r.dest_name, client: r.destination, state: `${r.status}${r.gap_status ? ` · ${r.gap_status}` : ''}${r.error ? ` · ${r.error}` : ''}`, sync_state: r.sync || '', write_lag: null, replay_lag: null, behind_bytes: null }));
  }

  // RMAN backups
  const rman = await soft(q(`SELECT input_type, status, start_time, end_time, output_bytes, elapsed_seconds FROM v$rman_backup_job_details ORDER BY start_time DESC FETCH FIRST 30 ROWS ONLY`), null);
  const fra = (await soft(q('SELECT space_limit, space_used, space_reclaimable FROM v$recovery_file_dest'), []))[0];
  const lastOf = (re) => rman?.find((r) => re.test(r.input_type) && /^COMPLETED/.test(r.status))?.end_time || null;
  const lastFull = lastOf(/^DB (FULL|INCR)/), lastArch = lastOf(/ARCHIVELOG|DB INCR|DB FULL/);
  const backups = { engine, title: 'RMAN backups', columns: ['Type', 'Finished', 'Size', 'Took', 'Status'], facts: [
    { label: 'Log mode', value: info.log_mode === 'ARCHIVELOG' ? 'ARCHIVELOG' : 'NOARCHIVELOG: only full restores are possible', status: info.log_mode === 'ARCHIVELOG' ? 'good' : 'warn' },
    { label: 'Last full or incremental', value: rman ? (lastFull ? new Date(lastFull).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : 'None in the RMAN history') : 'The monitoring login can’t read v$rman_backup_job_details', status: !lastFull ? 'bad' : now - new Date(lastFull) > 26 * 3600e3 ? 'bad' : 'good' },
    { label: 'Flashback', value: info.flashback_on }, { label: 'Force logging', value: info.force_logging },
    ...(fra ? [{ label: 'Recovery area', value: `${Math.round((100 * Number(fra.space_used)) / Number(fra.space_limit))}% used (${Math.round(Number(fra.space_reclaimable) / 2 ** 30)} GB reclaimable)`, status: Number(fra.space_used) - Number(fra.space_reclaimable) > 0.9 * Number(fra.space_limit) ? 'warn' : 'good' }] : [])],
    items: (rman || []).slice(0, 12).map((r) => [r.input_type, r.end_time, num(r.output_bytes), num(r.elapsed_seconds), r.status]) };

  const slowDue = !prev?.slowAt || now - prev.slowAt >= SLOW_EVERY_MS;
  const slow = slowDue ? await soft(slowSnapshots(q), null) : null;
  const metrics = {
    up: 1,
    connections: sessions.length,
    connections_pct: info.processes ? (100 * sessions.length) / Number(info.processes) : null,
    active_sessions: active.length,
    idle_in_tx: idleTx.length,
    blocked_sessions: sessions.filter((s) => s.blockedBy.length).length,
    longest_query_sec: active.length ? Math.max(...active.map((s) => s.querySec || 0)) : 0,
    longest_tx_sec: Math.max(0, ...sessions.map((s) => s.xactSec || 0)),
    db_size_bytes: num(info.size_bytes),
    tps: commits === null ? null : commits + (rollbacks || 0),
    rollbacks_per_sec: rollbacks,
    cache_hit_pct: dl ? 100 * (1 - Math.max(0, (dp || 0) - (dd || 0)) / dl) : null,
    deadlocks: delta(st['enqueue deadlocks'], p['enqueue deadlocks']),
    tablespace_used_pct: permTs.length ? Math.max(...permTs.map((x) => num(x.pct))) : null,
    replication_lag_sec: role === 'replica' ? replication.replica.lag : null,
    replicas: role === 'replica' ? null : replication.standbys.length,
    backup_full_age_sec: lastFull ? (now - new Date(lastFull)) / 1000 : null,
    backup_log_age_sec: info.log_mode === 'ARCHIVELOG' && lastArch ? (now - new Date(lastArch)) / 1000 : null,
    db_load: ash.load,
  };
  return {
    metrics,
    clientAddrs: [...new Set(sessions.map((s) => s.client).filter(Boolean))],
    snapshots: {
      ...(slow || {}),
      info: { engine, version: `Oracle ${info.version}`, versionFull: info.banner, started: info.startup_time, role, database: `${info.name}${info.con && info.con !== 'CDB$ROOT' ? ` · ${info.con}` : ''}`,
        openMode: info.open_mode, databaseRole: info.database_role, maxConnections: num(info.processes), pgStatStatements: S.queries.available, waits: {}, serverConnections: sessions.length },
      sessions: { items: sessions.sort((a, b) => (b.state === 'active') - (a.state === 'active') || (b.querySec || 0) - (a.querySec || 0)).slice(0, 300), total: sessions.length },
      locks: locksFrom(sessions),
      queries: S.queries,
      replication,
      backups,
      engine: { panels: [{ title: 'Tablespaces', sub: 'How full each is, counting how far it can still grow', columns: ['Tablespace', 'Kind', 'Used', 'Can grow to', 'Full'], units: [null, null, 'bytes', 'bytes', 'pct'],
        rows: ts.map((x) => [x.name, x.contents, num(x.used), num(x.max_bytes), num(x.pct)]) }] },
    },
    prev: { at: now, st, statements: S.map, slowAt: slow ? now : prev?.slowAt || null },
    ash, statementDeltas: S.deltas, sampleMs,
  };
}

async function slowSnapshots(q) {
  const settings = Object.fromEntries((await soft(q(`SELECT name, value FROM v$parameter WHERE name IN (${PARAMS.map((p) => `'${p}'`).join(', ')})`), [])).map((r) => [r.name, r.value ?? '']));
  const users = await soft(q(`SELECT u.username AS name, u.account_status, u.expiry_date, (SELECT LISTAGG(granted_role, ',') WITHIN GROUP (ORDER BY granted_role) FROM dba_role_privs r WHERE r.grantee = u.username) AS member_of,
      (SELECT COUNT(*) FROM dba_sys_privs p WHERE p.grantee = u.username AND p.privilege IN ('CREATE USER', 'GRANT ANY ROLE', 'ALTER USER')) AS user_admin
    FROM dba_users u WHERE u.oracle_maintained = 'N'`), []);
  const roles = users.map((u) => { const m = (u.member_of || '').split(',').filter(Boolean);
    return { name: u.name, super: m.includes('DBA') || m.includes('SYSDBA'), createrole: Number(u.user_admin) > 0, createdb: false, login: /^OPEN/.test(u.account_status), replication: false, bypassrls: false, valid_until: u.expiry_date, member_of: m }; });
  const tables = await soft(q(`SELECT t.owner AS schema_, t.table_name AS name, t.num_rows AS live, t.last_analyzed AS analyzed, s.stale_stats, NVL(g.bytes, 0) AS size_
    FROM dba_tables t LEFT JOIN dba_tab_statistics s ON s.owner = t.owner AND s.table_name = t.table_name AND s.object_type = 'TABLE'
      LEFT JOIN (SELECT owner, segment_name, SUM(bytes) AS bytes FROM dba_segments WHERE segment_type LIKE 'TABLE%' GROUP BY owner, segment_name) g ON g.owner = t.owner AND g.segment_name = t.table_name
    WHERE t.owner IN (SELECT username FROM dba_users WHERE oracle_maintained = 'N') ORDER BY NVL(g.bytes, 0) DESC FETCH FIRST 200 ROWS ONLY`), []);
  const idx = await soft(q(`SELECT i.owner AS schema_, i.table_name AS table_, i.index_name AS name, i.uniqueness, NVL(g.bytes, 0) AS size_, u.total_access_count AS scans,
      (SELECT LISTAGG(column_name, ',') WITHIN GROUP (ORDER BY column_position) FROM dba_ind_columns c WHERE c.index_owner = i.owner AND c.index_name = i.index_name) AS cols,
      (SELECT COUNT(*) FROM dba_constraints k WHERE k.owner = i.owner AND k.index_name = i.index_name AND k.constraint_type = 'P') AS pk
    FROM dba_indexes i LEFT JOIN (SELECT owner, segment_name, SUM(bytes) AS bytes FROM dba_segments WHERE segment_type LIKE 'INDEX%' GROUP BY owner, segment_name) g ON g.owner = i.owner AND g.segment_name = i.index_name
      LEFT JOIN dba_index_usage u ON u.owner = i.owner AND u.name = i.index_name
    WHERE i.owner IN (SELECT username FROM dba_users WHERE oracle_maintained = 'N') ORDER BY NVL(g.bytes, 0) DESC FETCH FIRST 400 ROWS ONLY`), []);
  return {
    settings, roles,
    tables: { engine, items: tables.map((t) => ({ schema: t.schema_, name: t.name, live: num(t.live) || 0, dead: 0, seq_scan: 0, seq_read: 0, idx_scan: 0, mod_since_analyze: t.stale_stats === 'YES' ? Number(t.live || 0) : 0,
      vacuumed: null, analyzed: t.analyzed, autovacuums: 0, size: num(t.size_), heap: num(t.size_), xid_age: 0 })), statsReset: null },
    // dba_index_usage only counts once index usage tracking has seen the index; an index it hasn't seen is unknown, not unused
    indexes: { engine, statsReset: null, items: idx.map((i) => ({ schema: i.schema_, table: i.table_, name: i.name, scans: i.scans === null ? null : num(i.scans), size: num(i.size_) || 0,
      unique: i.uniqueness === 'UNIQUE', primary: Number(i.pk) > 0, def: indexDef(i.name, i.schema_, i.table_, String(i.cols || '').split(',').filter(Boolean), i.uniqueness === 'UNIQUE') })) },
  };
}
