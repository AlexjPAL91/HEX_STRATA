// Captures what the web app needs from a running Strata (signed in as the sample admin) into web/src/demo/snapshot.json,
// so the demo build can be opened from a file and navigated without a server.
// Usage: node web/demo/capture.mjs http://localhost:8091
import fs from 'node:fs';
const base = process.argv[2] || 'http://localhost:8080';
const login = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'alex.jackson@strata.example', password: process.env.SEED_PASSWORD || 'Strata-demo-2026!' }) });
const cookie = login.headers.get('set-cookie').split(';')[0];
const H = { cookie, 'x-axis-csrf': '1', 'Content-Type': 'application/json' };
const get = async (u) => { const r = await fetch(base + u, { headers: H }); if (!r.ok) throw new Error(u + ' ' + r.status); return r.json(); };
const post = async (u, b = {}) => { const r = await fetch(base + u, { method: 'POST', headers: H, body: JSON.stringify(b) }); if (!r.ok) throw new Error(u + ' ' + r.status + ' ' + (await r.text())); return r.json(); };
const S = { get: {}, boards: {}, runs: {}, runIndex: {} };
const keep = async (u) => { S.get[u] = await get(u); return S.get[u]; };

// a little history so the reporting page has something to show
const groups = await get('/api/admin/groups');
const dbas = groups.find((g) => g.name === 'DBAs');
await post('/api/reports/schedules', { kind: 'pack', target: 'paldb', freq: 'weekly', day: 'monday', time_of_day: '07:00', dest_kind: 'group', dest_target: dbas.id, format: 'pdf' });
await post('/api/reports/schedules', { kind: 'single', target: 'str_dbbackups', freq: 'daily', day: '', time_of_day: '06:30', dest_kind: 'module', dest_target: 'paldb', format: 'xlsx' });

const me = await keep('/api/me');
await keep('/api/look');
await keep('/api/modules/paldb/summary');
for (const u of ['/api/automations/meta', '/api/automations', '/api/workflows', '/api/forms', '/api/notifications', '/api/admin/users', '/api/admin/groups', '/api/admin/modules', '/api/admin/activity', '/api/admin/microsoft',
  '/api/reports/library', '/api/reports/schedules', '/api/import/formats', '/api/import/targets', '/api/import/jobs', '/api/import/templates']) await keep(u);
for (const u of ['/api/strata/estate', '/api/strata/catalog-queries', '/api/strata/map', '/api/strata/health', '/api/strata/checks', '/api/strata/jobs?kind=all', '/api/strata/jobs?kind=structure', '/api/strata/jobs?kind=rules', '/api/strata/jobs?kind=access', '/api/strata/jobs?kind=data']) await keep(u);
for (const d of S.get['/api/strata/estate'].databases) if (!/^strata\b/i.test(d.name)) await keep(`/api/strata/map?db=${encodeURIComponent(d.name)}`);
for (const t of S.get['/api/strata/map'].tables) if (t.rows && t.rows < 5000 && !/^(sessions|password_tokens|sso_states)$/.test(t.name)) { try { await keep(`/api/strata/tables/${t.name}/sample`); } catch { /* skipped */ } }
const lib = S.get['/api/reports/library'];
for (const r of lib.reports) await keep(`/api/datasets/${r.key}`);
for (const a of me.areas) if (lib.reports.some((r) => r.area === a.id)) S.runIndex[`pack:${a.id}`] = (await post('/api/reports/run', { kind: 'pack', target: a.id })).id;
for (const r of lib.reports) S.runIndex[`single:${r.key}`] = (await post('/api/reports/run', { kind: 'single', target: r.key })).id;
for (const id of Object.values(S.runIndex)) S.runs[id] = await get(`/api/reports/runs/${id}`);
S.get['/api/reports/runs'] = (await get('/api/reports/runs')).filter((r) => !Object.values(S.runIndex).includes(r.id) || r.name === 'Strata pack').slice(0, 6);
S.capturedAt = new Date().toISOString();
fs.mkdirSync(new URL('../src/demo/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../src/demo/snapshot.json', import.meta.url), JSON.stringify(S));
console.log('captured', Object.keys(S.get).length, 'pages of data,', Object.keys(S.runs).length, 'report runs');
