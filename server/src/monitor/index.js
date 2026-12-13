// Hex monitoring: poll each monitored database on its interval, keep the numbers, and turn alert rules into incidents.
import { one, many, q, tx } from '../db.js';
import { open } from './secrets.js';
import * as postgres from './collectors/postgres.js';
import * as sqlserver from './collectors/sqlserver.js';
import * as oracle from './collectors/oracle.js';
import * as mysql from './collectors/mysql.js';
import * as mongodb from './collectors/mongodb.js';
import * as snowflake from './collectors/snowflake.js';
import { announce } from './channels.js';
import { decide as maintDecide, logDecision as maintLog, notifyWindowPeople as maintNotify, maintTick } from './maintenance.js';
import { baselinesOf, normalAt, evidenceFor, attachToProblem, touchProblem } from './insights.js';
import { extras } from './collectors/extras.js';

/** Collectors by engine. Each exports connect(t, password) → { query?, end }, collect(c, prev, t) and setupSql(db). */
export const COLLECTORS = { postgres, sqlserver, oracle, mysql, mongodb, snowflake };
// how each engine's connection fields read in the form; extra: engine-specific settings kept in options.extra
export const ENGINES = [
  { id: 'postgres', name: 'PostgreSQL', ready: true, port: 5432, icon: 'postgres' },
  { id: 'sqlserver', name: 'SQL Server / Azure SQL', ready: true, port: 1433, icon: 'sqlserver', labels: { dbname: 'Database' } },
  { id: 'oracle', name: 'Oracle', ready: true, port: 1521, icon: 'oracle', labels: { dbname: 'Service name' } },
  { id: 'mysql', name: 'MySQL / MariaDB', ready: true, port: 3306, icon: 'mysql' },
  { id: 'mongodb', name: 'MongoDB', ready: true, port: 27017, icon: 'mongodb', labels: { host: 'Host (or hosts, comma-separated)' },
    extra: [{ key: 'authSource', label: 'Auth database', placeholder: 'admin' }, { key: 'replicaSet', label: 'Replica set', placeholder: 'rs0' }] },
  { id: 'snowflake', name: 'Snowflake', ready: true, port: 443, icon: 'snowflake', noPort: true, keyAuth: true,
    labels: { host: 'Account identifier', dbname: 'Database', username: 'User', password: 'Private key (.p8)' },
    extra: [{ key: 'warehouse', label: 'Warehouse', placeholder: 'hex_monitor_wh' }, { key: 'role', label: 'Role', placeholder: 'hex_monitor' }, { key: 'historyEveryMin', label: 'Read query history every (minutes)', placeholder: '15' }] },
];

/** Every metric Hex knows, with how to show it. unit: ms, s, pct, bytes, n, rate */
export const METRICS = {
  up: { name: 'Up', unit: 'bool', group: 'Health', about: '1 when Hex could connect and run its checks, 0 when it could not.' },
  response_ms: { name: 'Response time', unit: 'ms', group: 'Health', about: 'How long Hex took to connect and run its checks.' },
  connections: { name: 'Connections', unit: 'n', group: 'Health', about: 'Client connections to this database.' },
  server_connections: { name: 'Connections to the server', unit: 'n', group: 'Health', about: 'Client connections to every database on the server.' },
  connections_pct: { name: 'Connections used', unit: 'pct', group: 'Health', about: 'Client connections to the whole server as a share of max_connections.' },
  db_load: { name: 'Database load', unit: 'aas', group: 'Queries', about: 'Average number of sessions busy at once (running or waiting). Above the number of CPU cores means work is queuing.' },
  active_sessions: { name: 'Active sessions', unit: 'n', group: 'Queries', about: 'Sessions running a query right now.' },
  idle_in_tx: { name: 'Idle in transaction', unit: 'n', group: 'Queries', about: 'Sessions holding a transaction open while doing nothing.' },
  idle_in_tx_sec: { name: 'Longest idle transaction', unit: 's', group: 'Queries', about: 'The longest a session has sat idle inside a transaction.' },
  blocked_sessions: { name: 'Blocked sessions', unit: 'n', group: 'Queries', about: 'Sessions waiting on locks another session holds.' },
  longest_query_sec: { name: 'Longest running query', unit: 's', group: 'Queries', about: 'How long the oldest running query has been going.' },
  longest_tx_sec: { name: 'Longest transaction', unit: 's', group: 'Queries', about: 'How long the oldest open transaction has been going.' },
  tps: { name: 'Transactions per second', unit: 'rate', group: 'Throughput', about: 'Commits and rollbacks per second.' },
  rollbacks_per_sec: { name: 'Rollbacks per second', unit: 'rate', group: 'Throughput' },
  rows_written_per_sec: { name: 'Rows written per second', unit: 'rate', group: 'Throughput', about: 'Inserts, updates and deletes per second.' },
  rows_read_per_sec: { name: 'Rows read per second', unit: 'rate', group: 'Throughput' },
  cache_hit_pct: { name: 'Cache hit ratio', unit: 'pct', group: 'Throughput', about: 'Share of reads served from memory since the last check.' },
  temp_bytes_per_sec: { name: 'Temp files written', unit: 'bytes_rate', group: 'Throughput', about: 'Queries spilling to disk because work_mem was too small.' },
  deadlocks: { name: 'Deadlocks', unit: 'n', group: 'Queries', about: 'Deadlocks since the last check.' },
  db_size_bytes: { name: 'Database size', unit: 'bytes', group: 'Storage' },
  xid_age_pct: { name: 'Transaction ID age', unit: 'pct', group: 'Storage', about: 'How close the oldest database is to transaction ID wraparound.' },
  replication_lag_sec: { name: 'Replication lag', unit: 's', group: 'Backups and replication', about: 'How far the furthest-behind replica is, or how far this replica is behind.' },
  replicas: { name: 'Replicas connected', unit: 'n', group: 'Backups and replication' },
  archive_age_sec: { name: 'Since last WAL archived', unit: 's', group: 'Backups and replication', about: 'Time since the last WAL file was archived, while archiving is on.' },
  archive_failures: { name: 'WAL archive failures', unit: 'n', group: 'Backups and replication', about: 'WAL files that failed to archive since the last check.' },
  // other engines
  queries_per_sec: { name: 'Queries per second', unit: 'rate', group: 'Throughput', about: 'Statements or operations per second (SQL Server: batch requests; MySQL: questions; MongoDB: operations).' },
  page_life_sec: { name: 'Page life expectancy', unit: 's', group: 'Throughput', about: 'SQL Server: how long a page stays in the buffer pool. Falling sharply means memory pressure.' },
  log_used_pct: { name: 'Transaction log used', unit: 'pct', group: 'Storage', about: 'SQL Server: how full the database’s transaction log is.' },
  cpu_pct: { name: 'CPU used', unit: 'pct', group: 'Health', about: 'Azure SQL Database: CPU against the service tier’s limit.' },
  tablespace_used_pct: { name: 'Fullest tablespace', unit: 'pct', group: 'Storage', about: 'Oracle: the fullest permanent tablespace, counting how far it can still autoextend.' },
  cache_used_pct: { name: 'Cache used', unit: 'pct', group: 'Throughput', about: 'MongoDB: WiredTiger cache in use against its configured size.' },
  slow_queries: { name: 'Slow queries', unit: 'n', group: 'Queries', about: 'MySQL: queries over long_query_time since the last check.' },
  tmp_disk_tables_per_sec: { name: 'Temp tables on disk', unit: 'rate', group: 'Throughput', about: 'MySQL: internal temporary tables that spilled to disk.' },
  queued_queries: { name: 'Queued queries', unit: 'n', group: 'Queries', about: 'Snowflake: queries waiting for a warehouse.' },
  warehouses_running: { name: 'Warehouses running', unit: 'n', group: 'Health', about: 'Snowflake: warehouses started now (they use credits while running).' },
  failed_queries: { name: 'Failed queries', unit: 'n', group: 'Queries', about: 'Snowflake: queries that failed since the last history read.' },
  credits_per_hour: { name: 'Credits per hour', unit: 'n', group: 'Throughput', about: 'Snowflake: credits used by every warehouse in the last full hour.' },
  backup_full_age_sec: { name: 'Since last full backup', unit: 's', group: 'Backups and replication', about: 'SQL Server (msdb) and Oracle (RMAN): time since the last good full or incremental backup.' },
  slo_burn_1h: { name: 'SLO burn rate, last hour', unit: 'n', group: 'SLOs', about: 'How fast the error budget went in the last hour, as a multiple of the pace that uses it up exactly over the SLO window. Above 14.4, an hour costs 2% of the month’s budget.' },
  slo_burn_6h: { name: 'SLO burn rate, last 6 hours', unit: 'n', group: 'SLOs', about: 'The same over six hours. Above 6, the six hours cost 5% of the month’s budget.' },
  log_matches: { name: 'Matching log lines', unit: 'n', group: 'Logs', about: 'For a log-count rule: lines matching its search in its window.' },
  new_errors: { name: 'New error messages', unit: 'n', group: 'Logs', about: 'Error messages first seen on this database in the last hour, not yet marked as known.' },
  jobs_failing: { name: 'Jobs failing', unit: 'n', group: 'Jobs', about: 'Scheduled jobs whose latest run failed (in the last week).' },
  jobs_long: { name: 'Jobs running long', unit: 'n', group: 'Jobs', about: 'Jobs running more than three times as long as usual.' },
  synthetic_failures: { name: 'Synthetic check failures in a row', unit: 'n', group: 'Health', about: 'The longest run of failures of any synthetic check on this database, from any site.' },
  data_late: { name: 'Data checks late', unit: 'n', group: 'Health', about: 'Data freshness checks whose data hadn’t arrived by its due time, or is older than allowed.' },
  data_volume_off: { name: 'Data volume checks unusual', unit: 'n', group: 'Health', about: 'Volume checks whose latest count is far from the same weekday and hour over the last four weeks.' },
  expiring_soon: { name: 'Expiring within 14 days', unit: 'n', group: 'Health', about: 'TLS certificates, database certificates and login passwords on this database that expire within 14 days (or have expired).' },
  backup_log_age_sec: { name: 'Since last log backup', unit: 's', group: 'Backups and replication', about: 'SQL Server log backups, or Oracle archived-log backups.' },
};

export async function settings() {
  const r = await one("SELECT value FROM app_settings WHERE key = 'monitor'");
  return { retentionDays: 14, rollupDays: 400, ...(r?.value || {}) };
}

const cmp = { '>': (a, b) => a > b, '>=': (a, b) => a >= b, '<': (a, b) => a < b, '<=': (a, b) => a <= b };

/** Run the collector against a target once, with nothing saved. Used by "Test connection". */
/** Connect, but give up after 20 seconds (HEX_CONNECT_TIMEOUT_MS): a server that speaks another protocol, or a firewall that drops packets, can leave a driver waiting forever. */
export async function connectWithin(col, t, password, ms = Number(process.env.HEX_CONNECT_TIMEOUT_MS || 20000)) {
  let timer;
  const attempt = col.connect(t, password);
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`No answer from ${t.host || 'the database'} within ${Math.round(ms / 1000)} seconds. Check the host, port and engine, and that the firewall lets Hex through.`)), ms); });
  try { return await Promise.race([attempt, late]); }
  catch (e) { attempt.then((c) => c?.end?.().catch(() => {}), () => {}); throw e; } // if it connects after all, close it
  finally { clearTimeout(timer); }
}

export async function probe(t, password) {
  const col = COLLECTORS[t.engine];
  if (!col) throw new Error(`Monitoring for ${t.engine} isn’t built yet.`);
  const t0 = Date.now();
  const c = await connectWithin(col, t, password);
  try {
    const r = await col.collect(c, null, t);
    return { ok: true, took: Date.now() - t0, version: r.snapshots.info.version, role: r.snapshots.info.role, topQueries: r.snapshots.queries.available, metrics: r.metrics };
  } finally { await c.end().catch(() => {}); }
}

/** Poll one target: collect, store, evaluate its rules. Returns { ok, took, error }. */
export async function poll(id) {
  const t = await one('SELECT * FROM mon_targets WHERE id = $1', [id]);
  if (!t) throw new Error('No such monitored database.');
  const col = COLLECTORS[t.engine];
  const at = new Date(), t0 = Date.now();
  let res = null, error = null;
  if (t.mode === 'sample') {
    const { sampleCheck } = await import('./sample.js');
    const r = sampleCheck(t, at);
    if (!r) return { ok: false, error: 'Unknown sample.' };
    await record(t, at, Math.round(r.responseMs), r, null, { quiet: true, live: true });
    return { ok: true, took: Math.round(r.responseMs), sample: true };
  }
  if (!col) error = `Monitoring for ${t.engine} isn’t built yet.`;
  else if (t.mode !== 'direct') error = 'Waiting for its Hex agent to send metrics.';
  else {
    let c = null;
    try {
      const prev = (await one("SELECT prev FROM mon_snapshots WHERE target_id = $1 AND kind = 'counters'", [id]))?.prev || null;
      c = await connectWithin(col, t, await open(t.secret));
      res = await col.collect(c, prev, t);
      // jobs and structure, with the same connection and login
      const ex = await extras(t.engine, c, prev?.extras || null).catch(() => null);
      if (ex) { if (ex.jobs) res.jobs = ex.jobs; if (ex.schema) res.snapshots.schema = ex.schema; if (ex.expiries) res.snapshots.expiries = ex.expiries; res.prev = { ...(res.prev || {}), extras: ex.prev }; }
    } catch (e) { error = String(e.message || e).slice(0, 500); }
    finally { if (c) await c.end().catch(() => {}); }
  }
  const took = Date.now() - t0;
  if (t.mode !== 'direct' && !error) return { ok: true, took };
  await record(t, at, took, res, error);
  return { ok: !error, took, error };
}

/** Save one poll's results (from Hex itself or, later, from an agent) and evaluate the rules. */
export async function record(t, at, took, res, error, opts = {}) {
  const metrics = error ? { up: 0 } : { ...res.metrics, response_ms: res.responseMs ?? Math.max(0, took - (res.sampleMs || 0)) };
  // count the check toward the SLO; the burn rates go on the charts and to the burn-rate alert rules
  const burn = await (await import('./slo.js')).countCheck(t, at, metrics, error).catch((e) => { console.error('slo', e.message); return {}; });
  for (const [k, v] of Object.entries(burn)) if (v !== null && v !== undefined) metrics[k] = v;
  // the settings and roles as they were, to spot what this check changed (drift and security)
  const before = !error && (res.snapshots?.settings || res.snapshots?.roles || res.snapshots?.schema)
    ? Object.fromEntries((await many("SELECT kind, data FROM mon_snapshots WHERE target_id = $1 AND kind IN ('settings', 'roles', 'schema')", [t.id])).map((r) => [r.kind, r.data])) : {};
  await tx(async (c) => {
    const keys = Object.keys(metrics).filter((k) => metrics[k] !== null && metrics[k] !== undefined && Number.isFinite(Number(metrics[k])));
    if (keys.length) await c.q(`INSERT INTO mon_points (target_id, metric, at, value) SELECT $1, m, $2, v FROM unnest($3::text[], $4::float8[]) AS x(m, v)
      ON CONFLICT DO NOTHING`, [t.id, at, keys, keys.map((k) => Number(metrics[k]))]);
    if (!error) {
      // Hex notices restarts and upgrades by itself and marks them on the charts
      const prevInfo = (await c.one("SELECT data FROM mon_snapshots WHERE target_id = $1 AND kind = 'info'", [t.id]))?.data;
      const info = res.snapshots.info;
      if (prevInfo?.started && info?.started && new Date(prevInfo.started).getTime() !== new Date(info.started).getTime())
        await c.q("INSERT INTO mon_events (target_id, at, kind, title, source) VALUES ($1, $2, 'restart', 'Server restarted', 'hex')", [t.id, info.started]);
      if (prevInfo?.version && info?.version && prevInfo.version !== info.version)
        await c.q("INSERT INTO mon_events (target_id, at, kind, title, detail, source) VALUES ($1, $2, 'config', $3, $4, 'hex')", [t.id, at, `Upgraded to ${info.version}`, `Was ${prevInfo.version}`]);
      for (const [kind, data] of Object.entries(res.snapshots)) await c.q(`INSERT INTO mon_snapshots (target_id, kind, at, data) VALUES ($1, $2, $3, $4)
        ON CONFLICT (target_id, kind) DO UPDATE SET at = $3, data = $4`, [t.id, kind, at, JSON.stringify(data)]);
      await c.q(`INSERT INTO mon_snapshots (target_id, kind, at, prev) VALUES ($1, 'counters', $2, $3) ON CONFLICT (target_id, kind) DO UPDATE SET at = $2, prev = $3`, [t.id, at, JSON.stringify(res.prev)]);
      if (res.ash) await c.q('INSERT INTO mon_ash (target_id, at, samples, load, waits, top) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING',
        [t.id, at, res.ash.samples, res.ash.load, JSON.stringify(res.ash.waits), JSON.stringify(res.ash.top)]);
      if (res.logs?.length) {
        const L = res.logs;
        await c.q(`INSERT INTO mon_logs (target_id, at, level, message, detail, user_name, app, duration_ms)
          SELECT $1, * FROM unnest($2::timestamptz[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::float8[])`,
        [t.id, L.map((l) => l.at), L.map((l) => l.level), L.map((l) => l.message), L.map((l) => l.detail || ''), L.map((l) => l.user || ''), L.map((l) => l.app || ''), L.map((l) => l.durationMs ?? null)]);
      }
      // a sample agent "sends" with each sample check
      if (t.mode === 'sample' && t.agent_id && opts.live) await c.q(`UPDATE mon_agents SET last_seen = $2, host = coalesce(host, '{}') || $3,
        stats = stats || jsonb_build_object('reports', coalesce((stats->>'reports')::bigint, 0) + 1, 'hostReports', coalesce((stats->>'hostReports')::bigint, 0) + 1, 'logLines', coalesce((stats->>'logLines')::bigint, 0) + $4, 'lastAt', $2::timestamptz)
        WHERE id = $1 AND sample`, [t.agent_id, at, JSON.stringify({ at, cpuPct: res.metrics.host_cpu_pct, memPct: res.metrics.host_mem_pct, diskPct: res.metrics.host_disk_pct, diskFreeBytes: res.metrics.host_disk_free_bytes, load1: res.metrics.host_load1 }), res.logs?.length || 0]);
      // query history in 5-minute buckets
      const d = res.statementDeltas || [];
      if (d.length) {
        await c.q(`INSERT INTO mon_queries (target_id, queryid, query, first_seen, last_seen) SELECT $1, id, qt, $2, $2 FROM unnest($3::text[], $4::text[]) AS x(id, qt)
          ON CONFLICT (target_id, queryid) DO UPDATE SET last_seen = $2, query = EXCLUDED.query`, [t.id, at, d.map((x) => x.id), d.map((x) => x.query)]);
        await c.q(`INSERT INTO mon_query_stats (target_id, queryid, bucket, calls, total_ms, rows)
          SELECT $1, id, date_bin('5 minutes', $2::timestamptz, TIMESTAMPTZ '2000-01-01'), ca, ms, ro FROM unnest($3::text[], $4::bigint[], $5::float8[], $6::bigint[]) AS x(id, ca, ms, ro)
          ON CONFLICT (target_id, queryid, bucket) DO UPDATE SET calls = mon_query_stats.calls + EXCLUDED.calls, total_ms = mon_query_stats.total_ms + EXCLUDED.total_ms, rows = mon_query_stats.rows + EXCLUDED.rows`,
          [t.id, at, d.map((x) => x.id), d.map((x) => x.calls), d.map((x) => x.ms), d.map((x) => x.rows)]);
      }
    }
    await c.q(`UPDATE mon_targets SET last_poll = $2, took_ms = $3, state = $4, last_error = $5, last_ok = CASE WHEN $5::text IS NULL THEN $2 ELSE last_ok END WHERE id = $1`,
      [t.id, at, took, error ? 'down' : 'up', error]);
  });
  if (!error) {
    const gov = await import('./governance.js');
    await gov.afterRecord(t, at, res, before, opts).catch((e) => console.error('governance', e.message));
    if (res.logs?.length) await gov.fromLogs(t, res.logs, opts).catch((e) => console.error('logs', e.message));
    // log patterns, jobs and structure; their numbers go to the rules with the rest
    const ops = await (await import('./ops-routes.js')).afterRecordOps(t, at, res, before).catch((e) => { console.error('ops', e.message); return {}; });
    for (const [k, v] of Object.entries(ops)) if (v !== null && v !== undefined) metrics[k] = v;
  }
  await evaluate(t, metrics, at, error, res, opts);
}

/** Check every rule that applies to this target against the numbers just collected. */
export async function evaluate(t, metrics, at = new Date(), error = null, res = null, opts = {}) {
  metrics = { ...metrics };
  const rules = await many('SELECT * FROM mon_rules WHERE enabled AND (target_id IS NULL OR target_id = $1) AND (engine IS NULL OR engine = $2)', [t.id, t.engine]);
  const out = { opened: [], resolved: [] };
  const bl = rules.some((r) => r.kind === 'baseline') ? await baselinesOf(t.id) : null;
  for (const r of rules) {
    // a log-count rule counts its own search over its own window, on checks (not host-only readings)
    if (r.kind === 'logs') { if (metrics.up === undefined) continue; metrics = { ...metrics, [r.metric]: await (await import('./search.js')).countLogs(t.id, r.options?.q || '', Number(r.options?.windowSec || 300), at) }; }
    const v = metrics[r.metric];
    if (v === null || v === undefined) continue; // no reading (e.g. the database is down, or the metric doesn’t apply): leave things as they are
    // an anomaly rule compares with what is normal for this hour of the week; until Hex has learned that, it waits
    let normal = null;
    if (r.kind === 'baseline') { normal = normalAt(bl, r.metric, at, r.sensitivity); if (!normal) continue; }
    const live = await one("SELECT * FROM mon_incidents WHERE rule_id = $1 AND target_id = $2 AND status <> 'resolved'", [r.id, t.id]);
    const breach = normal ? (r.op.startsWith('>') ? Number(v) > normal.hi && Number(v) > r.threshold : Number(v) < normal.lo) : cmp[r.op](Number(v), r.threshold);
    if (breach) {
      const st = await one(`INSERT INTO mon_rule_state (rule_id, target_id, since) VALUES ($1, $2, $3) ON CONFLICT (rule_id, target_id) DO UPDATE SET since = mon_rule_state.since RETURNING since`, [r.id, t.id, at]);
      const lasted = (at - new Date(st.since)) / 1000;
      if (live) {
        const worse = r.op.startsWith('>') ? Math.max(live.peak ?? v, v) : Math.min(live.peak ?? v, v);
        await q('UPDATE mon_incidents SET value = $2, peak = $3, last_seen = $4 WHERE id = $1', [live.id, v, worse, at]);
        await touchProblem(live.id);
      } else if (lasted >= r.for_sec) {
        const title = r.metric === 'up' ? `${t.name} is down` : `${r.name} on ${t.name}`;
        // planned maintenance: the window's alert workflow decides whether this opens, and who hears
        const md = await maintDecide(t, r.severity, r.metric, at).catch(() => null);
        if (md?.action === 'hold') { await maintLog(md, t, r.severity, r.metric, title, null, at); continue; }
        // something it depends on is down: open it, but hold it back from notifications (it follows from that)
        const held = await (await import('./estate.js')).heldBy(t).catch(() => null);
        const evidence = ['synthetic_failures', 'data_late', 'data_volume_off'].includes(r.metric) && res?.synthetic ? { text: `“${res.synthetic.check}” ${r.metric === 'synthetic_failures' ? 'failed' : 'was flagged'} from ${res.synthetic.site === 'hex' ? 'Hex' : 'an agent'}${res.synthetic.error ? `: ${res.synthetic.error}` : ''}.`, items: [] } : evidenceFor(r.metric, res, error);
        const inc = await one(`INSERT INTO mon_incidents (rule_id, target_id, title, metric, severity, value, peak, threshold, op, opened_at, last_seen, kind, normal, evidence, maint_id, maint_action, held_by, held_reason)
          VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9, $9, $10, $11, $12, $13, $14, $15, $16) ON CONFLICT DO NOTHING RETURNING *`,
          [r.id, t.id, title, r.metric, r.severity, v, r.threshold, r.op, at, r.kind === 'logs' ? 'threshold' : r.kind, normal ? JSON.stringify({ lo: normal.lo, hi: normal.hi, mean: normal.mean }) : null, evidence ? JSON.stringify(evidence) : null,
            md?.w.id ?? null, md?.action ?? null, held?.by ?? null, held?.reason ?? null]);
        if (inc) {
          const what = normal ? `${METRICS[r.metric]?.name || r.metric} is ${fmt(r.metric, v)}; normal at this time is ${fmt(r.metric, normal.lo)} to ${fmt(r.metric, normal.hi)}.` : describe(r, v, error);
          await q("INSERT INTO mon_incident_events (incident_id, at, kind, text) VALUES ($1, $2, 'opened', $3)", [inc.id, at, what + (lasted >= 60 ? ` It had been ${normal ? 'unusual' : 'over the limit'} for ${fmtDur(Math.round(lasted))}.` : '') + (evidence?.text ? ` ${evidence.text}` : '')]);
          await attachToProblem(inc, at);
          out.opened.push(inc);
          if (md) {
            await maintLog(md, t, r.severity, r.metric, title, inc.id, at);
            await q("INSERT INTO mon_incident_events (incident_id, at, kind, text) VALUES ($1, $2, 'note', $3)", [inc.id, at,
              `During planned maintenance “${md.w.title}”. ${{ notify: 'Sent as usual', owner: 'Sent to the window’s owner and approver only', expected: 'Shown as expected; no one was notified' }[md.action]} (${md.rule}). If it’s still open ${md.w.grace_min} minutes after the window ends, Hex sends it as usual.`]);
          }
          if (held) await q("INSERT INTO mon_incident_events (incident_id, at, kind, text) VALUES ($1, $2, 'note', $3)", [inc.id, at, `Held: ${held.reason}, and this database depends on it, so no one was notified. If it’s still open once that recovers, Hex sends it as usual.`]);
          if (!opts.quiet && !held && (!md || md.action === 'notify')) await announce('opened', inc, t, r).catch(() => {});
          else if (!opts.quiet && !held && md?.action === 'owner') await maintNotify(md.w, `${inc.severity === 'critical' ? 'Critical' : 'Warning'} during maintenance: ${inc.title}`, r.note || '', `/hex/incidents/${inc.id}`, inc.severity).catch(() => {});
        }
      }
    } else {
      await q('DELETE FROM mon_rule_state WHERE rule_id = $1 AND target_id = $2', [r.id, t.id]);
      if (live) {
        await q("UPDATE mon_incidents SET status = 'resolved', resolved_at = $2, value = $3 WHERE id = $1", [live.id, at, v]);
        await q("INSERT INTO mon_incident_events (incident_id, at, kind, text) VALUES ($1, $2, 'cleared', $3)", [live.id, at, `Back to normal: ${fmt(r.metric, v)}.`]);
        await touchProblem(live.id);
        out.resolved.push(live);
        if (!opts.quiet && !['expected', 'owner'].includes(live.maint_action) && !live.held_reason) await announce('cleared', live, t, r).catch(() => {});
        // what depended on this database may now be released
        if (r.metric === 'up' || r.severity === 'critical') await (await import('./estate.js')).releaseHeld({ announce: !opts.quiet, now: at }).catch(() => {});
      }
    }
  }
  return out;
}

export function fmt(metric, v) {
  if (v === null || v === undefined) return '—';
  const u = METRICS[metric]?.unit;
  const n = Number(v);
  if (u === 'bool') return n ? 'up' : 'down';
  if (u === 'pct') return `${n.toFixed(n < 10 ? 1 : 0)}%`;
  if (u === 'ms') return `${Math.round(n).toLocaleString('en-US')} ms`;
  if (u === 's') return n >= 3600 ? `${(n / 3600).toFixed(1)} h` : n >= 120 ? `${Math.round(n / 60)} min` : `${Math.round(n)} s`;
  if (u === 'bytes' || u === 'bytes_rate') { const k = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, x = n; while (x >= 1024 && i < 4) { x /= 1024; i++; } return `${x.toFixed(x < 10 && i ? 1 : 0)} ${k[i]}${u === 'bytes_rate' ? '/s' : ''}`; }
  if (u === 'aas') return n < 10 ? n.toFixed(1) : Math.round(n).toLocaleString('en-US');
  if (u === 'rate') return `${n < 10 ? n.toFixed(1) : Math.round(n).toLocaleString('en-US')}/s`;
  return Math.round(n).toLocaleString('en-US');
}
const describe = (r, v, error) => (r.metric === 'up' ? `Hex couldn’t reach the database${error ? `: ${error}` : '.'}` : `${METRICS[r.metric]?.name || r.metric} is ${fmt(r.metric, v)} (rule: ${r.op} ${fmt(r.metric, r.threshold)}${r.for_sec ? ` for ${fmtDur(r.for_sec)}` : ''}).`);
export const fmtDur = (s) => (s >= 3600 ? `${+(s / 3600).toFixed(1)} h` : s >= 60 ? `${Math.round(s / 60)} min` : `${s} s`);

/** The scheduler’s beat: poll every enabled direct target that is due, a few at a time. */
let busy = false;
export async function tick({ concurrency = 4 } = {}) {
  if (busy) return 'Still running the last round';
  busy = true;
  try {
    await maintTick().catch((e) => console.error('maintenance', e.message));
    const estate = await import('./estate.js');
    await estate.syntheticTick().catch((e) => console.error('synthetics', e.message));
    await estate.releaseHeld().catch((e) => console.error('held', e.message));
    await (await import('./oncall.js')).escalationTick().catch((e) => console.error('escalation', e.message));
    const due = await many(`SELECT id FROM mon_targets WHERE enabled AND mode IN ('direct', 'sample') AND (last_poll IS NULL OR last_poll + make_interval(secs => interval_sec) <= now() + interval '2 seconds') ORDER BY last_poll NULLS FIRST`);
    if (!due.length) return 'Nothing due';
    let i = 0, down = 0;
    const work = async () => { while (i < due.length) { const id = due[i++].id; const r = await poll(id).catch((e) => ({ ok: false, error: e.message })); if (!r.ok) down++; } };
    await Promise.all(Array.from({ length: Math.min(concurrency, due.length) }, work));
    return `Checked ${due.length} ${due.length === 1 ? 'database' : 'databases'}${down ? `, ${down} not reachable` : ''}`;
  } finally { busy = false; }
}

/** Keep metrics for the retention period and resolved incidents for a year. */
export async function cleanUp() {
  const { retentionDays } = await settings();
  // the archive tier first: whole days past the retention period go to cheap storage before they're removed
  const arch = await import('./archive.js');
  const archived = await arch.archiveBeforeCleanup(retentionDays).catch((e) => { console.error('archive', e.message); return { archived: 0, failed: true }; });
  const A = await arch.archiveSettings();
  // with the archive on, only whole archived days go; a failed archive run keeps everything until the next try
  const cutoffSql = A.enabled ? "date_trunc('day', now() - make_interval(days => $1), 'UTC')" : 'now() - make_interval(days => $1)';
  if (A.enabled && archived.failed) return 'Couldn’t write to the archive; nothing removed';
  const a = await one(`WITH d AS (DELETE FROM mon_points WHERE at < ${cutoffSql} RETURNING 1) SELECT count(*)::int AS n FROM d`, [retentionDays]);
  await q('DELETE FROM mon_ash WHERE at < now() - make_interval(days => $1)', [retentionDays]);
  await q(`DELETE FROM mon_logs WHERE at < ${cutoffSql}`, [retentionDays]);
  await q("DELETE FROM mon_synthetic_runs WHERE at < now() - interval '90 days'");
  await q("DELETE FROM mon_job_runs WHERE started_at < now() - interval '400 days'");
  await q("DELETE FROM mon_log_patterns WHERE last_seen < now() - interval '400 days'");
  await q("DELETE FROM mon_schema_changes WHERE at < now() - interval '3 years'");
  await q('DELETE FROM mon_security WHERE at < now() - interval \'400 days\'');
  await q('DELETE FROM mon_deadlocks WHERE at < now() - interval \'90 days\'');
  await q('DELETE FROM mon_plan_changes WHERE at < now() - interval \'180 days\'');
  await q("DELETE FROM mon_agent_activity WHERE at < now() - interval '30 days'");
  await q('DELETE FROM mon_query_stats WHERE bucket < now() - make_interval(days => $1)', [Math.max(retentionDays, 8)]);
  await q("DELETE FROM mon_problems WHERE status = 'resolved' AND resolved_at < now() - interval '365 days'");
  const b = await one(`WITH d AS (DELETE FROM mon_incidents WHERE status = 'resolved' AND resolved_at < now() - interval '365 days' RETURNING 1) SELECT count(*)::int AS n FROM d`);
  return `${archived.archived ? `Archived ${archived.archived.toLocaleString('en-US')} rows; removed` : 'Removed'} ${a.n.toLocaleString('en-US')} readings and ${b.n} old incidents`;
}
