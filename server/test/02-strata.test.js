import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, signIn } from './helpers.js';

let app, alex, priya, diego;
before(async () => {
  ({ app } = await setup());
  alex = await signIn(app, 'alex.jackson@strata.example'); priya = await signIn(app, 'priya.raman@strata.example'); diego = await signIn(app, 'diego.alvarez@strata.example');
});
after(async () => { await app.close(); (await import('../src/db.js')).pool.end(); });

test('Strata pages are in the menu, and its own database is only for analysts, DBAs and admins', async () => {
  const me = (await alex.call('GET', '/api/me')).json, s = me.areas.find((a) => a.id === 'paldb');
  assert.deepEqual(s.nav.find((g) => g[0] === 'THIS APP’S DATABASE')[1].map((i) => i[0]), ['dbHealth', 'dbSchema', 'dbChecks', 'dbJobs']);
  assert.equal(s.pages.db.component, 'StrataBedrock');
  const v = await diego.call('GET', '/api/strata/map');
  assert.equal(v.status, 403); assert.match(v.json.error, /analysts and DBAs/);
  assert.equal((await priya.call('GET', '/api/strata/map')).status, 200, 'analyst');
});

test('table map of Strata’s own database: every table, its area, keys and real foreign-key links', async () => {
  const m = (await alex.call('GET', '/api/strata/map')).json;
  const { many, one } = await import('../src/db.js');
  const n = (await many("SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public'"))[0].n;
  assert.equal(m.tables.length, n, 'every table');
  const t = (x) => m.tables.find((y) => y.name === x);
  assert.equal(t('users').area, 'platform'); assert.equal(t('str_dbestate').area, 'paldb'); assert.equal(t('strata_catalogs').area, 'platform');
  assert.ok(!m.tables.some((x) => /^(trs_|cad_|doc_)/.test(x.name)), 'nothing from Axis’s other areas');
  assert.deepEqual(t('str_dbestate').pk, ['id']);
  assert.ok(m.links.some((l) => l.from === 'notifications' && l.to === 'users'));
  assert.equal(t('str_dbestate').rows, (await one('SELECT count(*)::int AS n FROM str_dbestate')).n);
  assert.equal(t('str_dbestate').page.link, '/paldb/dbEstate');
  assert.deepEqual(m.hiddenTargets, ['users', 'import_jobs', 'files']);
  const peek = (await alex.call('GET', '/api/strata/tables/users/sample')).json;
  assert.ok(peek.masked.includes('password_hash'));
  assert.ok(peek.rows.every((r) => r.password_hash === null || r.password_hash === '•••'), 'secrets masked');
});

test('database health, growth snapshot and data checks', async () => {
  const h = (await alex.call('GET', '/api/strata/health')).json;
  assert.ok(h.server.size > 0 && h.server.maxConns > 0 && h.server.version.startsWith('PostgreSQL'));
  assert.equal(h.totals.tables, h.tables.length);
  assert.equal(h.tables.find((t) => t.name === 'str_dbpipes').link, '/paldb/dbPipes');
  const { snapshotStats } = await import('../src/modules/strata/catalog.js');
  assert.match(await snapshotStats(), /tables recorded/);
  assert.equal((await alex.call('GET', '/api/strata/health')).json.growth.history.length, 1);
  // plant a duplicate database name, then check
  const ds = (await alex.call('GET', '/api/datasets/str_dbestate')).json, k = ds.columns[0].key, first = ds.rows[0][k];
  assert.equal((await alex.call('POST', '/api/datasets/str_dbestate/rows', { values: { [k]: first } })).status, 200);
  const c = (await alex.call('GET', '/api/strata/checks')).json, by = (id) => c.find((x) => x.id === id);
  assert.ok(by('dupes').items.some((i) => i.label === first && /Strata/.test(i.detail)));
  assert.ok(by('workflow'));
  assert.equal(by('no-key').count, 0, 'every table has a primary key');
});

test('jobs are recorded, and the change log lists migrations and rule changes', async () => {
  const { registerJob, runJob } = await import('../src/core/jobs.js');
  await registerJob('Test job', 'Testing', 'Every 60 s', 60);
  assert.equal((await runJob('Test job', async () => 0)).result, 'Nothing due');
  assert.equal((await runJob('Test job', async () => 3)).result, '3 done');
  assert.equal((await runJob('Test job', async () => { throw new Error('bank SFTP refused the key'); })).ok, false);
  const j = (await alex.call('GET', '/api/strata/jobs')).json, tj = j.jobs.find((x) => x.name === 'Test job');
  assert.equal(tj.runs, 3); assert.equal(tj.failures, 1); assert.equal(tj.ok, false);
  assert.equal(tj.recent.length, 2, 'quiet runs are not kept');
  assert.ok(j.log.some((x) => x.kind === 'structure' && /strata database/i.test(x.what)));
  assert.ok((await alex.call('GET', '/api/strata/jobs?kind=structure')).json.log.every((x) => x.kind === 'structure'));
  assert.ok((await alex.call('GET', '/api/strata/checks')).json.find((x) => x.id === 'jobs').items.some((i) => i.label === 'Test job'));
});

test('estate map: databases by place, pipelines between them, backups and catalogs', async () => {
  const e = (await alex.call('GET', '/api/strata/estate')).json;
  const db = (x) => e.databases.find((d) => d.name === x);
  assert.equal(db('MES Monterrey').zone, 'On premises'); assert.equal(db('PAL_DW').zone, 'AWS'); assert.equal(db('S4P').zone, 'Azure');
  assert.equal(db('MES Monterrey').tone, 'bad'); assert.equal(db('MES Monterrey').backup.tone, 'bad');
  assert.equal(db('EBSPRD').sizeBytes, Math.round(4.8 * 1024 ** 4));
  assert.equal(db('Strata app').catalog.source, 'live'); assert.equal(db('Axis app').catalog, null); assert.equal(db('EBSPRD').catalog.source, 'sample');
  const p = e.pipelines.find((x) => x.name === 'MES Monterrey → PAL_DW');
  assert.deepEqual([p.from, p.to, p.tone], [{ db: 'MES Monterrey' }, { db: 'PAL_DW' }, 'bad']);
  assert.ok(e.pipelines.find((x) => /Nexus/.test(x.name)).both);
  assert.ok(e.externals.some((x) => x.name === 'Workday'));
  // a database added on the Databases page appears on the map at once
  const { q } = await import('../src/db.js');
  await q(`INSERT INTO str_dbestate (database, platform, runs, size, where_, status) VALUES ('Quality LIMS', 'PostgreSQL 16', 'Lab results', '90 GB', 'Google Cloud', 'Healthy')`);
  const e2 = (await alex.call('GET', '/api/strata/estate')).json;
  assert.equal(e2.databases.find((d) => d.name === 'Quality LIMS').zone, 'Google Cloud');
  assert.ok(e2.zones.some((z) => z.name === 'Google Cloud'));
  // a viewer sees the estate and other databases' table maps, but not the live Axis one
  assert.equal((await diego.call('GET', '/api/strata/estate')).status, 200);
  const ebs = await diego.call('GET', '/api/strata/map?db=EBSPRD');
  assert.equal(ebs.status, 200); assert.equal(ebs.json.source, 'sample');
  assert.ok(ebs.json.areas.some((a) => a.id === 'AP')); assert.ok(ebs.json.links.some((l) => l.from === 'AP_INVOICES_ALL' && l.to === 'AP_SUPPLIERS'));
  assert.ok(ebs.json.links.some((l) => l.kind === 'lookup'));
  assert.equal((await diego.call('GET', '/api/strata/map?db=Strata%20app')).status, 403, 'its own live database');
  assert.equal((await diego.call('GET', '/api/strata/map?db=Axis%20app')).json.source, null, 'another Postgres, no catalog yet');
  assert.equal((await diego.call('GET', '/api/strata/map?db=Nope')).status, 404);
  const lims = (await alex.call('GET', '/api/strata/map?db=Quality%20LIMS')).json;
  assert.equal(lims.source, null); assert.equal(lims.tables.length, 0);
});

test('loading a catalog: only DBAs, from the catalog query result, and it replaces the sample', async () => {
  const csv = ['table_schema,table_name,column_name,data_type,is_nullable,is_pk,ref_schema,ref_table,ref_column,row_count,size_bytes',
    'lab,samples,id,integer,NO,t,,,,1200,65536', 'lab,samples,batch_id,integer,YES,f,lab,batches,id,1200,65536',
    'lab,batches,id,integer,NO,t,,,,40,8192', 'lab,batches,plant,text,YES,f,,,,40,8192',
    'lab,results,sample_id,integer,NO,t,lab,samples,id,9000,1048576', 'lab,results,test,text,NO,t,,,,9000,1048576'].join('\n');
  assert.equal((await diego.call('POST', '/api/strata/estate/catalog', { database: 'Quality LIMS', text: csv })).status, 403, 'viewer');
  assert.equal((await priya.call('POST', '/api/strata/estate/catalog', { database: 'Quality LIMS', text: csv })).status, 403, 'analyst');
  const r = (await alex.call('POST', '/api/strata/estate/catalog', { database: 'Quality LIMS', text: csv })).json;
  assert.deepEqual(r, { tables: 3, columns: 6, links: 2 });
  const m = (await alex.call('GET', '/api/strata/map?db=Quality%20LIMS')).json;
  assert.equal(m.source, 'loaded'); assert.equal(m.loadedBy, 'Alex Jackson');
  assert.deepEqual(m.tables.find((t) => t.name === 'results').pk, ['sample_id', 'test']);
  assert.ok(m.links.some((l) => l.from === 'samples' && l.to === 'batches' && l.kind === 'fk'));
  assert.equal((await alex.call('GET', '/api/strata/estate')).json.databases.find((d) => d.name === 'Quality LIMS').catalog.tables, 3);
  assert.match((await alex.call('POST', '/api/strata/estate/catalog', { database: 'Quality LIMS', text: 'a,b\n1,2' })).json.error, /table_schema/);
  assert.equal((await alex.call('POST', '/api/strata/estate/catalog', { database: 'Strata app', text: csv })).status, 403, 'Strata’s own database is read live');
  // JSON works too, and loading again replaces it
  const json = JSON.stringify([{ table_schema: 'telemetry', table_name: 'readings', column_name: '_id', data_type: 'ObjectId', is_pk: true }]);
  assert.equal((await alex.call('POST', '/api/strata/estate/catalog', { database: 'IoT telemetry', text: json })).json.tables, 1);
  assert.equal((await alex.call('GET', '/api/strata/map?db=IoT%20telemetry')).json.tables.length, 1);
  await alex.call('DELETE', '/api/strata/estate/catalog?db=IoT%20telemetry');
  assert.equal((await alex.call('GET', '/api/strata/map?db=IoT%20telemetry')).json.source, 'sample', 'back to the sample');
});
