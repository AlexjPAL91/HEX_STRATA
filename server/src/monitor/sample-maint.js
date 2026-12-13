// Sample planned maintenance: one window running now with its own workflow, an upgrade coming up, monthly patching with
// history, one waiting for approval that falls in a freeze, work on estate databases Hex doesn't monitor, and the
// recommended freezes for the US, Mexico and Germany accepted.
import { one, many, q } from '../db.js';
import { config } from '../config.js';
import { recommendFreezes, zoned, partsIn } from './holidays.js';
import { occurrences, clashesFor, describeRule } from './maintenance.js';

const DAY = 86400e3;
const REGION = { 'orders-prod': 'US', 'orders-replica': 'US', 'billing-pg': 'US', 'Axis app (sample)': 'MX', 'inventory-pg': 'MX' };

export async function loadMaintenance(targets, now = Date.now()) {
  const tz = config.timezone, at = new Date(now);
  const tid = (n) => targets.find(([, name]) => name === n)?.[0]?.id;
  for (const [t, name] of targets) if (REGION[name]) await q("UPDATE mon_targets SET options = options || jsonb_build_object('region', $2::text) WHERE id = $1", [t.id, REGION[name]]);
  const user = async (e) => (await one('SELECT id FROM users WHERE email = $1', [e]))?.id || null;
  const [alex, morgan, ravi] = await Promise.all(['alex.jackson@strata.example', 'morgan.lee@strata.example', 'ravi.shah@strata.example'].map(user));
  const estate = async (n) => (await one('SELECT id FROM str_dbestate WHERE database = $1', [n]))?.id;

  // regions and freezes: the recommendations for the next 200 days, holidays for the next 60
  const set = await one("SELECT value FROM app_settings WHERE key = 'maintenance'");
  if (!set?.value?.regions) await q(`INSERT INTO app_settings (key, value) VALUES ('maintenance', $1) ON CONFLICT (key) DO UPDATE SET value = app_settings.value || $1`, [JSON.stringify({ regions: ['US', 'MX', 'DE'] })]);
  for (const f of recommendFreezes(['US', 'MX', 'DE'], at, new Date(now + 200 * DAY)))
    if (f.source === 'business' || f.starts < new Date(now + 60 * DAY))
      await q(`INSERT INTO mon_freezes (name, starts_at, ends_at, scope, region, mode, source, key, why, created_by, sample) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, true) ON CONFLICT (key) DO NOTHING`,
        [f.name, f.starts, f.ends, f.scope, f.region, f.mode, f.source, f.key, f.why, alex]);

  const local = (daysAhead, h, mi = 0) => { const p = partsIn(new Date(now + daysAhead * DAY), tz); return zoned(p.y, p.m, p.d, h, mi, tz); };
  const add = async (w) => one(`INSERT INTO mon_maint (title, kind, details, target_ids, estate_ids, starts_at, minutes, tz, repeat, impact, ticket, owner_id, status, requested_by, decided_by, decided_at, alerts, grace_min, sample, created_at)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, true, $19) RETURNING *`,
    [w.title, w.kind, w.details || '', w.targets || [], w.estate || [], w.start, w.minutes, tz, JSON.stringify(w.repeat || { freq: 'none' }), w.impact, w.ticket || '', w.owner, w.status,
      w.requestedBy, w.decidedBy || null, w.status === 'approved' ? new Date(now - 3 * DAY) : null, JSON.stringify(w.alerts || { mode: 'expected' }), w.grace ?? 30, new Date(now - 4 * DAY)]);
  /** the first day from `from` days ahead whose window at h:00 for `minutes` falls in no freeze */
  const clear = async (from, h, minutes, targetIds, estateIds = []) => {
    for (let d = from; d < from + 60; d++) {
      const s = local(d, h), w = { starts_at: s, minutes, tz, repeat: { freq: 'none' }, target_ids: targetIds, estate_ids: estateIds };
      if (!(await clashesFor(w, occurrences(w, new Date(s.getTime() - 1), new Date(s.getTime() + DAY)))).length) return s;
    }
    return local(from, h);
  };

  // 1. running now, with its own workflow
  const inProgress = await add({ title: 'Rebuild bloated indexes on Axis app', kind: 'index', targets: [tid('Axis app (sample)')].filter(Boolean),
    details: 'REINDEX CONCURRENTLY on the six indexes over 40% bloat. Queries may be slower while each rebuilds; nothing locks.',
    start: new Date(Math.floor((now - 40 * 60e3) / 300e3) * 300e3), minutes: 120, impact: 'slower', ticket: 'CHG-20431', owner: morgan, status: 'approved', requestedBy: morgan, decidedBy: alex,
    alerts: { mode: 'custom', rules: [{ severity: 'any', area: 'availability', action: 'notify' }, { severity: 'critical', area: 'storage', action: 'notify' }, { severity: 'any', area: 'performance', action: 'expected' }, { severity: 'any', area: 'any', action: 'owner' }] } });
  const axis = tid('Axis app (sample)');
  if (axis) {
    const run = new Date(inProgress.starts_at);
    for (const [m, sev, area, action, rule, title, ago] of [['db_load', 'warning', 'performance', 'expected', describeRule({ severity: 'any', area: 'performance', action: 'expected' }), 'Database load above normal on Axis app (sample)', 28],
      ['longest_query_sec', 'warning', 'performance', 'expected', describeRule({ severity: 'any', area: 'performance', action: 'expected' }), 'Long-running query on Axis app (sample)', 17],
      ['replication_lag_sec', 'warning', 'replication', 'owner', describeRule({ severity: 'any', area: 'any', action: 'owner' }), 'Replication lag on Axis app (sample)', 9]])
      await q('INSERT INTO mon_maint_log (maint_id, run_start, at, target_id, metric, severity, area, action, rule, title) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [inProgress.id, run, new Date(now - ago * 60e3), axis, m, sev, area, action, rule, title]);
    await q('INSERT INTO mon_maint_runs (maint_id, starts_at, ends_at, started_at) VALUES ($1, $2, $3, $2) ON CONFLICT DO NOTHING', [inProgress.id, run, new Date(run.getTime() + 120 * 60e3)]);
    await q("INSERT INTO mon_events (target_id, at, kind, title, detail, source) VALUES ($1, $2, 'maintenance', $3, 'Planned; alerts follow the window’s workflow.', 'hex')", [axis, run, 'Maintenance: Rebuild bloated indexes on Axis app']);
  }

  // 2. an upgrade coming up, clear of every freeze
  const op = [tid('orders-prod'), tid('orders-replica')].filter(Boolean);
  await add({ title: 'orders-prod minor upgrade: PostgreSQL 16.4 to 16.6', kind: 'upgrade', targets: op, start: await clear(2, 23, 90, op), minutes: 90, impact: 'downtime', ticket: 'CHG-20418',
    details: 'Replica first, then a switchover, then the old primary. About 40 seconds of downtime at the switchover; the orders API queues writes meanwhile.', owner: alex, status: 'approved', requestedBy: alex, decidedBy: morgan });

  // 3. monthly patching on the second Sunday, with a few months of history
  const bp = tid('billing-pg');
  if (bp) {
    const p = partsIn(new Date(now - 100 * DAY), tz), firstDow = new Date(Date.UTC(p.y, p.m - 1, 1)).getUTCDay(), d = 1 + ((7 - firstDow) % 7) + 7;
    const w = await add({ title: 'Monthly OS patching: billing-pg', kind: 'patch', targets: [bp], start: zoned(p.y, p.m, d, 2, 0, tz), minutes: 120, impact: 'read_only', ticket: 'STD-0042 (standard change)',
      repeat: { freq: 'monthly_nth', every: 1, week: 2 }, details: 'Operating-system patches and a reboot of each node in turn. The database is read-only for about 10 minutes.', owner: ravi, status: 'approved', requestedBy: ravi, decidedBy: alex });
    for (const o of occurrences(w, new Date(now - 120 * DAY), new Date(now)))
      if (o.end.getTime() + 30 * 60e3 < now) await q('INSERT INTO mon_maint_runs (maint_id, starts_at, ends_at, started_at, released_at, outcome, outcome_ok) VALUES ($1, $2, $3, $2, $4, $5, true) ON CONFLICT DO NOTHING',
        [w.id, o.start, o.end, new Date(o.end.getTime() + 30 * 60e3), 'Came back healthy: billing-pg up with no open alerts']);
  }

  // 4. waiting for approval, and inside a blocking freeze
  const inv = tid('inventory-pg');
  if (inv) {
    const fz = await one("SELECT * FROM mon_freezes WHERE mode = 'block' AND starts_at > $1 ORDER BY (scope = 'all') DESC, starts_at LIMIT 1", [new Date(now + 2 * DAY)]);
    const s = fz ? new Date(new Date(fz.starts_at).getTime() + 2 * DAY) : local(9, 1);
    const p = partsIn(s, tz);
    await add({ title: 'VACUUM FULL on inventory-pg stock_moves', kind: 'config', targets: [inv], start: zoned(p.y, p.m, p.d, 1, 0, tz), minutes: 180, impact: 'downtime', ticket: 'CHG-20447',
      details: 'stock_moves is 61% dead rows after the archive purge. VACUUM FULL locks the table while it rewrites it, so warehouse scanning stops.', owner: morgan, status: 'requested', requestedBy: morgan, grace: 45 });
  }

  // 5. estate databases Hex doesn't monitor
  const ebs = await estate('EBSPRD'), trs = await estate('TRSDB');
  if (ebs) await add({ title: 'EBSPRD: apply 19.22 to the Data Guard standby', kind: 'patch', estate: [ebs], start: await clear(5, 21, 240, [], [ebs]), minutes: 240, impact: 'none', ticket: 'CHG-20402',
    details: 'Standby first; the primary follows after two weeks without problems. Redo apply pauses while the standby patches.', owner: ravi, status: 'approved', requestedBy: ravi, decidedBy: morgan });
  if (trs) {
    const w = await add({ title: 'TRSDB quarterly restore test', kind: 'restore_test', estate: [trs], start: local(-6, 13), minutes: 240, impact: 'none', ticket: 'STD-0017',
      details: 'Restore last night’s full backup and logs to the test server and check the statement totals.', owner: ravi, status: 'approved', requestedBy: ravi, decidedBy: alex });
    await q('INSERT INTO mon_maint_runs (maint_id, starts_at, ends_at, started_at, released_at, outcome, outcome_ok) VALUES ($1, $2, $3, $2, $4, $5, true) ON CONFLICT DO NOTHING',
      [w.id, w.starts_at, new Date(new Date(w.starts_at).getTime() + 240 * 60e3), new Date(new Date(w.starts_at).getTime() + 270 * 60e3), 'Restore proven: 140 GB restored and checked in 2 h 12 min']);
  }
}

export async function removeMaintenance() {
  await q('DELETE FROM mon_maint WHERE sample');
  await q('DELETE FROM mon_freezes WHERE sample');
}
