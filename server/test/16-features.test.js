// Features on and off: tabs, sections and pages, for everyone, a role or one person; the most specific setting wins.
// Off hides the page from the menus, marks it off, closes its own API and keeps Dex away from it; admins can't lock themselves out.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, signIn } from './helpers.js';

let app, db, alex, morgan, priya, diego, ids;
const navOf = async (who) => (await who.call('GET', '/api/me')).json.areas;
const pagesIn = (areas, area = 'hex') => (areas.find((a) => a.id === area)?.nav || []).flatMap(([, items]) => items.map(([id]) => id));
const groupsIn = (areas, area = 'hex') => (areas.find((a) => a.id === area)?.nav || []).map(([g]) => g);
const put = (scope, id, changes) => alex.call('PUT', '/api/admin/features', { scope, id, changes });

before(async () => {
  ({ app } = await setup());
  db = await import('../src/db.js');
  [alex, morgan, priya, diego] = await Promise.all(['alex.jackson', 'morgan.lee', 'priya.raman', 'diego.alvarez'].map((u) => signIn(app, `${u}@strata.example`)));
  ids = Object.fromEntries((await db.many("SELECT id, email FROM users")).map((u) => [u.email.split('@')[0], u.id]));
});
after(async () => { await app.close(); await db.pool.end(); });

test('the tree lists every tab, section and page; only admins can see or change it', async () => {
  const r = await alex.call('GET', '/api/admin/features');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.tree.map((t) => t.key), ['tab:estate', 'tab:monitoring', 'tab:governance', 'tab:appdb', 'tab:admin', 'tab:configure']);
  const keys = r.json.tree.flatMap((t) => t.groups.flatMap((g) => g.pages.map((p) => p.key)));
  for (const k of ['page:hex:keyring', 'page:hex:alertRules', 'page:admin:features', 'page:hex:prefs']) assert.ok(keys.includes(k), k);
  assert.equal((await morgan.call('GET', '/api/admin/features')).status, 403);
  assert.equal((await morgan.call('PUT', '/api/admin/features', { scope: 'all', changes: [{ key: 'page:hex:keyring', on: false }] })).status, 403);
  assert.equal((await put('all', '', [{ key: 'page:hex:nope', on: false }])).status, 400);
  assert.equal((await put('role', 'wizard', [{ key: 'page:hex:keyring', on: false }])).status, 400);
});

test('a page off for everyone: gone from the menu, marked off, its API closed, Dex leaves it out; other pages untouched', async () => {
  assert.ok(pagesIn(await navOf(priya)).includes('keyring'));
  assert.equal((await put('all', '', [{ key: 'page:hex:keyring', on: false }])).status, 200);
  const areas = await navOf(priya);
  assert.ok(!pagesIn(areas).includes('keyring'));
  assert.equal(areas.find((a) => a.id === 'hex').pages.keyring.off, true);
  assert.ok(pagesIn(areas).includes('expiries'));
  assert.equal((await priya.call('GET', '/api/keyring')).status, 403);
  assert.equal((await priya.call('GET', '/api/expiries')).status, 200);
  const dex = await priya.call('POST', '/api/dex/ask', { message: 'which sftp keys need rotating?' });
  assert.doesNotMatch(JSON.stringify(dex.json), /\*\*Keyring:\*\*/);
  // the activity log says what changed
  assert.ok(await db.one("SELECT 1 FROM activity WHERE action = 'Switched features' AND record LIKE 'For everyone: keyring off%'"));
});

test('a role beats everyone, and a person beats their role', async () => {
  await put('role', 'analyst', [{ key: 'page:hex:keyring', on: true }]);
  assert.ok(pagesIn(await navOf(priya)).includes('keyring'), 'analysts have it back');
  assert.equal((await priya.call('GET', '/api/keyring')).status, 200);
  assert.ok(!pagesIn(await navOf(diego)).includes('keyring'), 'viewers still follow everyone');
  await put('user', ids['diego.alvarez'], [{ key: 'page:hex:keyring', on: true }]);
  assert.ok(pagesIn(await navOf(diego)).includes('keyring'), 'Diego has his own setting');
  await put('user', ids['priya.raman'], [{ key: 'page:hex:keyring', on: false }]);
  assert.ok(!pagesIn(await navOf(priya)).includes('keyring'), 'Priya’s own setting beats analysts');
  const why = (await alex.call('GET', `/api/admin/features/for/${ids['priya.raman']}`)).json.decided['page:hex:keyring'];
  assert.deepEqual(why, { on: false, from: 'user', shown: false });
  // clearing a setting goes back to the level above
  await put('user', ids['priya.raman'], [{ key: 'page:hex:keyring', on: null }]);
  assert.ok(pagesIn(await navOf(priya)).includes('keyring'));
  assert.equal((await alex.call('GET', `/api/admin/features/for/${ids['priya.raman']}`)).json.decided['page:hex:keyring'].from, 'role:analyst');
  await put('all', '', [{ key: 'page:hex:keyring', on: null }]);
  await put('role', 'analyst', [{ key: 'page:hex:keyring', on: null }]);
  await put('user', ids['diego.alvarez'], [{ key: 'page:hex:keyring', on: null }]);
});

test('a whole tab off for a role hides every page in it, whatever the pages say; shared lookups and alerts carry on', async () => {
  await put('role', 'dba', [{ key: 'tab:governance', on: false }, { key: 'page:hex:drift', on: true }]);
  const m = await navOf(morgan);
  assert.ok(!groupsIn(m).includes('GOVERNANCE'));
  assert.equal(m.find((a) => a.id === 'hex').pages.drift.off, true, 'the tab beats the page');
  assert.equal((await morgan.call('GET', '/api/monitor/drift')).status, 403);
  assert.equal((await morgan.call('GET', '/api/monitor/incidents')).status, 200, 'incidents are shared, never closed');
  assert.ok(groupsIn(await navOf(priya)).includes('GOVERNANCE'), 'analysts keep it');
  // a section: Monitoring setup off for DBAs leaves the rest of their tabs
  await put('role', 'dba', [{ key: 'group:hex:MONITORING SETUP', on: false }]);
  assert.ok(!groupsIn(await navOf(morgan)).includes('MONITORING SETUP'));
  assert.equal((await morgan.call('GET', '/api/monitor/rules')).status, 403);
  await put('role', 'dba', [{ key: 'tab:governance', on: null }, { key: 'page:hex:drift', on: null }, { key: 'group:hex:MONITORING SETUP', on: null }]);
  assert.equal((await morgan.call('GET', '/api/monitor/rules')).status, 200);
});

test('admins can’t lock themselves out: the Admin tab, its first section and this page stay on for admins', async () => {
  await put('all', '', [{ key: 'tab:admin', on: false }, { key: 'page:admin:users', on: false }]);
  const a = await navOf(alex);
  assert.ok(pagesIn(a, 'admin').includes('features'));
  assert.ok(!pagesIn(a, 'admin').includes('users'), 'other pages can still be switched off for admins');
  assert.equal((await alex.call('GET', '/api/admin/users')).status, 403);
  assert.ok(!groupsIn(await navOf(morgan)).includes('MONITORING SETUP'), 'DBAs lose their part of the Admin tab');
  assert.equal((await alex.call('GET', '/api/admin/features')).status, 200);
  await put('all', '', [{ key: 'tab:admin', on: null }, { key: 'page:admin:users', on: null }]);
  assert.ok(groupsIn(await navOf(morgan)).includes('MONITORING SETUP'));
});
