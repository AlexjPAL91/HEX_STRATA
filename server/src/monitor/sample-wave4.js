// Sample data for dashboards, drift, security, tuning and automation. The story it tells:
//  - billing-pg: work_mem raised to 16MB (drift), its payments lookup changed plan after the billing-service v2.3 deploy and
//    reads all of invoices now (plan change, index advice), and a superuser "temp_admin" appeared 30 hours ago.
//  - orders-prod: an unused 4 GB index and a duplicate one, a bloated stock table, deadlocks during the lock storms,
//    and a first connection from a new address.
//  - inventory-pg: autovacuum off and TLS off (drift and posture), a scanner failing to sign in, movements not vacuumed for days.
//  - Axis app: passwords still stored with MD5.
// Plus three dashboards, owner groups with alert routes, a few fixes (waiting, done, turned down), and 90 days of hourly history.
import { one, many, q } from '../db.js';

const GB = 1024 ** 3, MB = 1024 ** 2;

const BASE = { max_connections: '200', shared_buffers: '8GB', work_mem: '4MB', maintenance_work_mem: '512MB', effective_cache_size: '24GB', random_page_cost: '1.1',
  effective_io_concurrency: '200', max_wal_size: '4GB', checkpoint_timeout: '15min', wal_level: 'replica', synchronous_commit: 'on', max_parallel_workers_per_gather: '2', jit: 'off',
  autovacuum: 'on', autovacuum_vacuum_scale_factor: '0.05', autovacuum_max_workers: '4', statement_timeout: '0', idle_in_transaction_session_timeout: '10min', lock_timeout: '0',
  log_min_duration_statement: '1s', log_connections: 'on', log_lock_waits: 'on', track_io_timing: 'on', ssl: 'on', password_encryption: 'scram-sha-256', archive_mode: 'on',
  hot_standby_feedback: 'off', default_transaction_isolation: 'read committed', timezone: 'UTC' };
const SETTINGS = {
  'orders-prod': { max_connections: '400', lock_timeout: '5s' },
  'orders-replica': { archive_mode: 'off', hot_standby_feedback: 'on', shared_buffers: '4GB' },
  'billing-pg': { work_mem: '16MB', log_min_duration_statement: '-1' },
  'Axis app': { shared_buffers: '2GB', effective_cache_size: '6GB', password_encryption: 'md5', max_connections: '100' },
  'inventory-pg': { shared_buffers: '1GB', effective_cache_size: '3GB', autovacuum: 'off', ssl: 'off', random_page_cost: '4', max_connections: '100', idle_in_transaction_session_timeout: '0' },
};
const role = (name, extra = {}) => ({ name, super: false, createrole: false, createdb: false, login: true, replication: false, bypassrls: false, valid_until: null, member_of: [], ...extra });
const ROLES = {
  'orders-prod': [role('postgres', { super: true, createrole: true, createdb: true, replication: true, bypassrls: true }), role('hex_monitor', { member_of: ['pg_monitor'] }), role('orders_app'), role('checkout_app'), role('inventory_sync'), role('etl', { member_of: ['readonly'] }), role('readonly', { login: false }), role('replicator', { replication: true })],
  'orders-replica': [role('postgres', { super: true, createrole: true, createdb: true, replication: true, bypassrls: true }), role('hex_monitor', { member_of: ['pg_monitor'] }), role('bi_reader', { member_of: ['readonly'] }), role('etl', { member_of: ['readonly'] }), role('readonly', { login: false })],
  'billing-pg': [role('postgres', { super: true, createrole: true, createdb: true, replication: true, bypassrls: true }), role('hex_monitor', { member_of: ['pg_monitor'] }), role('billing_app'), role('payments_app'), role('invoice_pdf', { member_of: ['readonly'] }), role('readonly', { login: false }), role('temp_admin', { super: true, createrole: true })],
  'Axis app': [role('postgres', { super: true, createrole: true, createdb: true, replication: true, bypassrls: true }), role('hex_monitor', { member_of: ['pg_monitor'] }), role('axis_app'), role('axis_worker')],
  'inventory-pg': [role('postgres', { super: true, createrole: true, createdb: true, replication: true, bypassrls: true }), role('hex_monitor', { member_of: ['pg_monitor'] }), role('inventory_sync'), role('scanner_ro', { member_of: ['readonly'], valid_until: '2026-11-30T00:00:00Z' }), role('readonly', { login: false })],
};
// [name, live rows, dead rows, size GB, seq scans, idx scans, days since vacuum, rows changed since analyze]
const T = (name, live, dead, sizeGb, seq, idx, vacDays, mod = 0, xid = 2e8) => ({ schema: 'public', name, live, dead, seq_scan: seq, seq_read: seq * live * 0.9, idx_scan: idx, mod_since_analyze: mod,
  vacuumed: new Date(Date.now() - vacDays * 86400e3).toISOString(), analyzed: new Date(Date.now() - Math.max(0.2, vacDays) * 86400e3).toISOString(), autovacuums: Math.max(1, Math.round(200 / (vacDays + 1))),
  size: Math.round(sizeGb * GB), heap: Math.round(sizeGb * GB * 0.65), xid_age: xid });
const TABLES = {
  'orders-prod': [T('order_lines', 190e6, 11e6, 300, 40, 9.2e8, 0.8), T('orders', 48e6, 1.1e6, 210, 120, 6.1e8, 0.4), T('audit_log', 310e6, 0, 95, 6, 0, 12, 0, 1.31e9), T('customers', 2.1e6, 4e4, 3.2, 300, 4.4e7, 1.5),
    T('stock', 180e3, 9.5e4, 0.4, 2e4, 3.1e8, 9, 1.2e5)],
  'billing-pg': [T('invoice_lines', 40e6, 6e5, 70, 30, 2.2e8, 1.2), T('payments', 12e6, 2e5, 48, 90, 1.4e8, 0.9), T('invoices', 8.4e6, 3e5, 60, 1.1e4, 9e7, 0.7), T('statements', 3e6, 1e4, 12, 20, 4e6, 2)],
  'Axis app': [T('tasks', 900e3, 2e4, 2.1, 400, 3e7, 0.5), T('jobs', 1200, 300, 0.01, 9e4, 2e5, 0.1), T('attachments', 60e3, 1e3, 180, 10, 9e5, 3)],
  'inventory-pg': [T('movements', 30e6, 9e6, 22, 300, 4e7, 9, 3e6), T('stock', 2e6, 6e5, 3, 800, 9e7, 9, 7e5), T('locations', 4e3, 10, 0.01, 2e4, 1e5, 9)],
};
TABLES['orders-replica'] = TABLES['orders-prod'].map((t) => ({ ...t, dead: 0, seq_scan: t.name === 'orders' ? 9000 : t.seq_scan, idx_scan: Math.round(t.idx_scan * 0.2) }));
const I = (table, name, cols, sizeGb, scans, { unique = false, primary = false } = {}) => ({ schema: 'public', table, name, scans, size: Math.round(sizeGb * GB), unique, primary,
  def: `CREATE ${unique || primary ? 'UNIQUE ' : ''}INDEX ${name} ON public.${table} USING btree (${cols.join(', ')})` });
const INDEXES = {
  'orders-prod': [I('order_lines', 'order_lines_pkey', ['id'], 9, 2e8, { primary: true }), I('order_lines', 'order_lines_order_id_idx', ['order_id'], 6.5, 1.1e8), I('order_lines', 'order_lines_order_id_sku_idx', ['order_id', 'sku'], 8, 6e8),
    I('orders', 'orders_pkey', ['id'], 2.4, 4e8, { primary: true }), I('orders', 'orders_customer_id_created_at_idx', ['customer_id', 'created_at'], 3.1, 2e8), I('orders', 'orders_status_idx', ['status'], 4.2, 0),
    I('customers', 'customers_pkey', ['id'], 0.1, 3e7, { primary: true }), I('customers', 'customers_email_key', ['email'], 0.2, 1.4e7, { unique: true }), I('stock', 'stock_pkey', ['sku'], 0.01, 3.1e8, { primary: true }),
    I('audit_log', 'audit_log_created_at_idx', ['created_at'], 7.5, 0)],
  'billing-pg': [I('invoices', 'invoices_pkey', ['id'], 0.4, 8e7, { primary: true }), I('invoices', 'invoices_legacy_ref_idx', ['legacy_ref'], 1.1, 0), I('payments', 'payments_pkey', ['id'], 0.6, 6e7, { primary: true }),
    I('payments', 'payments_invoice_id_idx', ['invoice_id'], 0.5, 8e7), I('invoice_lines', 'invoice_lines_invoice_id_idx', ['invoice_id'], 1.9, 2.2e8)],
  'Axis app': [I('tasks', 'tasks_pkey', ['id'], 0.05, 2e7, { primary: true }), I('tasks', 'tasks_owner_id_status_idx', ['owner_id', 'status'], 0.04, 1e7), I('jobs', 'jobs_name_key', ['name'], 0.001, 2e5, { unique: true })],
  'inventory-pg': [I('stock', 'stock_pkey', ['sku', 'location'], 0.1, 9e7, { primary: true }), I('movements', 'movements_pkey', ['id'], 0.9, 4e7, { primary: true }), I('movements', 'movements_sku_idx', ['sku'], 0.8, 1e6)],
};
INDEXES['orders-replica'] = INDEXES['orders-prod'].map((i) => ({ ...i, scans: i.name === 'orders_status_idx' ? 3e5 : Math.round(i.scans * 0.2) }));

/** The slow-changing snapshots of a sample database, as the collector would read them. */
export function sampleSlow(name) {
  if (!SETTINGS[name]) return {};
  return { settings: { ...BASE, ...SETTINGS[name] }, roles: ROLES[name], tables: { items: TABLES[name], statsReset: '2026-09-01T00:00:00Z' }, indexes: { items: INDEXES[name], statsReset: '2026-09-01T00:00:00Z' } };
}

/* ---------- plans ---------- */
const scan = (rel, rows, cost, filter) => ({ 'Node Type': 'Seq Scan', 'Relation Name': rel, Alias: rel, 'Plan Rows': rows, 'Plan Width': 96, 'Startup Cost': 0, 'Total Cost': cost, ...(filter ? { Filter: filter } : {}) });
const iscan = (rel, idx, rows, cost, cond) => ({ 'Node Type': 'Index Scan', 'Relation Name': rel, 'Index Name': idx, Alias: rel, 'Plan Rows': rows, 'Plan Width': 96, 'Startup Cost': 0.43, 'Total Cost': cost, 'Index Cond': cond });
const PLANS = {
  'billing-pg:bp-1': { Plan: scan('invoices', 6, 241000, '((customer_id = $1) AND (status = $2))') },
  'billing-pg:bp-2:old': { Plan: { 'Node Type': 'Nested Loop', 'Join Type': 'Inner', 'Plan Rows': 3, 'Plan Width': 120, 'Startup Cost': 0.86, 'Total Cost': 52.4,
    Plans: [iscan('invoices', 'invoices_account_id_idx', 2, 12.1, '(account_id = $1)'), iscan('payments', 'payments_invoice_id_idx', 2, 18.2, '(invoice_id = i.id)')] } },
  'billing-pg:bp-2': { Plan: { 'Node Type': 'Hash Join', 'Join Type': 'Inner', 'Plan Rows': 3, 'Plan Width': 120, 'Startup Cost': 1200, 'Total Cost': 248000, 'Hash Cond': '(p.invoice_id = i.id)',
    Plans: [scan('payments', 12e6, 190000), { 'Node Type': 'Hash', 'Plan Rows': 2, 'Plan Width': 8, 'Startup Cost': 1100, 'Total Cost': 1100, Plans: [scan('invoices', 2, 54000, '(account_id = $1)')] }] } },
  'orders-prod:op-4': { Plan: { 'Node Type': 'Aggregate', Strategy: 'Hashed', 'Plan Rows': 5200, 'Plan Width': 40, 'Startup Cost': 4.1e6, 'Total Cost': 4.2e6, 'Group Key': ['sku'],
    Plans: [scan('order_lines', 2.3e6, 4.0e6, '(created_at > $1)')] } },
  'orders-prod:op-1': { Plan: { 'Node Type': 'Limit', 'Plan Rows': 20, 'Plan Width': 96, 'Startup Cost': 0.56, 'Total Cost': 82, Plans: [iscan('orders', 'orders_customer_id_created_at_idx', 20, 80, '(customer_id = $1)')] } },
};

/* ---------- loading ---------- */
export async function loadWave4(targets, now, made, log = () => {}) {
  const { simulate } = await import('./sample.js');
  const { planShape } = await import('./tuning.js');
  const { buildWriteup } = await import('./automate.js');
  const tid = (n) => targets.find(([, name]) => name === n)?.[0];

  // 90 days of hourly history (every 2 hours before the last week), so 30-day, 90-day and 1-year charts have something to show
  log('sample hourly history');
  for (const [t, name, p] of targets) {
    const rows = [];
    // each kept hour is twelve readings 5 minutes apart, so the scripted trouble lands in the averages as it does in real readings
    for (let h = Math.floor((now - 90 * 86400e3) / 3600e3) * 3600e3; h < now - 7 * 86400e3; h += 2 * 3600e3) {
      const acc = {};
      for (let k = 0; k < 12; k++) {
        const r = simulate(name, p, h + k * 300e3, 300);
        for (const [m, v] of Object.entries({ ...r.metrics, response_ms: r.responseMs })) if (v !== null && v !== undefined && Number.isFinite(v)) { const a = (acc[m] ||= [0, Infinity, -Infinity, 0]); a[0] += v; a[1] = Math.min(a[1], v); a[2] = Math.max(a[2], v); a[3]++; }
      }
      for (const [m, a] of Object.entries(acc)) rows.push([t.id, m, new Date(h), a[0] / a[3], a[1], a[2], a[3] * 5]);
    }
    for (let i = 0; i < rows.length; i += 20000) {
      const c = rows.slice(i, i + 20000);
      await q(`INSERT INTO mon_points_hourly (target_id, metric, hour, avg, min, max, n) SELECT * FROM unnest($1::int[], $2::text[], $3::timestamptz[], $4::float8[], $5::float8[], $6::float8[], $7::int[]) ON CONFLICT DO NOTHING`,
        [c.map((r) => r[0]), c.map((r) => r[1]), c.map((r) => r[2]), c.map((r) => r[3]), c.map((r) => r[4]), c.map((r) => r[5]), c.map((r) => r[6])]);
    }
  }
  const { rollUp } = await import('./rollups.js');
  await q("DELETE FROM app_settings WHERE key = 'monitor_rollup'");
  await rollUp({ now: new Date(now) });

  // known client addresses, learned a month ago; one new address connects to orders-prod 5 hours ago
  for (const [t, name, p] of targets) {
    const addrs = [p.ip, ...Array.from({ length: 40 }, (_, i) => p.ip.replace(/\.\d+$/, `.${40 + i}`))]; // every address the simulator uses
    await q(`INSERT INTO mon_known_clients (target_id, addr, first_seen, last_seen) SELECT $1, a, now() - interval '30 days', now() FROM unnest($2::text[]) a ON CONFLICT DO NOTHING`, [t.id, addrs]);
  }
  const sig = (n, hoursAgo, kind, severity, title, detail, data = {}) => q('INSERT INTO mon_security (target_id, at, kind, severity, title, detail, data) VALUES ($1, now() - make_interval(hours => $2), $3, $4, $5, $6, $7)', [tid(n).id, hoursAgo, kind, severity, title, detail, JSON.stringify(data)]);
  await sig('billing-pg', 30, 'superuser', 'critical', 'New superuser “temp_admin” on billing-pg', 'superuser, can create roles, can sign in. Created during the billing-service v2.3 deploy; no change request mentions it.', { role: 'temp_admin' });
  await sig('orders-prod', 5, 'new_client', 'info', 'First connection from 10.0.12.77 to orders-prod', 'Hex hasn’t seen this client address connect before. User etl, application psql.', { addr: '10.0.12.77' });
  await q("INSERT INTO mon_known_clients (target_id, addr, first_seen, last_seen) VALUES ($1, '10.0.12.77', now() - interval '5 hours', now()) ON CONFLICT DO NOTHING", [tid('orders-prod').id]);
  await sig('orders-replica', 52, 'privilege', 'warning', '“bi_reader” gained privileges on orders-replica', 'joined readonly', { role: 'bi_reader', joined: ['readonly'] });
  await q("UPDATE mon_security SET reviewed_at = now() - interval '40 hours', reviewed_by = (SELECT id FROM users WHERE email = 'morgan.lee@strata.example') WHERE kind = 'privilege' AND target_id = $1", [tid('orders-replica').id]);

  // plans: the payments lookup changed plan after the deploy and reads all of invoices; two more queries with plans
  for (const [key, plan] of Object.entries(PLANS)) {
    if (key.endsWith(':old')) continue;
    const [name] = key.split(':');
    await q('UPDATE mon_queries SET plan = $3, plan_at = now() - interval \'1 hour\', plan_shape = $4 WHERE target_id = $1 AND queryid = $2', [tid(name).id, key, JSON.stringify(plan), planShape(plan)]);
  }
  await q(`INSERT INTO mon_plan_changes (target_id, queryid, at, old_plan, new_plan, old_shape, new_shape, before_ms, after_ms) VALUES ($1, 'billing-pg:bp-2', now() - interval '20 hours', $2, $3, $4, $5, 4.1, 11.1)`,
    [tid('billing-pg').id, JSON.stringify(PLANS['billing-pg:bp-2:old']), JSON.stringify(PLANS['billing-pg:bp-2']), planShape(PLANS['billing-pg:bp-2:old']), planShape(PLANS['billing-pg:bp-2'])]);
  await q("INSERT INTO mon_events (target_id, at, kind, title, detail, source) VALUES ($1, now() - interval '20 hours', 'config', 'Query plan changed and is 2.7× slower', 'Query billing-pg:bp-2', 'sample')", [tid('billing-pg').id]);

  // owner groups and their routes
  const users = Object.fromEntries((await many('SELECT id, split_part(name, \' \', 1) AS first FROM users')).map((u) => [u.first, u.id]));
  made.groups = [];
  for (const [g, members, dbs] of [['Orders team', ['Morgan', 'Priya'], ['orders-prod', 'orders-replica']], ['Billing team', ['Morgan', 'Sofia'], ['billing-pg']], ['Warehouse IT', ['Ravi', 'Diego'], ['inventory-pg']]]) {
    let row = await one('SELECT id FROM user_groups WHERE name = $1', [g]);
    if (!row) { row = await one('INSERT INTO user_groups (name) VALUES ($1) RETURNING id', [g]); made.groups.push(row.id); }
    for (const m of members) if (users[m]) await q('INSERT INTO user_group_members (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [row.id, users[m]]);
    for (const d of dbs) await q('UPDATE mon_targets SET owner_group = $2 WHERE id = $1', [tid(d).id, row.id]);
  }

  // fixes: one waiting for approval, one done during a lock storm, one turned down
  const inc = await one("SELECT id FROM mon_incidents WHERE target_id = $1 AND metric = 'blocked_sessions' AND status = 'resolved' ORDER BY abs(extract(epoch FROM opened_at - (now() - interval '7 hours'))) LIMIT 1", [tid('orders-prod').id]);
  const fx = (n, kind, params, sql, reason, by, status, decider, hoursAgo, result = '', incident = null) => q(`INSERT INTO mon_fixes (target_id, kind, params, sql, reason, incident_id, status, requested_by, requested_at, decided_by, decided_at, ran_at, result)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() - $9::float * interval '1 hour', $10, CASE WHEN $10::uuid IS NULL THEN NULL ELSE now() - $9::float * interval '1 hour' + interval '6 minutes' END,
      CASE WHEN $7 = 'done' THEN now() - $9::float * interval '1 hour' + interval '7 minutes' END, $11)`, [tid(n).id, kind, JSON.stringify(params), sql, reason, incident, status, users[by], hoursAgo, decider ? users[decider] : null, result]);
  await fx('orders-prod', 'vacuum', { table: 'stock' }, 'VACUUM (ANALYZE) stock;', 'stock is 34% dead rows and hasn’t been vacuumed for 9 days.', 'Priya', 'requested', null, 1.5);
  await fx('orders-prod', 'end_session', { pid: 4310 }, 'SELECT pg_terminate_backend(4310);', 'The archive batch has held its lock for 6 minutes; 9 checkout sessions are waiting.', 'Morgan', 'done', 'Alex', 7, 'Done (sample database: simulated).', inc?.id || null);
  await fx('billing-pg', 'drop_index', { name: 'invoices_legacy_ref_idx' }, 'DROP INDEX CONCURRENTLY invoices_legacy_ref_idx;', 'Unused since September; 1.1 GB.', 'Priya', 'rejected', 'Morgan', 26);
  await q("UPDATE mon_fixes SET decision_note = 'The year-end reconciliation still uses legacy_ref. Ask again in February.' WHERE status = 'rejected' AND target_id = $1", [tid('billing-pg').id]);

  // dashboards
  const tile = (id, type, w, h, title, config = {}) => ({ id, type, w, h, title, config });
  const dash = (name, owner, shared, tiles) => q('INSERT INTO dash_dashboards (name, owner_id, shared, tiles, sample) VALUES ($1, $2, $3, $4, true)', [name, users[owner], shared, JSON.stringify(tiles)]);
  await dash('NOC overview', 'Alex', true, [
    tile('t1', 'fleet', 12, 2, 'Every database'),
    tile('t2', 'number', 3, 1, 'orders-prod response', { targetId: tid('orders-prod').id, metric: 'response_ms' }), tile('t3', 'number', 3, 1, 'billing-pg load', { targetId: tid('billing-pg').id, metric: 'db_load' }),
    tile('t4', 'number', 3, 1, 'Replica lag', { targetId: tid('orders-replica').id, metric: 'replication_lag_sec' }), tile('t5', 'number', 3, 1, 'Warehouse disk', { targetId: tid('inventory-pg').id, metric: 'host_disk_pct' }),
    tile('t6', 'incidents', 6, 2, 'Open alerts'), tile('t7', 'problems', 6, 2, 'Problems'),
    tile('t8', 'chart', 6, 2, 'orders-prod blocked sessions', { targetId: tid('orders-prod').id, metric: 'blocked_sessions', range: '24h' }), tile('t9', 'chart', 6, 2, 'Replica lag', { targetId: tid('orders-replica').id, metric: 'replication_lag_sec', range: '24h' }),
  ]);
  await dash('Orders team', 'Morgan', true, [
    tile('t1', 'load', 8, 2, 'orders-prod load', { targetId: tid('orders-prod').id, range: '6h' }), tile('t2', 'capacity', 4, 2, 'orders-prod storage', { targetId: tid('orders-prod').id }),
    tile('t3', 'chart', 4, 2, 'Transactions', { targetId: tid('orders-prod').id, metric: 'tps', range: '7d' }), tile('t4', 'chart', 4, 2, 'Response time, 90 days', { targetId: tid('orders-prod').id, metric: 'response_ms', range: '90d' }),
    tile('t5', 'chart', 4, 2, 'Replica lag', { targetId: tid('orders-replica').id, metric: 'replication_lag_sec', range: '24h' }),
    tile('t6', 'text', 4, 1, 'On call', { text: 'Orders on-call this week: **Morgan Lee**.\nLock storms at :10 every third hour come from the archive batch; see the “Sessions are blocked” runbook.' }),
    tile('t7', 'security', 4, 1, 'Security'), tile('t8', 'agents', 4, 1, 'Agents'),
  ]);
  await dash('My watchlist', 'Alex', false, [tile('t1', 'chart', 6, 2, 'billing-pg response, 30 days', { targetId: tid('billing-pg').id, metric: 'response_ms', range: '30d' }), tile('t2', 'capacity', 6, 2, 'inventory-pg storage', { targetId: tid('inventory-pg').id })]);

  // Alex gets the morning digest; write-ups for the problems already resolved
  if (users.Alex) await q('INSERT INTO mon_user_prefs (user_id, digest, digest_hour) VALUES ($1, true, 7) ON CONFLICT (user_id) DO UPDATE SET digest = true', [users.Alex]);
  const done = await many("SELECT id FROM mon_problems WHERE status = 'resolved' AND target_id = ANY($1) ORDER BY resolved_at DESC LIMIT 40", [targets.map(([t]) => t.id)]);
  for (const { id } of done) { const w = await buildWriteup(id); if (w) await q('INSERT INTO dex_writeups (problem_id, text, data) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id, w.text, JSON.stringify(w.data)]); }
}

export async function removeWave4(made) {
  await q('DELETE FROM dash_dashboards WHERE sample');
  if (made?.groups?.length) await q('DELETE FROM user_groups WHERE id = ANY($1)', [made.groups]);
}
