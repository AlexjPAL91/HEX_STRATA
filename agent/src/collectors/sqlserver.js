// SQL Server and Azure SQL collector. A login with VIEW SERVER STATE (on Azure SQL Database: VIEW DATABASE STATE)
// reads everything; msdb backup history needs read access to msdb. Works on SQL Server 2016+, Azure SQL Database and
// Azure SQL Managed Instance; parts a version or service doesn't have are skipped.
// the driver loads on first use: an agent only needs the drivers of the engines it checks
const driver = async () => (await import('mssql')).default;
import { TAG, rate, delta, num, clip, sampleLoad, statements, locksFrom, indexDef, soft } from './common.js';

export const engine = 'sqlserver';
export const label = 'SQL Server / Azure SQL';
export const defaultPort = 1433;

export const setupSql = (dbname = 'your_database') => `-- SQL Server: run as a sysadmin. Choose a long random password.
CREATE LOGIN hex_monitor WITH PASSWORD = 'change-me', CHECK_POLICY = ON;
GRANT VIEW SERVER STATE TO hex_monitor;            -- sessions, waits, query statistics (2022+: VIEW SERVER PERFORMANCE STATE)
GRANT VIEW ANY DEFINITION TO hex_monitor;          -- index and table definitions, certificate and password expiry dates
USE [${dbname}]; CREATE USER hex_monitor FOR LOGIN hex_monitor;
USE msdb; CREATE USER hex_monitor FOR LOGIN hex_monitor; ALTER ROLE db_datareader ADD MEMBER hex_monitor;  -- backup history and SQL Agent jobs
-- Synthetic checks read your own tables: in the database, GRANT SELECT ON the tables a check reads TO hex_monitor;

-- Azure SQL Database: in the user database, as its admin
-- CREATE USER hex_monitor WITH PASSWORD = 'change-me';
-- GRANT VIEW DATABASE STATE TO hex_monitor;`;

/** Connect and return a small adapter: query(text) → rows, end(). */
export async function connect(t, password) {
  const enc = t.ssl !== 'disable';
  const sql = await driver();
  const pool = new sql.ConnectionPool({
    server: t.host, port: t.port || defaultPort, database: t.dbname || undefined, user: t.username, password,
    options: { encrypt: enc, trustServerCertificate: t.ssl !== 'verify', appName: 'Hex monitor' },
    connectionTimeout: 10000, requestTimeout: 20000, pool: { max: 1, min: 0 },
  });
  await pool.connect();
  return { query: async (q) => (await pool.request().query(`${TAG} ${q}`)).recordset || [], end: () => pool.close() };
}

// wait types → the wait classes on the load chart
export function waitClass(type, status) {
  if (!type) return status === 'running' || status === 'runnable' ? 'CPU' : 'Other';
  if (/^LCK_/.test(type)) return 'Lock';
  if (/^(PAGEIOLATCH_|IO_COMPLETION|WRITELOG|ASYNC_IO_COMPLETION|BACKUPIO|LOGBUFFER)/.test(type)) return 'IO';
  if (/^(PAGELATCH_|LATCH_)/.test(type)) return 'LWLock';
  if (/^ASYNC_NETWORK_IO/.test(type)) return 'Client';
  if (/^(CX|HADR_|THREADPOOL|RESOURCE_SEMAPHORE)/.test(type)) return 'IPC';
  if (type === 'SOS_SCHEDULER_YIELD') return 'CPU';
  return 'Other';
}
const SLOW_EVERY_MS = 10 * 60e3;
const SETTINGS = ['max server memory (MB)', 'max degree of parallelism', 'cost threshold for parallelism', 'optimize for ad hoc workloads', 'backup compression default',
  'remote admin connections', 'xp_cmdshell', 'clr enabled', 'Ad Hoc Distributed Queries', 'contained database authentication', 'max worker threads', 'user connections'];
const STMT = `SUBSTRING(t.text, (qs.statement_start_offset / 2) + 1, ((CASE qs.statement_end_offset WHEN -1 THEN DATALENGTH(t.text) ELSE qs.statement_end_offset END - qs.statement_start_offset) / 2) + 1)`;

export async function collect(c, prev = null) {
  const now = Date.now(), q = c.query;
  const info = (await q(`SELECT @@VERSION AS version, CAST(SERVERPROPERTY('ProductVersion') AS varchar(40)) AS pv, CAST(SERVERPROPERTY('Edition') AS varchar(80)) AS edition,
      CAST(SERVERPROPERTY('EngineEdition') AS int) AS ee, DB_NAME() AS db, @@SPID AS spid, @@MAX_CONNECTIONS AS max_conns,
      (SELECT SUM(CAST(size AS bigint)) * 8192 FROM sys.database_files) AS size,
      (SELECT SUM(CAST(FILEPROPERTY(name, 'SpaceUsed') AS bigint)) * 8192 FROM sys.database_files WHERE type = 0) AS data_used,
      (SELECT recovery_model_desc FROM sys.databases WHERE database_id = DB_ID()) AS recovery`))[0];
  const azureDb = info.ee === 5;
  const started = azureDb ? null : (await soft(q('SELECT sqlserver_start_time AS s, cpu_count AS cpus FROM sys.dm_os_sys_info'), []))[0];

  // load: what running requests wait on
  const { ash, sampleMs } = await sampleLoad(async () => (await q(`SELECT r.session_id, r.status, r.wait_type, s.login_name AS usr, s.program_name AS app, CONVERT(varchar(34), r.query_hash, 1) AS qid,
      LEFT(t.text, 400) AS query FROM sys.dm_exec_requests r JOIN sys.dm_exec_sessions s ON s.session_id = r.session_id OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
      WHERE s.is_user_process = 1 AND r.session_id <> @@SPID AND s.program_name <> 'Hex monitor' AND r.database_id = DB_ID()`))
    .map((r) => ({ qid: r.qid, query: r.query, user: r.usr, app: r.app, wait: waitClass(r.wait_type, r.status), event: r.wait_type || 'CPU' })));

  // sessions in this database, with what they run and who blocks them
  const sess = await q(`SELECT s.session_id AS pid, DB_NAME(s.database_id) AS db, s.login_name AS usr, s.program_name AS app, c.client_net_address AS client, s.status,
      r.status AS rstatus, r.wait_type, r.wait_resource, r.blocking_session_id AS blocker, r.total_elapsed_time / 1000.0 AS query_sec, s.open_transaction_count AS open_tx,
      DATEDIFF(second, s.last_request_end_time, SYSDATETIME()) AS idle_sec, DATEDIFF(second, at.transaction_begin_time, SYSDATETIME()) AS xact_sec,
      LEFT(COALESCE(t.text, lt.text), 2000) AS query
    FROM sys.dm_exec_sessions s LEFT JOIN sys.dm_exec_connections c ON c.session_id = s.session_id AND c.net_transport <> 'Session'
      LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
      OUTER APPLY sys.dm_exec_sql_text(c.most_recent_sql_handle) lt
      LEFT JOIN sys.dm_tran_session_transactions st ON st.session_id = s.session_id LEFT JOIN sys.dm_tran_active_transactions at ON at.transaction_id = st.transaction_id
    WHERE s.is_user_process = 1 AND s.session_id <> @@SPID AND s.program_name <> 'Hex monitor' AND s.database_id = DB_ID()`);
  const sessions = sess.map((s) => {
    const active = !!s.rstatus && s.rstatus !== 'background';
    return { pid: s.pid, db: s.db, user: s.usr, app: s.app, client: s.client, state: active ? 'active' : s.open_tx > 0 ? 'idle in transaction' : 'idle',
      wait: s.wait_type ? `${s.wait_type}${s.wait_resource ? `: ${s.wait_resource}` : ''}` : null, blockedBy: s.blocker ? [s.blocker] : [], querySec: active ? num(s.query_sec) : null,
      xactSec: num(s.xact_sec), stateSec: active ? num(s.query_sec) : num(s.idle_sec), query: clip(s.query, 2000) };
  });
  const active = sessions.filter((s) => s.state === 'active'), idleTx = sessions.filter((s) => s.state === 'idle in transaction');
  const userConns = num((await soft(q("SELECT COUNT(*) AS n FROM sys.dm_exec_sessions WHERE is_user_process = 1"), [{ n: null }]))[0]?.n);

  // performance counters: cumulative ones become rates
  const pc = Object.fromEntries((await soft(q(`SELECT RTRIM(counter_name) AS n, RTRIM(instance_name) AS i, cntr_value AS v FROM sys.dm_os_performance_counters
    WHERE counter_name IN ('Batch Requests/sec', 'Transactions/sec', 'Page life expectancy', 'Buffer cache hit ratio', 'Buffer cache hit ratio base',
      'Number of Deadlocks/sec', 'Lock Waits/sec', 'Percent Log Used', 'Log Flush Waits/sec', 'User Connections')`), []))
    .filter((r) => !['Transactions/sec', 'Percent Log Used'].includes(r.n) || r.i === info.db || (r.n === 'Transactions/sec' && azureDb))
    .map((r) => [r.n === 'Number of Deadlocks/sec' || r.n === 'Lock Waits/sec' ? (r.i === '_Total' ? r.n : `${r.n}:${r.i}`) : r.n, num(r.v)]));
  const secs = prev?.at ? (now - prev.at) / 1000 : null, p = prev?.pc || {};
  const hits = pc['Buffer cache hit ratio'], base = pc['Buffer cache hit ratio base'];

  // Azure SQL Database reports its own resource use against the service tier
  const azure = azureDb ? (await soft(q(`SELECT TOP 1 avg_cpu_percent AS cpu, avg_data_io_percent AS io, avg_log_write_percent AS logw, max_session_percent AS sessions,
      max_worker_percent AS workers FROM sys.dm_db_resource_stats ORDER BY end_time DESC`), []))[0] : null;

  // top queries, by query hash, as the change since the last check
  const st = await soft(q(`SELECT TOP 300 CONVERT(varchar(34), qs.query_hash, 1) AS id, SUM(qs.execution_count) AS calls, SUM(qs.total_elapsed_time) / 1000.0 AS total_ms,
      SUM(qs.total_rows) AS rows, SUM(qs.total_logical_reads) AS lreads, SUM(qs.total_physical_reads) AS preads, MIN(LEFT(${STMT}, 4000)) AS query
    FROM sys.dm_exec_query_stats qs CROSS APPLY sys.dm_exec_sql_text(qs.sql_handle) t
    WHERE (t.dbid = DB_ID() OR t.dbid IS NULL) AND t.text NOT LIKE '%hex-monitor%' GROUP BY qs.query_hash ORDER BY SUM(qs.total_elapsed_time) DESC`), null);
  const S = st ? statements(st.map((r) => ({ id: r.id, query: r.query, calls: r.calls, totalMs: r.total_ms, rows: r.rows, hitPct: Number(r.lreads) ? 100 * (1 - Number(r.preads) / Number(r.lreads)) : null })), prev, now)
    : { queries: { available: false, reason: 'The monitoring login can’t read query statistics: GRANT VIEW SERVER STATE (Azure SQL Database: VIEW DATABASE STATE).', items: [] }, deltas: [], map: null };

  // Always On availability groups, or Azure geo-replication
  const ag = await soft(q(`SELECT ag.name AS ag, ar.replica_server_name AS name, ars.role_desc AS role, ars.synchronization_health_desc AS health, drs.synchronization_state_desc AS state,
      drs.is_local, drs.log_send_queue_size AS send_kb, drs.redo_queue_size AS redo_kb, drs.secondary_lag_seconds AS lag, ar.availability_mode_desc AS mode
    FROM sys.dm_hadr_database_replica_states drs JOIN sys.availability_replicas ar ON ar.replica_id = drs.replica_id JOIN sys.availability_groups ag ON ag.group_id = drs.group_id
      LEFT JOIN sys.dm_hadr_availability_replica_states ars ON ars.replica_id = drs.replica_id WHERE drs.database_id = DB_ID()`), []);
  const geo = azureDb ? await soft(q('SELECT partner_server AS name, partner_database AS db, role_desc AS role, replication_state_desc AS state, replication_lag_sec AS lag FROM sys.dm_geo_replication_link_status'), []) : [];
  const local = ag.find((r) => r.is_local);
  // dm_geo_replication_link_status reports this database's own role in each link
  const geoSecondary = geo.find((g) => /SECONDARY/.test(g.role || ''));
  const isSecondary = !!((local && /SECONDARY/.test(local.role || '')) || geoSecondary);
  const others = ag.filter((r) => !r.is_local);
  const lags = [...others.map((r) => num(r.lag)), ...geo.map((g) => num(g.lag))].filter((x) => x !== null);
  const replication = {
    role: isSecondary ? 'replica' : 'primary',
    standbys: isSecondary ? [] : [...others.map((r) => ({ name: `${r.name} (${r.ag})`, client: r.name, state: `${r.state || ''} · ${r.health || ''}`.trim(), sync_state: r.mode === 'SYNCHRONOUS_COMMIT' ? 'sync' : 'async',
      write_lag: null, replay_lag: num(r.lag), behind_bytes: (num(r.send_kb) || 0) * 1024 + (num(r.redo_kb) || 0) * 1024 })),
    ...geo.map((g) => ({ name: `${g.name}/${g.db} (geo)`, client: g.name, state: g.state, sync_state: 'async', write_lag: null, replay_lag: num(g.lag), behind_bytes: null }))],
    slots: [], replica: isSecondary ? (geoSecondary ? { lag: num(geoSecondary.lag), upstream: `${geoSecondary.name}/${geoSecondary.db}`, receiver: geoSecondary.state, received: '', replayed: '' }
      : { lag: num(local.lag), upstream: ag.find((r) => /PRIMARY/.test(r.role || ''))?.name || null, receiver: local.state, received: '', replayed: '' }) : null,
  };

  // backups from msdb (Azure SQL Database backs itself up: no msdb)
  let backups = { engine, title: 'Backups', facts: [], items: [], columns: ['Type', 'Finished', 'Size', 'Took', 'Device'] }, fullAge = null, logAge = null;
  if (azureDb) backups.facts.push({ label: 'Managed by Azure', value: 'Azure SQL Database takes full, differential and log backups itself; see point-in-time restore in the Azure portal.' });
  else {
    const last = await soft(q(`SELECT type, MAX(backup_finish_date) AS last FROM msdb.dbo.backupset WHERE database_name = DB_NAME() GROUP BY type`), null);
    if (!last) backups.facts.push({ label: 'Backup history', value: 'The monitoring login can’t read msdb. Add it to db_datareader in msdb.', status: 'warn' });
    else {
      const L = Object.fromEntries(last.map((r) => [r.type, r.last]));
      fullAge = L.D ? (now - new Date(L.D)) / 1000 : null;
      logAge = info.recovery !== 'SIMPLE' && L.L ? (now - new Date(L.L)) / 1000 : null;
      const age = (d) => (d ? `${new Date(d).toISOString().replace('T', ' ').slice(0, 16)} UTC` : 'Never');
      backups.facts.push({ label: 'Recovery model', value: info.recovery }, { label: 'Last full', value: age(L.D), status: !L.D || fullAge > 26 * 3600 ? 'bad' : 'good' },
        { label: 'Last differential', value: age(L.I) }, { label: 'Last log', value: info.recovery === 'SIMPLE' ? 'Not used (SIMPLE recovery)' : age(L.L), status: info.recovery === 'SIMPLE' ? undefined : !L.L || logAge > 3600 ? 'warn' : 'good' });
      backups.items = (await soft(q(`SELECT TOP 12 CASE type WHEN 'D' THEN 'Full' WHEN 'I' THEN 'Differential' WHEN 'L' THEN 'Log' ELSE type END AS kind, b.backup_finish_date AS finished,
          COALESCE(b.compressed_backup_size, b.backup_size) AS size, DATEDIFF(second, b.backup_start_date, b.backup_finish_date) AS took, MAX(f.physical_device_name) AS device
        FROM msdb.dbo.backupset b LEFT JOIN msdb.dbo.backupmediafamily f ON f.media_set_id = b.media_set_id WHERE b.database_name = DB_NAME()
        GROUP BY b.backup_set_id, b.type, b.backup_finish_date, b.backup_start_date, b.compressed_backup_size, b.backup_size ORDER BY b.backup_finish_date DESC`), []))
        .map((b) => [b.kind, b.finished, num(b.size), num(b.took), b.device]);
    }
  }

  // the database's files: how full each is and how it grows
  const files = await soft(q(`SELECT name, type_desc AS kind, physical_name AS path, CAST(size AS bigint) * 8192 AS size, CAST(FILEPROPERTY(name, 'SpaceUsed') AS bigint) * 8192 AS used,
      CASE WHEN max_size = -1 THEN NULL WHEN max_size = 0 THEN CAST(size AS bigint) * 8192 ELSE CAST(max_size AS bigint) * 8192 END AS max,
      CASE WHEN growth = 0 THEN 'Off' WHEN is_percent_growth = 1 THEN CONCAT(growth, '%') ELSE CONCAT(CAST(growth AS bigint) * 8 / 1024, ' MB') END AS growth
    FROM sys.database_files`), []);
  const enginePanels = files.length ? [{ title: 'Database files', sub: 'Data and log files, how full they are and how they grow', columns: ['File', 'Kind', 'Size', 'Used', 'Used %', 'Limit', 'Grows by', 'Path'],
    units: [null, null, 'bytes', 'bytes', 'pct', 'bytes', null, null],
    rows: files.map((f) => [f.name, f.kind === 'ROWS' ? 'Data' : f.kind === 'LOG' ? 'Log' : f.kind, num(f.size), num(f.used), num(f.size) ? (100 * num(f.used)) / num(f.size) : null, num(f.max), f.growth, f.path]) }] : [];

  // the slow-changing parts, every 10 minutes
  const slowDue = !prev?.slowAt || now - prev.slowAt >= SLOW_EVERY_MS;
  const slow = slowDue ? await soft(slowSnapshots(q, info, azureDb), null) : null;

  const lw = pc['Percent Log Used'];
  const metrics = {
    up: 1,
    connections: sessions.length,
    server_connections: userConns,
    connections_pct: azure ? num(azure.sessions) : null,
    active_sessions: active.length,
    idle_in_tx: idleTx.length,
    idle_in_tx_sec: idleTx.length ? Math.max(...idleTx.map((s) => s.stateSec || 0)) : 0,
    blocked_sessions: sessions.filter((s) => s.blockedBy.length).length,
    longest_query_sec: active.length ? Math.max(...active.map((s) => s.querySec || 0)) : 0,
    longest_tx_sec: Math.max(0, ...sessions.map((s) => s.xactSec || 0)),
    db_size_bytes: num(info.size),
    tps: rate(pc['Transactions/sec'], p['Transactions/sec'], secs),
    queries_per_sec: rate(pc['Batch Requests/sec'], p['Batch Requests/sec'], secs),
    cache_hit_pct: hits !== undefined && base ? (100 * hits) / base : null,
    page_life_sec: pc['Page life expectancy'] ?? null,
    deadlocks: delta(pc['Number of Deadlocks/sec'], p['Number of Deadlocks/sec']),
    log_used_pct: lw ?? null,
    cpu_pct: azure ? num(azure.cpu) : null,
    replication_lag_sec: replication.role === 'replica' ? replication.replica.lag : lags.length ? Math.max(...lags) : null,
    replicas: replication.role === 'replica' ? null : replication.standbys.length,
    backup_full_age_sec: fullAge,
    backup_log_age_sec: logAge,
    db_load: ash.load,
  };
  return {
    metrics,
    clientAddrs: [...new Set(sessions.map((s) => s.client).filter(Boolean))],
    snapshots: {
      ...(slow || {}),
      info: { engine, version: `SQL Server ${info.pv}${azureDb ? ' (Azure SQL Database)' : info.ee === 8 ? ' (Azure SQL Managed Instance)' : ''}`, versionFull: String(info.version).split('\n')[0], edition: info.edition,
        started: started?.s || null, role: replication.role, database: info.db, maxConnections: info.max_conns, recoveryModel: info.recovery, cpus: started?.cpus || null,
        pgStatStatements: S.queries.available, waits: Object.fromEntries(Object.entries(active.reduce((o, s) => { const k = s.wait?.split(':')[0]; if (k) o[k] = (o[k] || 0) + 1; return o; }, {}))),
        serverConnections: userConns },
      sessions: { items: sessions.sort((a, b) => (b.state === 'active') - (a.state === 'active') || (b.querySec || 0) - (a.querySec || 0)).slice(0, 300), total: sessions.length },
      locks: locksFrom(sessions),
      queries: S.queries,
      replication,
      backups,
      engine: { panels: enginePanels },
    },
    prev: { at: now, pc, statements: S.map, slowAt: slow ? now : prev?.slowAt || null },
    ash, statementDeltas: S.deltas, sampleMs,
  };
}

async function slowSnapshots(q, info, azureDb) {
  const cfg = await soft(q(`SELECT name, CAST(value_in_use AS varchar(40)) AS v FROM sys.configurations WHERE name IN (${SETTINGS.map((s) => `'${s}'`).join(', ')})`), []);
  const db = (await soft(q(`SELECT compatibility_level, is_read_committed_snapshot_on AS rcsi, snapshot_isolation_state_desc AS snapshot, page_verify_option_desc AS page_verify,
      is_auto_shrink_on AS auto_shrink, is_auto_close_on AS auto_close, is_auto_create_stats_on AS auto_create_stats, is_auto_update_stats_on AS auto_update_stats,
      is_encrypted AS tde, recovery_model_desc AS recovery_model, is_query_store_on AS query_store FROM sys.databases WHERE database_id = DB_ID()`), []))[0] || {};
  const settings = Object.fromEntries([...cfg.map((r) => [r.name, r.v]), ...Object.entries(db).map(([k, v]) => [k, typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v)])]);
  settings.encrypted_connections = (await soft(q("SELECT CAST(encrypt_option AS varchar(10)) AS e FROM sys.dm_exec_connections WHERE session_id = @@SPID"), [{}]))[0]?.e === 'TRUE' ? 'on' : 'off';
  // logins with their server roles (Azure SQL Database: database users and roles)
  let roles = await soft(q(`SELECT p.name, p.is_disabled AS disabled, p.type_desc AS kind, (SELECT STRING_AGG(r.name, ',') FROM sys.server_role_members m JOIN sys.server_principals r ON r.principal_id = m.role_principal_id
      WHERE m.member_principal_id = p.principal_id) AS member_of FROM sys.server_principals p WHERE p.type IN ('S', 'U', 'G', 'E', 'X') AND p.name NOT LIKE '##%' AND p.name NOT LIKE 'NT %'`), null);
  if (!roles || azureDb) roles = await soft(q(`SELECT p.name, 0 AS disabled, p.type_desc AS kind, (SELECT STRING_AGG(r.name, ',') FROM sys.database_role_members m JOIN sys.database_principals r ON r.principal_id = m.role_principal_id
      WHERE m.member_principal_id = p.principal_id) AS member_of FROM sys.database_principals p WHERE p.type IN ('S', 'U', 'G', 'E', 'X') AND p.name NOT IN ('dbo', 'guest', 'INFORMATION_SCHEMA', 'sys')`), []);
  const roleList = roles.map((r) => { const m = (r.member_of || '').split(',').filter(Boolean);
    return { name: r.name, super: m.includes('sysadmin') || m.includes('db_owner'), createrole: m.includes('securityadmin') || m.includes('db_securityadmin'), createdb: m.includes('dbcreator'),
      login: !r.disabled, replication: false, bypassrls: false, valid_until: null, member_of: m.sort() }; });
  const tables = await soft(q(`SELECT TOP 200 s.name AS [schema], t.name, SUM(CASE WHEN p.index_id IN (0, 1) THEN p.row_count ELSE 0 END) AS live, SUM(p.used_page_count) * 8192 AS size,
      SUM(CASE WHEN p.index_id IN (0, 1) THEN p.used_page_count ELSE 0 END) * 8192 AS heap,
      (SELECT SUM(user_scans) FROM sys.dm_db_index_usage_stats u WHERE u.database_id = DB_ID() AND u.object_id = t.object_id AND u.index_id IN (0, 1)) AS seq_scan,
      (SELECT SUM(user_seeks + user_lookups) FROM sys.dm_db_index_usage_stats u WHERE u.database_id = DB_ID() AND u.object_id = t.object_id) AS idx_scan,
      (SELECT MAX(sp.modification_counter) FROM sys.stats st CROSS APPLY sys.dm_db_stats_properties(st.object_id, st.stats_id) sp WHERE st.object_id = t.object_id) AS mod_since_analyze,
      (SELECT MAX(sp.last_updated) FROM sys.stats st CROSS APPLY sys.dm_db_stats_properties(st.object_id, st.stats_id) sp WHERE st.object_id = t.object_id) AS analyzed
    FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id JOIN sys.dm_db_partition_stats p ON p.object_id = t.object_id
    GROUP BY s.name, t.name, t.object_id ORDER BY SUM(p.used_page_count) DESC`), []);
  const idx = await soft(q(`SELECT TOP 400 s.name AS [schema], t.name AS [table], i.name, i.is_unique AS uq, i.is_primary_key AS pk,
      COALESCE(u.user_seeks + u.user_scans + u.user_lookups, 0) AS scans, (SELECT SUM(used_page_count) FROM sys.dm_db_partition_stats p WHERE p.object_id = i.object_id AND p.index_id = i.index_id) * 8192 AS size,
      (SELECT STRING_AGG(c.name, ',') WITHIN GROUP (ORDER BY ic.key_ordinal) FROM sys.index_columns ic JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
        WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0) AS cols
    FROM sys.indexes i JOIN sys.tables t ON t.object_id = i.object_id JOIN sys.schemas s ON s.schema_id = t.schema_id
      LEFT JOIN sys.dm_db_index_usage_stats u ON u.database_id = DB_ID() AND u.object_id = i.object_id AND u.index_id = i.index_id
    WHERE i.type IN (1, 2) AND i.is_hypothetical = 0 ORDER BY size DESC`), []);
  // SQL Server keeps its own list of indexes it wished it had, with how much they'd help
  const missing = await soft(q(`SELECT TOP 20 OBJECT_SCHEMA_NAME(d.object_id) AS [schema], OBJECT_NAME(d.object_id) AS [table], d.equality_columns AS eq, d.inequality_columns AS ineq,
      d.included_columns AS inc, s.user_seeks + s.user_scans AS uses, s.avg_user_impact AS impact, s.avg_total_user_cost AS cost
    FROM sys.dm_db_missing_index_details d JOIN sys.dm_db_missing_index_groups g ON g.index_handle = d.index_handle JOIN sys.dm_db_missing_index_group_stats s ON s.group_handle = g.index_group_handle
    WHERE d.database_id = DB_ID() ORDER BY s.avg_total_user_cost * s.avg_user_impact * (s.user_seeks + s.user_scans) DESC`), []);
  const up = await soft(q("SELECT sqlserver_start_time AS s FROM sys.dm_os_sys_info"), [{}]);
  const cols = (s) => String(s || '').split(',').map((x) => x.trim().replace(/^\[|\]$/g, '')).filter(Boolean);
  return {
    settings, roles: roleList,
    tables: { engine, items: tables.map((t) => ({ schema: t.schema, name: t.name, live: num(t.live), dead: 0, seq_scan: num(t.seq_scan) || 0, seq_read: (num(t.seq_scan) || 0) * (num(t.live) || 0), idx_scan: num(t.idx_scan) || 0,
      mod_since_analyze: num(t.mod_since_analyze) || 0, vacuumed: null, analyzed: t.analyzed, autovacuums: 0, size: num(t.size), heap: num(t.heap), xid_age: 0 })), statsReset: up[0]?.s || null },
    indexes: { engine, statsReset: up[0]?.s || null, items: idx.map((i) => ({ schema: i.schema, table: i.table, name: i.name, scans: num(i.scans), size: num(i.size) || 0, unique: !!i.uq, primary: !!i.pk, def: indexDef(i.name, i.schema, i.table, cols(i.cols), i.uq) })),
      missing: missing.map((m) => ({ schema: m.schema, table: m.table, columns: [...cols(m.eq), ...cols(m.ineq)], include: cols(m.inc), uses: num(m.uses), impact: num(m.impact) })) },
  };
}
