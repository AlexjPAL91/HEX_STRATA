// Planned maintenance: repeats, approvals by a second DBA, freezes that block, the alert workflow during a window,
// and the safety net that sends anything still wrong when the window and its grace period are over.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, signIn } from './helpers.js';
import { occurrences, applyRules, RECOMMENDED, rulesOf, repeatText, maintTick } from '../src/monitor/maintenance.js';
import { holidaysFor, recommendFreezes, easter } from '../src/monitor/holidays.js';

let app, db, alex, morgan, ravi, priya, diego, T;
const H = 3600e3, DAY = 86400e3;
before(async () => {
  ({ app } = await setup());
  db = await import('../src/db.js');
  [alex, morgan, ravi, priya, diego] = await Promise.all(['alex.jackson', 'morgan.lee', 'ravi.shah', 'priya.raman', 'diego.alvarez'].map((u) => signIn(app, `${u}@strata.example`)));
  T = await db.one("INSERT INTO mon_targets (name, engine, mode, options) VALUES ('maint-db', 'postgres', 'agent', '{\"region\":\"US\"}') RETURNING *");
});
after(async () => { await app.close(); await db.pool.end(); });

test('holidays follow their rules, and freezes are recommended around them', () => {
  assert.equal(easter(2027), '2027-03-28');
  const us = holidaysFor('US', 2027).map((h) => `${h.date} ${h.name}`);
  assert.ok(us.includes('2027-11-25 Thanksgiving') && us.includes('2027-07-05 Independence Day'), 'July 4 2027 is a Sunday: observed Monday');
  assert.ok(holidaysFor('GB', 2027).some((h) => h.date === '2027-12-28' && /Boxing/.test(h.name)), 'Boxing Day 2027 falls on a Sunday: moved past Christmas’s substitute Monday');
  assert.ok(holidaysFor('MX', 2027).some((h) => h.date === '2027-02-01'), 'Constitution Day is the first Monday of February');
  const rec = recommendFreezes(['US'], new Date('2027-06-01T00:00:00Z'), new Date('2027-08-01T00:00:00Z'));
  const july = rec.find((f) => /Independence/.test(f.name));
  assert.equal(july.starts.toISOString(), '2027-07-02T22:00:00.000Z', '6 PM Eastern on the Friday before the long weekend');
  assert.equal(july.ends.toISOString(), '2027-07-06T12:00:00.000Z', '8 AM on the Tuesday after');
  assert.ok(rec.some((f) => f.key === 'quarter:2027-6' && f.mode === 'warn'));
  const dec = recommendFreezes(['US'], new Date('2027-12-01T00:00:00Z'), new Date('2028-01-15T00:00:00Z'));
  assert.ok(dec.some((f) => f.key === 'yearend:2027') && !dec.some((f) => /Christmas/.test(f.name)), 'Christmas sits inside the year-end freeze, so it isn’t suggested twice');
});

test('repeats keep the local clock time, across the clocks changing', () => {
  const w = { starts_at: new Date('2027-01-10T07:00:00Z'), minutes: 120, tz: 'America/New_York', repeat: { freq: 'monthly_nth', every: 1, week: 2 } }; // 2 AM, the second Sunday
  const runs = occurrences(w, new Date('2027-01-01Z'), new Date('2027-05-01Z'));
  assert.deepEqual(runs.map((r) => r.start.toISOString().slice(0, 10)), ['2027-01-10', '2027-02-14', '2027-03-14', '2027-04-11']);
  assert.equal(runs[3].start.toISOString(), '2027-04-11T06:00:00.000Z', '2 AM daylight time');
  assert.equal(repeatText(w), 'Every second Sunday of the month');
  const wk = occurrences({ starts_at: new Date('2027-01-05T03:00:00Z'), minutes: 30, tz: 'America/New_York', repeat: { freq: 'weekly', every: 2, until: '2027-02-10' } }, new Date('2027-01-01Z'), new Date('2027-12-31Z'));
  assert.equal(wk.length, 3);
});

test('the alert workflow: first matching rule wins; silence holds everything', () => {
  assert.equal(applyRules(RECOMMENDED, 'critical', 'storage').action, 'notify');
  assert.equal(applyRules(RECOMMENDED, 'critical', 'availability').action, 'owner');
  assert.equal(applyRules(RECOMMENDED, 'warning', 'performance').action, 'expected');
  assert.equal(applyRules(RECOMMENDED, 'info', 'security').action, 'notify');
  assert.equal(applyRules(rulesOf({ mode: 'silence' }), 'critical', 'storage').action, 'hold');
  assert.equal(applyRules([{ severity: 'warning', area: 'any', action: 'hold' }], 'critical', 'storage').action, 'notify', 'nothing matched: sent as usual');
});

const START = new Date(Math.floor((Date.now() - 10 * 60e3) / 60e3) * 60e3);
const win = (over = {}) => ({ title: 'Patch maint-db', kind: 'patch', targetIds: [T.id], startsAt: START, minutes: 60, impact: 'downtime', graceMin: 15, ...over });

test('a DBA schedules, another approves; analysts and viewers only look', async () => {
  assert.equal((await priya.call('POST', '/api/maintenance', win())).status, 403);
  const w = (await morgan.call('POST', '/api/maintenance', win())).json;
  assert.equal(w.status, 'requested'); assert.equal(w.phase, 'not_approved_now');
  assert.ok((await db.many("SELECT * FROM notifications WHERE kind = 'approval' AND title LIKE 'Maintenance to approve%'")).length >= 2, 'the other DBAs are asked');
  assert.equal((await morgan.call('POST', `/api/maintenance/${w.id}/approve`)).status, 403, 'not your own');
  const ok = (await ravi.call('POST', `/api/maintenance/${w.id}/approve`, { note: 'Fine' })).json;
  assert.equal(ok.status, 'approved'); assert.equal(ok.phase, 'in_progress'); assert.equal(ok.decidedBy.name, 'Ravi Shah');
  const list = (await diego.call('GET', '/api/maintenance')).json;
  assert.ok(list.items.some((x) => x.id === w.id)); assert.ok(list.allRegions.length >= 7);
  // changing when it runs sends it back for approval
  const moved = (await morgan.call('PUT', `/api/maintenance/${w.id}`, win({ minutes: 90 }))).json;
  assert.equal(moved.status, 'requested');
  await alex.call('POST', `/api/maintenance/${w.id}/approve`);
  const tidy = (await morgan.call('PUT', `/api/maintenance/${w.id}`, win({ minutes: 90, details: 'typo fixed' }))).json;
  assert.equal(tidy.status, 'approved', 'a change to the details alone doesn’t');
});

test('a blocking freeze stops approval unless it’s an emergency with a reason; a warning freeze only warns', async () => {
  const start = new Date(Date.now() + 20 * DAY);
  const f = (await alex.call('POST', '/api/maintenance-freezes', { name: 'Test freeze', startsAt: new Date(start.getTime() - DAY), endsAt: new Date(start.getTime() + DAY), scope: 'region', region: 'US', mode: 'block' })).json;
  assert.ok(f.id);
  const w = (await morgan.call('POST', '/api/maintenance', win({ title: 'In the freeze', startsAt: start }))).json;
  assert.equal(w.clashes[0].freeze.name, 'Test freeze');
  const no = await ravi.call('POST', `/api/maintenance/${w.id}/approve`);
  assert.equal(no.status, 400); assert.match(no.json.error, /freeze “Test freeze”/);
  assert.equal((await morgan.call('PUT', `/api/maintenance/${w.id}`, win({ title: 'In the freeze', startsAt: start, emergency: true, emergencyReason: 'x' }))).status, 400, 'a reason is needed');
  await morgan.call('PUT', `/api/maintenance/${w.id}`, win({ title: 'In the freeze', startsAt: start, emergency: true, emergencyReason: 'Vendor security fix for an exploited bug' }));
  assert.equal((await ravi.call('POST', `/api/maintenance/${w.id}/approve`)).json.status, 'approved');
  // a freeze for another region doesn't apply to a US database
  await alex.call('PUT', `/api/maintenance-freezes/${f.id}`, { name: 'Test freeze', startsAt: new Date(start.getTime() - DAY), endsAt: new Date(start.getTime() + DAY), scope: 'region', region: 'DE', mode: 'block' });
  const chk = (await morgan.call('POST', '/api/maintenance/check', win({ startsAt: start }))).json;
  assert.equal(chk.clashes.length, 0);
  await alex.call('DELETE', `/api/maintenance-freezes/${f.id}`);
  await morgan.call('POST', `/api/maintenance/${w.id}/cancel`);
});

test('recommended freezes can be accepted or dismissed, and aren’t suggested again', async () => {
  await alex.call('PUT', '/api/maintenance-freezes/regions', { regions: ['US', 'MX'] });
  const r = (await morgan.call('GET', '/api/maintenance-freezes/recommended')).json;
  assert.ok(r.items.length > 5); assert.ok(r.items.some((f) => f.region === 'MX'));
  const [a, b] = r.items;
  await morgan.call('POST', '/api/maintenance-freezes', { name: a.name, startsAt: a.starts, endsAt: a.ends, scope: a.scope, region: a.region, mode: a.mode, why: a.why, key: a.key, source: a.source });
  await morgan.call('POST', '/api/maintenance-freezes/dismiss', { key: b.key });
  const again = (await morgan.call('GET', '/api/maintenance-freezes/recommended')).json.items.map((f) => f.key);
  assert.ok(!again.includes(a.key) && !again.includes(b.key));
});

test('during a window the workflow decides who hears; the safety net sends what is still wrong afterwards', async () => {
  const { evaluate } = await import('../src/monitor/index.js');
  const t = await db.one('SELECT * FROM mon_targets WHERE id = $1', [T.id]);
  const w = (await db.one("SELECT id FROM mon_maint WHERE title = 'Patch maint-db'")).id;
  const bell = async () => (await db.one("SELECT count(*)::int AS n FROM notifications WHERE kind = 'alert'")).n;
  const now = new Date();
  // a long query: a warning about performance, shown as expected, nobody notified
  let n0 = await bell();
  await evaluate(t, { longest_query_sec: 1200 }, now);
  const slow = await db.one("SELECT * FROM mon_incidents WHERE target_id = $1 AND metric = 'longest_query_sec'", [t.id]);
  assert.equal(slow.maint_action, 'expected'); assert.equal(slow.maint_id, w);
  assert.equal(await bell(), n0, 'no one notified');
  // the database down: critical availability goes to the owner and approver only
  n0 = await bell();
  await evaluate(t, { up: 0 }, now);
  const down = await db.one("SELECT * FROM mon_incidents WHERE target_id = $1 AND metric = 'up'", [t.id]);
  assert.equal(down.maint_action, 'owner');
  const sent = await db.many("SELECT user_id FROM notifications WHERE kind = 'alert' ORDER BY id DESC LIMIT $1", [(await bell()) - n0]);
  assert.ok(sent.length >= 1 && sent.length <= 2, 'owner and approver');
  // the disk filling: critical storage is sent as usual
  n0 = await bell();
  await evaluate(t, { host_disk_pct: 98 }, now); await evaluate(t, { host_disk_pct: 98 }, new Date(now.getTime() + 61e3));
  assert.equal((await db.one("SELECT maint_action FROM mon_incidents WHERE target_id = $1 AND metric = 'host_disk_pct' AND status <> 'resolved'", [t.id])).maint_action, 'notify');
  assert.ok(await bell() > n0);
  const log = await db.many('SELECT action FROM mon_maint_log WHERE maint_id = $1', [w]);
  assert.deepEqual(log.map((x) => x.action).sort(), ['expected', 'notify', 'owner']);
  // the database comes back; the long query is still running after the window and its grace: the safety net sends it
  await evaluate(t, { up: 1 }, now);
  n0 = await bell();
  await maintTick(new Date(now.getTime() + 2 * H));
  assert.equal((await db.one('SELECT maint_action FROM mon_incidents WHERE id = $1', [slow.id])).maint_action, 'released');
  assert.ok(await bell() > n0, 'sent as usual');
  const run = await db.one('SELECT * FROM mon_maint_runs WHERE maint_id = $1', [w]);
  assert.equal(run.outcome_ok, false); assert.match(run.outcome, /still open/);
  // silence: nothing opens at all while the window runs
  await db.q("UPDATE mon_maint SET alerts = '{\"mode\":\"silence\"}', starts_at = now() - interval '5 minutes' WHERE id = $1", [w]);
  await evaluate(t, { deadlocks: 3 }, new Date());
  assert.equal((await db.many("SELECT 1 FROM mon_incidents WHERE target_id = $1 AND metric = 'deadlocks'", [t.id])).length, 0);
  assert.equal((await db.one("SELECT action FROM mon_maint_log WHERE maint_id = $1 AND metric = 'deadlocks'", [w])).action, 'hold');
  const mine = (await diego.call('GET', `/api/monitor/targets/${t.id}/maintenance`)).json;
  assert.equal(mine.active[0].mode, 'silence');
});

test('Dex answers what’s planned', async () => {
  const r = await priya.call('POST', '/api/dex/ask', { message: 'what maintenance is planned this week?' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.match(JSON.stringify(r.json), /Running now|Coming up|Nothing planned/);
});

test('a repeating window skips the runs that fall in a blocking freeze', async () => {
  const { skipped, occurrences: occ } = await import('../src/monitor/maintenance.js');
  const start = new Date(Date.now() + 30 * DAY);
  const f = await db.one("INSERT INTO mon_freezes (name, starts_at, ends_at, scope, mode) VALUES ('Skip test', $1, $2, 'all', 'block') RETURNING id", [new Date(start.getTime() + 6 * DAY), new Date(start.getTime() + 8 * DAY)]);
  const w = { id: 0, starts_at: start, minutes: 60, tz: 'America/New_York', repeat: { freq: 'weekly' }, target_ids: [T.id], estate_ids: [], emergency: false };
  const runs = occ(w, start, new Date(start.getTime() + 22 * DAY));
  const flags = []; for (const o of runs) flags.push(await skipped(w, o));
  assert.deepEqual(flags, [false, true, false, false], 'the second week falls in the freeze');
  assert.equal(await skipped({ ...w, emergency: true }, runs[1]), false, 'an emergency still runs');
  await db.q('DELETE FROM mon_freezes WHERE id = $1', [f.id]);
});

test('build pipelines report pushes with the shared secret', async () => {
  const send = (auth, body) => app.inject({ method: 'POST', url: '/api/hooks/deploy', headers: auth ? { authorization: `Bearer ${auth}` } : {}, payload: body });
  delete process.env.DEPLOY_WEBHOOK_SECRET;
  assert.equal((await send('x', { database: 'maint-db', title: 'v1' })).statusCode, 401, 'off until a secret is set');
  process.env.DEPLOY_WEBHOOK_SECRET = 'deploy-secret-123';
  assert.equal((await send('wrong-secret-123', { database: 'maint-db', title: 'v1' })).statusCode, 401);
  assert.equal((await send('deploy-secret-123', { database: 'nope', title: 'v1' })).statusCode, 404);
  const ok = await send('deploy-secret-123', { database: 'MAINT-DB', title: 'api v5.0.1', detail: 'from CI' });
  assert.equal(ok.statusCode, 200, ok.body);
  const list = (await diego.call('GET', '/api/maintenance')).json;
  assert.ok(list.releases.some((r) => r.title === 'api v5.0.1' && r.source === 'pipeline' && r.target.name === 'maint-db'));
});
