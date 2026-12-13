// PostgreSQL collector. Works with a login that has the pg_monitor role (PostgreSQL 10+).
// Top queries need the pg_stat_statements extension in the monitored database; everything else works without it.
import pg from 'pg';

export const engine = 'postgres';
export const label = 'PostgreSQL';
export const defaultPort = 5432;

/** The SQL a DBA runs once to create Hex's read-only monitoring login. */
export const setupSql = (dbname = 'your_database') => `-- Run as a superuser (or the cloud provider's admin role). Choose a long random password.
CREATE ROLE hex_monitor WITH LOGIN PASSWORD 'change-me' CONNECTION LIMIT 5;
GRANT pg_monitor TO hex_monitor;          -- read-only access to the statistics views
GRANT CONNECT ON DATABASE ${dbname} TO hex_monitor;

-- Optional, for Top queries: needs shared_preload_libraries = 'pg_stat_statements' (on by default on
-- Azure, RDS, Cloud SQL and Neon), then in this database:
CREATE EXTENSION IF NOT EXISTS pg_stat_statements;`;

const SSL = { disable: false, prefer: { rejectUnauthorized: false }, require: { rejectUnauthorized: false }, verify: { rejectUnauthorized: true } };

export async function connect(t, password) {
  const client = new pg.Client({
    host: t.host, port: t.port || defaultPort, database: t.dbname, user: t.username, password,
    ssl: SSL[t.ssl] ?? SSL.prefer, connectionTimeoutMillis: 10000, statement_timeout: 15000, query_timeout: 20000,
    application_name: 'Hex monitor',
  });
  try { await client.connect(); }
  catch (e) {
    // "prefer" means try TLS, then plain, like libpq
    if (t.ssl === 'prefer' && /does not support SSL|SSL off/i.test(e.message)) return connect({ ...t, ssl: 'disable' }, password);
    throw e;
  }
  return client;
}

// Database load: what active sessions are waiting on, sampled a few times per check (like active session history).
const WAIT = (t) => (!t ? 'CPU' : ['Lock', 'LWLock', 'IO', 'IPC', 'Client'].includes(t) ? t : 'Other');
export const WAIT_CLASSES = ['CPU', 'IO', 'Lock', 'LWLock', 'IPC', 'Client', 'Other'];
async function sampleLoad(c, vnum, samples, spacingMs) {
  const waits = Object.fromEntries(WAIT_CLASSES.map((w) => [w, 0]));
  const items = new Map();
  const qid = vnum >= 140000 ? 'query_id::text' : 'NULL::text';
  for (let i = 0; i < samples; i++) {
    if (i) await new Promise((r) => setTimeout(r, spacingMs));
    const rows = (await c.query(`SELECT usename AS user, application_name AS app, wait_event_type AS wt, wait_event AS we, ${qid} AS qid, left(query, 400) AS q
      FROM pg_stat_activity WHERE state = 'active' AND backend_type = 'client backend' AND datname = current_database()
        AND pid <> pg_backend_pid() AND application_name <> 'Hex monitor'`)).rows;
    for (const r of rows) {
      const w = WAIT(r.wt);
      waits[w]++;
      const k = `${r.qid || r.q}|${r.user}|${w}`;
      const it = items.get(k) || { qid: r.qid || null, query: r.q, user: r.user, app: r.app, wait: w, event: r.we ? `${r.wt}: ${r.we}` : 'CPU', n: 0 };
      it.n++;
      items.set(k, it);
    }
  }
  for (const w of WAIT_CLASSES) waits[w] = waits[w] / samples;
  const load = WAIT_CLASSES.reduce((n, w) => n + waits[w], 0);
  const top = [...items.values()].map((it) => ({ ...it, aas: it.n / samples, n: undefined })).sort((a, b) => b.aas - a.aas).slice(0, 25);
  return { samples, load, waits, top };
}

const num = (v) => (v === null || v === undefined ? null : Number(v));

// Settings compared across databases (config drift) and checked for security; read every 10 minutes with the rest below.
export const SETTINGS = ['max_connections', 'shared_buffers', 'work_mem', 'maintenance_work_mem', 'effective_cache_size', 'random_page_cost', 'effective_io_concurrency',
  'max_wal_size', 'checkpoint_timeout', 'wal_level', 'synchronous_commit', 'max_parallel_workers_per_gather', 'jit', 'autovacuum', 'autovacuum_vacuum_scale_factor',
  'autovacuum_max_workers', 'statement_timeout', 'idle_in_transaction_session_timeout', 'lock_timeout', 'log_min_duration_statement', 'log_connections',
  'log_lock_waits', 'track_io_timing', 'ssl', 'password_encryption', 'archive_mode', 'hot_standby_feedback', 'default_transaction_isolation', 'timezone'];
const SLOW_EVERY_MS = 10 * 60e3;

/** Settings, roles, tables and indexes: they change slowly, so they're read every 10 minutes, not every check. */
async function slowSnapshots(c, rows) {
  const settings = Object.fromEntries((await rows('SELECT name, current_setting(name) AS value FROM pg_settings WHERE name = ANY($1)', [SETTINGS])).map((r) => [r.name, r.value]));
  const roles = await rows(`SELECT r.rolname AS name, r.rolsuper AS super, r.rolcreaterole AS createrole, r.rolcreatedb AS createdb, r.rolcanlogin AS login,
      r.rolreplication AS replication, r.rolbypassrls AS bypassrls, r.rolvaliduntil AS valid_until,
      coalesce((SELECT array_agg(b.rolname ORDER BY b.rolname) FROM pg_auth_members m JOIN pg_roles b ON b.oid = m.roleid WHERE m.member = r.oid), '{}') AS member_of
    FROM pg_roles r WHERE r.rolname !~ '^pg_' ORDER BY r.rolname LIMIT 500`);
  const tables = await rows(`SELECT t.schemaname AS schema, t.relname AS name, t.n_live_tup::bigint AS live, t.n_dead_tup::bigint AS dead, t.seq_scan::bigint AS seq_scan,
      t.seq_tup_read::bigint AS seq_read, coalesce(t.idx_scan, 0)::bigint AS idx_scan, t.n_mod_since_analyze::bigint AS mod_since_analyze,
      greatest(t.last_vacuum, t.last_autovacuum) AS vacuumed, greatest(t.last_analyze, t.last_autoanalyze) AS analyzed, t.autovacuum_count::bigint AS autovacuums,
      pg_total_relation_size(t.relid)::bigint AS size, pg_relation_size(t.relid)::bigint AS heap, age(c.relfrozenxid)::bigint AS xid_age
    FROM pg_stat_user_tables t JOIN pg_class c ON c.oid = t.relid ORDER BY pg_total_relation_size(t.relid) DESC LIMIT 200`);
  const indexes = await rows(`SELECT s.schemaname AS schema, s.relname AS table, s.indexrelname AS name, s.idx_scan::bigint AS scans, pg_relation_size(s.indexrelid)::bigint AS size,
      i.indisunique AS unique, i.indisprimary AS primary, pg_get_indexdef(s.indexrelid) AS def
    FROM pg_stat_user_indexes s JOIN pg_index i ON i.indexrelid = s.indexrelid ORDER BY pg_relation_size(s.indexrelid) DESC LIMIT 400`);
  const reset = (await rows('SELECT stats_reset FROM pg_stat_database WHERE datname = current_database()'))[0]?.stats_reset || null;
  return { settings, roles, tables: { items: tables, statsReset: reset }, indexes: { items: indexes, statsReset: reset } };
}
const clip = (s, n = 2000) => (s && s.length > n ? s.slice(0, n) + '…' : s);

/**
 * One poll. prev: the counters from the last poll ({ db, statements, archiver, at }).
 * Returns { metrics, snapshots, prev } with rates worked out from prev where there is one.
 */
export async function collect(c, prev = null) {
  const now = Date.now();
  const r1 = async (sql, p) => (await c.query(sql, p)).rows[0];
  const rows = async (sql, p) => (await c.query(sql, p)).rows;

  const info = await r1(`SELECT version() AS version, current_setting('server_version_num')::int AS vnum, pg_postmaster_start_time() AS started,
    pg_is_in_recovery() AS replica, current_database() AS db, current_setting('max_connections')::int AS max_conns,
    current_setting('archive_mode') AS archive_mode, current_setting('shared_buffers') AS shared_buffers,
    pg_database_size(current_database())::bigint AS size,
    EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements') AS pgss,
    (SELECT setting FROM pg_settings WHERE name = 'shared_preload_libraries') AS preload,
    (SELECT max(age(datfrozenxid)) FROM pg_database)::bigint AS xid_age`);

  const ts = Date.now();
  const ash = await sampleLoad(c, info.vnum, Number(process.env.HEX_ASH_SAMPLES || 5), Number(process.env.HEX_ASH_SPACING_MS || 1000));
  // the pauses between load samples are Hex's own waiting, not the database being slow: kept out of response time
  const sampleMs = Date.now() - ts;

  // sessions across the whole server (connections count against max_connections server-wide)
  const sess = await rows(`SELECT pid, datname, usename, application_name AS app, client_addr::text AS client, backend_type, state,
      wait_event_type, wait_event, pg_blocking_pids(pid) AS blocked_by,
      extract(epoch FROM now() - query_start)::float AS query_sec, extract(epoch FROM now() - xact_start)::float AS xact_sec,
      extract(epoch FROM now() - state_change)::float AS state_sec, backend_start, left(query, 2000) AS query
    FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND application_name <> 'Hex monitor'`);
  // connections count against max_connections across the whole server; everything else is this database's own
  const serverClients = sess.filter((s) => s.backend_type === 'client backend');
  const clients = serverClients.filter((s) => s.datname === info.db);
  const active = clients.filter((s) => s.state === 'active');
  const blocked = clients.filter((s) => s.blocked_by && s.blocked_by.length);
  const idleTx = clients.filter((s) => /idle in transaction/.test(s.state || ''));

  const db = await r1(`SELECT xact_commit::bigint AS commits, xact_rollback::bigint AS rollbacks, blks_read::bigint AS reads, blks_hit::bigint AS hits,
      tup_returned::bigint AS returned, tup_fetched::bigint AS fetched, tup_inserted::bigint AS ins, tup_updated::bigint AS upd, tup_deleted::bigint AS del,
      deadlocks::bigint AS deadlocks, temp_bytes::bigint AS temp_bytes, conflicts::bigint AS conflicts
    FROM pg_stat_database WHERE datname = current_database()`);
  const archiver = await r1(`SELECT archived_count::bigint AS archived, last_archived_wal, last_archived_time, failed_count::bigint AS failed,
      last_failed_wal, last_failed_time, stats_reset FROM pg_stat_archiver`);

  // replication: as a primary, each standby; as a replica, how far behind it is
  const standbys = info.replica ? [] : await rows(`SELECT application_name AS name, client_addr::text AS client, state, sync_state,
      extract(epoch FROM write_lag)::float AS write_lag, extract(epoch FROM flush_lag)::float AS flush_lag, extract(epoch FROM replay_lag)::float AS replay_lag,
      pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::bigint AS behind_bytes, reply_time FROM pg_stat_replication`);
  const slots = await rows(`SELECT slot_name AS name, slot_type AS type, active, database,
      CASE WHEN pg_is_in_recovery() THEN NULL ELSE pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)::bigint END AS retained_bytes FROM pg_replication_slots`).catch(() => []);
  const replica = info.replica ? await r1(`SELECT extract(epoch FROM now() - pg_last_xact_replay_timestamp())::float AS lag,
      pg_last_wal_receive_lsn()::text AS received, pg_last_wal_replay_lsn()::text AS replayed,
      (SELECT status FROM pg_stat_wal_receiver LIMIT 1) AS receiver, (SELECT sender_host FROM pg_stat_wal_receiver LIMIT 1) AS upstream`) : null;

  // top queries, as the change since the last poll
  let statements = null, statementDeltas = [], queries = { available: info.pgss, reason: null, items: [] };
  if (!info.pgss) queries.reason = /pg_stat_statements/.test(info.preload || '') ? 'extension' : 'preload';
  else {
    const col = info.vnum >= 130000 ? { total: 'total_exec_time', mean: 'mean_exec_time' } : { total: 'total_time', mean: 'mean_time' };
    const st = await rows(`SELECT queryid::text AS id, left(query, 4000) AS query, calls::bigint AS calls, ${col.total}::float AS total_ms, rows::bigint AS rows,
        shared_blks_hit::bigint AS hit, shared_blks_read::bigint AS read
      FROM pg_stat_statements s JOIN pg_database d ON d.oid = s.dbid WHERE d.datname = current_database() AND queryid IS NOT NULL AND s.userid <> (SELECT oid FROM pg_roles WHERE rolname = current_user)
      ORDER BY ${col.total} DESC LIMIT 500`).catch((e) => { queries.available = false; queries.reason = e.message; return null; });
    if (st) {
      statements = Object.fromEntries(st.map((s) => [s.id, [s.calls, s.total_ms, s.rows]]));
      const before = prev?.statements || {};
      const since = prev?.at ? (now - prev.at) / 1000 : null;
      queries.window = since;
      // every query's cost since the last check, for query history (not just the top 50 shown)
      statementDeltas = st.map((x) => { const b = before[x.id]; return b && x.calls > b[0] ? { id: x.id, query: x.query, calls: x.calls - b[0], ms: Math.max(0, x.total_ms - b[1]), rows: Math.max(0, x.rows - b[2]) } : null; })
        .filter(Boolean).sort((a, b) => b.ms - a.ms).slice(0, 200);
      queries.items = st.map((s) => {
        const b = before[s.id];
        const d = b && s.calls >= b[0] ? { calls: s.calls - b[0], ms: s.total_ms - b[1], rows: s.rows - b[2] } : null;
        return { id: s.id, query: clip(s.query, 4000), calls: s.calls, totalMs: s.total_ms, meanMs: s.calls ? s.total_ms / s.calls : 0, rows: s.rows,
          hitPct: s.hit + s.read ? (100 * s.hit) / (s.hit + s.read) : null, recent: d && d.calls ? { calls: d.calls, ms: d.ms, meanMs: d.ms / d.calls, rows: d.rows } : null };
      }).sort((a, b) => (b.recent?.ms || 0) - (a.recent?.ms || 0) || b.totalMs - a.totalMs).slice(0, 50);
    }
  }

  // rates from the counters
  const p = prev?.db, secs = prev?.at ? (now - prev.at) / 1000 : null;
  const reset = p && Number(db.commits) < Number(p.commits); // statistics were reset, or the server restarted
  const delta = (k) => (p && !reset ? Math.max(0, Number(db[k]) - Number(p[k])) : null);
  const per = (v) => (v === null || !secs ? null : v / secs);
  const hits = delta('hits'), reads = delta('reads');
  const archFailed = prev?.archiver && Number(archiver.failed) >= Number(prev.archiver.failed) ? Number(archiver.failed) - Number(prev.archiver.failed) : null;
  const lags = standbys.map((s) => s.replay_lag ?? s.flush_lag ?? s.write_lag).filter((x) => x !== null);
  // on an idle primary replay_lag stays empty; a standby that is streaming and caught up is 0 behind
  const repLag = info.replica ? (replica?.received === replica?.replayed ? 0 : num(replica?.lag)) : standbys.length ? Math.max(0, ...lags) : null;
  const maxSec = (list, k) => (list.length ? Math.max(...list.map((s) => s[k] || 0)) : 0);

  const metrics = {
    up: 1,
    connections: clients.length,
    connections_pct: (100 * serverClients.length) / info.max_conns,
    server_connections: serverClients.length,
    active_sessions: active.length,
    idle_in_tx: idleTx.length,
    idle_in_tx_sec: maxSec(idleTx, 'state_sec'),
    blocked_sessions: blocked.length,
    longest_query_sec: maxSec(active, 'query_sec'),
    longest_tx_sec: maxSec(clients.filter((s) => s.xact_sec !== null), 'xact_sec'),
    db_size_bytes: Number(info.size),
    tps: per(delta('commits') === null ? null : delta('commits') + delta('rollbacks')),
    rollbacks_per_sec: per(delta('rollbacks')),
    rows_written_per_sec: per(delta('ins') === null ? null : delta('ins') + delta('upd') + delta('del')),
    rows_read_per_sec: per(delta('fetched')),
    cache_hit_pct: hits === null || hits + reads === 0 ? null : (100 * hits) / (hits + reads),
    deadlocks: delta('deadlocks'),
    temp_bytes_per_sec: per(delta('temp_bytes')),
    replication_lag_sec: repLag,
    replicas: info.replica ? null : standbys.length,
    archive_age_sec: info.archive_mode === 'off' || info.replica || !archiver.last_archived_time ? null : (now - new Date(archiver.last_archived_time).getTime()) / 1000,
    archive_failures: info.archive_mode === 'off' ? null : archFailed,
    xid_age_pct: (100 * Number(info.xid_age)) / 2 ** 31,
    db_load: ash.load,
  };

  const byWait = {};
  for (const s of active) if (s.wait_event_type) byWait[s.wait_event_type] = (byWait[s.wait_event_type] || 0) + 1;
  const sessions = clients.map((s) => ({ pid: s.pid, db: s.datname, user: s.usename, app: s.app, client: s.client, state: s.state,
    wait: s.wait_event_type ? `${s.wait_event_type}: ${s.wait_event}` : null, blockedBy: s.blocked_by || [], querySec: s.query_sec, xactSec: s.xact_sec,
    stateSec: s.state_sec, query: clip(s.query, 2000) })).sort((a, b) => (b.state === 'active') - (a.state === 'active') || (b.querySec || 0) - (a.querySec || 0)).slice(0, 300);
  // blocking chains: who holds the locks everyone is waiting on
  const blockers = new Set(blocked.flatMap((s) => s.blocked_by));
  const locks = {
    blocked: blocked.map((s) => ({ pid: s.pid, user: s.usename, app: s.app, waitingSec: s.state === 'active' ? s.query_sec : s.state_sec, wait: `${s.wait_event_type || ''}: ${s.wait_event || ''}`, blockedBy: s.blocked_by, query: clip(s.query, 600) })),
    blockers: sess.filter((s) => blockers.has(s.pid)).map((s) => ({ pid: s.pid, user: s.usename, app: s.app, state: s.state, xactSec: s.xact_sec, query: clip(s.query, 600),
      blocking: blocked.filter((b) => b.blocked_by.includes(s.pid)).length, root: !(s.blocked_by && s.blocked_by.length) })),
  };

  // the slow-changing parts, every 10 minutes (a failure here never fails the check)
  const slowDue = !prev?.slowAt || now - prev.slowAt >= SLOW_EVERY_MS;
  const slow = slowDue ? await slowSnapshots(c, rows).catch(() => null) : null;
  const clientAddrs = [...new Set(clients.map((s) => s.client).filter(Boolean))];

  return {
    metrics,
    clientAddrs,
    snapshots: {
      ...(slow || {}),
      info: { engine, version: info.version.split(' on ')[0], versionFull: info.version, started: info.started, role: info.replica ? 'replica' : 'primary', database: info.db,
        maxConnections: info.max_conns, sharedBuffers: info.shared_buffers, archiveMode: info.archive_mode, pgStatStatements: info.pgss, waits: byWait,
        serverSessions: sess.length, serverConnections: serverClients.length, backgroundProcesses: sess.filter((s) => s.backend_type !== 'client backend').length },
      sessions: { items: sessions, total: clients.length },
      locks,
      queries,
      replication: { role: info.replica ? 'replica' : 'primary', standbys, slots, replica },
      backups: { archiveMode: info.archive_mode, archiver: { ...archiver, archived: num(archiver.archived), failed: num(archiver.failed) } },
    },
    prev: { at: now, db, archiver: { failed: archiver.failed }, statements, slowAt: slow ? now : prev?.slowAt || null },
    ash,
    statementDeltas,
    sampleMs,
  };
}

/**
 * The execution plan of a query from pg_stat_statements, without running it. Its values are $1, $2…, so PostgreSQL 16+
 * plans it generically (EXPLAIN (GENERIC_PLAN)); older versions can only plan queries without parameters.
 * The monitoring login needs read access to the tables involved (GRANT pg_read_all_data TO hex_monitor, PostgreSQL 14+).
 */
export async function explain(c, query) {
  const vnum = Number((await c.query("SELECT current_setting('server_version_num') AS v")).rows[0].v);
  const q = String(query || '').trim().replace(/;\s*$/, '');
  if (!/^(select|with|insert|update|delete|values|table)\b/i.test(q)) throw new Error('Only queries that read or change rows have a plan to show.');
  const hasParams = /\$\d+/.test(q);
  if (hasParams && vnum < 160000) throw new Error('This query has parameters ($1…). Plans for those need PostgreSQL 16 or later.');
  await c.query('BEGIN READ ONLY');
  try {
    await c.query("SET LOCAL statement_timeout = '5s'");
    const r = await c.query(`EXPLAIN (${hasParams ? 'GENERIC_PLAN, ' : ''}FORMAT JSON, COSTS, VERBOSE) ${q}`);
    return r.rows[0]['QUERY PLAN'][0];
  } finally { await c.query('ROLLBACK').catch(() => {}); }
}
