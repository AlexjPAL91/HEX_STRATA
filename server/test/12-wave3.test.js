// Wave 3: SLOs (counting, budgets, burn-rate alerts, maintenance left out) and notification channels
// (Teams, Slack, PagerDuty, signed webhooks, email, text and call), with the network replaced by a recorder.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setup, signIn } from './helpers.js';

let app, db, alex, morgan, priya, T, sent = [], fail = false;
const H = 3600e3;
before(async () => {
  ({ app } = await setup());
  db = await import('../src/db.js');
  [alex, morgan, priya] = await Promise.all(['alex.jackson', 'morgan.lee', 'priya.raman'].map((u) => signIn(app, `${u}@strata.example`)));
  T = await db.one("INSERT INTO mon_targets (name, engine, mode, options) VALUES ('w3-db', 'postgres', 'agent', '{\"tier\":1}') RETURNING *");
  (await import('../src/monitor/notify.js')).setHttp(async (url, o) => {
    sent.push({ url, body: o.body, headers: o.headers });
    return fail ? { ok: false, status: 500, text: async () => 'boom', json: async () => ({ message: 'boom' }) } : { ok: true, status: 200, text: async () => '', json: async () => ({}) };
  });
});
after(async () => { (await import('../src/monitor/notify.js')).setHttp(null); await app.close(); await db.pool.end(); });

test('SLOs: each check counts; budgets and burn rates follow; tiers are editable by DBAs', async () => {
  const { countCheck, sloView, burnRates, DEFAULT_TIERS } = await import('../src/monitor/slo.js');
  const now = new Date(Math.floor(Date.now() / H) * H + 30 * 60e3);
  // 100 checks in the last hour: 2 down, 10 answered slower than tier 1's 250 ms
  for (let i = 0; i < 100; i++) await countCheck(T, new Date(now.getTime() - i * 15e3), { up: i < 2 ? 0 : 1, response_ms: i >= 2 && i < 12 ? 900 : 40 }, i < 2 ? 'down' : null);
  const b = await burnRates(T.id, now, DEFAULT_TIERS[1]);
  // availability burn: 2% bad against 0.05% allowed = 40; latency: 10/98 slow against 5% = about 2
  assert.ok(Math.abs(b.slo_burn_1h - 40) < 0.01, String(b.slo_burn_1h));
  const v = (await sloView({ targetId: T.id, now })).items[0];
  assert.equal(v.tier, 1); assert.equal(v.checks, 100);
  assert.equal(v.avail.sli, 98); assert.equal(v.status, 'exhausted', 'two failures out of 100 is far past 99.95%');
  assert.ok(Math.abs(v.latency.sli - (100 * 88) / 98) < 1e-9);
  // tiers
  assert.equal((await priya.call('PUT', `/api/monitor/targets/${T.id}/tier`, { tier: 3 })).status, 403);
  assert.equal((await morgan.call('PUT', `/api/monitor/targets/${T.id}/tier`, { tier: 3 })).status, 200);
  const after3 = (await priya.call('GET', `/api/slo/${T.id}`)).json.item;
  assert.equal(after3.tier, 3); assert.equal(after3.avail.target, 99.5);
  const S = (await priya.call('GET', '/api/slo')).json.settings;
  S.tiers[3].avail = 99; S.maintenanceCounts = false;
  assert.equal((await morgan.call('PUT', '/api/slo/settings', S)).status, 200);
  assert.equal((await priya.call('GET', `/api/slo/${T.id}`)).json.item.avail.target, 99);
  S.tiers[3].avail = 120;
  assert.equal((await morgan.call('PUT', '/api/slo/settings', S)).status, 400);
});

test('SLOs: checks during planned maintenance are left out; burn-rate alerts open incidents', async () => {
  const { countCheck } = await import('../src/monitor/slo.js');
  const t2 = await db.one("INSERT INTO mon_targets (name, engine, mode) VALUES ('w3-maint', 'postgres', 'agent') RETURNING *");
  await db.q("INSERT INTO mon_maint (title, target_ids, starts_at, minutes, status, alerts) VALUES ('Patch', $1, now() - interval '10 minutes', 60, 'approved', '{\"mode\":\"expected\"}')", [[t2.id]]);
  await countCheck(t2, new Date(), { up: 0 }, 'down');
  const h = await db.one('SELECT * FROM mon_slo_hours WHERE target_id = $1', [t2.id]);
  assert.equal(h.excluded, 1); assert.equal(h.total, 0, 'a planned outage doesn’t spend the budget');
  const { evaluate } = await import('../src/monitor/index.js');
  const t = await db.one('SELECT * FROM mon_targets WHERE id = $1', [T.id]);
  const at = new Date();
  await evaluate(t, { slo_burn_1h: 30 }, at, null, null, { quiet: true });
  await evaluate(t, { slo_burn_1h: 30 }, new Date(at.getTime() + 301e3), null, null, { quiet: true });
  const inc = await db.one("SELECT * FROM mon_incidents WHERE target_id = $1 AND metric = 'slo_burn_1h'", [T.id]);
  assert.equal(inc.severity, 'critical'); assert.match(inc.title, /SLO budget burning fast/);
});

test('channels: only admins add them; addresses are checked, stored encrypted and never sent back', async () => {
  const teams = { kind: 'teams', name: '#db-alerts', url: 'https://prod-01.westus.logic.azure.com/workflows/abc/triggers/manual/paths/invoke?sig=SECRET', minSeverity: 'warning' };
  assert.equal((await morgan.call('POST', '/api/notify/channels', teams)).status, 403, 'DBAs test and read; admins set up');
  assert.equal((await alex.call('POST', '/api/notify/channels', { ...teams, url: 'https://evil.example.com/x' })).status, 400);
  assert.equal((await alex.call('POST', '/api/notify/channels', { ...teams, url: 'http://prod-01.westus.logic.azure.com/x' })).status, 400, 'https only');
  const c = (await alex.call('POST', '/api/notify/channels', teams)).json;
  assert.equal(c.hint, 'prod-01.westus.logic.azure.com/…');
  const row = await db.one('SELECT secret FROM mon_channels WHERE id = $1', [c.id]);
  assert.ok(!row.secret.includes('SECRET'), 'encrypted at rest');
  await alex.call('POST', '/api/notify/channels', { kind: 'slack', name: '#oncall', url: 'https://hooks.slack.com/services/T0/B0/XYZ', minSeverity: 'critical' });
  await alex.call('POST', '/api/notify/channels', { kind: 'pagerduty', name: 'DBA rotation', routingKey: 'R0UT1NGKEY0123456789ABCDEFGHIJKL', minSeverity: 'critical' });
  assert.equal((await alex.call('POST', '/api/notify/channels', { kind: 'pagerduty', name: 'bad', routingKey: 'short' })).status, 400);
  await alex.call('POST', '/api/notify/channels', { kind: 'webhook', name: 'ServiceNow', url: 'https://acme.service-now.com/api/hex', signingSecret: 'whsec-123', minSeverity: 'warning' });
  const list = (await morgan.call('GET', '/api/notify/channels')).json;
  assert.equal(list.items.length, 4);
  assert.ok(!JSON.stringify(list).includes('SECRET') && !JSON.stringify(list).includes('whsec-123') && !JSON.stringify(list).includes('R0UT1NGKEY'), 'no secrets in the answer');
  sent = [];
  const t1 = (await morgan.call('POST', `/api/notify/channels/${c.id}/test`)).json;
  assert.equal(t1.ok, true); assert.match(sent[0].url, /logic\.azure\.com/);
  fail = true;
  const t2 = (await morgan.call('POST', `/api/notify/channels/${c.id}/test`)).json;
  fail = false;
  assert.equal(t2.ok, false); assert.match(t2.error, /500/);
});

test('an incident goes to every matching destination in its own format, and clearing resolves it in PagerDuty', async () => {
  const { evaluate } = await import('../src/monitor/index.js');
  const t = await db.one("UPDATE mon_targets SET options = '{}' WHERE id = $1 RETURNING *", [T.id]);
  await db.q("DELETE FROM mon_incidents WHERE target_id = $1", [t.id]);
  sent = [];
  await evaluate(t, { up: 0 }, new Date(), 'connection refused');
  const inc = await db.one("SELECT * FROM mon_incidents WHERE target_id = $1 AND metric = 'up' AND status <> 'resolved'", [t.id]);
  const by = (re) => sent.find((x) => re.test(x.url));
  const teams = JSON.parse(by(/logic\.azure/).body).attachments[0].content;
  assert.equal(teams.type, 'AdaptiveCard'); assert.match(teams.body[1].text, /w3-db is down/);
  assert.deepEqual(teams.actions.map((x) => x.title), ['Acknowledge', 'Ask Dex', 'Open in Hex']);
  assert.ok(teams.actions[0].url.endsWith(`/hex/incidents/${inc.id}?ack=1`));
  const slack = JSON.parse(by(/hooks\.slack/).body);
  assert.match(slack.text, /Critical: w3-db is down/); assert.equal(slack.blocks[1].elements.length, 3);
  const pd = JSON.parse(by(/pagerduty/).body);
  assert.equal(pd.event_action, 'trigger'); assert.equal(pd.dedup_key, `hex-incident-${inc.id}`); assert.equal(pd.payload.severity, 'critical'); assert.equal(pd.routing_key, 'R0UT1NGKEY0123456789ABCDEFGHIJKL');
  const wh = by(/service-now/);
  const expect = crypto.createHmac('sha256', 'whsec-123').update(`${wh.headers['x-hex-timestamp']}.${wh.body}`).digest('hex');
  assert.equal(wh.headers['x-hex-signature'], `sha256=${expect}`, 'the receiver can check the signature');
  assert.equal(JSON.parse(wh.body).incident.id, inc.id);
  // a warning doesn't reach the critical-only Slack or PagerDuty
  sent = [];
  await evaluate(t, { longest_query_sec: 2000 }, new Date());
  assert.ok(by(/logic\.azure/) && by(/service-now/) && !by(/hooks\.slack/) && !by(/pagerduty/));
  // clearing
  sent = [];
  await evaluate(t, { up: 1 }, new Date());
  const res = JSON.parse(by(/pagerduty/).body);
  assert.equal(res.event_action, 'resolve'); assert.equal(res.dedup_key, `hex-incident-${inc.id}`);
  assert.ok((await db.many("SELECT 1 FROM mon_deliveries WHERE channel = 'teams' AND status = 'sent'")).length >= 3);
});

test('each person chooses email, texts and calls; Twilio gets the right requests', async () => {
  const { evaluate } = await import('../src/monitor/index.js');
  assert.equal((await morgan.call('PUT', '/api/me/channels', { emailOn: true, emailMin: 'critical', phone: '555-1234', smsOn: true, smsMin: 'critical', callOn: true })).status, 400, 'international form');
  assert.equal((await morgan.call('PUT', '/api/me/channels', { emailOn: true, emailMin: 'critical', phone: '+15551234567', smsOn: true, smsMin: 'warning', callOn: true })).status, 200);
  // without Twilio set up, texts are logged rather than sent
  const t0 = (await morgan.call('POST', '/api/me/channels/test')).json.sent;
  assert.deepEqual(t0.map((x) => `${x.channel}:${x.status}`).sort(), ['call:logged', 'email:logged', 'sms:logged']);
  assert.equal((await alex.call('PUT', '/api/notify/sms', { sid: 'nope', token: 'x'.repeat(32), from: '+15550000000' })).status, 400);
  assert.equal((await alex.call('PUT', '/api/notify/sms', { sid: `AC${'a'.repeat(32)}`, token: 'tok'.repeat(10), from: '+15550000000' })).status, 200);
  assert.equal((await morgan.call('GET', '/api/notify/channels')).json.sms.ready, true);
  const t = await db.one('SELECT * FROM mon_targets WHERE id = $1', [T.id]);
  sent = [];
  await evaluate(t, { up: 0 }, new Date(), 'refused');
  const tw = sent.filter((x) => /api\.twilio\.com/.test(x.url));
  const sms = tw.find((x) => /Messages\.json$/.test(x.url)), call = tw.find((x) => /Calls\.json$/.test(x.url));
  assert.ok(sms && call, 'a text and a call for a critical alert');
  const form = new URLSearchParams(sms.body);
  assert.equal(form.get('To'), '+15551234567'); assert.equal(form.get('From'), '+15550000000'); assert.match(form.get('Body'), /Hex Critical: w3-db is down/);
  assert.match(new URLSearchParams(call.body).get('Twiml'), /<Say[^>]*>This is Hex\. Critical alert\. w3-db is down/);
  assert.equal(sms.headers.authorization, `Basic ${Buffer.from(`AC${'a'.repeat(32)}:${'tok'.repeat(10)}`).toString('base64')}`);
  // a warning texts (warnings and up) but doesn't call
  sent = [];
  await evaluate(t, { up: 1 }, new Date());
  await db.q("DELETE FROM mon_rule_state WHERE target_id = $1", [t.id]);
  await db.q("UPDATE mon_incidents SET status = 'resolved' WHERE target_id = $1", [t.id]);
  await evaluate(t, { deadlocks: 4 }, new Date());
  const tw2 = sent.filter((x) => /api\.twilio\.com/.test(x.url));
  assert.ok(tw2.some((x) => /Messages/.test(x.url)) && !tw2.some((x) => /Calls/.test(x.url)));
  const mine = (await morgan.call('GET', '/api/me/channels')).json;
  assert.ok(mine.recent.some((d) => d.channel === 'sms' && d.status === 'sent'));
});

test('the weekly report: built from the week’s records, saved and sent once on Monday morning to those who asked', async () => {
  const { buildWeekly, weekStart, weeklyDue, asText } = await import('../src/monitor/report.js');
  const start = weekStart(new Date());
  // a database filling up: 10 GB limit, 8 GB used, growing 0.1 GB a day
  await db.q("UPDATE mon_targets SET options = options || '{\"storageLimitGb\": 10}' WHERE id = $1", [T.id]);
  for (let i = 10; i >= 1; i--) await db.q("INSERT INTO mon_points (target_id, metric, at, value) VALUES ($1, 'db_size_bytes', now() - make_interval(days => $2), $3) ON CONFLICT DO NOTHING", [T.id, i, (8 - i * 0.1) * 1024 ** 3]);
  const r = await buildWeekly(start);
  const full = r.storage.find((s) => s.name === 'w3-db');
  assert.ok(full && full.daysToFull > 15 && full.daysToFull < 25, JSON.stringify(full));
  assert.ok(r.incidents.total >= 3, 'this week’s test incidents are counted');
  assert.ok(r.incidents.critical >= 1); assert.match(r.headline, /incident/);
  assert.ok(r.slo.some((s) => s.name === 'w3-db'));
  assert.match(asText(r), /^Hex weekly report: Mon/);
  const viaApi = (await priya.call('GET', `/api/monitor/weekly?week=${start.toISOString()}`)).json;
  assert.equal(viaApi.weeks.length, 12); assert.equal(new Date(viaApi.report.week.start).getTime(), start.getTime());
  assert.equal((await priya.call('PUT', '/api/me/weekly', { weekly: true })).json.weekly, true);
  // a Monday at 8 AM New York time, the week after this one
  const monday = new Date(start.getTime() + 7 * 86400e3 + 8 * 3600e3);
  assert.equal(await weeklyDue(new Date(start.getTime() + 7 * 86400e3 + 5 * 3600e3)), 0, 'not before 7 AM');
  assert.equal(await weeklyDue(monday), 1, 'Priya asked for it');
  assert.equal(await weeklyDue(new Date(monday.getTime() + 3600e3)), 0, 'once a week');
  const note = await db.one("SELECT * FROM notifications WHERE title = 'Your weekly report is ready' ORDER BY id DESC LIMIT 1");
  assert.match(note.link, /^\/hex\/weekly\?week=/);
  assert.ok(await db.one("SELECT 1 AS x FROM mon_deliveries WHERE event = 'report' AND channel = 'email'"));
});
