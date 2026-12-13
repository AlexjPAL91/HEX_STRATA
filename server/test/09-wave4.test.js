// Wave 4 (dashboards, roll-ups, drift, security), Find and fix faster, and Automate with Dex, over the sample data.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { setup, signIn } from './helpers.js';

let app, alex, morgan, priya, diego, ravi, db, ids = {};
before(async () => {
  process.env.SLACK_SIGNING_SECRET = 'slack-test-secret';
  process.env.TEAMS_WEBHOOK_SECRET = Buffer.from('teams-test-secret').toString('base64');
  delete process.env.ANTHROPIC_API_KEY;
  ({ app } = await setup());
  db = await import('../src/db.js');
  [alex, morgan, priya, diego, ravi] = await Promise.all(['alex.jackson', 'morgan.lee', 'priya.raman', 'diego.alvarez', 'ravi.shah'].map((u) => signIn(app, `${u}@strata.example`)));
  await alex.call('POST', '/api/monitor/sample');
  for (let i = 0; i < 160 && (await alex.call('GET', '/api/monitor/meta')).json.sample.state !== 'ready'; i++) await new Promise((x) => setTimeout(x, 500));
  for (const t of (await alex.call('GET', '/api/monitor/targets')).json) ids[t.name] = t.id;
});
after(async () => { await app.close(); await db.pool.end(); });

test('dashboards: shared and private, owners and DBAs edit, anyone copies', async () => {
  const list = (await diego.call('GET', '/api/dashboards')).json;
  assert.deepEqual(list.map((d) => d.name).sort(), ['GTP overview', 'NOC overview', 'Orders team'], 'Alex’s private watchlist isn’t shown to others');
  const noc = list.find((d) => d.name === 'NOC overview');
  assert.equal(noc.canEdit, false);
  assert.ok(noc.tiles.some((t) => t.type === 'fleet') && noc.tiles.some((t) => t.type === 'number' && t.config.metric === 'host_disk_pct'));
  assert.equal((await diego.call('PUT', `/api/dashboards/${noc.id}`, { name: 'x', shared: true, tiles: [] })).status, 403);
  assert.equal((await morgan.call('PUT', `/api/dashboards/${noc.id}`, { ...noc, name: 'NOC overview' })).status, 200, 'a DBA can tidy a shared dashboard');
  const mine = (await diego.call('POST', `/api/dashboards/${noc.id}/copy`)).json;
  assert.equal(mine.name, 'NOC overview (copy)'); assert.equal(mine.canEdit, true); assert.equal(mine.shared, false);
  const made = (await diego.call('POST', '/api/dashboards', { name: 'Mine', tiles: [{ id: 'a', type: 'chart', w: 6, h: 2, config: { targetId: ids['billing-pg'], metric: 'tps' } }] })).json;
  assert.equal(made.tiles.length, 1);
  assert.equal((await diego.call('POST', '/api/dashboards', { name: 'Bad', tiles: [{ id: 'a', type: 'shell' }] })).status, 400);
  assert.equal((await priya.call('GET', `/api/dashboards/${made.id}`)).status, 404, 'private');
  assert.equal((await diego.call('DELETE', `/api/dashboards/${made.id}`)).status, 200);
});

test('hourly roll-ups: 30 days, 90 days and a year read the roll-ups', async () => {
  const s = (await diego.call('GET', `/api/monitor/targets/${ids['orders-prod']}/series?metrics=tps,db_size_bytes&range=90d`)).json;
  assert.equal(s.rollup, true);
  assert.ok(s.series.tps.length > 100, `${s.series.tps.length} points over 90 days`);
  const size = s.series.db_size_bytes;
  assert.ok(size[0][1] < size.at(-1)[1], 'it grew');
  const { rollUp } = await import('../src/monitor/rollups.js');
  const r = await rollUp();
  assert.ok(r.rows >= 0 && r.to <= new Date());
  assert.ok((await db.one('SELECT count(*)::int AS n FROM mon_points_hourly WHERE hour > now() - interval \'2 days\'')).n > 100, 'recent hours rolled up from readings');
});

test('config drift marks the odd ones out among databases of the same role', async () => {
  const D = (await diego.call('GET', '/api/monitor/drift')).json;
  const set = (n) => D.settings.find((x) => x.name === n);
  assert.deepEqual(set('work_mem').odd, [ids['billing-pg']]);
  assert.ok(set('autovacuum').odd.includes(ids['inventory-pg']));
  assert.ok(!set('hot_standby_feedback').odd.length, 'the only replica isn’t compared with primaries');
  assert.ok(D.differing >= 4);
  // a setting change becomes a config event on the charts
  const gov = await import('../src/monitor/governance.js');
  const t = await db.one('SELECT * FROM mon_targets WHERE id = $1', [ids['Axis app (sample)']]);
  await gov.afterRecord(t, new Date(), { snapshots: { settings: { work_mem: '64MB', ssl: 'off' } } }, { settings: { work_mem: '4MB', ssl: 'on' } }, { quiet: true });
  assert.ok(await db.one("SELECT 1 AS x FROM mon_events WHERE target_id = $1 AND title = 'work_mem 4MB → 64MB'", [t.id]));
  assert.ok(await db.one("SELECT 1 AS x FROM mon_security WHERE target_id = $1 AND kind = 'setting' AND title LIKE 'Encrypted connections%'", [t.id]), 'turning TLS off is a security signal');
});

test('security signals: new superusers, privileges, failed sign-in bursts, new clients, and posture', async () => {
  const S = (await diego.call('GET', '/api/monitor/security?days=30')).json;
  const su = S.items.find((x) => x.kind === 'superuser');
  assert.match(su.title, /temp_admin/); assert.equal(su.severity, 'critical'); assert.equal(su.reviewed, null);
  assert.ok(S.items.some((x) => x.kind === 'failed_logins' && /inventory-pg/.test(x.title)), 'the scanner’s failed sign-ins burst');
  assert.ok(S.items.some((x) => x.kind === 'new_client'));
  const inv = S.posture.find((p) => p.name === 'inventory-pg'), axis = S.posture.find((p) => p.name === 'Axis app (sample)');
  assert.equal(inv.checks.find((c) => c.id === 'ssl').ok, false);
  assert.equal(axis.checks.find((c) => c.id === 'scram').ok, false);
  assert.deepEqual(S.posture.find((p) => p.name === 'billing-pg').superusers, ['postgres', 'temp_admin']);
  assert.equal((await diego.call('POST', `/api/monitor/security/${su.id}/review`)).status, 403);
  assert.equal((await priya.call('POST', `/api/monitor/security/${su.id}/review`)).json.reviewed, true);
  // a role gaining superuser between two checks
  const gov = await import('../src/monitor/governance.js');
  const t = await db.one('SELECT * FROM mon_targets WHERE id = $1', [ids['Axis app (sample)']]);
  const r = (name, x = {}) => ({ name, super: false, login: true, member_of: [], ...x });
  await gov.afterRecord(t, new Date(), { snapshots: { roles: [r('axis_app', { super: true }), r('new_one')] } }, { roles: [r('axis_app'), r('gone')] }, { quiet: true });
  const kinds = (await db.many('SELECT kind FROM mon_security WHERE target_id = $1 AND at > now() - interval \'1 minute\'', [t.id])).map((x) => x.kind).sort();
  assert.deepEqual(kinds.filter((k) => k !== 'setting'), ['role_added', 'role_removed', 'superuser']);
});

test('find and fix: index advisor, vacuum and bloat, plan changes, deadlocks and waits per query', async () => {
  assert.equal((await diego.call('GET', `/api/monitor/targets/${ids['orders-prod']}/tuning/indexes`)).status, 403, 'analysts and DBAs only');
  const O = (await priya.call('GET', `/api/monitor/targets/${ids['orders-prod']}/tuning/indexes`)).json;
  assert.ok(O.unused.some((i) => i.name === 'orders_status_idx' && /DROP INDEX CONCURRENTLY orders_status_idx/.test(i.sql)));
  assert.ok(!O.unused.some((i) => i.primary || i.unique), 'keys are never suggested for dropping');
  assert.ok(O.duplicate.some((d) => d.name === 'order_lines_order_id_idx' && d.coveredBy === 'order_lines_order_id_sku_idx'));
  assert.ok(O.missing.some((m) => m.table === 'order_lines' && m.columns[0] === 'created_at'), 'the reporting query reads all of order_lines by date');
  const B = (await priya.call('GET', `/api/monitor/targets/${ids['billing-pg']}/tuning/indexes`)).json;
  const inv = B.missing.find((m) => m.table === 'invoices' && m.columns.join() === 'customer_id,status');
  assert.equal(inv.sql, 'CREATE INDEX CONCURRENTLY ON invoices (customer_id, status);');
  const V = (await priya.call('GET', `/api/monitor/targets/${ids['inventory-pg']}/tuning/vacuum`)).json;
  const mv = V.items.find((t) => t.name === 'movements');
  assert.ok(mv.flags.some((f) => /dead rows/.test(f.text)) && mv.flags.some((f) => /not vacuumed/.test(f.text)) && mv.fix === 'vacuum');
  const P = (await priya.call('GET', `/api/monitor/targets/${ids['billing-pg']}/tuning/plans`)).json;
  const pc = P.items[0];
  assert.equal(Math.round(pc.slower * 10) / 10, 2.7); assert.match(pc.query, /FROM payments p JOIN invoices/);
  assert.equal(pc.oldPlan.Plan['Node Type'], 'Nested Loop'); assert.equal(pc.newPlan.Plan['Node Type'], 'Hash Join');
  assert.ok(pc.advice.advice.some((a) => /reads all of \*\*invoices\*\*.*account_id/.test(a)), JSON.stringify(pc.advice.advice));
  const DL = (await priya.call('GET', `/api/monitor/targets/${ids['orders-prod']}/tuning/deadlocks`)).json;
  assert.ok(DL.items.length >= 1 && DL.hasLogs);
  const d = DL.items[0].processes;
  assert.deepEqual(d.map((p) => p.pid).sort(), [4242, 4310]);
  assert.equal(d.find((p) => p.pid === 4242).blockedBy, 4310);
  assert.match(d.find((p) => p.pid === 4310).query, /UPDATE orders SET status/);
  const W = (await priya.call('GET', `/api/monitor/targets/${ids['billing-pg']}/tuning/waits?hours=12`)).json;
  const bp2 = W.items.find((x) => x.id === 'billing-pg:bp-2');
  assert.equal(bp2.shift?.wait, 'IO', 'since the deploy it waits on disk');
  const A = (await priya.call('GET', `/api/monitor/targets/${ids['billing-pg']}/queries/billing-pg:bp-1/advice`)).json;
  assert.equal(A.indexes[0].sql, 'CREATE INDEX CONCURRENTLY ON invoices (customer_id, status);');
  const { filterColumns } = await import('../src/monitor/tuning.js');
  assert.deepEqual(filterColumns('((customer_id = $1) AND (status = $2))'), ['customer_id', 'status']);
  assert.deepEqual(filterColumns("((o.created_at > $1) AND ((o.region)::text = 'EU'::text))"), ['created_at', 'region']);
});

test('runbooks show on incidents, with steps people tick off', async () => {
  const inc = await db.one("SELECT id FROM mon_incidents WHERE target_id = $1 AND metric = 'blocked_sessions' ORDER BY opened_at DESC LIMIT 1", [ids['orders-prod']]);
  const rb = (await diego.call('GET', `/api/monitor/incidents/${inc.id}/runbooks`)).json;
  assert.equal(rb[0].name, 'Sessions are blocked');
  assert.equal(rb[0].steps[3].fix, 'end_session');
  assert.equal((await diego.call('POST', `/api/monitor/incidents/${inc.id}/steps`, { runbookId: rb[0].id, step: 0, done: true })).status, 403);
  await priya.call('POST', `/api/monitor/incidents/${inc.id}/steps`, { runbookId: rb[0].id, step: 0, done: true });
  const again = (await diego.call('GET', `/api/monitor/incidents/${inc.id}/runbooks`)).json;
  assert.ok(again[0].steps[0].done?.name === 'Priya Raman');
  assert.equal((await priya.call('POST', '/api/monitor/runbooks', { name: 'x', steps: [{ text: 'y' }] })).status, 403, 'DBAs write runbooks');
  const made = (await morgan.call('POST', '/api/monitor/runbooks', { name: 'Archive falling behind', metrics: ['archive_age_sec'], steps: [{ text: 'Check archive_command' }] })).json;
  assert.ok(made.id);
});

test('fixes need a second person: asked for by an analyst, approved by another DBA, then run', async () => {
  const F = (await diego.call('GET', '/api/monitor/fixes')).json;
  assert.equal(F.counts.waiting, 1);
  assert.ok(F.items.some((f) => f.status === 'done' && f.decidedBy === 'Alex Jackson') && F.items.some((f) => f.status === 'rejected' && /February/.test(f.note)));
  assert.equal((await diego.call('POST', '/api/monitor/fixes', { targetId: ids['orders-prod'], kind: 'analyze', params: { table: 'stock' } })).status, 403);
  assert.equal((await priya.call('POST', '/api/monitor/fixes', { targetId: ids['orders-prod'], kind: 'analyze', params: { table: 'stock; DROP TABLE orders' } })).status, 400, 'only plain names');
  assert.equal((await priya.call('POST', '/api/monitor/fixes', { targetId: ids['orders-prod'], kind: 'create_index', params: { table: 'orders', columns: [] } })).status, 400);
  const r = (await morgan.call('POST', '/api/monitor/fixes', { targetId: ids['billing-pg'], kind: 'create_index', params: { table: 'invoices', columns: ['customer_id', 'status'] }, reason: 'From the index advisor' })).json;
  assert.equal((await morgan.call('POST', `/api/monitor/fixes/${r.id}/approve`)).status, 403, 'not your own');
  assert.equal((await priya.call('POST', `/api/monitor/fixes/${r.id}/approve`)).status, 403, 'DBAs approve');
  const ok = (await alex.call('POST', `/api/monitor/fixes/${r.id}/approve`, { note: 'Go ahead' })).json;
  assert.equal(ok.status, 'done'); assert.equal(ok.sql, 'CREATE INDEX CONCURRENTLY ON invoices (customer_id, status);');
  assert.ok(await db.one("SELECT 1 AS x FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.email = 'morgan.lee@strata.example' AND n.title LIKE 'Approved:%'"));
  assert.equal((await alex.call('POST', `/api/monitor/fixes/${r.id}/approve`)).status, 400, 'decided once');
});

test('a fix on a direct database runs with its own fix login, never the monitoring one', async () => {
  const url = new URL(process.env.DATABASE_URL);
  const t = (await alex.call('POST', '/api/monitor/targets', { name: 'fix-test', engine: 'postgres', host: url.hostname, port: Number(url.port || 5432), dbname: url.pathname.slice(1), username: 'hex_monitor', password: 'Monitor-pass-2026', interval: 3600, enabled: false })).json;
  const pg = (await import('pg')).default;
  const sleeper = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await sleeper.connect();
  const pid = (await sleeper.query('SELECT pg_backend_pid() AS p')).rows[0].p;
  const sleeping = sleeper.query('SELECT pg_sleep(30)').catch((e) => e);
  const f = (await priya.call('POST', '/api/monitor/fixes', { targetId: t.id, kind: 'cancel_query', params: { pid } })).json;
  const noLogin = (await morgan.call('POST', `/api/monitor/fixes/${f.id}/approve`)).json;
  assert.equal(noLogin.status, 'approved'); assert.match(noLogin.result, /run the SQL by hand/);
  assert.equal((await morgan.call('POST', `/api/monitor/fixes/${f.id}/done`, { note: 'Ran it in psql' })).status, 200);
  await alex.call('PUT', `/api/monitor/targets/${t.id}/fix-login`, { username: url.username || 'postgres', password: decodeURIComponent(url.password || '') || 'unused' });
  const f2 = (await priya.call('POST', '/api/monitor/fixes', { targetId: t.id, kind: 'cancel_query', params: { pid } })).json;
  const ran = (await morgan.call('POST', `/api/monitor/fixes/${f2.id}/approve`)).json;
  assert.equal(ran.status, 'done', ran.result);
  assert.match(String(await sleeping), /canceling statement due to user request/);
  await sleeper.end();
  await alex.call('DELETE', `/api/monitor/targets/${t.id}`);
});

test('alert routing: owner groups hear about their databases, DBAs about everything critical, people mute what they like', async () => {
  const { recipients } = await import('../src/monitor/automate.js');
  const inv = await db.one('SELECT * FROM mon_targets WHERE id = $1', [ids['inventory-pg']]);
  const names = async (sev) => (await db.many('SELECT name FROM users WHERE id = ANY($1) ORDER BY name', [(await recipients(inv, sev, 'host_disk_pct')).users])).map((u) => u.name);
  assert.deepEqual(await names('warning'), ['Diego Alvarez', 'Ravi Shah'], 'Warehouse IT');
  assert.deepEqual(await names('critical'), ['Alex Jackson', 'Diego Alvarez', 'Morgan Lee', 'Ravi Shah']);
  const P = (await ravi.call('PUT', '/api/me/monitor-prefs', { minSeverity: 'warning', mutedTargets: [ids['inventory-pg']], digest: false, digestHour: 7, digestScope: [] })).json;
  assert.deepEqual(P.mutedTargets, [ids['inventory-pg']]);
  assert.deepEqual(await names('warning'), ['Diego Alvarez']);
  const R = (await diego.call('GET', '/api/monitor/routing')).json;
  assert.ok(R.groups.some((g) => g.name === 'Warehouse IT' && g.members.includes('Ravi Shah')));
  assert.equal((await diego.call('PUT', '/api/monitor/routing', { routes: [] })).status, 403);
  const pv = (await diego.call('GET', `/api/monitor/routing/preview?target=${ids['billing-pg']}&severity=warning`)).json;
  assert.deepEqual(pv.people.map((p) => p.name).sort(), ['Morgan Lee', 'Sofia Mendes'], 'Billing team');
  await ravi.call('PUT', '/api/me/monitor-prefs', { minSeverity: 'warning', mutedTargets: [], digest: false, digestHour: 7, digestScope: [] });
});

test('Dex digest and incident write-ups', async () => {
  const sessions = (await db.one('SELECT count(*)::int AS n FROM sessions')).n;
  const r = (await diego.call('POST', '/api/dex/digest/now')).json;
  assert.equal((await db.one('SELECT count(*)::int AS n FROM sessions')).n, sessions, 'the digest’s short session is gone');
  const d = (await diego.call('GET', `/api/dex/digests/${r.id}`)).json;
  assert.match(d.text, /^# Your Hex digest for /);
  assert.match(d.text, /7 databases monitored/);
  assert.match(d.text, /security signal/, 'the unreviewed signals');
  assert.ok(!/FROM payments p JOIN/.test(d.text), 'a viewer’s digest has no query text');
  assert.equal((await priya.call('GET', `/api/dex/digests/${r.id}`)).status, 404);
  assert.ok(await db.one("SELECT 1 AS x FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.email = 'diego.alvarez@strata.example' AND n.title = 'Your Dex digest is ready'"));
  const pd = (await priya.call('GET', `/api/dex/digests/${(await priya.call('POST', '/api/dex/digest/now')).json.id}`)).json;
  assert.match(pd.text, /FROM payments p JOIN invoices/, 'an analyst’s digest names the slower query');
  const { digestsDue } = await import('../src/monitor/automate.js');
  assert.ok(await digestsDue(app) >= 0);
  // write-ups
  const p = await db.one("SELECT p.id FROM mon_problems p JOIN dex_writeups w ON w.problem_id = p.id WHERE p.target_id = $1 AND p.status = 'resolved' ORDER BY p.resolved_at DESC LIMIT 1", [ids['orders-prod']]);
  const w = (await diego.call('GET', `/api/monitor/problems/${p.id}/writeup`)).json;
  for (const h of ['## Summary', '## Impact', '## Timeline', '## Root cause', '## How it ended', '## Follow-ups']) assert.ok(w.text.includes(h), h);
  assert.match(w.text, /This has happened \d+ times on orders-prod in the last 7 days/);
  assert.equal((await diego.call('PUT', `/api/monitor/problems/${p.id}/writeup`, { text: 'x' })).status, 403);
  await priya.call('PUT', `/api/monitor/problems/${p.id}/writeup`, { text: `${w.text}\n- Ask the inventory team to move the archive batch.` });
  const e = (await diego.call('GET', `/api/monitor/problems/${p.id}/writeup`)).json;
  assert.equal(e.editedBy, 'Priya Raman'); assert.match(e.text, /move the archive batch/);
});

test('Dex in Slack and Teams: signed requests only, linked to a Hex person, answering as them', async () => {
  const slack = async (form, secret = 'slack-test-secret', ts = Math.floor(Date.now() / 1000)) => {
    const body = new URLSearchParams(form).toString();
    const sig = 'v0=' + crypto.createHmac('sha256', secret).update(`v0:${ts}:${body}`).digest('hex');
    return app.inject({ method: 'POST', url: '/api/chat/slack', payload: body, headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-slack-request-timestamp': String(ts), 'x-slack-signature': sig } });
  };
  const who = { team_id: 'T1', user_id: 'U9' };
  assert.equal((await slack({ ...who, text: 'hi' }, 'wrong')).statusCode, 401);
  assert.equal((await slack({ ...who, text: 'hi' }, undefined, Math.floor(Date.now() / 1000) - 900)).statusCode, 401, 'old timestamps are replays');
  assert.match((await slack({ ...who, text: 'how is everything?' })).json().text, /don’t know who you are/);
  const { code } = (await diego.call('POST', '/api/dex/chat/code')).json;
  assert.match((await slack({ ...who, text: `link ${code}` })).json().text, /Linked to Diego Alvarez/);
  assert.match((await slack({ ...who, text: `link ${code}` })).json().text, /isn’t valid/, 'codes work once');
  const a = (await slack({ ...who, text: 'how is everything?' })).json();
  assert.match(a.text, /\*7 databases monitored:\*/); assert.match(a.text, /<http[^|]+\/hex\/monitor\|Live monitoring>/);
  assert.match((await slack({ ...who, text: 'which queries got slower?' })).json().text, /analysts and DBAs/, 'as Diego, a viewer');
  assert.deepEqual((await diego.call('GET', '/api/dex/chat/links')).json.map((l) => l.platform), ['slack']);
  // Teams
  const teams = (m, secret = process.env.TEAMS_WEBHOOK_SECRET) => { const body = JSON.stringify(m);
    return app.inject({ method: 'POST', url: '/api/chat/teams', payload: body, headers: { 'content-type': 'application/json', authorization: 'HMAC ' + crypto.createHmac('sha256', Buffer.from(secret, 'base64')).update(body).digest('base64') } }); };
  assert.equal((await teams({ text: 'x', from: { aadObjectId: 'A1' } }, Buffer.from('nope').toString('base64'))).statusCode, 401);
  const c2 = (await priya.call('POST', '/api/dex/chat/code')).json.code;
  assert.match((await teams({ type: 'message', text: `<at>Dex</at> link ${c2}`, from: { aadObjectId: 'A1' } })).json().text, /Linked to Priya Raman/);
  const t = (await teams({ type: 'message', text: '<at>Dex</at>&nbsp;tune billing-pg', from: { aadObjectId: 'A1' } })).json();
  assert.equal(t.type, 'message'); assert.match(t.text, /CREATE INDEX CONCURRENTLY ON invoices \(customer_id, status\)/);
  assert.equal((await priya.call('DELETE', '/api/dex/chat/links/teams')).status, 200);
});

test('Dex answers about security, drift and tuning', async () => {
  const ask = async (who, message) => (await who.call('POST', '/api/dex/ask', { message })).json.message;
  const s = await ask(morgan, 'Any security issues?');
  assert.equal(s.tools[0], 'security_signals'); assert.match(s.text, /security signals? to review/); assert.match(s.text, /Posture:/);
  const d = await ask(diego, 'Show me config drift');
  assert.match(d.text, /\*\*work_mem\*\*: billing-pg has 16MB; most primaries have 4MB/);
  const t = await ask(priya, 'tune orders-prod');
  assert.match(t.text, /orders_status_idx/); assert.match(t.text, /stock\*\*: 53% dead rows|stock\*\*: \d+% dead rows/);
  assert.match((await ask(priya, 'what indexes should I add?')).text, /Which database/);
});
