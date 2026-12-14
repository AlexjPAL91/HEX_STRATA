// Sample monitoring: five pretend PostgreSQL databases with a week of history, kept live by a small simulator.
// Each has a daily rhythm, its applications, and scripted trouble so every screen has something real-looking to show:
//   orders-prod     a lock storm from a nightly-style batch, 8 minutes at :10 every third hour (UTC), with a deadlock
//   orders-replica  streams from orders-prod and falls behind during each storm
//   billing-pg      a full-table read at :35 every fourth hour (UTC) that slows everything, and one query 2.7× slower since yesterday
//   Axis app        steady and healthy (linked to the Axis app row in Databases when there is one)
//   inventory-pg    small and quiet, but its server's disk is over 90% full and a scanner keeps failing to sign in
// orders-prod, orders-replica and inventory-pg are checked through sample Hex agents, so they have host readings and logs.
// Sample targets have mode 'sample': the scheduler "checks" them by simulating, and they send no notifications.
import { one, many, q } from '../db.js';
import { WAIT_CLASSES } from './collectors/postgres.js';
import { sampleSlow } from './sample-wave4.js';

const GB = 1024 ** 3, MB = 1024 ** 2;
const Q = (id, query, app, cpm, ms, rows, extra = {}) => ({ id, query, app, cpm, ms, rows, ...extra });

export const PROFILES = {
  'orders-prod': {
    limitGb: 800,
    estate: { database: 'orders-prod', platform: 'PostgreSQL 16', runs: 'Orders, checkout and fulfilment', size: '640 GB', where_: 'Azure', status: 'Healthy' },
    host: { name: 'pg-orders-01', diskGb: 1000, memGb: 128, cpus: 32, os: 'Ubuntu 22.04 (x64)' },
    role: 'primary', maxConn: 400, sizeGB: 640, growthGB: 1.8, tps: 900, read: 12, load: 3.2, resp: 9, cache: 99.6, event: 'lockstorm', replica: 'orders-replica', ip: '10.0.4.11',
    apps: [['orders-api', 60, 0.15], ['checkout-web', 34, 0.12], ['pgbouncer', 20, 0.04], ['reporting-etl', 4, 0.5], ['inventory-sync', 3, 0.2]],
    queries: [Q('op-1', 'SELECT o.* FROM orders o WHERE o.customer_id = $1 ORDER BY o.created_at DESC LIMIT $2', 'orders-api', 9000, 0.9, 20),
      Q('op-2', 'INSERT INTO order_lines (order_id, sku, qty, price) VALUES ($1, $2, $3, $4)', 'checkout-web', 5200, 0.4, 1),
      Q('op-3', 'UPDATE orders SET status = $1, updated_at = now() WHERE id = $2', 'orders-api', 3100, 0.6, 1),
      Q('op-4', 'SELECT sku, sum(qty) FROM order_lines WHERE created_at > $1 GROUP BY sku', 'reporting-etl', 12, 1400, 5200),
      Q('op-5', 'UPDATE stock SET reserved = reserved + $1 WHERE sku = $2', 'inventory-sync', 900, 1.2, 1),
      Q('op-6', 'SELECT * FROM customers WHERE email = $1', 'checkout-web', 2400, 0.3, 1),
      Q('op-7', "UPDATE orders SET status = 'archived' WHERE created_at < $1 AND status = $2", 'inventory-sync', 0.2, 90000, 40000)],
  },
  'orders-replica': {
    limitGb: 800,
    host: { name: 'pg-orders-02', diskGb: 1000, memGb: 64, cpus: 16, os: 'Ubuntu 22.04 (x64)' },
    role: 'replica', upstream: 'orders-prod', cpu: [3, 11], maxConn: 200, sizeGB: 640, growthGB: 1.8, tps: 140, read: 40, load: 0.9, resp: 7, cache: 98.8, event: 'lag', ip: '10.0.4.21',
    apps: [['reporting-etl', 8, 0.6], ['bi-dashboards', 14, 0.3]],
    queries: [Q('or-1', 'SELECT date_trunc($1, created_at), count(*), sum(total) FROM orders WHERE created_at > $2 GROUP BY 1', 'bi-dashboards', 60, 85, 30),
      Q('or-2', 'SELECT * FROM order_lines WHERE order_id = ANY($1)', 'reporting-etl', 400, 2.5, 40)],
  },
  'billing-pg': {
    limitGb: 250,
    estate: { database: 'billing-pg', platform: 'PostgreSQL 15', runs: 'Invoices, payments and statements', size: '210 GB', where_: 'Azure', status: 'Healthy' },
    role: 'primary', maxConn: 200, sizeGB: 210, growthGB: 0.6, tps: 240, read: 18, load: 1.1, resp: 6, cache: 99.2, event: 'scan', ip: '10.0.6.8',
    apps: [['billing-service', 28, 0.15], ['invoice-pdf', 6, 0.3], ['payments-gateway', 18, 0.1]],
    queries: [Q('bp-1', 'SELECT * FROM invoices WHERE customer_id = $1 AND status = $2', 'billing-service', 1800, 2.8, 6, { scan: 190 }),
      Q('bp-2', 'SELECT p.* FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.account_id = $1', 'payments-gateway', 1100, 4.1, 3, { regress: 2.7 }),
      Q('bp-3', 'INSERT INTO payments (invoice_id, amount, method, received_at) VALUES ($1, $2, $3, $4)', 'payments-gateway', 700, 0.5, 1),
      Q('bp-4', 'SELECT * FROM invoice_lines WHERE invoice_id = $1', 'invoice-pdf', 300, 1.6, 12)],
  },
  'Axis app': {
    limitGb: 300,
    estateName: 'Axis app', role: 'primary', maxConn: 100, sizeGB: 220, growthGB: 0.4, tps: 60, read: 25, load: 0.5, resp: 5, cache: 99.8, event: null, ip: '10.0.8.3',
    apps: [['axis-web', 16, 0.1], ['axis-worker', 5, 0.3], ['timeline-sync', 3, 0.2]],
    queries: [Q('ax-1', 'SELECT * FROM tasks WHERE owner_id = $1 AND status <> $2', 'axis-web', 600, 1.1, 14), Q('ax-2', 'UPDATE jobs SET last_start = $1 WHERE name = $2', 'axis-worker', 60, 0.8, 1)],
  },
  // the Global Treasury Platform: SQL Server 2025 in an Always On pair in the GTP data centre, checked through its agent
  'gtp-prod': {
    engine: 'sqlserver', limitGb: 1024,
    estate: { database: 'gtp-prod', platform: 'SQL Server 2025', runs: 'Global Treasury Platform: payments, bank statements, reference data and the audit trail', size: '412 GB', where_: 'GTP data centre (on premises)', status: 'Healthy' },
    host: { name: 'gtp-sql01', diskGb: 1024, otherGb: 40, memGb: 256, cpus: 24, os: 'Windows Server 2025 (x64)' },
    role: 'primary', maxConn: 200, sizeGB: 412, growthGB: 0.44, tps: 150, read: 30, load: 1.3, resp: 6, cache: 99.7, event: null, replica: 'gtp-replica', ip: '10.40.2.11',
    apps: [['gtp-parser', 7, 0.3], ['gtp-cleanse', 6, 0.25], ['gtp-export', 4, 0.2], ['stmt-loader', 5, 0.3], ['treasury-connect', 12, 0.1], ['audit-zipper', 2, 0.2]],
    queries: [Q('gp-1', 'INSERT INTO paymap.cleansed_payment (run_id, seq, payee_name, iban_token, amount, currency, remittance_info) VALUES (@p1, @p2, @p3, @p4, @p5, @p6, @p7)', 'gtp-cleanse', 900, 0.6, 1),
      Q('gp-2', 'SELECT TOP (@n) * FROM ref.bic_directory WHERE bic = @bic OR national_code = @code', 'gtp-parser', 2600, 0.4, 1),
      Q('gp-3', 'INSERT INTO paymap.audit_line (run_id, seq, decision, rule_id, detail) VALUES (@p1, @p2, @p3, @p4, @p5)', 'gtp-cleanse', 3800, 0.3, 1),
      Q('gp-4', 'SELECT l.* FROM stmt.stmt_line l WHERE l.account_id = @a AND l.value_date >= @d ORDER BY l.value_date', 'treasury-connect', 700, 2.2, 140),
      Q('gp-5', 'UPDATE paymap.payment_run SET status = @s, kyriba_ack_at = SYSUTCDATETIME() WHERE run_id = @r', 'gtp-export', 30, 1.1, 1),
      Q('gp-6', 'INSERT INTO stmt.stmt_line (file_id, account_id, value_date, amount, bank_code, text) SELECT @f, account_id, value_date, amount, bank_code, text FROM #lines', 'stmt-loader', 40, 180, 2600),
      Q('gp-7', 'INSERT INTO ops.audit_event (at, actor, action, object, detail) VALUES (SYSUTCDATETIME(), @a, @b, @o, @d)', 'audit-zipper', 1500, 0.2, 1)],
  },
  'gtp-replica': {
    engine: 'sqlserver', limitGb: 1024,
    host: { name: 'gtp-sql02', diskGb: 1024, otherGb: 40, memGb: 256, cpus: 24, os: 'Windows Server 2025 (x64)' },
    role: 'replica', upstream: 'gtp-prod', cpu: [4, 12], maxConn: 200, sizeGB: 412, growthGB: 0.44, tps: 40, read: 60, load: 0.4, resp: 5, cache: 99.4, event: null, ip: '10.40.2.12',
    apps: [['treasury-reporting', 6, 0.3], ['power-bi', 4, 0.2]],
    queries: [Q('gr-1', 'SELECT b.account_id, b.value_date, b.closing_balance FROM stmt.stmt_balance b WHERE b.value_date = @d', 'treasury-reporting', 30, 45, 418),
      Q('gr-2', 'SELECT r.erp, count(*) AS runs, sum(r.payments) AS payments FROM paymap.payment_run r WHERE r.created_at > @from GROUP BY r.erp', 'power-bi', 8, 120, 6)],
  },
  'inventory-pg': {
    limitGb: 50,
    host: { name: 'wh-db-01', diskGb: 60, otherGb: 6.6, memGb: 16, cpus: 4, os: 'Windows Server 2022 (x64)' },
    role: 'primary', maxConn: 100, sizeGB: 48, growthGB: 0.05, tps: 35, read: 8, load: 0.2, resp: 4, cache: 99.9, event: null, ip: '10.0.9.5',
    apps: [['inventory-sync', 4, 0.2], ['warehouse-scanner', 9, 0.05]],
    queries: [Q('iv-1', 'SELECT qty FROM stock WHERE sku = $1 AND location = $2', 'warehouse-scanner', 500, 0.3, 1)],
  },
};

/* ---------- the simulator ---------- */

// deterministic noise: the same minute always gives the same value, so history and live readings agree
const hash = (n) => { n = (n ^ 61) ^ (n >>> 16); n = Math.imul(n, 9); n ^= n >>> 4; n = Math.imul(n, 0x27d4eb2d); n ^= n >>> 15; return (n >>> 0) / 4294967296; };
const noise = (t, k) => hash(Math.floor(t / 60000) * 131 + k * 7919);
const keyOf = (name) => [...name].reduce((n, c) => n * 31 + c.charCodeAt(0), 7) & 0xffff;

/** Business-day rhythm in New York time: quiet at night, busy mid-afternoon, half on weekends. */
function shape(t) {
  const d = new Date(t - 5 * 3600e3);
  const h = d.getUTCHours() + d.getUTCMinutes() / 60, day = d.getUTCDay();
  let s = 0.22 + 0.78 * Math.exp(-(((h - 13.5) / 4.2) ** 2));
  if (day === 0 || day === 6) s *= 0.5;
  return s;
}
/** Which scripted trouble is under way: { kind, k (minutes in), len }. */
function eventAt(p, t) {
  const d = new Date(t), m = d.getUTCMinutes(), h = d.getUTCHours();
  if ((p.event === 'lockstorm') && h % 3 === 0 && m >= 10 && m < 18) return { kind: 'lockstorm', k: m - 10 };
  if (p.event === 'lag' && h % 3 === 0 && m >= 12 && m < 23) return { kind: 'lag', k: m - 12 };
  if (p.event === 'scan' && h % 4 === 1 && m >= 35 && m < 46) return { kind: 'scan', k: m - 35 };
  return null;
}

/** One simulated check: the same shape a real collector returns. */
export function simulate(name, p, t, stepSec = 60) {
  const r = simulatePg(name, p, t, stepSec);
  return p.engine === 'sqlserver' ? sqlserverize(name, p, t, r) : r;
}

/** Turn a simulated check into what the SQL Server collector returns: its metrics, version, Always On, msdb backups and files. */
function sqlserverize(name, p, t, r) {
  const seed = keyOf(name), n = (k) => noise(t, seed + k), m = r.metrics;
  const replica = p.role === 'replica';
  // full backup Sundays 02:00, differential daily 14:00, log every 15 minutes (New York time); the primary takes them
  const ny = new Date(t - 5 * 3600e3);
  const sinceSunday = ((ny.getUTCDay() * 24 + ny.getUTCHours() - 2) * 3600 + ny.getUTCMinutes() * 60 + 7 * 86400) % (7 * 86400);
  const logAge = (ny.getUTCMinutes() % 15) * 60 + 40;
  for (const k of ['xid_age_pct', 'archive_age_sec', 'archive_failures', 'temp_bytes_per_sec', 'rows_written_per_sec', 'rows_read_per_sec', 'rollbacks_per_sec']) delete m[k];
  Object.assign(m, { queries_per_sec: m.tps * 3.4, page_life_sec: 3600 + 2400 * n(70) - (shape(t) > 0.8 ? 900 : 0), log_used_pct: replica ? null : 8 + 20 * (logAge / 900) + 4 * n(71),
    backup_full_age_sec: replica ? null : sinceSunday, backup_log_age_sec: replica ? null : logAge, connections_pct: null });
  const version = replica ? 'SQL Server 17.0.4005.7' : 'SQL Server 17.0.4015.4';
  const build = replica ? '17.0.4005.7' : '17.0.4015.4';
  const started = new Date(Date.now() - 21 * 86400e3 - seed * 1000);
  const lag = m.replication_lag_sec ?? 0.4;
  r.snapshots.info = { engine: 'sqlserver', version: `SQL Server ${build}`, versionFull: `Microsoft SQL Server 2025 (${replica ? 'RTM-CU1' : 'RTM-CU2'}) - ${build} (X64) Enterprise Edition (64-bit) on Windows Server 2025 Datacenter`, edition: 'Enterprise Edition (64-bit)',
    started, role: replica ? 'replica' : 'primary', database: 'GTP', maxConnections: p.maxConn, recoveryModel: 'FULL', cpus: p.host.cpus, pgStatStatements: true, waits: {}, serverConnections: m.server_connections, sample: true };
  r.snapshots.replication = replica ? { role: 'replica', standbys: [], slots: [], replica: { lag, upstream: 'gtp-sql01', receiver: 'SYNCHRONIZED', received: '', replayed: '' } }
    : { role: 'primary', standbys: [{ name: 'gtp-sql02 (GTP-AG)', client: 'gtp-sql02', state: 'SYNCHRONIZED · HEALTHY', sync_state: 'sync', write_lag: null, replay_lag: lag, behind_bytes: Math.round(lag * 900 * 1024) }], slots: [], replica: null };
  const iso = (sec) => `${new Date(t - sec * 1000).toISOString().replace('T', ' ').slice(0, 16)} UTC`;
  r.snapshots.backups = replica ? { engine: 'sqlserver', title: 'Backups', facts: [{ label: 'Backups', value: 'Taken on the primary (gtp-sql01); this secondary is in the same availability group.' }], items: [], columns: ['Type', 'Finished', 'Size', 'Took', 'Device'] }
    : { engine: 'sqlserver', title: 'Backups', columns: ['Type', 'Finished', 'Size', 'Took', 'Device'],
      facts: [{ label: 'Recovery model', value: 'FULL' }, { label: 'Last full', value: iso(sinceSunday), status: 'good' }, { label: 'Last differential', value: iso((((ny.getUTCHours() - 14 + 24) % 24) * 3600 + ny.getUTCMinutes() * 60)) }, { label: 'Last log', value: iso(logAge), status: 'good' }],
      items: [['Log', new Date(t - logAge * 1000), 410 * MB, 9, '\\\\gtp-backup01\\sql\\GTP\\log\\GTP_log.trn'], ['Log', new Date(t - (logAge + 900) * 1000), 380 * MB, 8, '\\\\gtp-backup01\\sql\\GTP\\log\\GTP_log.trn'],
        ['Full', new Date(t - sinceSunday * 1000), 96 * GB, 2280, '\\\\gtp-backup01\\sql\\GTP\\full\\GTP_full.bak']] };
  r.snapshots.engine = { panels: [{ title: 'Database files', sub: 'Data and log files, how full they are and how they grow', columns: ['File', 'Kind', 'Size', 'Used', 'Used %', 'Limit', 'Grows by', 'Path'],
    units: [null, null, 'bytes', 'bytes', 'pct', 'bytes', null, null],
    rows: [['GTP_data', 'Data', 520 * GB, m.db_size_bytes, (100 * m.db_size_bytes) / (520 * GB), null, '1024 MB', 'E:\\SQLData\\GTP.mdf'], ['GTP_log', 'Log', 64 * GB, (64 * GB * (m.log_used_pct || 10)) / 100, m.log_used_pct || 10, 128 * GB, '8192 MB', 'L:\\SQLLogs\\GTP_log.ldf']] }] };
  r.snapshots.sessions.items = r.snapshots.sessions.items.map((x) => ({ ...x, db: 'GTP', user: x.app === 'treasury-connect' ? 'CORP\\svc_treasury_connect' : `svc_${x.app.replace(/-/g, '_')}`, wait: x.wait ? x.wait.replace('IO: DataFileRead', 'IO: PAGEIOLATCH_SH').replace('Client: ClientRead', 'Client: ASYNC_NETWORK_IO') : null }));
  delete r.snapshots.settings; delete r.snapshots.roles; delete r.snapshots.tables; delete r.snapshots.indexes;
  return r;
}

function simulatePg(name, p, t, stepSec = 60) {
  const s = shape(t), seed = keyOf(name), n = (k) => noise(t, seed + k);
  const ev = eventAt(p, t);
  const storm = ev?.kind === 'lockstorm', scan = ev?.kind === 'scan';
  const blocked = storm ? Math.min(9, 3 + ev.k) : 0;
  const lag = ev?.kind === 'lag' ? Math.min(240, 22 * (ev.k + 1)) : 2 * n(9);
  const tps = p.tps * s * (0.92 + 0.16 * n(1)) * (storm ? 0.35 : scan ? 0.7 : 1);
  const loadBase = p.load * s * (0.85 + 0.3 * n(2));
  const waits = { CPU: loadBase * 0.55, IO: loadBase * 0.22, Lock: blocked, LWLock: loadBase * 0.06, IPC: loadBase * 0.05, Client: loadBase * 0.12, Other: 0 };
  if (scan) { waits.IO += 3.5 + ev.k * 0.2; waits.CPU += 0.8; }
  const load = WAIT_CLASSES.reduce((a, w) => a + waits[w], 0);
  // sessions, per application
  const sessions = [];
  let pid = 2000 + (seed % 3000);
  const qOf = (app) => p.queries.filter((x) => x.app === app && !x.regress && x.cpm > 1)[0] || p.queries[0];
  for (const [app, peak, act] of p.apps) {
    const count = Math.max(1, Math.round(peak * (0.55 + 0.45 * s) + 2 * (n(pid % 97) - 0.5)));
    for (let i = 0; i < count; i++) {
      const active = n(pid % 89 + i) < act * (0.5 + s);
      sessions.push({ pid: pid++, db: name, user: app.replace(/-.*/, '') + '_app', app, client: p.ip.replace(/\.\d+$/, `.${40 + (i % 30)}`), state: active ? 'active' : 'idle',
        wait: active ? (n(i + 3) < 0.6 ? null : 'IO: DataFileRead') : 'Client: ClientRead', blockedBy: [], querySec: active ? +(0.05 + 2 * n(i)).toFixed(2) : null,
        xactSec: active ? +(0.1 + 2 * n(i + 1)).toFixed(2) : null, stateSec: +(1 + 30 * n(i + 2)).toFixed(1), query: qOf(app).query });
    }
  }
  let locks = { blocked: [], blockers: [] };
  if (storm) {
    const holder = { pid: pid++, db: name, user: 'inventory_app', app: 'inventory-sync', client: p.ip, state: 'active', wait: null, blockedBy: [], querySec: (ev.k + 1) * 55, xactSec: (ev.k + 1) * 55 + 4,
      stateSec: (ev.k + 1) * 55, query: p.queries.find((x) => x.id === 'op-7').query };
    sessions.unshift(holder);
    const waitQ = p.queries.find((x) => x.id === 'op-3').query;
    for (let i = 0; i < blocked; i++) sessions.splice(1, 0, { pid: pid++, db: name, user: 'orders_app', app: 'orders-api', client: p.ip.replace(/\.\d+$/, `.${70 + i}`), state: 'active', wait: 'Lock: transactionid',
      blockedBy: [holder.pid], querySec: (ev.k + 1) * 50 - i * 7, xactSec: (ev.k + 1) * 50 - i * 7, stateSec: (ev.k + 1) * 50 - i * 7, query: waitQ });
    const bl = sessions.filter((x) => x.blockedBy.length);
    locks = { blocked: bl.map((x) => ({ pid: x.pid, user: x.user, app: x.app, waitingSec: x.querySec, wait: x.wait, blockedBy: x.blockedBy, query: x.query })),
      blockers: [{ pid: holder.pid, user: holder.user, app: holder.app, state: holder.state, xactSec: holder.xactSec, query: holder.query, blocking: bl.length, root: true }] };
  }
  const active = sessions.filter((x) => x.state === 'active');
  const connections = sessions.length;
  const serverConnections = connections + 6;
  // queries: calls and time since the last check; one got slower yesterday, one reads a whole table during the scan
  const yesterday = Date.now() - 23 * 3600e3;
  const deltas = p.queries.map((x, i) => {
    const calls = Math.max(0, Math.round(x.cpm * (stepSec / 60) * (x.cpm < 1 ? 1 : s) * (0.9 + 0.2 * n(20 + i)) * (storm && x.id === 'op-3' ? 0.3 : 1)));
    if (x.cpm < 1 && !(storm && ev.k === 0)) return null; // the archive batch runs once per storm
    let mean = x.ms * (0.85 + 0.3 * n(30 + i));
    if (x.regress && t > yesterday) mean *= x.regress;
    if (scan && x.scan) mean = x.scan * (0.8 + 0.4 * n(40));
    if (storm && x.id === 'op-3') mean *= 25;
    const c = x.cpm < 1 ? 1 : calls;
    return c ? { id: `${name}:${x.id}`, query: x.query, calls: c, ms: c * mean, rows: c * x.rows } : null;
  }).filter(Boolean);
  const topItems = [...deltas].sort((a, b) => b.ms - a.ms).slice(0, 6);
  const ashTop = [];
  if (storm) ashTop.push({ qid: `${name}:op-3`, query: p.queries.find((x) => x.id === 'op-3').query, user: 'orders_app', app: 'orders-api', wait: 'Lock', event: 'Lock: transactionid', aas: blocked });
  if (scan) ashTop.push({ qid: `${name}:${p.queries.find((x) => x.scan).id}`, query: p.queries.find((x) => x.scan).query, user: 'billing_app', app: 'billing-service', wait: 'IO', event: 'IO: DataFileRead', aas: 3.5 + ev.k * 0.2 });
  // the payments lookup gets its own entries below, so the rotation leaves it out
  const rot = topItems.filter((x) => !p.queries.find((y) => y.regress && x.id.endsWith(y.id)));
  for (const [w, share] of [['CPU', 0.55], ['IO', 0.22], ['Client', 0.12]]) {
    const top = rot[ashTop.length % Math.max(1, rot.length)] || rot[0];
    if (top) ashTop.push({ qid: top.id, query: top.query, user: (p.queries.find((x) => top.id.endsWith(x.id))?.app || 'app').replace(/-.*/, '') + '_app', app: p.queries.find((x) => top.id.endsWith(x.id))?.app, wait: w, event: w === 'CPU' ? 'CPU' : `${w}: wait`, aas: loadBase * share });
  }
  // since the deploy, the payments lookup reads all of invoices: it waits on disk far more than it used to
  const bp2 = p.queries.find((x) => x.regress);
  if (bp2 && t > yesterday) ashTop.push({ qid: `${name}:${bp2.id}`, query: bp2.query, user: 'payments_app', app: bp2.app, wait: 'IO', event: 'IO: DataFileRead', aas: loadBase * 0.35 });
  else if (bp2) ashTop.push({ qid: `${name}:${bp2.id}`, query: bp2.query, user: 'payments_app', app: bp2.app, wait: 'CPU', event: 'CPU', aas: loadBase * 0.12 });
  const daysAgo = (Date.now() - t) / 86400e3;
  const size = (p.sizeGB - p.growthGB * daysAgo) * GB;
  const replica = p.role === 'replica';
  const metrics = {
    up: 1,
    connections, connections_pct: (100 * serverConnections) / p.maxConn, server_connections: serverConnections,
    active_sessions: active.length, idle_in_tx: n(50) < 0.15 ? 1 : 0, idle_in_tx_sec: n(50) < 0.15 ? 20 + 60 * n(51) : 0,
    blocked_sessions: blocked, longest_query_sec: storm ? (ev.k + 1) * 55 : scan ? 30 + ev.k * 4 : 0.5 + 3 * n(5), longest_tx_sec: storm ? (ev.k + 1) * 55 + 4 : 1 + 5 * n(6),
    db_size_bytes: size, tps, rollbacks_per_sec: tps * (storm ? 0.02 : 0.004), rows_written_per_sec: tps * (replica ? 0 : 2.1), rows_read_per_sec: tps * p.read,
    cache_hit_pct: scan ? 86 + 2 * n(7) : p.cache - 0.4 * n(7), deadlocks: storm && ev.k === 6 ? 1 : 0, temp_bytes_per_sec: scan ? 18 * MB : n(8) < 0.1 ? 2 * MB : 0,
    replication_lag_sec: replica ? lag : p.replica ? lag : null, replicas: replica ? null : p.replica ? 1 : 0,
    archive_age_sec: replica ? null : 30 + 90 * n(10), archive_failures: replica ? null : 0, xid_age_pct: 6 + 4 * ((t / 86400e3) % 7) / 7, db_load: load,
  };
  // the primary reports its replica's lag from the replica's own rhythm
  if (p.replica) metrics.replication_lag_sec = eventAt(PROFILES[p.replica], t) ? Math.min(240, 22 * (eventAt(PROFILES[p.replica], t).k + 1)) : 1 + 2 * n(11);
  if (p.host) {
    const busy = loadBase / (p.load * 1.3);
    Object.assign(metrics, {
      host_cpu_pct: Math.min(99, (p.cpu?.[0] ?? 8) + (p.cpu?.[1] ?? 52) * busy + (p.cpu ? 2 : 6) * n(60) + (scan ? 30 : 0) + (storm ? 6 : 0)),
      host_mem_pct: Math.min(99, 68 + 6 * s + 3 * n(61) + (name === 'inventory-pg' ? 14 : 0)),
      host_disk_pct: Math.min(99, 100 * (size / GB + (p.host.otherGb ?? 22)) / p.host.diskGb + 0.4 * n(62)),
      host_load1: Math.max(0.05, load * 0.8 + 0.5 * n(63)),
    });
    metrics.host_disk_free_bytes = p.host.diskGb * GB * (1 - metrics.host_disk_pct / 100);
  }
  const started = new Date(Date.now() - 9 * 86400e3 - seed * 1000);
  const version = replica || name === 'orders-prod' ? 'PostgreSQL 16.4' : name === 'billing-pg' ? 'PostgreSQL 15.8' : 'PostgreSQL 16.4';
  const items = topItems.map((d) => ({ id: d.id, query: d.query, calls: d.calls * 200, totalMs: d.ms * 200, meanMs: d.ms / d.calls, rows: d.rows * 200, hitPct: 99, recent: { calls: d.calls, ms: d.ms, meanMs: d.ms / d.calls, rows: d.rows } }));
  return {
    took: Math.round(metrics.connections_pct > 0 ? 0 : 0),
    metrics,
    clientAddrs: [...new Set(sessions.map((x) => x.client).filter(Boolean))],
    snapshots: {
      ...sampleSlow(name),
      info: { engine: 'postgres', version, versionFull: `${version} (sample)`, started, role: replica ? 'replica' : 'primary', database: name, maxConnections: p.maxConn, sharedBuffers: replica ? '4GB' : '8GB',
        archiveMode: replica ? 'off' : 'on', pgStatStatements: true, waits: Object.fromEntries(Object.entries({ Lock: blocked, IO: scan ? 4 : 0 }).filter(([, v]) => v)), serverSessions: serverConnections + 8, backgroundProcesses: 8, serverConnections, sample: true },
      sessions: { items: sessions.slice(0, 300), total: connections },
      locks,
      queries: { available: true, reason: null, window: stepSec, items },
      replication: replica ? { role: 'replica', standbys: [], slots: [], replica: { lag, received: '5A/3E000000', replayed: lag > 5 ? '5A/3C800000' : '5A/3E000000', receiver: 'streaming', upstream: p.upstream } }
        : { role: 'primary', standbys: p.replica ? [{ name: p.replica, client: PROFILES[p.replica].ip, state: 'streaming', sync_state: 'async', write_lag: metrics.replication_lag_sec * 0.2, flush_lag: metrics.replication_lag_sec * 0.5, replay_lag: metrics.replication_lag_sec, behind_bytes: Math.round(metrics.replication_lag_sec * 2.4 * MB), reply_time: new Date(t) }] : [],
          slots: p.replica ? [{ name: `${p.replica.replace(/-/g, '_')}_slot`, type: 'physical', active: true, database: null, retained_bytes: Math.round((40 + metrics.replication_lag_sec * 2.4) * MB) }] : [], replica: null },
      backups: { archiveMode: replica ? 'off' : 'on', archiver: replica ? null : { archived: Math.round(t / 60000) % 100000, last_archived_wal: `00000001000005A0000000${(Math.floor(t / 60000) % 256).toString(16).toUpperCase().padStart(2, '0')}`, last_archived_time: new Date(t - metrics.archive_age_sec * 1000), failed: 0, last_failed_wal: null, last_failed_time: null } },
    },
    ash: { samples: 5, load, waits, top: ashTop },
    statementDeltas: deltas,
    logs: p.host ? sampleLogs(name, p, t, stepSec, ev) : [],
    sampleMs: 0,
    responseMs: p.resp * (0.85 + 0.35 * n(12)) * (storm ? 14 : scan ? 26 : 1),
  };
}

// the GTP truncation errors start 40 minutes before the samples load, and carry on
let NEW_ERROR_FROM = null;
const SAMPLE_NEW_ERROR_FROM = () => NEW_ERROR_FROM ?? (Date.now() - 40 * 60e3);
export const setNewErrorFrom = (t) => { NEW_ERROR_FROM = t; };

/** The log lines a sample database writes in one step: its usual errors, plus what its trouble looks like in a log. */
function sampleLogs(name, p, t, stepSec, ev) {
  const seed = keyOf(name) + 500, out = [];
  // how many times something happens in this step, at `perMin` a minute on average
  const times = (perMin, k) => { const x = perMin * stepSec / 60; return Math.floor(x) + (noise(t, seed + k) < x - Math.floor(x) ? 1 : 0); };
  const add = (k, level, message, extra = {}) => out.push({ at: new Date(t - Math.floor(noise(t, seed + k + 90) * stepSec * 1000)), level, message, detail: '', user: '', app: '', durationMs: null, ...extra });
  const busy = shape(t);
  if (name === 'orders-prod') {
    for (let i = times(0.04 * busy, 1); i-- > 0;) add(1 + i, 'ERROR', 'duplicate key value violates unique constraint "order_lines_pkey"', { detail: `DETAIL: Key (order_id, sku)=(${4810000 + Math.floor(noise(t, seed + i) * 90000)}, SKU-${1000 + i}) already exists.\nSTATEMENT: INSERT INTO order_lines (order_id, sku, qty, price) VALUES ($1, $2, $3, $4)`, user: 'checkout_app', app: 'checkout-web' });
    for (let i = times(0.02 * busy, 2); i-- > 0;) add(20 + i, 'SLOW', 'SELECT sku, sum(qty) FROM order_lines WHERE created_at > $1 GROUP BY sku', { durationMs: 1400 + 900 * noise(t, seed + 30 + i), user: 'etl', app: 'reporting-etl' });
    if (ev?.kind === 'lockstorm') {
      for (let i = times(4, 3); i-- > 0;) add(40 + i, 'ERROR', 'canceling statement due to lock timeout', { detail: 'STATEMENT: UPDATE orders SET status = $1, updated_at = now() WHERE id = $2', user: 'orders_app', app: 'orders-api' });
      add(60, 'SLOW', "UPDATE orders SET status = 'archived' WHERE created_at < $1 AND status = $2", { durationMs: (ev.k + 1) * 55000, user: 'inventory_sync', app: 'inventory-sync' });
      if (ev.k === 2) add(61, 'WARNING', 'checkpoints are occurring too frequently (24 seconds apart)', { detail: 'HINT: Consider increasing the configuration parameter "max_wal_size".' });
      if (ev.k === 6) add(62, 'ERROR', 'deadlock detected', { detail: 'DETAIL: Process 4242 waits for ShareLock on transaction 99120331; blocked by process 4310.\nProcess 4310 waits for ShareLock on transaction 99120318; blocked by process 4242.\nProcess 4242: UPDATE stock SET reserved = reserved + $1 WHERE sku = $2\nProcess 4310: UPDATE orders SET status = $1, updated_at = now() WHERE id = $2\nHINT: See server log for query details.\nSTATEMENT: UPDATE stock SET reserved = reserved + $1 WHERE sku = $2', user: 'inventory_sync', app: 'inventory-sync' });
    }
  } else if (name === 'orders-replica') {
    for (let i = times(0.03 * busy, 1); i-- > 0;) add(1 + i, 'SLOW', 'SELECT date_trunc($1, created_at), count(*), sum(total) FROM orders WHERE created_at > $2 GROUP BY 1', { durationMs: 1100 + 2000 * noise(t, seed + 10 + i), user: 'bi_reader', app: 'bi-dashboards' });
    if (ev?.kind === 'lag') for (let i = times(0.8, 2); i-- > 0;) add(30 + i, 'ERROR', 'canceling statement due to conflict with recovery', { detail: 'DETAIL: User query might have needed to see row versions that must be removed.\nSTATEMENT: SELECT * FROM order_lines WHERE order_id = ANY($1)', user: 'etl', app: 'reporting-etl' });
  } else if (name === 'gtp-prod') {
    const ny = new Date(t - 5 * 3600e3), h = ny.getUTCHours();
    // the JD Edwards connector's password was changed at the ERP end but not in its SFTP relay: it retries around its runs
    if (h === 12) for (let i = times(0.35, 1); i-- > 0;) add(1 + i, 'ERROR', "Login failed for user 'svc_jde_sftp'. Reason: Password did not match that for the login provided.", { detail: 'Error: 18456, Severity: 14, State: 8. [CLIENT: 10.40.7.22]', user: 'svc_jde_sftp', app: 'jde-sftp-relay' });
    if (ny.getUTCMinutes() % 15 === 0) add(10, 'LOG', 'Log was backed up. Database: GTP, first LSN: 41733:2240:1, last LSN: 41733:9620:1, number of dump devices: 1.', { detail: 'This is an informational message only. No user action is required.', user: 'NT SERVICE\\SQLSERVERAGENT', app: 'SQLAgent - Job' });
    for (let i = times(0.02 * busy, 2); i-- > 0;) add(20 + i, 'SLOW', 'INSERT INTO stmt.stmt_line (file_id, account_id, value_date, amount, bank_code, text) SELECT @f, account_id, value_date, amount, bank_code, text FROM #lines', { durationMs: 6000 + 9000 * noise(t, seed + 30 + i), user: 'svc_stmt_loader', app: 'stmt-loader' });
    if (noise(t, seed + 77) < 0.004) add(30, 'ERROR', 'Transaction (Process ID 87) was deadlocked on lock resources with another process and has been chosen as the deadlock victim. Rerun the transaction.', { detail: 'Error: 1205, Severity: 13, State: 51.', user: 'svc_gtp_cleanse', app: 'gtp-cleanse' });
    // since this morning's change to paymap.cleansed_payment (remittance_info shortened to 70 characters), long remittance text no longer fits
    if (t > SAMPLE_NEW_ERROR_FROM()) for (let i = times(0.5, 3); i-- > 0;) add(40 + i, 'ERROR', "String or binary data would be truncated in table 'GTP.paymap.cleansed_payment', column 'remittance_info'. Truncated value: 'INV 2026-118842 / 2026-118843 / 2026-118851 PARTIAL SETTLEMENT PER AGREEMEN'.", { detail: 'Error: 2628, Severity: 16, State: 1. The statement has been terminated.', user: 'svc_gtp_cleanse', app: 'gtp-cleanse' });
  } else if (name === 'inventory-pg') {
    // a scanner with an expired password retries every few minutes during the warehouse day
    const burst = new Date(t).getUTCHours() === 14 && new Date(t).getUTCMinutes() < 15 ? 2 : 0; // once a day, after the scanners' shift change
    for (let i = times(0.12 * busy + burst, 1); i-- > 0;) add(1 + i, 'FATAL', 'password authentication failed for user "scanner_ro"', { detail: 'DETAIL: Connection matched pg_hba.conf line 98: "host all all 10.0.9.0/24 scram-sha-256"', user: 'scanner_ro', app: 'warehouse-scanner' });
    for (let i = times(0.01, 2); i-- > 0;) add(20 + i, 'LOG', 'temporary file: path "base/pgsql_tmp/pgsql_tmp4120.3", size 412385280', { user: 'inventory_sync', app: 'inventory-sync' });
  }
  return out;
}

/** The sample agents: three online, each on the server of the database it checks, and one that stopped reporting two days ago. */
const SAMPLE_AGENTS = [
  { name: 'orders-db01', profile: 'orders-prod', note: 'On pg-orders-01 in the Azure East US network. Reads the PostgreSQL log.', logs: '/var/log/postgresql/postgresql-*.log' },
  { name: 'orders-db02', profile: 'orders-replica', note: 'On the reporting replica.', logs: '/var/log/postgresql/postgresql-*.log' },
  { name: 'gtp-dc1', profile: 'gtp-prod', note: 'In the GTP data centre, on the Always On primary. Checks both GTP databases and reads the SQL Server error log; runs synthetic checks and discovery from inside that network.', logs: 'L:\\MSSQL17.MSSQLSERVER\\MSSQL\\Log\\ERRORLOG', format: 'sqlserver', version: '1.1.0' },
  { name: 'warehouse-01', profile: 'inventory-pg', note: 'Warehouse network; Windows service.', logs: 'D:\\PostgreSQL\\16\\data\\log\\postgresql-*.csv', format: 'csv', version: '0.9.2' },
  { name: 'plant-historian', profile: null, note: 'Plant floor network. Stopped reporting after the plant firewall change.', offline: true, version: '1.0.0' },
];

/* ---------- loading and removing ---------- */

const SETTING = 'monitor_sample';
export async function sampleState() { return (await one('SELECT value FROM app_settings WHERE key = $1', [SETTING]))?.value || { state: 'none' }; }
async function setState(v) { await q('INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()', [SETTING, JSON.stringify(v)]); }

async function insertPoints(rows) {
  for (let i = 0; i < rows.length; i += 20000) {
    const c = rows.slice(i, i + 20000);
    await q(`INSERT INTO mon_points (target_id, metric, at, value) SELECT * FROM unnest($1::int[], $2::text[], $3::timestamptz[], $4::float8[]) ON CONFLICT DO NOTHING`,
      [c.map((r) => r[0]), c.map((r) => r[1]), c.map((r) => r[2]), c.map((r) => r[3])]);
  }
}

/** Create the sample databases with a week of history, learn their normal, and replay the last day's trouble into incidents and problems. */
export async function loadSamples(log = () => {}) {
  const { evaluate, record } = await import('./index.js');
  const { learnBaselines } = await import('./insights.js');
  if ((await one("SELECT count(*)::int AS n FROM mon_targets WHERE mode = 'sample'")).n) return { already: true };
  await setState({ state: 'loading', at: new Date() });
  const made = { estate: [], pipes: [] };
  try {
    // estate rows and pipelines, so the samples appear on Bedrock and in the topology too
    for (const [name, p] of Object.entries(PROFILES)) {
      if (!p.estate || await one('SELECT 1 FROM str_dbestate WHERE database = $1', [name])) continue;
      const e = p.estate;
      made.estate.push((await one('INSERT INTO str_dbestate (database, platform, runs, size, where_, status) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [e.database, e.platform, e.runs, e.size, e.where_, e.status])).id);
    }
    for (const [pipeline, how, schedule, last, lagText, status] of [['orders-prod → PAL_DW', 'Change data capture (Debezium)', 'Continuous', 'Running', '40 s', 'Running'], ['billing-pg → TRSDB', 'Nightly export', 'Daily 01:00', '1:04 AM', '—', 'Healthy']]) {
      if (await one('SELECT 1 FROM str_dbpipes WHERE pipeline = $1', [pipeline]).catch(() => null)) continue;
      const r = await one('INSERT INTO str_dbpipes (pipeline, how, schedule, last_run, lag, status) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [pipeline, how, schedule, last, lagText, status]).catch(() => null);
      if (r) made.pipes.push(r.id);
    }
    const targets = [];
    for (const [name, p] of Object.entries(PROFILES)) {
      const est = await one('SELECT id FROM str_dbestate WHERE database = $1', [p.estate?.database || p.estateName || name]);
      const t = await one(`INSERT INTO mon_targets (name, estate_id, engine, mode, host, port, dbname, username, interval_sec, enabled, options, state, last_poll, last_ok)
        VALUES ($1, $2, $6, 'sample', $3, $7, $4, 'hex_monitor', 60, true, $5, 'up', now(), now()) RETURNING *`,
        [name === 'Axis app' ? 'Axis app (sample)' : name, est?.id || null, p.host?.name && p.engine === 'sqlserver' ? `${p.host.name}.gtp.corp` : name, p.engine === 'sqlserver' ? 'GTP' : name.replace(/\W+/g, '_').toLowerCase(),
          JSON.stringify({ sample: true, profile: name, storageLimitGb: p.limitGb || null }), p.engine || 'postgres', p.engine === 'sqlserver' ? 1433 : 5432]);
      targets.push([t, name, p]);
    }
    const now = Date.now();
    for (const [t, name, p] of targets) {
      log(`sample history for ${name}`);
      const pts = [], ash = [], qs = new Map(), texts = new Map(), logs = [];
      const steps = [];
      for (let x = now - 7 * 86400e3; x < now - 86400e3; x += 900e3) steps.push([x, 900]);
      for (let x = now - 86400e3; x <= now - 60e3; x += 60e3) steps.push([x, 60]);
      for (const [x, step] of steps) {
        const r = simulate(name, p, x, step);
        const at = new Date(x);
        for (const [m, v] of Object.entries({ ...r.metrics, response_ms: r.responseMs })) if (v !== null && v !== undefined && Number.isFinite(v)) pts.push([t.id, m, at, v]);
        ash.push([at, r.ash.load, r.ash.waits, r.ash.top]);
        for (const l of r.logs) logs.push(l);
        const bucket = new Date(Math.floor(x / 300e3) * 300e3).toISOString();
        for (const d of r.statementDeltas) {
          texts.set(d.id, d.query);
          const k = `${d.id}|${bucket}`, cur = qs.get(k) || { id: d.id, bucket, calls: 0, ms: 0, rows: 0 };
          cur.calls += d.calls; cur.ms += d.ms; cur.rows += d.rows; qs.set(k, cur);
        }
      }
      await insertPoints(pts);
      for (let i = 0; i < ash.length; i += 2000) {
        const c = ash.slice(i, i + 2000);
        await q(`INSERT INTO mon_ash (target_id, at, samples, load, waits, top) SELECT $1, * FROM unnest($2::timestamptz[], $3::int[], $4::float8[], $5::jsonb[], $6::jsonb[]) ON CONFLICT DO NOTHING`,
          [t.id, c.map((a) => a[0]), c.map(() => 5), c.map((a) => a[1]), c.map((a) => JSON.stringify(a[2])), c.map((a) => JSON.stringify(a[3]))]);
      }
      if (logs.length) {
        const { storeLogs } = await import('./agents.js');
        const { fromLogs } = await import('./governance.js');
        for (let i = 0; i < logs.length; i += 2000) await storeLogs(t.id, logs.slice(i, i + 2000));
        // deadlocks and failed sign-in bursts, hour by hour as they would have arrived
        const byHour = new Map();
        for (const l of logs) { const h = Math.floor(l.at.getTime() / 3600e3); if (!byHour.has(h)) byHour.set(h, []); byHour.get(h).push(l); }
        const { learnPatterns } = await import('./search.js');
        for (const h of [...byHour.keys()].sort()) { await fromLogs(t, byHour.get(h), { quiet: true }); await learnPatterns(t.id, byHour.get(h)); }
      }
      await q(`INSERT INTO mon_queries (target_id, queryid, query, first_seen, last_seen) SELECT $1, id, qt, now() - interval '7 days', now() FROM unnest($2::text[], $3::text[]) AS x(id, qt) ON CONFLICT DO NOTHING`,
        [t.id, [...texts.keys()], [...texts.values()]]);
      const qv = [...qs.values()];
      for (let i = 0; i < qv.length; i += 10000) {
        const c = qv.slice(i, i + 10000);
        await q(`INSERT INTO mon_query_stats (target_id, queryid, bucket, calls, total_ms, rows) SELECT $1, * FROM unnest($2::text[], $3::timestamptz[], $4::bigint[], $5::float8[], $6::bigint[]) ON CONFLICT DO NOTHING`,
          [t.id, c.map((r) => r.id), c.map((r) => r.bucket), c.map((r) => Math.round(r.calls)), c.map((r) => r.ms), c.map((r) => Math.round(r.rows))]);
      }
    }
    await learnBaselines();
    await sampleAgents(targets, now);
    // a few events, so the markers on the charts tell a story
    const tid = (n) => targets.find(([, name]) => name === n)?.[0].id;
    for (const [n, hoursAgo, kind, title, detail] of [['orders-prod', 50, 'deploy', 'orders-api v4.12', 'Faster checkout path; new index on orders(customer_id, created_at).'],
      ['billing-pg', 23, 'deploy', 'billing-service v2.3', 'New payments lookup joins invoices. Payments queries have been slower since.'],
      ['billing-pg', 30, 'config', 'work_mem 4MB → 16MB', 'Fewer sorts spilling to disk.'], ['inventory-pg', 70, 'restart', 'Server restarted', 'Monthly patching.'],
      [null, 26, 'maintenance', 'Network maintenance, Azure East US', 'Planned; 20 minutes.']])
      await q("INSERT INTO mon_events (target_id, at, kind, title, detail, source) VALUES ($1, now() - make_interval(hours => $2), $3, $4, $5, 'sample')", [n ? tid(n) : null, hoursAgo, kind, title, detail]);
    // replay the last three days' trouble, minute by minute, so incidents and problems have a history (quietly: no notifications)
    for (const [t, name, p] of targets) {
      if (!p.event && !p.host) continue;
      for (let x = now - 3 * 86400e3; x <= now - 60e3; x += 60e3) {
        // the last 20 minutes too, for databases with an agent, so lasting server trouble (the warehouse disk) is already open
        const inWindow = (p.event && [0, 5, 10, 14].some((back) => eventAt(p, x - back * 60e3))) || (p.replica && [0, 5, 10].some((back) => eventAt(PROFILES[p.replica], x - back * 60e3))) || (p.host && x > now - 20 * 60e3);
        if (!inWindow) continue;
        const r = simulate(name, p, x, 60);
        await evaluate(t, { ...r.metrics, response_ms: r.responseMs }, new Date(x), null, r, { quiet: true });
      }
    }
    // the current reading, with every snapshot, so the pages are complete straight away
    for (const [t, name, p] of targets) { const r = simulate(name, p, now, 60); await record(t, new Date(now), Math.round(r.responseMs), r, null, { quiet: true, live: true }); }
    // dashboards, drift, security, tuning, fixes, routing, write-ups and 90 days of hourly history
    for (const x of targets) x[0] = await one('SELECT * FROM mon_targets WHERE id = $1', [x[0].id]);
    await (await import('./sample-wave4.js')).loadWave4(targets, now, made, log);
    log('sample maintenance');
    await (await import('./sample-maint.js')).loadMaintenance(targets, now);
    log('sample SLO history');
    await (await import('./sample-slo.js')).loadSlo(targets, now);
    log('sample search, estate and governance');
    for (const x of targets) x[0] = await one('SELECT * FROM mon_targets WHERE id = $1', [x[0].id]);
    await (await import('./sample-ops.js')).loadOps(targets, now, made);
    log('sample on-call, data checks and expiry dates');
    await (await import('./sample-reliability.js')).loadReliability(targets, now, made);
    log('sample keys and pipelines');
    await (await import('./sample-keyring.js')).loadKeyring(targets, now, made);
    await setState({ state: 'ready', at: new Date(), made });
    return { loaded: targets.length };
  } catch (e) {
    await setState({ state: 'failed', at: new Date(), error: String(e.message || e), made });
    throw e;
  }
}

async function sampleAgents(targets, now) {
  const crypto = await import('node:crypto');
  for (const a of SAMPLE_AGENTS) {
    if (await one('SELECT 1 FROM mon_agents WHERE name = $1', [a.name])) continue;
    const p = a.profile && PROFILES[a.profile], t = a.profile && targets.find(([, name]) => name === a.profile)?.[0];
    const lastSeen = a.offline ? new Date(now - 52 * 3600e3) : new Date(now);
    const reported = a.offline ? { interval: 60, host: true, databases: [{ target: 'plant-historian', engine: 'postgres' }, { target: 'plant-mes', engine: 'postgres' }], logs: [] }
      : { interval: 60, host: true, databases: [a.profile, ...(a.name === 'gtp-dc1' ? ['gtp-replica'] : [])].map((x) => ({ target: x, engine: PROFILES[x].engine || 'postgres' })), logs: [{ target: a.profile, path: a.logs, format: a.format || 'stderr' }] };
    const host = p ? { cpus: p.host.cpus, memBytes: p.host.memGb * 1024 ** 3, uptimeSec: 9 * 86400 } : { cpus: 8, memBytes: 32 * 1024 ** 3, uptimeSec: 40 * 86400 };
    const g = await one(`INSERT INTO mon_agents (name, token_hash, token_hint, sample, note, created_at, last_seen, version, hostname, os, ip, started_at, reported, host, stats)
      VALUES ($1, $2, $3, true, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`,
      [a.name, 'sample-' + crypto.randomBytes(16).toString('hex'), 'demo', a.note, new Date(now - 30 * 86400e3), lastSeen, a.version || '1.1.0', p ? p.host.name : 'plant-gw-01', p ? p.host.os : 'Ubuntu 20.04 (x64)',
        p ? p.ip : '10.20.1.4', new Date(now - 9 * 86400e3), JSON.stringify(reported), JSON.stringify(host),
        JSON.stringify(a.offline ? { reports: 41210, hostReports: 41190, logLines: 0, errors: 12 } : { reports: 12960, hostReports: 12960, logLines: 0, errors: 0, lastAt: new Date(now) })]);
    if (t) await q('UPDATE mon_targets SET agent_id = $2 WHERE id = $1', [t.id, g.id]);
    if (a.name === 'gtp-dc1') { const r2 = targets.find(([, name]) => name === 'gtp-replica')?.[0]; if (r2) await q('UPDATE mon_targets SET agent_id = $2 WHERE id = $1', [r2.id, g.id]); }
    const act = (hoursAgo, kind, message) => q('INSERT INTO mon_agent_activity (agent_id, at, kind, message, target_id) VALUES ($1, $2, $3, $4, $5)', [g.id, new Date(now - hoursAgo * 3600e3), kind, message, t?.id || null]);
    await act(30 * 24, 'created', 'Added by Alex Jackson');
    if (a.offline) {
      await act(54, 'hello', 'Started: version 1.0.0 on plant-gw-01 (Ubuntu 20.04 (x64)), 0 of 2 databases recognised');
      await act(54, 'error', '“plant-historian” isn’t a monitored database set to “through an agent” in Hex. Add it under Monitored databases with the same name.');
      await act(54, 'error', '“plant-mes” isn’t a monitored database set to “through an agent” in Hex. Add it under Monitored databases with the same name.');
    } else {
      await act(9 * 24, 'hello', `Started: version ${a.version || '1.1.0'} on ${p.host.name} (${p.host.os}), ${a.name === 'gtp-dc1' ? '2 of 2' : '1 of 1'} databases recognised`);
      if (a.name === 'orders-db01') { await act(70, 'token', 'New token issued by Morgan Lee; the old one stopped working'); await act(69.9, 'hello', `Started: version 1.0.0 on ${p.host.name} (${p.host.os}), 1 of 1 databases recognised`); }
      if (a.name === 'warehouse-01') await act(20, 'error', 'Couldn’t check inventory-pg: timeout expired (the warehouse VPN dropped for 4 minutes)');
    }
  }
  // log lines sent so far
  await q(`UPDATE mon_agents a SET stats = jsonb_set(a.stats, '{logLines}', to_jsonb((SELECT count(*) FROM mon_logs l JOIN mon_targets t ON t.id = l.target_id WHERE t.agent_id = a.id))) WHERE a.sample`);
}

/** Remove the sample databases, their history and the estate rows the samples added. */
export async function removeSamples() {
  const st = await sampleState();
  const n = (await one("WITH d AS (DELETE FROM mon_targets WHERE mode = 'sample' RETURNING 1) SELECT count(*)::int AS n FROM d")).n;
  await (await import('./sample-keyring.js')).removeKeyring();
  await q('DELETE FROM mon_agents WHERE sample');
  if (st.made?.estate?.length) await q('DELETE FROM str_dbestate WHERE id = ANY($1)', [st.made.estate]);
  if (st.made?.pipes?.length) await q('DELETE FROM str_dbpipes WHERE id = ANY($1)', [st.made.pipes]).catch(() => {});
  await q("DELETE FROM mon_events WHERE source = 'sample'");
  await (await import('./sample-wave4.js')).removeWave4(st.made);
  await (await import('./sample-maint.js')).removeMaintenance();
  await (await import('./sample-ops.js')).removeOps(st.made);
  await (await import('./sample-reliability.js')).removeReliability();
  await q("DELETE FROM mon_problems WHERE NOT EXISTS (SELECT 1 FROM mon_targets t WHERE t.id = mon_problems.target_id)");
  await setState({ state: 'none', at: new Date() });
  return { removed: n };
}

/** A live "check" of a sample database. */
export function sampleCheck(t, at) {
  const name = t.options?.profile;
  const p = PROFILES[name];
  if (!p) return null;
  return simulate(name, p, at.getTime(), t.interval_sec || 60);
}

/** A sample database's log lines for one step at time t (the archive samples use it). */
export const sampleLogsAt = (name, t, stepSec = 60) => sampleLogs(name, PROFILES[name], t, stepSec, eventAt(PROFILES[name], t));
