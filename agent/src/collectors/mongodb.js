// MongoDB collector (5.0+, replica sets and Atlas). The user needs the clusterMonitor role (serverStatus, currentOp,
// replSetGetStatus) and read on the database. Top queries come from the database profiler (level 1) when it's on.
// the driver loads on first use: an agent only needs the drivers of the engines it checks
const driver = async () => (await import('mongodb')).MongoClient;
import crypto from 'node:crypto';
import { rate, delta, num, clip, sampleLoad, statements, locksFrom, indexDef, soft } from './common.js';

export const engine = 'mongodb';
export const label = 'MongoDB';
export const defaultPort = 27017;

export const setupSql = (dbname = 'your_database') => `// MongoDB: run in mongosh as a user administrator. Choose a long random password.
use admin
db.createUser({ user: "hex_monitor", pwd: "change-me", roles: [ { role: "clusterMonitor", db: "admin" }, { role: "read", db: "${dbname}" } ] })

// Optional, for top queries: turn on the profiler for slow operations in ${dbname}
use ${dbname}
db.setProfilingLevel(1, { slowms: 100 })`;

/** host may list several hosts (a,b,c); extra: { authSource, replicaSet } */
export function uriFor(t, password) {
  const ex = t.options?.extra || {};
  const hosts = String(t.host).split(',').map((h) => h.trim()).filter(Boolean).map((h) => (h.includes(':') ? h : `${h}:${t.port || defaultPort}`));
  const srv = /\.mongodb\.net$/i.test(hosts[0]?.split(':')[0] || '') && hosts.length === 1;
  const auth = t.username ? `${encodeURIComponent(t.username)}:${encodeURIComponent(password || '')}@` : '';
  const qs = new URLSearchParams({ appName: 'Hex monitor', authSource: ex.authSource || 'admin', ...(ex.replicaSet ? { replicaSet: ex.replicaSet } : {}),
    ...(t.ssl === 'disable' ? {} : { tls: 'true' }), ...(t.ssl === 'prefer' || t.ssl === 'require' ? { tlsAllowInvalidCertificates: 'true' } : {}),
    ...(!srv && hosts.length === 1 && !ex.replicaSet ? { directConnection: 'true' } : {}) });
  return srv ? `mongodb+srv://${auth}${hosts[0].split(':')[0]}/?${qs}` : `mongodb://${auth}${hosts.join(',')}/?${qs}`;
}
export async function connect(t, password, { Client } = {}) {
  Client ||= await driver();
  const client = new Client(uriFor(t, password), { serverSelectionTimeoutMS: 10000, connectTimeoutMS: 10000, socketTimeoutMS: 20000 });
  await client.connect();
  return { client, db: client.db(t.dbname || 'admin'), admin: client.db('admin'), end: () => client.close() };
}

export function waitClass(op) {
  if (op.waitingForLock || op.waitingForFlowControl) return 'Lock';
  if (/COLLSCAN/.test(op.planSummary || '')) return 'IO';
  if (op.op === 'getmore') return 'Client';
  return 'CPU';
}
const SLOW_EVERY_MS = 10 * 60e3;
const opQuery = (o) => clip(JSON.stringify(o.command?.filter || o.command?.pipeline || o.command?.q || o.command || {}), 2000);

export async function collect(c, prev = null) {
  const now = Date.now();
  const ss = await c.admin.command({ serverStatus: 1, repl: 1, metrics: 1, locks: 0 });
  const ops = async () => soft(c.admin.aggregate([{ $currentOp: { allUsers: true, idleConnections: false, localOps: true } }, { $match: { active: true, appName: { $ne: 'Hex monitor' }, op: { $ne: 'none' } } }]).toArray(), []);
  const { ash, sampleMs } = await sampleLoad(async () => (await ops()).filter((o) => !c.db.databaseName || String(o.ns || '').startsWith(`${c.db.databaseName}.`) || !o.ns)
    .map((o) => ({ qid: o.queryHash || null, query: `${o.op} ${o.ns || ''} ${opQuery(o)}`.slice(0, 400), user: o.effectiveUsers?.[0]?.user || null, app: o.appName || null, wait: waitClass(o), event: o.waitingForLock ? 'waiting for lock' : o.planSummary || o.op })));
  const current = await ops();
  const sessions = current.map((o) => ({ pid: o.opid, user: o.effectiveUsers?.[0]?.user || null, app: o.appName || null, client: String(o.client || '').replace(/:\d+$/, '') || null, state: 'active',
    wait: o.waitingForLock ? 'waiting for lock' : o.planSummary || null, blockedBy: [], querySec: num(o.secs_running) ?? (num(o.microsecs_running) || 0) / 1e6,
    xactSec: o.transaction ? num(o.transaction.timeOpenMicros) / 1e6 : null, stateSec: num(o.secs_running), query: `${o.op} ${o.ns || ''} ${opQuery(o)}` }));
  const dbs = await soft(c.db.command({ dbStats: 1 }), {});

  // replica set: each member, and how far each secondary is behind the primary
  const rs = await soft(c.admin.command({ replSetGetStatus: 1 }), null);
  let replication = { role: 'primary', standbys: [], slots: [], replica: null }, lagMax = null;
  if (rs) {
    const primary = rs.members.find((m) => m.stateStr === 'PRIMARY'), self = rs.members.find((m) => m.self);
    const lagOf = (m) => (primary && m.optimeDate ? Math.max(0, (new Date(primary.optimeDate) - new Date(m.optimeDate)) / 1000) : null);
    if (self && self.stateStr !== 'PRIMARY') replication = { role: 'replica', standbys: [], slots: [], replica: { lag: lagOf(self), upstream: primary?.name || null, receiver: self.stateStr, received: '', replayed: '' } };
    else replication.standbys = rs.members.filter((m) => !m.self).map((m) => ({ name: m.name, client: m.name, state: `${m.stateStr}${m.health === 1 ? '' : ' · unhealthy'}`, sync_state: m.stateStr === 'ARBITER' ? 'arbiter' : 'async', write_lag: null, replay_lag: lagOf(m), behind_bytes: null }));
    const lags = (replication.role === 'replica' ? [replication.replica.lag] : replication.standbys.map((s) => s.replay_lag)).filter((x) => x !== null);
    lagMax = lags.length ? Math.max(...lags) : null;
  }

  // top operations from the profiler (system.profile), grouped by query shape
  const prof = await soft(c.db.collection('system.profile').aggregate([{ $match: { ts: { $gt: new Date(now - 7 * 86400e3) } } },
    { $group: { _id: { ns: '$ns', op: '$op', h: { $ifNull: ['$queryHash', '$planSummary'] } }, calls: { $sum: 1 }, ms: { $sum: '$millis' }, rows: { $sum: { $ifNull: ['$nreturned', '$nModified'] } }, example: { $first: '$command' } } },
    { $sort: { ms: -1 } }, { $limit: 200 }]).toArray(), null);
  const S = prof && prof.length ? statements(prof.map((g) => ({ id: crypto.createHash('sha1').update(JSON.stringify(g._id)).digest('hex').slice(0, 16), query: `${g._id.op} ${g._id.ns} ${clip(JSON.stringify(g.example?.filter || g.example?.pipeline || g.example || {}), 3000)}`,
    calls: g.calls, totalMs: g.ms, rows: g.rows || 0 })), prev, now)
    : { queries: { available: false, reason: prof ? 'The profiler is off for this database. Turn it on for slow operations: db.setProfilingLevel(1, { slowms: 100 }).' : 'The monitoring user can’t read system.profile.', items: [] }, deltas: [], map: null };

  const oc = ss.opcounters || {}, total = ['insert', 'query', 'update', 'delete', 'getmore', 'command'].reduce((n, k) => n + (num(oc[k]) || 0), 0);
  const wt = ss.wiredTiger?.cache || {};
  const cacheMax = num(wt['maximum bytes configured']), cacheNow = num(wt['bytes currently in the cache']);
  const reqs = num(wt['pages requested from the cache']), misses = num(wt['pages read into cache']);
  const secs = prev?.at ? (now - prev.at) / 1000 : null, p = prev?.c || {};
  const cur = { total, reqs, misses, written: (num(ss.metrics?.document?.inserted) || 0) + (num(ss.metrics?.document?.updated) || 0) + (num(ss.metrics?.document?.deleted) || 0), returned: num(ss.metrics?.document?.returned),
    commits: num(ss.transactions?.totalCommitted), aborts: num(ss.transactions?.totalAborted) };
  const dReq = delta(reqs, p.reqs), dMiss = delta(misses, p.misses);
  const queue = ss.globalLock?.currentQueue || {};

  const slowDue = !prev?.slowAt || now - prev.slowAt >= SLOW_EVERY_MS;
  const slow = slowDue ? await soft(slowSnapshots(c), null) : null;
  const conns = ss.connections || {};
  const metrics = {
    up: 1,
    connections: num(conns.current),
    server_connections: num(conns.current),
    connections_pct: conns.current !== undefined && conns.available !== undefined ? (100 * conns.current) / (conns.current + conns.available) : null,
    active_sessions: sessions.length,
    blocked_sessions: num(queue.total) || 0,
    longest_query_sec: sessions.length ? Math.max(...sessions.map((s) => s.querySec || 0)) : 0,
    longest_tx_sec: Math.max(0, ...sessions.map((s) => s.xactSec || 0)),
    db_size_bytes: dbs.storageSize !== undefined ? num(dbs.storageSize) + (num(dbs.indexSize) || 0) : null,
    queries_per_sec: rate(total, p.total, secs),
    tps: cur.commits !== null && p.commits !== undefined ? rate(cur.commits + (cur.aborts || 0), p.commits + (p.aborts || 0), secs) : null,
    rows_written_per_sec: rate(cur.written, p.written, secs),
    rows_read_per_sec: rate(cur.returned, p.returned, secs),
    cache_hit_pct: dReq ? 100 * (1 - (dMiss || 0) / dReq) : null,
    cache_used_pct: cacheMax ? (100 * cacheNow) / cacheMax : null,
    replication_lag_sec: lagMax,
    replicas: replication.role === 'replica' ? null : replication.standbys.length,
    db_load: ash.load,
  };
  return {
    metrics,
    clientAddrs: [...new Set(sessions.map((s) => s.client).filter(Boolean))],
    snapshots: {
      ...(slow || {}),
      info: { engine, version: `MongoDB ${ss.version}`, versionFull: `MongoDB ${ss.version} (${ss.storageEngine?.name || 'storage engine unknown'})`, started: new Date(now - (num(ss.uptime) || 0) * 1000),
        role: replication.role, database: c.db.databaseName, replicaSet: rs?.set || null, maxConnections: conns.current !== undefined ? conns.current + conns.available : null,
        pgStatStatements: S.queries.available, waits: {}, serverConnections: num(conns.current) },
      sessions: { items: sessions.sort((a, b) => (b.querySec || 0) - (a.querySec || 0)).slice(0, 300), total: sessions.length },
      locks: locksFrom(sessions),
      queries: S.queries,
      replication,
      backups: { engine, title: 'Backups', columns: [], items: [], facts: [
        { label: 'Oplog', value: rs ? 'Replica set: point-in-time restore is possible with the oplog' : 'Standalone server: no oplog, only full restores', status: rs ? 'good' : 'warn' },
        { label: 'Backup history', value: 'MongoDB doesn’t record backups itself. Atlas shows its snapshots in the Atlas console; for mongodump or Ops Manager, keep the record under Hex › Backups and recovery.' }] },
    },
    prev: { at: now, c: cur, statements: S.map, slowAt: slow ? now : prev?.slowAt || null },
    ash, statementDeltas: S.deltas, sampleMs,
  };
}

async function slowSnapshots(c) {
  const opts = (await soft(c.admin.command({ getCmdLineOpts: 1 }), {})).parsed || {};
  const pick = (o, path) => path.split('.').reduce((x, k) => (x == null ? undefined : x[k]), o);
  const settings = {};
  for (const k of ['net.tls.mode', 'net.bindIp', 'security.authorization', 'security.javascriptEnabled', 'storage.wiredTiger.engineConfig.cacheSizeGB', 'operationProfiling.mode',
    'operationProfiling.slowOpThresholdMs', 'replication.replSetName', 'replication.oplogSizeMB', 'setParameter.enableLocalhostAuthBypass']) { const v = pick(opts, k); if (v !== undefined) settings[k] = String(v); }
  settings.ssl = settings['net.tls.mode'] ? (/requireTLS|preferTLS|allowTLS/.test(settings['net.tls.mode']) ? 'on' : 'off') : undefined;
  if (settings.ssl === undefined) delete settings.ssl;
  const users = (await soft(c.admin.command({ usersInfo: { forAllDBs: true } }), { users: [] })).users || [];
  const roles = users.map((u) => { const r = (u.roles || []).map((x) => `${x.role}@${x.db}`);
    return { name: `${u.user}@${u.db}`, super: r.some((x) => /^(root|__system)@/.test(x)), createrole: r.some((x) => /^(userAdminAnyDatabase|userAdmin)@/.test(x)), createdb: false, login: true, replication: false, bypassrls: false, valid_until: null, member_of: r.sort() }; });
  const colls = (await soft(c.db.listCollections({ type: 'collection' }, { nameOnly: true }).toArray(), [])).filter((x) => !x.name.startsWith('system.')).slice(0, 60);
  const stats = [];
  for (const x of colls) { const s = await soft(c.db.command({ collStats: x.name }), null); if (s) stats.push({ name: x.name, s }); }
  stats.sort((a, b) => (b.s.storageSize || 0) - (a.s.storageSize || 0));
  const tables = stats.slice(0, 200).map(({ name, s }) => {
    const free = num(s.wiredTiger?.['block-manager']?.['file bytes available for reuse']) || 0, avg = num(s.avgObjSize) || 0;
    return { schema: c.db.databaseName, name, live: num(s.count) || 0, dead: avg ? Math.round(free / avg) : 0, seq_scan: 0, seq_read: 0, idx_scan: 0, mod_since_analyze: 0, vacuumed: null, analyzed: null, autovacuums: 0,
      size: (num(s.storageSize) || 0) + (num(s.totalIndexSize) || 0), heap: num(s.storageSize) || 0, xid_age: 0 };
  });
  const indexes = [];
  for (const { name, s } of stats.slice(0, 30)) {
    const use = await soft(c.db.collection(name).aggregate([{ $indexStats: {} }]).toArray(), []);
    for (const u of use) indexes.push({ schema: c.db.databaseName, table: name, name: u.name, scans: num(u.accesses?.ops), size: num(s.indexSizes?.[u.name]) || 0, unique: !!u.spec?.unique, primary: u.name === '_id_',
      def: indexDef(u.name, c.db.databaseName, name, Object.keys(u.spec?.key || {}), !!u.spec?.unique), since: u.accesses?.since });
  }
  return { settings, roles, tables: { engine, items: tables, statsReset: null }, indexes: { engine, statsReset: indexes[0]?.since || null, items: indexes } };
}
