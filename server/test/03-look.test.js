import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, signIn } from './helpers.js';

let app, alex, priya;
before(async () => { ({ app } = await setup()); alex = await signIn(app, 'alex.jackson@strata.example'); priya = await signIn(app, 'priya.raman@strata.example'); });
after(async () => { await app.close(); (await import('../src/db.js')).pool.end(); });

const LOGO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('the look has defaults and is readable before sign-in', async () => {
  const l = (await app.inject('/api/look')).json();
  assert.equal(l.brand.name, 'Strata');
  assert.equal(l.estate.style, 'iso');
  assert.equal(l.tables.style, 'cards');
  assert.equal(l.dashboard.sections.length, 7);
});

test('admins change it for everyone; others cannot; bad values are refused', async () => {
  const look = (await alex.call('GET', '/api/look')).json;
  const next = { ...look, brand: { ...look.brand, name: 'PAL Data', logo: LOGO, scheme: 'custom', accent: '#0E7C66', mode: 'dark' },
    estate: { ...look.estate, style: 'network', colourBy: 'platform', canvas: 'light' }, tables: { style: 'diagram', columns: 3, links: 'curved' },
    dashboard: { ...look.dashboard, tiles: 'strip', chart: 'rings', columns: 1, sections: [...look.dashboard.sections].reverse().map((s) => ({ ...s, on: s.id !== 'recent' })) } };
  assert.equal((await priya.call('PUT', '/api/admin/look', next)).status, 403);
  const saved = await alex.call('PUT', '/api/admin/look', next);
  assert.equal(saved.status, 200);
  const pub = (await app.inject('/api/look')).json();
  assert.equal(pub.brand.name, 'PAL Data'); assert.equal(pub.brand.accent, '#0E7C66'); assert.equal(pub.estate.style, 'network'); assert.equal(pub.tables.style, 'diagram');
  assert.equal(pub.dashboard.sections[0].id, 'pages'); assert.equal(pub.dashboard.sections.find((s) => s.id === 'recent').on, false);
  for (const bad of [{ ...next, estate: { ...next.estate, style: 'pie' } }, { ...next, brand: { ...next.brand, accent: 'red' } }, { ...next, brand: { ...next.brand, logo: 'javascript:alert(1)' } },
    { ...next, dashboard: { ...next.dashboard, sections: next.dashboard.sections.slice(1) } }, { ...next, tables: { ...next.tables, columns: 99 } }, { ...next, extra: 1 }])
    assert.equal((await alex.call('PUT', '/api/admin/look', bad)).status, 400);
  assert.ok((await alex.call('GET', '/api/admin/activity')).json.some((a) => a.action === 'Changed the appearance'));
  const reset = (await alex.call('DELETE', '/api/admin/look')).json;
  assert.equal(reset.brand.name, 'Strata'); assert.equal(reset.estate.style, 'iso');
});
