// Sample data for search and logs, running the estate, and governing and sharing. The story, centred on GTP (the
// Global Treasury Platform, SQL Server 2025 in an Always On pair in its own data centre, checked through an agent):
//  - This morning someone shortened paymap.cleansed_payment.remittance_info from 140 to 70 characters, with no release
//    recorded. Since then long remittance text fails: a new error message Hex has never seen on GTP, and a compliance finding.
//  - The JD Edwards relay's password is out of date: failed sign-ins every day around its 12:00 run (a saved search alerts).
//  - The weekly BIC directory refresh failed (33 BICs not found); today's intraday statement load is running long.
//  - Nine days ago GTP's primary was down for 12 minutes; the replica's lag alert during it was held, not sent.
//  - Discovery inside the GTP network found the pair, an old SQL Server 2019 and two databases Hex doesn't watch yet.
import crypto from 'node:crypto';
import { one, many, q } from '../db.js';
import { judge } from './collectors/synthetic.js';
import { freshnessValue as relFresh, volumeValue as relVolume } from './sample-reliability.js';

const H = 3600e3, D = 86400e3;
const hash = (n) => { n = (n ^ 61) ^ (n >>> 16); n = Math.imul(n, 9); n ^= n >>> 4; n = Math.imul(n, 0x27d4eb2d); n ^= n >>> 15; return (n >>> 0) / 4294967296; };

/** A sample check's result: quick and correct, with yesterday's network blip between the treasury office and GTP. */
export function sampleSynthetic(s, site, at) {
  if (s.kind === 'freshness' || s.kind === 'volume') return { ok: true, ms: Math.round(30 + 40 * hash(at.getTime() / 1000 + s.id)), value: s.kind === 'freshness' ? relFresh(s, at) : relVolume(s, at), error: null };
  const t = at.getTime(), k = hash(Math.floor(t / 60000) * 7 + s.id * 131 + site.length * 17);
  const base = { 'Latest payment run is readable': 18, 'Yesterday’s statement balances are in': 140, 'Checkout lookup answers': 9, 'Billing answers': 4 }[s.name] ?? 12;
  const far = site.startsWith('agent:') && s.siteName === 'treasury-office';
  const ms = Math.round(base * (0.8 + 0.5 * k) + (far ? 24 : site === 'hex' ? 11 : 0));
  const value = { 'Latest payment run is readable': `PR-${new Date(t).toISOString().slice(5, 10).replace('-', '')}-0${14 + Math.floor((new Date(t).getUTCHours() + 19) % 24 / 3)}`, 'Yesterday’s statement balances are in': '403' }[s.name] ?? '1';
  return judge(s, [{ v: value }], ms);
}

/** What a sample Azure subscription holds. */
export function sampleCloud() {
  return [
    { engine: 'sqlserver', host: 'gtp-archive-sql.database.windows.net', port: 1433, name: 'gtp-archive', version: 'Azure SQL Database', where_: 'Azure eastus2',
      detail: { resourceId: '/subscriptions/0000/resourcegroups/rg-treasury/providers/microsoft.sql/servers/gtp-archive-sql/databases/gtp-archive', resourceGroup: 'rg-treasury', sku: 'GP_S_Gen5_2', tier: 'GeneralPurpose' } },
    { engine: 'postgres', host: 'treasury-connect-pg.postgres.database.azure.com', port: 5432, name: 'treasury-connect-pg', version: 'PostgreSQL 16', where_: 'Azure eastus2',
      detail: { resourceId: '/subscriptions/0000/resourcegroups/rg-treasury/providers/microsoft.dbforpostgresql/flexibleservers/treasury-connect-pg', resourceGroup: 'rg-treasury', sku: 'Standard_D2ds_v5', tier: 'GeneralPurpose' } },
  ];
}

const GTP_TABLES = {
  'paymap.payment_run': ['run_id varchar(20) not null', 'erp varchar(10) not null', 'created_at datetime2 not null', 'status varchar(20) not null', 'payments int not null', 'kyriba_ack_at datetime2'],
  'paymap.source_file': ['file_id bigint not null', 'run_id varchar(20) not null', 'name nvarchar(260) not null', 'received_at datetime2 not null', 'sha256 char(64) not null'],
  'paymap.cleansed_payment': ['run_id varchar(20) not null', 'seq int not null', 'payee_name nvarchar(140) not null', 'iban_token varchar(64) not null', 'amount decimal not null', 'currency char(3) not null', 'remittance_info nvarchar(70)'],
  'paymap.audit_line': ['run_id varchar(20) not null', 'seq int not null', 'decision varchar(40) not null', 'rule_id int', 'detail nvarchar(400)'],
  'paymap.reference_ledger': ['reference char(30) not null', 'run_id varchar(20) not null', 'issued_at datetime2 not null'],
  'stmt.stmt_file': ['file_id bigint not null', 'bank varchar(40) not null', 'format varchar(10) not null', 'received_at datetime2 not null'],
  'stmt.stmt_line': ['line_id bigint not null', 'file_id bigint not null', 'account_id int not null', 'value_date date not null', 'amount decimal not null', 'bank_code varchar(10)', 'text nvarchar(400)'],
  'stmt.stmt_balance': ['account_id int not null', 'value_date date not null', 'opening_balance decimal not null', 'closing_balance decimal not null'],
  'stmt.stmt_exception': ['id bigint not null', 'file_id bigint not null', 'kind varchar(40) not null', 'detail nvarchar(400)'],
  'ref.bic_directory': ['bic varchar(11) not null', 'national_code varchar(20)', 'bank_name nvarchar(140) not null', 'country char(2) not null', 'valid_from date not null'],
  'ref.txn_profile': ['bank varchar(40) not null', 'country char(2) not null', 'type varchar(20) not null', 'profile nvarchar(400) not null'],
  'ops.audit_event': ['id bigint not null', 'at datetime2 not null', 'actor nvarchar(100) not null', 'action varchar(40) not null', 'object nvarchar(200)', 'detail nvarchar(max)'],
};
const gtpSchema = (remittance = 'nvarchar(70)') => {
  const tables = {};
  for (const [name, cols] of Object.entries(GTP_TABLES)) {
    tables[name] = { cols: Object.fromEntries(cols.map((c) => { const [n, ...ty] = c.split(' '); return [n, n === 'remittance_info' ? remittance : ty.join(' ')]; })), idx: { [`pk_${name.split('.')[1]}`]: `UNIQUE CLUSTERED (${cols[0].split(' ')[0]})` } };
  }
  tables['stmt.stmt_line'].idx.ix_stmt_line_account_date = 'NONCLUSTERED (account_id, value_date)';
  return { at: new Date(), hash: crypto.createHash('sha256').update(JSON.stringify(tables)).digest('hex').slice(0, 16), tables };
};

export async function loadOps(targets, now, made) {
  const tid = (n) => targets.find(([, name]) => name === n)?.[0];
  const users = Object.fromEntries((await many("SELECT id, split_part(name, ' ', 1) AS first FROM users")).map((u) => [u.first, u.id]));
  const gp = tid('gtp-prod'), gr = tid('gtp-replica'), op = tid('orders-prod'), orr = tid('orders-replica'), bp = tid('billing-pg'), inv = tid('inventory-pg'), ax = tid('Axis app');
  made.ops = { groups: [], searches: [], reviews: [], archives: [] };
  const ago = (ms) => new Date(now - ms);

  // the samples' history is short and coarse, so rare messages first appear in the last day: count all of that as learned,
  // leaving this morning's truncation error as the one new error
  await q("UPDATE mon_log_patterns SET learning = true WHERE target_id = ANY($1) AND first_seen < $2", [targets.map(([t]) => t.id), new Date(now - 2 * H)]);

  // ---------- dependencies and tags
  if (gr && gp) await q('UPDATE mon_targets SET depends_on = $2 WHERE id = $1', [gr.id, [gp.id]]);
  if (orr && op) await q('UPDATE mon_targets SET depends_on = $2 WHERE id = $1', [orr.id, [op.id]]);
  for (const [t, tags] of [[gp, ['SOX', 'treasury']], [gr, ['SOX', 'treasury']], [bp, ['SOX', 'PCI']], [op, ['PCI']]]) if (t) await q('UPDATE mon_targets SET tags = $2 WHERE id = $1', [t.id, tags]);

  // ---------- team spaces: Treasury Systems owns GTP
  let ts = await one("SELECT id FROM user_groups WHERE name = 'Treasury Systems'");
  if (!ts) { ts = await one("INSERT INTO user_groups (name) VALUES ('Treasury Systems') RETURNING id"); made.ops.groups.push(ts.id); }
  for (const m of ['Ravi', 'Alex', 'Lena']) if (users[m]) await q('INSERT INTO user_group_members (group_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [ts.id, users[m]]);
  for (const t of [gp, gr]) if (t) await q('UPDATE mon_targets SET owner_group = $2 WHERE id = $1', [t.id, ts.id]);
  for (const [name, colour, about] of [['Treasury Systems', '#2f8f6b', 'GTP, its replica and the treasury integrations.'], ['Orders team', '#3d63dd', 'Orders, checkout and fulfilment.'], ['Billing team', '#b07800', 'Invoices and payments.'], ['Warehouse IT', '#8a5a00', 'Warehouse scanners and stock.']]) {
    const g = await one('SELECT id FROM user_groups WHERE name = $1', [name]);
    if (g) await q('INSERT INTO mon_teams (group_id, colour, about) VALUES ($1, $2, $3) ON CONFLICT (group_id) DO UPDATE SET colour = $2, about = $3', [g.id, colour, about]);
  }
  const tile = (id, type, w, h, title, config = {}) => ({ id, type, w, h, title, config });
  if (gp && gr) await q('INSERT INTO dash_dashboards (name, owner_id, shared, tiles, sample, team_id) VALUES ($1, $2, true, $3, true, $4)', ['GTP overview', users.Ravi || users.Alex, JSON.stringify([
    tile('t1', 'number', 3, 1, 'GTP response', { targetId: gp.id, metric: 'response_ms' }), tile('t2', 'number', 3, 1, 'Replica lag', { targetId: gr.id, metric: 'replication_lag_sec' }),
    tile('t3', 'number', 3, 1, 'Log used', { targetId: gp.id, metric: 'log_used_pct' }), tile('t4', 'number', 3, 1, 'Since last log backup', { targetId: gp.id, metric: 'backup_log_age_sec' }),
    tile('t5', 'load', 8, 2, 'GTP load', { targetId: gp.id, range: '6h' }), tile('t6', 'capacity', 4, 2, 'GTP storage', { targetId: gp.id }),
    tile('t7', 'incidents', 6, 2, 'Open alerts'), tile('t8', 'text', 6, 2, 'Runbook', { text: 'Payment runs: **S/4 9:40, 12:20, 14:05 · ECC 10:58, 13:40 · EBS 11:15 · JDE 12:05, 12:50**.\nStatements are due by **6:00 AM ET**. Kyriba should acknowledge within 30 minutes.' }),
  ]), ts.id]);

  // ---------- nine days ago: GTP's primary down for 12 minutes; the replica's lag alert followed from it and was held
  const rule = async (metric) => one('SELECT * FROM mon_rules WHERE metric = $1 ORDER BY id LIMIT 1', [metric]);
  if (gp && gr) {
    const down = await rule('up'), lagR = await rule('replication_lag_sec');
    const s = new Date(Math.floor((now - 9 * D) / D) * D + 7 * H + 4 * 60e3), e = new Date(s.getTime() + 12 * 60e3); // 02:04 New York
    const pi = await one(`INSERT INTO mon_incidents (rule_id, target_id, title, metric, severity, status, value, peak, threshold, op, opened_at, last_seen, resolved_at, ack_at, ack_by, evidence)
      VALUES ($1, $2, 'gtp-prod is down', 'up', 'critical', 'resolved', 1, 0, 1, '<', $3, $4, $4, $5, $6, $7) RETURNING id`,
    [down.id, gp.id, s, e, new Date(s.getTime() + 3 * 60e3), users.Ravi || null, JSON.stringify({ text: 'Hex couldn’t connect: Connection lost - the semaphore timeout period has expired. (gtp-sql01 rebooted after a firmware update on its storage controller)', items: [] })]);
    const ri = await one(`INSERT INTO mon_incidents (rule_id, target_id, title, metric, severity, status, value, peak, threshold, op, opened_at, last_seen, resolved_at, held_by, held_reason)
      VALUES ($1, $2, 'Replication lag on gtp-replica', 'replication_lag_sec', 'critical', 'resolved', 2, 640, 300, '>', $3, $4, $5, $6, 'gtp-prod is down') RETURNING id`,
    [lagR.id, gr.id, new Date(s.getTime() + 7 * 60e3), e, new Date(e.getTime() + 2 * 60e3), pi.id]);
    const ev = (id, at, kind, text, by = null) => q('INSERT INTO mon_incident_events (incident_id, at, kind, text, user_id) VALUES ($1, $2, $3, $4, $5)', [id, at, kind, text, by]);
    await ev(pi.id, s, 'opened', 'Hex couldn’t reach the database: the semaphore timeout period has expired.');
    await ev(pi.id, new Date(s.getTime() + 3 * 60e3), 'acknowledged', 'Storage controller firmware; the host is rebooting.', users.Ravi || null);
    await ev(pi.id, e, 'cleared', 'Back to normal: up.');
    await ev(ri.id, new Date(s.getTime() + 7 * 60e3), 'opened', 'Replication lag is 11 min (rule: > 5 min for 2 min).');
    await ev(ri.id, new Date(s.getTime() + 7 * 60e3), 'note', 'Held: gtp-prod is down, and this database depends on it, so no one was notified. If it’s still open once that recovers, Hex sends it as usual.');
    await ev(ri.id, new Date(e.getTime() + 2 * 60e3), 'cleared', 'Back to normal: 2 s.');
    await q("INSERT INTO mon_events (target_id, at, kind, title, detail, source) VALUES ($1, $2, 'restart', 'Server restarted', 'Storage controller firmware update; unplanned.', 'sample')", [gp.id, e]);
  }

  // ---------- jobs: SQL Agent on GTP, pg_cron on orders-prod, and an Azure Data Factory pipeline that reports its runs
  const job = async (t, source, name, schedule, owner = '') => one(`INSERT INTO mon_jobs (target_id, source, name, schedule, owner, last_seen) VALUES ($1, $2, $3, $4, $5, now())
    ON CONFLICT (target_id, source, name) DO UPDATE SET schedule = $4 RETURNING id`, [t.id, source, name, schedule, owner]);
  const runs = async (jobId, list) => { for (const [start, sec, status, message] of list) await q(`INSERT INTO mon_job_runs (job_id, started_at, ended_at, status, duration_sec, message) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
    [jobId, start, status === 'running' ? null : new Date(start.getTime() + sec * 1000), status, status === 'running' ? null : sec, message || (status === 'succeeded' ? 'The job succeeded.' : '')]); };
  const nyMidnight = (daysAgo) => new Date(Math.floor((now - 5 * H) / D) * D + 5 * H - daysAgo * D);
  const every = (days, stepMin, fromMin, toMin, sec, k) => {
    const out = [];
    for (let d = days; d >= 0; d--) for (let m = fromMin; m < toMin; m += stepMin) { const st = new Date(nyMidnight(d).getTime() + m * 60e3); if (st.getTime() < now - 60e3) out.push([st, Math.round(sec * (0.8 + 0.4 * hash(st.getTime() / 60000 + k))), 'succeeded']); }
    return out;
  };
  if (gp) {
    const sa = (n, s) => job(gp, 'sqlagent', n, s, 'CORP\\svc_sqlagent');
    await runs((await sa('GTP - Payment parse', 'Every 5 minutes, 06:00 to 18:00')).id, every(3, 5, 6 * 60, 18 * 60, 40, 1));
    await runs((await sa('GTP - Kyriba acknowledgement poller', 'Every 10 minutes')).id, every(2, 10, 0, 1440, 6, 2));
    await runs((await sa('GTP - Audit zip writer', 'Every 15 minutes')).id, every(2, 15, 0, 1440, 95, 3));
    const st = (await sa('GTP - Statement import (prior day)', 'Daily at 05:00')).id;
    await runs(st, every(14, 1440, 5 * 60, 5 * 60 + 1, 1500, 4));
    // the intraday load usually takes 12 minutes; today's has been running for 48
    const intra = (await sa('GTP - Intraday statement load', 'Every 30 minutes, 08:00 to 16:00')).id;
    await runs(intra, every(3, 30, 8 * 60, 16 * 60, 720, 5).filter(([s]) => s.getTime() < now - 50 * 60e3));
    await runs(intra, [[new Date(now - 48 * 60e3), null, 'running']]);
    // the weekly BIC directory refresh: fine for weeks, failed on Friday
    const bic = (await sa('GTP - Reference data refresh (BIC directory)', 'Weekly, Friday 22:00')).id;
    for (let w = 6; w >= 1; w--) await runs(bic, [[new Date(nyMidnight(w * 7 - 4).getTime() + 22 * H), 840 + 60 * w, 'succeeded']]);
    await runs(bic, [[new Date(Math.min(now - 30 * H, nyMidnight(1).getTime() - 2 * H)), 312, 'failed',
      'Executed as user: CORP\\svc_sqlagent. The source file \\\\gtp-ftp01\\ref\\SWIFTRef_BIC_2026W49.zip was not found (33 BICs used by this week’s runs are missing from ref.bic_directory). [SQLSTATE 42000] (Error 50001). The step failed.']]);
    const full = (await sa('DBA - Full backup', 'Weekly, Sunday 02:00', 'CORP\\dba_jobs')).id;
    for (let w = 6; w >= 0; w--) { const sun = new Date(nyMidnight(((new Date(now - 5 * H).getUTCDay()) + 7 * w)).getTime() + 2 * H); if (sun.getTime() < now) await runs(full, [[sun, 2200 + 40 * w, 'succeeded']]); }
    await runs((await sa('DBA - Differential backup', 'Daily at 14:00', 'CORP\\dba_jobs')).id, every(14, 1440, 14 * 60, 14 * 60 + 1, 610, 6));
    await runs((await sa('DBA - Log backup', 'Every 15 minutes', 'CORP\\dba_jobs')).id, every(1, 15, 0, 1440, 9, 7));
    await runs((await sa('DBA - Index and statistics maintenance', 'Weekly, Saturday 23:00', 'CORP\\dba_jobs')).id, [1, 2, 3, 4].map((w) => [new Date(nyMidnight(((new Date(now - 5 * H).getUTCDay() + 1) % 7) + 7 * (w - 1)).getTime() + 23 * H), 3100 + 200 * w, 'succeeded']).filter(([s]) => s < now));
    const adf = (await job(gp, 'push', 'Kyriba export (Azure Data Factory)', 'After each payment run')).id;
    await runs(adf, every(3, 1440, 9 * 60 + 40, 9 * 60 + 41, 210, 8).concat(every(3, 1440, 12 * 60 + 20, 12 * 60 + 21, 190, 9)));
  }
  if (op) {
    await runs((await job(op, 'pg_cron', 'archive-old-orders', '10 */3 * * *', 'postgres')).id, every(3, 180, 10, 1440, 470, 10));
    await runs((await job(op, 'pg_cron', 'refresh-sales-by-day', '*/30 * * * *', 'postgres')).id, every(2, 30, 0, 1440, 22, 11));
  }
  const { jobMetrics } = await import('./estate.js');
  const { evaluate } = await import('./index.js');
  for (const t of [gp, op].filter(Boolean)) await evaluate(t, await jobMetrics(t.id, new Date(now)), new Date(now), null, null, { quiet: true });

  // ---------- synthetic checks: GTP from inside its data centre (gtp-dc1) and from the treasury office; the others from Hex
  const dc = await one("SELECT id FROM mon_agents WHERE name = 'gtp-dc1'");
  let office = await one("SELECT id FROM mon_agents WHERE name = 'treasury-office'");
  if (!office) office = await one(`INSERT INTO mon_agents (name, token_hash, token_hint, sample, note, created_at, last_seen, version, hostname, os, ip, started_at, reported, host, stats)
    VALUES ('treasury-office', $1, 'demo', true, 'On a small VM in the treasury operations office network: runs synthetic checks against GTP from where its users sit.', $2, $3, '1.1.0', 'tops-vm-07', 'Ubuntu 24.04 (x64)', '10.61.4.20', $2,
      '{"interval":60,"host":false,"databases":[{"target":"gtp-prod","engine":"sqlserver","synthetic":true},{"target":"gtp-replica","engine":"sqlserver","synthetic":true}],"logs":[]}', NULL, '{"reports":0,"synthetics":0}') RETURNING id`,
  ['sample-' + crypto.randomBytes(16).toString('hex'), new Date(now - 20 * D), new Date(now)]);
  const syn = async (t, name, sql, expect, sites) => one('INSERT INTO mon_synthetics (name, target_id, sql, expect, every_sec, sites, created_by) VALUES ($1, $2, $3, $4, 300, $5, $6) RETURNING *',
    [name, t.id, sql, JSON.stringify(expect), sites, users.Alex || null]);
  const checks = [];
  if (gp && dc) checks.push(await syn(gp, 'Latest payment run is readable', 'SELECT TOP 1 run_id FROM paymap.payment_run ORDER BY created_at DESC', { minRows: 1, maxMs: 500 }, [`agent:${dc.id}`, `agent:${office.id}`]));
  if (gr && dc) checks.push(await syn(gr, 'Yesterday’s statement balances are in', 'SELECT COUNT(*) AS n FROM stmt.stmt_balance WHERE value_date = CAST(DATEADD(day, -1, SYSUTCDATETIME()) AS date)', { minRows: 1, maxMs: 2000 }, [`agent:${dc.id}`, `agent:${office.id}`]));
  if (op) checks.push(await syn(op, 'Checkout lookup answers', 'SELECT id FROM orders ORDER BY created_at DESC LIMIT 1', { minRows: 1, maxMs: 200 }, ['hex']));
  if (bp) checks.push(await syn(bp, 'Billing answers', 'SELECT 1', { equals: '1', maxMs: 200 }, ['hex']));
  const siteNames = { [`agent:${dc?.id}`]: 'gtp-dc1', [`agent:${office.id}`]: 'treasury-office', hex: 'hex' };
  // a day of runs every 5 minutes; at 03:10 New York (the last one before now) the office's VPN to the data centre dropped for 15 minutes
  let blipFrom = nyMidnight(0).getTime() + 3 * H + 10 * 60e3;
  if (blipFrom > now - 2 * H) blipFrom -= D;
  const blipTo = blipFrom + 15 * 60e3;
  const R = [];
  for (const c of checks) for (const site of c.sites) for (let x = now - D; x < now - 30e3; x += 300e3) {
    const at = new Date(x);
    let r = sampleSynthetic({ ...c, siteName: siteNames[site] }, site, at);
    if (siteNames[site] === 'treasury-office' && x >= blipFrom && x < blipTo) r = { ok: false, ms: null, value: null, error: 'Failed to connect to gtp-sql01.gtp.corp:1433 in 15000 ms (ETIMEOUT)' };
    R.push([c.id, site, at, r.ok, r.ms, r.value, r.error]);
  }
  for (let i = 0; i < R.length; i += 2000) { const c = R.slice(i, i + 2000);
    await q('INSERT INTO mon_synthetic_runs (check_id, site, at, ok, ms, value, error) SELECT * FROM unnest($1::int[], $2::text[], $3::timestamptz[], $4::boolean[], $5::float8[], $6::text[], $7::text[])',
      [c.map((x) => x[0]), c.map((x) => x[1]), c.map((x) => x[2]), c.map((x) => x[3]), c.map((x) => x[4]), c.map((x) => x[5]), c.map((x) => x[6])]); }
  if (gp && dc) {
    const sr = await rule('synthetic_failures');
    const inc = await one(`INSERT INTO mon_incidents (rule_id, target_id, title, metric, severity, status, value, peak, threshold, op, opened_at, last_seen, resolved_at, evidence)
      VALUES ($1, $2, 'Synthetic check failing on gtp-prod', 'synthetic_failures', 'critical', 'resolved', 0, 3, 2, '>=', $3, $4, $5, $6) RETURNING id`,
    [sr.id, gp.id, new Date(blipFrom + 5 * 60e3), new Date(blipTo), new Date(blipTo + 60e3), JSON.stringify({ text: '“Latest payment run is readable” failed from treasury-office: Failed to connect to gtp-sql01.gtp.corp:1433 in 15000 ms (ETIMEOUT). From gtp-dc1 it kept passing, so GTP itself was fine: the office’s route to it wasn’t.', items: [] })]);
    await q("INSERT INTO mon_incident_events (incident_id, at, kind, text) VALUES ($1, $2, 'opened', 'Synthetic check failures in a row is 2 (rule: >= 2).'), ($1, $3, 'cleared', 'Back to normal: 0.')", [inc.id, new Date(blipFrom + 5 * 60e3), new Date(blipTo + 60e3)]);
  }
  await q("UPDATE mon_agents SET stats = stats || jsonb_build_object('synthetics', (SELECT count(*) FROM mon_synthetic_runs WHERE site = 'agent:' || mon_agents.id)) WHERE sample");

  // ---------- discovery
  if (dc) {
    const sc = await one(`INSERT INTO mon_discovery_scans (name, kind, cidrs, ports, agent_id, status, started_at, finished_at, found, sample, created_by)
      VALUES ('GTP data centre', 'network', '{10.40.2.0/24}', '{}', $1, 'done', $2, $3, 5, true, $4) RETURNING *`, [dc.id, new Date(now - 26 * H), new Date(now - 26 * H + 95e3), users.Alex || null]);
    const { saveFoundFor } = await import('./estate.js');
    await saveFoundFor(sc, [
      { engine: 'sqlserver', host: 'gtp-sql01.gtp.corp', port: 1433, version: 'SQL Server 2025 (17.0.4015)', where_: 'GTP data centre (from agent gtp-dc1)', detail: { ip: '10.40.2.11' } },
      { engine: 'sqlserver', host: 'gtp-sql02.gtp.corp', port: 1433, version: 'SQL Server 2025 (17.0.4005)', where_: 'GTP data centre (from agent gtp-dc1)', detail: { ip: '10.40.2.12' } },
      { engine: 'sqlserver', host: '10.40.2.31', port: 1433, version: 'SQL Server 2019 (15.0.4415)', where_: 'GTP data centre (from agent gtp-dc1)', detail: { note: 'Probably the old TRSDB server' } },
      { engine: 'postgres', host: '10.40.2.44', port: 5432, version: 'PostgreSQL', where_: 'GTP data centre (from agent gtp-dc1)', detail: { tls: true } },
      { engine: 'oracle', host: '10.40.2.50', port: 1521, version: 'Oracle listener (probably)', where_: 'GTP data centre (from agent gtp-dc1)', detail: { guess: true } },
    ]);
  }
  const acct = await one(`INSERT INTO mon_cloud_accounts (provider, name, tenant, scope, client_id, sample, last_run, created_by) VALUES ('azure', 'Treasury Azure subscription', 'contoso.onmicrosoft.com', '00000000-0000-0000-0000-000000000000', 'hex-discovery', true, $1, $2) RETURNING id`, [new Date(now - 26 * H), users.Alex || null]);
  const cs = await one("INSERT INTO mon_discovery_scans (name, kind, account_id, status, started_at, finished_at, found, sample) VALUES ('Treasury Azure subscription', 'cloud', $1, 'done', $2, $2, 2, true) RETURNING *", [acct.id, new Date(now - 26 * H)]);
  await (await import('./estate.js')).saveFoundFor(cs, sampleCloud());

  // ---------- business services and status pages
  const svc = async (name, about, ids, page, position, needs = 'all') => one('INSERT INTO mon_services (name, about, target_ids, needs, owner_group, status_page, slug, sample, position) VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8) RETURNING *',
    [name, about, ids, needs, ids.includes(gp?.id) || ids.includes(gr?.id) ? ts.id : null, page, page === 'public' ? crypto.randomBytes(9).toString('base64url') : null, position]);
  if (gp) {
    const pay = await svc('Payments (ERP to Kyriba)', 'Payment files from SAP, Oracle EBS and JD Edwards, checked and converted by GTP and sent to Kyriba.', [gp.id], 'public', 1);
    const stm = await svc('Bank statements', 'Prior-day and intraday statements from the banks, loaded into GTP and posted to the ERPs.', [gp.id], 'internal', 2);
    await svc('Treasury reporting', 'Balances and payment reports, read from the GTP replica.', [gr.id], 'internal', 3);
    const up = (s, hoursAgo, state, impact, text, by) => q('INSERT INTO mon_status_updates (service_id, at, state, impact, text, by_user) VALUES ($1, $2, $3, $4, $5, $6)', [s.id, new Date(now - hoursAgo * H), state, impact, text, users[by] || null]);
    const o = (now - (Math.floor((now - 9 * D) / D) * D + 7 * H + 4 * 60e3)) / H;
    await up(pay, o - 0.05, 'investigating', 'outage', 'Payment files aren’t being processed. We’re looking into it.', 'Ravi');
    await up(pay, o - 0.2, 'resolved', 'none', 'Processing resumed at 2:16 AM. No payment files were lost; the 2:00 AM files were processed at 2:17 AM.', 'Ravi');
    await up(stm, 7.5, 'monitoring', 'degraded', 'Itaú’s prior-day statements arrived at 6:20 AM, after the 6:00 AM target; 9 accounts were posted at 7:40 AM. We’re watching tomorrow’s delivery.', 'Ravi');
  }
  if (op) await svc('Orders and checkout', 'The online shop’s orders and checkout.', [op.id], 'internal', 4);
  if (bp) await svc('Billing', 'Invoices and payments.', [bp.id], 'off', 5);

  // ---------- schema history: GTP's structure, and this morning's unannounced change
  if (gp) {
    const before = gtpSchema('nvarchar(140)'), after = gtpSchema('nvarchar(70)');
    await q(`INSERT INTO mon_snapshots (target_id, kind, at, data) VALUES ($1, 'schema', $2, $3) ON CONFLICT (target_id, kind) DO UPDATE SET at = $2, data = $3`, [gp.id, new Date(now - 10 * 60e3), JSON.stringify(after)]);
    if (gr) await q(`INSERT INTO mon_snapshots (target_id, kind, at, data) VALUES ($1, 'schema', $2, $3) ON CONFLICT (target_id, kind) DO UPDATE SET at = $2, data = $3`, [gr.id, new Date(now - 12 * 60e3), JSON.stringify(after)]);
    const ch = (t, msAgo, kind, object, detail) => q('INSERT INTO mon_schema_changes (target_id, at, kind, object, detail) VALUES ($1, $2, $3, $4, $5)', [t.id, new Date(now - msAgo), kind, object, detail]);
    await ch(gp, 34 * D, 'table_added', 'stmt.stmt_exception', '4 columns');
    await ch(gp, 20 * D, 'index_added', 'stmt.stmt_line · ix_stmt_line_account_date', 'NONCLUSTERED (account_id, value_date)');
    await ch(gp, 3 * D, 'column_added', 'paymap.cleansed_payment.remittance_info', 'nvarchar(140)');
    await q("INSERT INTO mon_events (target_id, at, kind, title, detail, source) VALUES ($1, $2, 'deploy', 'GTP 2.14', 'Remittance information carried through to Kyriba (pain.001 RmtInf/Ustrd).', 'sample'), ($1, $2, 'schema', 'Structure changed: 1 column added', 'paymap.cleansed_payment.remittance_info: nvarchar(140)', 'sample')", [gp.id, new Date(now - 3 * D)]);
    await ch(gp, 41 * 60e3, 'column_changed', 'paymap.cleansed_payment.remittance_info', 'nvarchar(140) → nvarchar(70)');
    await q("INSERT INTO mon_events (target_id, at, kind, title, detail, source) VALUES ($1, $2, 'schema', 'Structure changed: 1 column changed', 'paymap.cleansed_payment.remittance_info: nvarchar(140) → nvarchar(70)', 'sample')", [gp.id, new Date(now - 41 * 60e3)]);
    if (gr) await ch(gr, 41 * 60e3 - 2000, 'column_changed', 'paymap.cleansed_payment.remittance_info', 'nvarchar(140) → nvarchar(70)');
    void before;
  }
  if (op) await q("INSERT INTO mon_schema_changes (target_id, at, kind, object, detail) VALUES ($1, now() - interval '50 hours', 'index_added', 'public.orders · orders_customer_id_created_at_idx', 'CREATE INDEX orders_customer_id_created_at_idx ON public.orders USING btree (customer_id, created_at)')", [op.id]);

  // ---------- compliance: GTP's privileged access, reviewed and not
  if (gp) {
    const sig = (hoursAgo, kind, severity, title, detail, reviewedBy = null) => q('INSERT INTO mon_security (target_id, at, kind, severity, title, detail, reviewed_at, reviewed_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [gp.id, new Date(now - hoursAgo * H), kind, severity, title, detail, reviewedBy ? new Date(now - (hoursAgo - 6) * H) : null, reviewedBy ? users[reviewedBy] : null]);
    await sig(12 * 24, 'privilege', 'warning', 'svc_gtp_etl added to db_owner', 'ALTER ROLE db_owner ADD MEMBER svc_gtp_etl, by CORP\\a-mwhite. db_owner can change the structure of every table.');
    await sig(26 * 24, 'superuser', 'critical', 'New sysadmin: CORP\\a-jlopez', 'Added to the sysadmin server role for the SQL Server 2025 upgrade; change CHG0041877.', 'Ravi');
    await sig(25 * 24, 'role_removed', 'info', 'CORP\\a-jlopez removed from sysadmin', 'After the upgrade, as CHG0041877 planned.', 'Ravi');
    await sig(2 * 24 + 1, 'failed_logins', 'warning', '42 failed sign-ins for svc_jde_sftp in 10 minutes', 'From 10.40.7.22 (jde-sftp-relay): Password did not match.');
    await sig(1 * 24 + 1, 'failed_logins', 'warning', '39 failed sign-ins for svc_jde_sftp in 10 minutes', 'From 10.40.7.22 (jde-sftp-relay): Password did not match.');
    await q(`INSERT INTO mon_snapshots (target_id, kind, at, data) VALUES ($1, 'roles', now(), $2) ON CONFLICT (target_id, kind) DO UPDATE SET data = $2, at = now()`, [gp.id, JSON.stringify([
      { name: 'sa', super: true, createrole: true, login: false, member_of: ['sysadmin'] }, { name: 'CORP\\SQL-DBA-Admins', super: true, createrole: true, login: true, member_of: ['sysadmin'] },
      { name: 'CORP\\svc_sqlagent', super: true, createrole: false, login: true, member_of: ['sysadmin'] }, { name: 'svc_gtp_etl', super: true, createrole: false, login: true, member_of: ['db_owner'] },
      { name: 'svc_gtp_cleanse', super: false, createrole: false, login: true, member_of: ['db_datareader', 'db_datawriter'] }, { name: 'hex_monitor', super: false, createrole: false, login: true, member_of: ['db_datareader'] }])]);
    const q3 = new Date(now - 75 * D).toISOString().slice(0, 7);
    const r = await one(`INSERT INTO mon_compliance_reviews (framework, period_from, period_to, target_ids, summary, note, signed_by, signed_at) VALUES ('SOX', $1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [`${q3}-01`, new Date(Date.UTC(Number(q3.slice(0, 4)), Number(q3.slice(5, 7)), 0)).toISOString().slice(0, 10), [gp.id, gr?.id].filter(Boolean), JSON.stringify({ privilegeChanges: 2, unreviewed: 0, findings: 0 }),
        'Quarterly access review. Both sysadmin changes match CHG0041877.', users.Morgan || null, new Date(now - 40 * D)]);
    made.ops.reviews.push(r.id);
  }

  // ---------- cost: six months, from Azure for the cloud databases and entered by hand for the rest
  const months = Array.from({ length: 6 }, (_, i) => { const d = new Date(now); d.setUTCDate(15); d.setUTCMonth(d.getUTCMonth() - i); return d.toISOString().slice(0, 7); });
  for (const [t, source, amount, detail] of [[gp, 'manual', 6850, 'SQL Server Enterprise (24 cores, Software Assurance) and the host, split monthly'], [gr, 'manual', 5900, 'SQL Server Enterprise licence for the readable secondary, and its host'],
    [op, 'azure', 4120, 'Azure Database for PostgreSQL, Memory Optimized E32ds_v5'], [orr, 'azure', 2060, 'Azure Database for PostgreSQL, E16ds_v5 read replica'], [bp, 'azure', 1380, 'Azure Database for PostgreSQL, General Purpose D8ds_v5'],
    [inv, 'manual', 310, 'Warehouse server share'], [ax, 'azure', 540, 'Azure Database for PostgreSQL, General Purpose D2ds_v5']]) {
    if (!t) continue;
    for (const [i, m] of months.entries()) await q('INSERT INTO mon_costs (target_id, month, source, amount, currency, detail) VALUES ($1, $2, $3, $4, \'USD\', $5) ON CONFLICT DO NOTHING',
      [t.id, `${m}-01`, source, Math.round(amount * (1 - 0.015 * i + 0.02 * hash(t.id * 31 + i)) * (i === 0 ? new Date(now).getUTCDate() / 30 : 1)), detail]);
  }

  // ---------- saved searches
  const ss = async (name, query, owner, shared) => one('INSERT INTO mon_searches (name, q, owner, shared) VALUES ($1, $2, $3, $4) RETURNING id', [name, query, users[owner] || null, shared]);
  if (gp) {
    const a = await ss('JD Edwards relay sign-in failures', 'db:gtp-prod "Login failed" user:svc_jde_sftp', 'Ravi', true);
    const r = await one(`INSERT INTO mon_rules (name, metric, op, threshold, for_sec, severity, kind, options, note, created_by) VALUES ('Search: JD Edwards relay sign-in failures', 'log_matches', '>', 20, 0, 'warning', 'logs', $1, 'From the saved search “JD Edwards relay sign-in failures”: more than 20 matching log lines in 10 minutes.', $2) RETURNING id`,
      [JSON.stringify({ q: 'db:gtp-prod "Login failed" user:svc_jde_sftp', windowSec: 600, searchId: a.id }), users.Ravi || null]);
    await q('UPDATE mon_searches SET rule_id = $2 WHERE id = $1', [a.id, r.id]);
    made.ops.searches.push(a.id, (await ss('Truncation errors on GTP', 'db:gtp "would be truncated"', 'Ravi', true)).id);
  }
  if (op) made.ops.searches.push((await ss('Lock timeouts on orders', 'db:orders-prod "lock timeout"', 'Morgan', true)).id, (await ss('My slow statements', 'level:SLOW app:reporting-etl', 'Alex', false)).id);

  // ---------- the archive: three days of GTP's log from three weeks ago, moved to the archive
  if (gp) {
    const { sampleLogsAt } = await import('./sample.js');
    const { archiveDay } = await import('./archive.js');
    for (let d = 23; d >= 21; d--) {
      const day = new Date(Math.floor((now - d * D) / D) * D);
      const lines = [];
      for (let x = day.getTime(); x < day.getTime() + D; x += 900e3) lines.push(...sampleLogsAt('gtp-prod', x, 900));
      if (!lines.length) continue;
      await q(`INSERT INTO mon_logs (target_id, at, level, message, detail, user_name, app, duration_ms) SELECT $1, * FROM unnest($2::timestamptz[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::float8[])`,
        [gp.id, lines.map((l) => l.at), lines.map((l) => l.level), lines.map((l) => l.message), lines.map((l) => l.detail || ''), lines.map((l) => l.user || ''), lines.map((l) => l.app || ''), lines.map((l) => l.durationMs ?? null)]);
      const ds = day.toISOString().slice(0, 10);
      await archiveDay('logs', ds).catch(() => 0);
      await q('DELETE FROM mon_logs WHERE target_id = $1 AND at >= $2 AND at < $3', [gp.id, day, new Date(day.getTime() + D)]);
      made.ops.archives.push(ds);
    }
  }
}

export async function removeOps(made) {
  const m = made?.ops || {};
  await q('DELETE FROM mon_services WHERE sample');
  await q('DELETE FROM mon_cloud_accounts WHERE sample');
  await q('DELETE FROM mon_discovery_scans WHERE sample');
  await q('DELETE FROM mon_discovered WHERE scan_id IS NULL AND target_id IS NULL');
  await q('DELETE FROM dash_dashboards WHERE sample');
  if (m.searches?.length) { await q('DELETE FROM mon_rules WHERE id IN (SELECT rule_id FROM mon_searches WHERE id = ANY($1))', [m.searches]); await q('DELETE FROM mon_searches WHERE id = ANY($1)', [m.searches]); }
  if (m.reviews?.length) await q('DELETE FROM mon_compliance_reviews WHERE id = ANY($1)', [m.reviews]);
  if (m.archives?.length) {
    await q("DELETE FROM mon_archive_blobs WHERE key = ANY($1)", [m.archives.map((d) => `logs/${d.slice(0, 4)}/${d.slice(5, 7)}/${d}.jsonl.gz`)]);
    await q("DELETE FROM mon_archives WHERE kind = 'logs' AND day = ANY($1::date[])", [m.archives]);
  }
  if (m.groups?.length) await q('DELETE FROM user_groups WHERE id = ANY($1)', [m.groups]);
}
