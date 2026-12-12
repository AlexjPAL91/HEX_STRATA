import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, signIn } from './helpers.js';

let app, alex, priya, diego;
before(async () => { ({ app } = await setup()); alex = await signIn(app, 'alex.jackson@strata.example'); priya = await signIn(app, 'priya.raman@strata.example'); diego = await signIn(app, 'diego.alvarez@strata.example'); });
after(async () => { await app.close(); (await import('../src/db.js')).pool.end(); });

test('health check and sign-in', async () => {
  const h = (await app.inject('/api/health')).json();
  assert.equal(h.app, 'strata');
  const bad = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'alex.jackson@strata.example', password: 'wrong-password-123' } });
  assert.equal(bad.statusCode, 401);
  assert.equal((await app.inject('/api/me')).statusCode, 401, 'signed out cannot read /api/me');
  const invited = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'kenji.watanabe@strata.example', password: 'anything-at-all-1' } });
  assert.equal(invited.statusCode, 401, 'invited people have no password yet');
});

test('changes need the request header', async () => {
  const r = await app.inject({ method: 'PUT', url: '/api/me/preferences', payload: { mode: 'dark' }, headers: { cookie: alex.cookie } });
  assert.equal(r.statusCode, 400);
});

test('only Strata and Admin: each person sees Strata, admins also Admin', async () => {
  const a = (await alex.call('GET', '/api/me')).json;
  assert.deepEqual(a.areas.map((x) => x.id), ['paldb', 'admin']);
  assert.equal(a.areas[0].name, 'Strata');
  assert.equal(a.access.paldb, 'dba');
  const nav = a.areas[0].nav.map(([g]) => g);
  assert.deepEqual(nav, ['ESTATE', 'THIS APP’S DATABASE', 'GOVERNANCE', 'YOU']);
  assert.ok(a.areas[1].nav.flatMap(([, i]) => i).some(([id]) => id === 'look'), 'Appearance is in Admin');
  const p = (await priya.call('GET', '/api/me')).json;
  assert.deepEqual(p.areas.map((x) => x.id), ['paldb']);
  assert.equal(p.access.paldb, 'analyst');
  assert.equal((await priya.call('GET', '/api/admin/users')).status, 403);
  for (const gone of ['/api/treasury/flow', '/api/vault/documents', '/api/cadence/projects', '/api/core/scorecards']) assert.equal((await alex.call('GET', gone)).status, 404, gone);
});

test('admin: invite, give a Strata role, groups, activity', async () => {
  const inv = await alex.call('POST', '/api/admin/users', { email: 'new.person@strata.example', name: 'New Person', title: 'Analyst' });
  assert.equal(inv.status, 200);
  const token = new URL(inv.json.inviteLink).searchParams.get('token');
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/set-password', payload: { token, password: 'short' } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/set-password', payload: { token, password: 'a-good-long-passphrase-9' } })).statusCode, 200);
  const np = await signIn(app, 'new.person@strata.example', 'a-good-long-passphrase-9');
  assert.deepEqual((await np.call('GET', '/api/me')).json.areas.map((x) => x.id), [], 'no role yet, nothing to open');
  assert.equal((await np.call('GET', '/api/strata/estate')).status, 403);
  assert.equal((await alex.call('PUT', `/api/admin/access/${inv.json.id}/paldb`, { role: 'boss' })).status, 400, 'unknown role');
  assert.equal((await alex.call('PUT', `/api/admin/access/${inv.json.id}/paldb`, { role: 'viewer' })).status, 200);
  assert.deepEqual((await np.call('GET', '/api/me')).json.areas.map((x) => x.id), ['paldb']);
  assert.equal((await np.call('GET', '/api/strata/estate')).status, 200);
  const g = await alex.call('POST', '/api/admin/groups', { name: 'Test group', members: [inv.json.id] });
  assert.equal(g.status, 200);
  assert.ok((await alex.call('GET', '/api/admin/activity?action=access')).json.some((x) => x.action === 'Gave access'));
  assert.equal((await alex.call('PATCH', `/api/admin/users/${inv.json.id}`, { status: 'suspended' })).status, 200);
  assert.equal((await np.call('GET', '/api/me')).status, 401, 'suspension ends sessions');
});

test('preferences, notifications, reports and import targets are Strata’s own', async () => {
  assert.equal((await alex.call('PUT', '/api/me/preferences', { mode: 'dark', scheme: 'harbour' })).status, 200);
  assert.equal((await alex.call('PUT', '/api/me/preferences', { mode: 'neon' })).status, 400);
  assert.equal((await alex.call('GET', '/api/me')).json.prefs.mode, 'dark');
  assert.ok((await alex.call('GET', '/api/notifications')).json.some((n) => n.app === 'Strata'));
  const lib = (await alex.call('GET', '/api/reports/library')).json;
  assert.ok(JSON.stringify(lib).includes('str_dbestate'));
  assert.ok(!JSON.stringify(lib).includes('trs_'));
  const targets = (await alex.call('GET', '/api/import/targets')).json;
  assert.ok(targets.length && targets.every((t) => t.area === 'paldb'), 'imports go into Strata lists');
  assert.ok((await alex.call('GET', '/api/automations/meta')).json.templates.every((t) => !t.trigger.dataset || t.trigger.dataset.startsWith('str_')));
  assert.equal((await diego.call('GET', '/api/strata/map')).status, 403, 'viewers can’t read Strata’s own database');
});
