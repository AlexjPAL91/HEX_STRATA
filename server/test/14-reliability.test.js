// Hex watching itself (health and heartbeat), data freshness and volume, on-call and escalation, expiry dates and the
// command palette. Real PostgreSQL for the expiry reads; the heartbeat service is a recorder.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { setup, signIn } from './helpers.js';

let app, db, alex, morgan, ravi, priya, diego, url, users;
const H = 3600e3, D = 86400e3;
const mk = async (name, extra = {}) => db.one(`INSERT INTO mon_targets (name, engine, mode, state, options, owner_group) VALUES ($1, $2, $3, 'up', '{}', $4) RETURNING *`,
  [name, extra.engine || 'postgres', extra.mode || 'agent', extra.group || null]);

before(async () => {
  ({ app } = await setup());
  db = await import('../src/db.js');
  url = new URL(process.env.DATABASE_URL);
  [alex, morgan, ravi, priya, diego] = await Promise.all(['alex.jackson', 'morgan.lee', 'ravi.shah', 'priya.raman', 'diego.alvarez'].map((u) => signIn(app, `${u}@strata.example`)));
  users = Object.fromEntries((await db.many("SELECT id, split_part(email, '@', 1) AS u FROM users")).map((r) => [r.u, r.id]));
});
after(async () => { await app.close(); await db.pool.end(); });

// ======================================================================= on call
test('a weekly rotation hands over at 09:00 local time, through daylight saving, and cover takes priority', async () => {
  const { shiftAt } = await import('../src/monitor/oncall.js');
  const s = { id: 1, tz: 'America/New_York', rotation: 'weekly', handoff_dow: 1, handoff_time: '09:00', starts_on: '2027-03-01', members: ['m', 'r', 'a'] };
  // Monday 1 March 08:59 New York is before the first handover: the turn before it (the last person)
  assert.equal(shiftAt(s, new Date('2027-03-01T13:59:00Z')).userId, 'a');
  assert.equal(shiftAt(s, new Date('2027-03-01T14:00:00Z')).userId, 'm');
  // clocks go forward on Sunday 14 March; the handover on Monday 15 March is still 09:00 New York (13:00 UTC now)
  const sh = shiftAt(s, new Date('2027-03-10T12:00:00Z'));
  assert.equal(sh.userId, 'r'); assert.equal(sh.nextUserId, 'a');
  assert.equal(sh.end.toISOString(), '2027-03-15T13:00:00.000Z');
  assert.equal(shiftAt(s, new Date('2027-03-15T13:00:00Z')).userId, 'a');
  assert.equal(shiftAt(s, new Date('2027-03-22T13:00:00Z')).userId, 'm', 'round again');
  const ov = [{ schedule_id: 1, user_id: 'x', starts_at: '2027-03-10T00:00:00Z', ends_at: '2027-03-11T00:00:00Z' }];
  assert.equal(shiftAt(s, new Date('2027-03-10T12:00:00Z'), ov).userId, 'x');
  assert.equal(shiftAt(s, new Date('2027-03-10T12:00:00Z'), ov).rotationUserId, 'r');
  const d = { ...s, rotation: 'daily', handoff_time: '08:00' };
  assert.equal(shiftAt(d, new Date('2027-03-02T12:59:00Z')).userId, 'm', 'before 08:00 it is still the first day');
  assert.equal(shiftAt(d, new Date('2027-03-02T13:00:00Z')).userId, 'r');
  assert.equal(shiftAt(d, new Date('2027-03-03T13:00:00Z')).userId, 'a');
});

test('schedules and policies: DBAs set them up; anyone can cover for themselves; steps that page on-call need a schedule', async () => {
  assert.equal((await diego.call('POST', '/api/oncall', { name: 'x', startsOn: '2026-12-07', members: [] })).status, 403);
  const s = (await morgan.call('POST', '/api/oncall', { name: 'Test DBAs', tz: 'America/New_York', rotation: 'weekly', handoffDow: 1, handoffTime: '09:00', startsOn: '2026-11-02', members: [users['morgan.lee'], users['ravi.shah']] })).json;
  assert.ok(s.id);
  assert.equal((await morgan.call('POST', '/api/oncall', { name: 'Bad zone', tz: 'Mars/Olympus', startsOn: '2026-11-02', members: [] })).status, 400);
  // a viewer covers for themselves, not for someone else
  const at = new Date(Date.now() + D), to = new Date(Date.now() + 2 * D);
  assert.equal((await diego.call('POST', `/api/oncall/${s.id}/overrides`, { userId: users['ravi.shah'], startsAt: at, endsAt: to })).status, 400);
  assert.equal((await diego.call('POST', `/api/oncall/${s.id}/overrides`, { userId: users['diego.alvarez'], startsAt: at, endsAt: to, note: 'swap' })).status, 200);
  const r = (await diego.call('GET', '/api/oncall')).json;
  const mine = r.schedules.find((x) => x.id === s.id);
  assert.ok(mine.now.name); assert.equal(mine.overrides[0].name, 'Diego Alvarez');
  assert.ok(mine.shifts.length >= 5, 'five weeks of shifts');
  assert.equal((await morgan.call('POST', '/api/escalation', { name: 'No schedule', minSeverity: 'critical', steps: [{ afterMin: 0, to: 'oncall' }] })).status, 400);
  const p = await morgan.call('POST', '/api/escalation', { name: 'Default', scheduleId: s.id, minSeverity: 'critical', steps: [{ afterMin: 0, to: 'oncall' }, { afterMin: 10, to: 'next' }, { afterMin: 20, to: `user:${users['alex.jackson']}` }] });
  assert.equal(p.status, 200, JSON.stringify(p.json));
  assert.equal((await morgan.call('POST', '/api/escalation', { name: 'Second default', scheduleId: s.id, steps: [{ afterMin: 0, to: 'oncall' }] })).status, 400, 'one default');
  const pol = (await priya.call('GET', '/api/oncall')).json.policies.find((x) => x.name === 'Default');
  assert.deepEqual(pol.steps.map((x) => x.label), ['whoever is on call', 'the next person on call', 'Alex Jackson']);
});

test('escalation: an unacknowledged critical moves up a step at a time, once each; acknowledged, held, warning and sample ones don’t', async () => {
  const { escalationTick } = await import('../src/monitor/oncall.js');
  const t = await mk('esc-db'), smp = await mk('esc-sample', { mode: 'sample' });
  const rule = await db.one("SELECT id FROM mon_rules WHERE metric = 'up' LIMIT 1");
  const inc = async (target, sev, minsAgo, extra = '') => db.one(`INSERT INTO mon_incidents (rule_id, target_id, title, metric, severity, opened_at, last_seen${extra ? ', ' + extra.split('=')[0] : ''}) VALUES ($1, $2, $3, 'up', $4, $5, $5${extra ? ', ' + extra.split('=')[1] : ''}) RETURNING id`,
    [rule.id, target.id, `${target.name} is down (${sev})`, sev, new Date(Date.now() - minsAgo * 60e3)]);
  // one live incident per database and rule, so each case has its own database
  const t2 = await mk('esc-db2'), t3 = await mk('esc-db3'), t4 = await mk('esc-db4');
  const a = await inc(t, 'critical', 12), warn = await inc(t2, 'warning', 30), sample = await inc(smp, 'critical', 30), held = await inc(t3, 'critical', 30, "held_reason='parent down'");
  const now = new Date();
  assert.equal(await escalationTick(now), 2, 'steps 1 and 2 for the 12-minute-old critical');
  const log = await db.many('SELECT step, notified FROM mon_escalation_log WHERE incident_id = $1 ORDER BY step', [a.id]);
  assert.deepEqual(log.map((l) => l.step), [0, 1]);
  const s = await db.one("SELECT * FROM mon_oncall WHERE name = 'Test DBAs'");
  const { shiftAt } = await import('../src/monitor/oncall.js');
  const sh = shiftAt(s, now);
  assert.deepEqual(log[0].notified, [sh.userId]); assert.deepEqual(log[1].notified, [sh.nextUserId]);
  const bells = await db.many("SELECT user_id, title FROM notifications WHERE link = $1 ORDER BY id", [`/hex/incidents/${a.id}`]);
  assert.ok(bells.some((b) => b.user_id === sh.nextUserId && /^Escalated: /.test(b.title)), JSON.stringify(bells));
  assert.ok((await db.many("SELECT text FROM mon_incident_events WHERE incident_id = $1 AND kind = 'escalated'", [a.id])).length === 2);
  for (const x of [warn, sample, held]) assert.equal((await db.many('SELECT 1 FROM mon_escalation_log WHERE incident_id = $1', [x.id])).length, 0);
  assert.equal(await escalationTick(new Date(now.getTime() + 60e3)), 0, 'nothing new a minute later');
  assert.equal(await escalationTick(new Date(now.getTime() + 9 * 60e3)), 1, 'the lead at 20 minutes');
  // acknowledged: no more steps
  const b = await inc(t4, 'critical', 1);
  await escalationTick(new Date());
  await db.q("UPDATE mon_incidents SET status = 'acknowledged', ack_at = now() WHERE id = $1", [b.id]);
  assert.equal(await escalationTick(new Date(Date.now() + 15 * 60e3)), 0);
  await db.q('DELETE FROM mon_incidents WHERE target_id = ANY($1)', [[t.id, t2.id, t3.id, t4.id, smp.id]]);
});

// ======================================================================= data freshness and volume
test('freshness: data due by 06:00 on weekdays is late after 06:00 until today’s arrives; age limits too', async () => {
  const { judgeFreshness } = await import('../src/monitor/estate.js');
  const c = { options: { due: '06:00', days: [1, 2, 3, 4, 5], tz: 'America/New_York' } };
  const wed7 = new Date('2026-12-09T12:00:00Z'); // Wednesday 07:00 New York
  assert.equal((await judgeFreshness(c, '2026-12-08T10:20:00Z', wed7)).state, 'late', 'yesterday’s only');
  assert.match((await judgeFreshness(c, '2026-12-08T10:20:00Z', wed7)).error, /due by 06:00/);
  assert.equal((await judgeFreshness(c, '2026-12-09T10:20:00Z', wed7)).state, 'ok');
  assert.equal((await judgeFreshness(c, '2026-12-08T10:20:00Z', new Date('2026-12-09T10:30:00Z'))).state, 'ok', 'before the due time');
  assert.equal((await judgeFreshness(c, '2026-12-11T10:20:00Z', new Date('2026-12-12T15:00:00Z'))).state, 'ok', 'not due on Saturday');
  assert.equal((await judgeFreshness(c, null, wed7)).state, 'late');
  assert.equal((await judgeFreshness({ options: { maxAgeMin: 30 } }, new Date(Date.now() - 45 * 60e3).toISOString(), new Date())).state, 'late');
  assert.equal((await judgeFreshness({ options: { maxAgeMin: 30 } }, new Date(Date.now() - 5 * 60e3).toISOString(), new Date())).state, 'ok');
  // a query's timestamp reaches Hex as ISO, whatever the driver gives
  const { judge } = await import('../src/monitor/collectors/synthetic.js');
  assert.equal(judge({ expect: {} }, [{ m: new Date('2026-12-09T10:20:00Z') }], 4).value, '2026-12-09T10:20:00.000Z');
});

test('volume: a count far below the same weekday and hour over four weeks is flagged and opens an alert; it clears when usual', async () => {
  const t = await mk('vol-db', { mode: 'direct' });
  const create = await morgan.call('POST', '/api/synthetics', { name: 'Payments per hour', targetId: t.id, sql: 'SELECT count(*) FROM pg_class', kind: 'volume', options: { lowPct: 50 }, everySec: 3600, sites: ['hex'] });
  assert.equal(create.status, 200, JSON.stringify(create.json));
  const c = await db.one('SELECT s.*, t.engine, t.mode FROM mon_synthetics s JOIN mon_targets t ON t.id = s.target_id WHERE s.id = $1', [create.json.id]);
  const at = new Date();
  for (let w = 1; w <= 4; w++) await db.q("INSERT INTO mon_synthetic_runs (check_id, site, at, ok, value, state) VALUES ($1, 'hex', $2, true, $3, 'ok')", [c.id, new Date(at.getTime() - w * 7 * D), String(1000 + w * 10)]);
  const { recordRun } = await import('../src/monitor/estate.js');
  await recordRun(c, 'hex', { ok: true, ms: 5, value: '300', error: null }, at);
  const run = await db.one('SELECT state, error, ok FROM mon_synthetic_runs WHERE check_id = $1 ORDER BY at DESC LIMIT 1', [c.id]);
  assert.equal(run.state, 'off'); assert.equal(run.ok, false); assert.match(run.error, /usually about 1,030/);
  const open = await db.one("SELECT * FROM mon_incidents WHERE target_id = $1 AND metric = 'data_volume_off' AND status <> 'resolved'", [t.id]);
  assert.ok(open, 'volume alert open');
  assert.equal((await db.one("SELECT count(*)::int AS n FROM mon_incidents WHERE target_id = $1 AND metric = 'synthetic_failures'", [t.id])).n, 0, 'not counted as a failing check');
  await recordRun(c, 'hex', { ok: true, ms: 5, value: '990', error: null }, new Date(at.getTime() + 60e3));
  assert.equal((await db.one('SELECT status FROM mon_incidents WHERE id = $1', [open.id])).status, 'resolved');
  // the page: data checks are listed with their view, and synthetic checks show only plain checks
  const r = (await priya.call('GET', '/api/synthetics')).json;
  const v = r.items.find((x) => x.id === c.id);
  assert.equal(v.kind, 'volume'); assert.ok(v.data.points.length >= 1); assert.equal(v.last[0].state, 'ok');
  assert.equal((await morgan.call('POST', '/api/synthetics', { name: 'No due', targetId: t.id, sql: 'SELECT now()', kind: 'freshness', options: {}, sites: ['hex'] })).status, 400);
});

// ======================================================================= expiry dates
test('expiry dates: Hex reads login expiry from PostgreSQL with the monitoring login, and the metric counts what’s within 14 days', async () => {
  await db.q("DROP ROLE IF EXISTS hex_exp_test").catch(() => {});
  await db.q(`CREATE ROLE hex_exp_test LOGIN PASSWORD 'x' VALID UNTIL '${new Date(Date.now() + 5 * D).toISOString()}'`);
  const { extras } = await import('../src/monitor/collectors/extras.js');
  const c = new pg.Client({ host: url.hostname, port: Number(url.port || 5432), database: url.pathname.slice(1), user: url.username || 'postgres', password: decodeURIComponent(url.password || '') });
  await c.connect();
  try {
    const ex = await extras('postgres', c, null);
    const e = ex.expiries.find((x) => x.key === 'password:hex_exp_test');
    assert.ok(e, JSON.stringify(ex.expiries)); assert.equal(e.kind, 'password');
    const t = await mk('exp-db');
    const { storeExpiries, expiringCount } = await import('../src/monitor/reliability.js');
    await storeExpiries(t, ex.expiries);
    assert.ok((await expiringCount(t.id)) >= 1);
    // a login removed: gone from the list next time
    await storeExpiries(t, ex.expiries.filter((x) => x.key !== 'password:hex_exp_test'));
    assert.equal((await db.many('SELECT 1 FROM mon_expiries WHERE key = $1', [`${t.id}:password:hex_exp_test`])).length, 0);
    // after a check, the metric feeds the expiring_soon rule
    const { afterRecordOps } = await import('../src/monitor/ops-routes.js');
    const m = await afterRecordOps(t, new Date(), { snapshots: { expiries: ex.expiries } }, {});
    assert.ok(m.expiring_soon >= 1);
  } finally { await c.end(); await db.q('DROP ROLE IF EXISTS hex_exp_test'); }
});

test('expiry dates by hand, warnings at 30, 14, 7, 1 and 0 days, once each; a new date starts them again', async () => {
  const ts = await db.one("INSERT INTO user_groups (name) VALUES ('Exp team') RETURNING id");
  await db.q('INSERT INTO user_group_members (group_id, user_id) VALUES ($1, $2)', [ts.id, users['diego.alvarez']]);
  assert.equal((await diego.call('POST', '/api/expiries', { kind: 'sftp_key', name: 'x', expiresAt: '2027-01-01' })).status, 403, 'viewers read only');
  const e = (await priya.call('POST', '/api/expiries', { kind: 'sftp_key', name: 'JDE SFTP key', expiresAt: new Date(Date.now() + 12 * D + H), ownerGroup: ts.id })).json;
  const { expiryTick } = await import('../src/monitor/reliability.js');
  assert.ok((await expiryTick()) >= 1);
  const notes = await db.many("SELECT user_id, title FROM notifications WHERE title LIKE 'SFTP key: JDE SFTP key%'");
  assert.ok(notes.some((n) => n.user_id === users['diego.alvarez']), 'the owning team hears');
  assert.ok(notes.some((n) => n.user_id === users['morgan.lee']), 'and the DBAs');
  assert.match(notes[0].title, /expires in 13 days/);
  const before = notes.length;
  await expiryTick();
  assert.equal((await db.many("SELECT 1 FROM notifications WHERE title LIKE 'SFTP key: JDE SFTP key%'")).length, before, 'once per threshold');
  // 6 days left: the 7-day warning
  await priya.call('PUT', `/api/expiries/${e.id}`, { kind: 'sftp_key', name: 'JDE SFTP key', expiresAt: new Date(Date.now() + 6 * D), ownerGroup: ts.id });
  await expiryTick();
  assert.equal((await db.many('SELECT threshold FROM mon_expiry_notices WHERE expiry_id = $1 ORDER BY threshold', [e.id])).map((x) => x.threshold).join(','), '7,14');
  const list = (await diego.call('GET', '/api/expiries')).json.items.find((x) => x.id === e.id);
  assert.equal(list.daysLeft, 6); assert.equal(list.team, 'Exp team');
  // ones Hex found can't be removed or re-dated by hand
  const found = await db.one("SELECT id FROM mon_expiries WHERE source = 'found' LIMIT 1").catch(() => null);
  if (found) assert.equal((await priya.call('DELETE', `/api/expiries/${found.id}`)).status, 400);
  assert.equal((await priya.call('DELETE', `/api/expiries/${e.id}`)).status, 200);
});

// ======================================================================= Hex's own health and heartbeat
test('Hex health: what is overdue, late or failing, for DBAs; the heartbeat pings while healthy and reports when not', async () => {
  assert.equal((await priya.call('GET', '/api/hex/health')).status, 403);
  await db.q("INSERT INTO jobs (name, description, schedule, every_sec, last_start, ok, result) VALUES ('Database monitoring', 'x', 'Every 15 s', 15, now(), true, 'ok') ON CONFLICT (name) DO UPDATE SET last_start = now(), ok = true");
  const h = (await morgan.call('GET', '/api/hex/health')).json;
  assert.ok(['good', 'warn', 'bad'].includes(h.state)); assert.ok(h.jobs.length >= 1); assert.equal(h.heartbeat.configured, false);
  // only admins set the heartbeat, https only, and the address is never sent back
  assert.equal((await morgan.call('PUT', '/api/hex/heartbeat', { url: 'https://hc.example/ping/abc' })).status, 403);
  assert.equal((await alex.call('PUT', '/api/hex/heartbeat', { url: 'http://hc.example/ping/abc' })).status, 400);
  const set = await alex.call('PUT', '/api/hex/heartbeat', { url: 'https://hc.example/ping/abc', failUrl: 'https://hc.example/ping/abc/fail' });
  assert.equal(set.status, 200); assert.equal(set.json.host, 'hc.example'); assert.ok(!JSON.stringify(set.json).includes('/ping/abc'));
  const stored = await db.one("SELECT value FROM app_settings WHERE key = 'heartbeat'");
  assert.ok(!JSON.stringify(stored.value).includes('hc.example'), 'sealed at rest');
  const sent = [];
  const rel = await import('../src/monitor/reliability.js');
  rel.setHeartbeatFetch(async (u, o) => { sent.push([u, o.body]); return { ok: true, status: 200 }; });
  // a healthy Hex: no overdue direct checks
  await db.q("UPDATE mon_targets SET enabled = false WHERE mode IN ('direct', 'sample') AND (last_poll IS NULL OR last_poll < now() - interval '10 minutes')");
  await rel.heartbeat();
  assert.equal(sent.at(-1)[0], 'https://hc.example/ping/abc');
  // the scheduler stalls: Hex reports it to the failure address
  await db.q("UPDATE jobs SET last_start = now() - interval '10 minutes' WHERE name = 'Database monitoring'");
  assert.equal(await rel.heartbeat(), 'Reported a problem');
  assert.equal(sent.at(-1)[0], 'https://hc.example/ping/abc/fail'); assert.match(sent.at(-1)[1], /scheduler last ran 10 min ago/);
  const hb = (await morgan.call('GET', '/api/hex/health')).json;
  assert.equal(hb.state, 'bad'); assert.equal(hb.heartbeat.lastState, 'bad');
  await db.q("UPDATE jobs SET last_start = now() WHERE name = 'Database monitoring'");
  await alex.call('PUT', '/api/hex/heartbeat', { url: '' });
  rel.setHeartbeatFetch(null);
});

// ======================================================================= command palette
test('the command palette lists what the person may see', async () => {
  const r = (await diego.call('GET', '/api/palette')).json;
  assert.equal(r.role, 'viewer'); assert.ok(r.targets.length >= 1); assert.ok(Array.isArray(r.incidents)); assert.ok(Array.isArray(r.teams));
  // restricted to a team: only that team's databases
  const g = await db.one("INSERT INTO user_groups (name) VALUES ('Pal team') RETURNING id");
  await db.q('INSERT INTO user_group_members (group_id, user_id) VALUES ($1, $2)', [g.id, users['diego.alvarez']]);
  await db.q('INSERT INTO mon_teams (group_id, restricted) VALUES ($1, true)', [g.id]);
  const mine = await mk('pal-db', { group: g.id });
  const r2 = (await diego.call('GET', '/api/palette')).json;
  assert.deepEqual(r2.targets.map((t) => t.id), [mine.id]);
  assert.deepEqual(r2.teams.map((t) => t.name), ['Pal team']);
  await db.q('DELETE FROM mon_teams WHERE group_id = $1', [g.id]);
});

// ======================================================================= the Inteli-Board's items to check
test('items to check on one database gather alerts, expiry dates, data, jobs and security, most serious first', async () => {
  const t = await mk('intel-db');
  const rule = await db.one("SELECT id FROM mon_rules WHERE metric = 'up' LIMIT 1");
  await db.q("INSERT INTO mon_incidents (rule_id, target_id, title, metric, severity) VALUES ($1, $2, 'intel-db is down', 'up', 'critical')", [rule.id, t.id]);
  await db.q("INSERT INTO mon_expiries (kind, name, target_id, expires_at) VALUES ('tls', 'TLS certificate', $1, now() + interval '20 days')", [t.id]);
  await db.q("INSERT INTO mon_security (target_id, severity, kind, title) VALUES ($1, 'warning', 'failed_logins', '40 failed sign-ins for app'), ($1, 'warning', 'failed_logins', '41 failed sign-ins for app')", [t.id]);
  const r = await diego.call('GET', `/api/monitor/targets/${t.id}/intel`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const I = r.json;
  assert.equal(I.items[0].sev, 'critical'); assert.equal(I.items[0].area, 'Alert');
  assert.ok(I.items.some((x) => x.area === 'Expiry' && x.sev === 'warning' && /expires in 20 days/.test(x.title)));
  const sec = I.items.filter((x) => x.area === 'Security' && /failed sign-ins/.test(x.title));
  assert.equal(sec.length, 1, 'signals that differ only in numbers are one item'); assert.match(sec[0].detail, /1 more like it/);
  assert.equal(I.counts.critical, 1); assert.ok(I.counts.warning >= 2);
  assert.equal((await diego.call('GET', '/api/monitor/targets/999999/intel')).status, 404);
  await db.q('DELETE FROM mon_targets WHERE id = $1', [t.id]);
});

test('Dex answers who is on call, what is expiring, and what to check on a database', async () => {
  const ask = async (m) => (await priya.call('POST', '/api/dex/ask', { message: m })).json.message;
  const a = await ask('who is on call right now?');
  assert.ok(a.tools.includes('on_call'), JSON.stringify(a.tools)); assert.match(a.text, /On call/);
  const b = await ask('which certificates expire soon?');
  assert.ok(b.tools.includes('expiry_dates')); assert.match(b.text, /Expiring/);
  const t = await mk('dex-intel-db');
  const c = await ask('what should I check on dex-intel-db?');
  assert.ok(c.tools.includes('items_to_check'), JSON.stringify(c.tools)); assert.match(c.text, /dex-intel-db/);
  await db.q('DELETE FROM mon_targets WHERE id = $1', [t.id]);
});
