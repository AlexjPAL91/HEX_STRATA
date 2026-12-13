// Sample monitoring: five pretend databases with history, problems, topology and query history, kept live by a simulator.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, signIn } from './helpers.js';

let app, alex, morgan, diego, db;
before(async () => {
  ({ app } = await setup());
  db = await import('../src/db.js');
  alex = await signIn(app, 'alex.jackson@strata.example');
  morgan = await signIn(app, 'morgan.lee@strata.example');
  diego = await signIn(app, 'diego.alvarez@strata.example');
});
after(async () => { await app.close(); await db.pool.end(); });

test('only admins load sample monitoring; it loads in the background and reports when ready', async () => {
  assert.equal((await morgan.call('POST', '/api/monitor/sample')).status, 403);
  const r = await alex.call('POST', '/api/monitor/sample');
  assert.equal(r.status, 202);
  for (let i = 0; i < 120 && (await alex.call('GET', '/api/monitor/meta')).json.sample.state !== 'ready'; i++) await new Promise((x) => setTimeout(x, 500));
  const meta = (await alex.call('GET', '/api/monitor/meta')).json;
  assert.equal(meta.sample.state, 'ready', JSON.stringify(meta.sample));
});

test('five sample databases with a week of history, problems with causes, and no notifications', async () => {
  const ov = (await diego.call('GET', '/api/monitor/overview')).json;
  const names = ov.targets.map((t) => t.name).sort();
  assert.deepEqual(names, ['Axis app (sample)', 'billing-pg', 'gtp-prod', 'gtp-replica', 'inventory-pg', 'orders-prod', 'orders-replica']);
  assert.ok(ov.targets.every((t) => t.sample && t.state === 'up'));
  const op = ov.targets.find((t) => t.name === 'orders-prod');
  const s = (await diego.call('GET', `/api/monitor/targets/${op.id}/series?metrics=tps,db_load&range=7d`)).json;
  assert.ok(s.series.tps.length > 100, 'a week of readings');
  assert.ok(s.bands.tps?.length > 0, 'and a learned normal');
  const probs = (await diego.call('GET', '/api/monitor/problems?status=all')).json;
  assert.ok(probs.items.some((p) => p.target.name === 'orders-prod' && /inventory-sync/.test(p.cause)), 'lock storms traced to the batch');
  assert.ok(probs.items.some((p) => p.target.name === 'billing-pg'), 'billing slow-downs');
  assert.equal((await db.one("SELECT count(*)::int AS n FROM notifications WHERE link LIKE '/hex/incidents/%'")).n, 0, 'samples notify nobody');
});

test('topology joins the primary to its replica, with the apps on each', async () => {
  const T = (await diego.call('GET', '/api/monitor/topology')).json;
  const id = (n) => T.nodes.find((x) => x.name === n)?.id;
  assert.ok(T.links.some((l) => l.kind === 'replication' && l.from === id('orders-prod') && l.to === id('orders-replica')));
  assert.ok(T.links.some((l) => l.kind === 'conn' && l.from === 'app:orders-api' && l.to === id('orders-prod')));
  assert.ok(T.links.some((l) => l.kind === 'pipeline' && /orders-prod → PAL_DW/.test(l.name)), 'the pipeline the samples added');
});

test('query history flags the query that got slower; live checks keep the samples moving', async () => {
  const bp = (await diego.call('GET', '/api/monitor/overview')).json.targets.find((t) => t.name === 'billing-pg');
  const Q = (await morgan.call('GET', `/api/monitor/targets/${bp.id}/queries`)).json;
  const slow = Q.items.find((x) => /FROM payments p JOIN invoices/.test(x.query));
  assert.ok(slow?.slower > 2, JSON.stringify(slow));
  const before = (await db.one('SELECT last_poll FROM mon_targets WHERE id = $1', [bp.id])).last_poll;
  await db.q("UPDATE mon_targets SET last_poll = now() - interval '5 minutes' WHERE mode = 'sample'");
  const { tick } = await import('../src/monitor/index.js');
  assert.match(await tick(), /Checked 7 databases/);
  assert.ok((await db.one('SELECT last_poll FROM mon_targets WHERE id = $1', [bp.id])).last_poll > before);
});

test('wave 1 visuals: fleet heatmap, response-time spread, capacity forecast, incident calendar and events', async () => {
  const F = (await diego.call('GET', '/api/monitor/fleet')).json;
  assert.deepEqual(F.columns.map((c) => c.metric), ['db_load', 'response_ms', 'connections_pct', 'tps', 'cache_hit_pct', 'blocked_sessions', 'longest_query_sec', 'replication_lag_sec']);
  const row = F.rows.find((r) => r.name === 'orders-prod');
  assert.ok(row.cells.find((c) => c.metric === 'tps').normal, 'cells carry their normal range');
  assert.ok(row.cells.every((c) => c.v === null || c.z === null || c.z >= 0));
  const op = row.id, bp = F.rows.find((r) => r.name === 'billing-pg').id;
  const L = (await diego.call('GET', `/api/monitor/targets/${bp}/latency?range=24h`)).json;
  assert.equal(L.edges.length, 10); assert.ok(L.cols.length > 20 && L.cols[0].counts.length === 11);
  assert.ok(L.cols.some((c) => c.counts[7] > 0), 'the full-table reads show up around 100–300 ms');
  const C = (await diego.call('GET', `/api/monitor/targets/${op}/capacity`)).json;
  assert.equal(C.limitGb, 800);
  assert.ok(C.perDay > 1.5 * 1024 ** 3 && C.perDay < 2.1 * 1024 ** 3, `about 1.8 GB a day: ${C.perDay}`);
  assert.ok(C.daysToFull > 80 && C.daysToFull < 100, `about 89 days: ${C.daysToFull}`);
  const cal = (await diego.call('GET', '/api/monitor/incidents/calendar')).json;
  assert.ok(cal.items.length >= 1 && cal.items.some((d) => d.warning > 0));
  const day = cal.items[cal.items.length - 1].d;
  assert.ok((await diego.call('GET', `/api/monitor/incidents?status=all&day=${day}`)).json.items.length > 0, 'filter by day');
  const ev = (await diego.call('GET', `/api/monitor/events?target=${bp}`)).json;
  assert.ok(ev.some((e) => e.kind === 'deploy' && /billing-service/.test(e.title)) && ev.some((e) => e.targetId === null), 'its own events and the estate-wide ones');
  assert.equal((await diego.call('POST', '/api/monitor/events', { kind: 'deploy', title: 'x' })).status, 403);
  const added = (await morgan.call('POST', '/api/monitor/events', { targetId: bp, kind: 'config', title: 'max_connections 200 → 300' })).json;
  assert.ok(added.id);
  // Hex notices a restart by itself
  await db.q("UPDATE mon_snapshots SET data = jsonb_set(data, '{started}', '\"2020-01-01T00:00:00Z\"') WHERE target_id = $1 AND kind = 'info'", [bp]);
  await db.q("UPDATE mon_targets SET last_poll = now() - interval '5 minutes' WHERE id = $1", [bp]);
  await morgan.call('POST', `/api/monitor/targets/${bp}/poll`);
  assert.ok((await diego.call('GET', `/api/monitor/events?target=${bp}`)).json.some((e) => e.kind === 'restart' && e.source === 'hex'));
});

test('sample agents: what each does, host readings, and the database logs they read', async () => {
  const A = (await diego.call('GET', '/api/monitor/agents')).json.items;
  assert.deepEqual(A.map((a) => a.name), ['gtp-dc1', 'orders-db01', 'orders-db02', 'plant-historian', 'treasury-office', 'warehouse-01']);
  const byName = Object.fromEntries(A.map((a) => [a.name, a]));
  assert.equal(byName['orders-db01'].status, 'online'); assert.equal(byName['plant-historian'].status, 'offline');
  assert.equal(byName['warehouse-01'].outdated, true, 'an older agent version is flagged');
  assert.deepEqual(byName['orders-db01'].targets.map((t) => t.name), ['orders-prod']);
  assert.equal(byName['warehouse-01'].reported.logs[0].format, 'csv');
  const one = (await diego.call('GET', `/api/monitor/agents/${byName['orders-db01'].id}`)).json;
  assert.ok(one.hostSeries.cpu.length > 100 && one.hostSeries.disk.length > 100, 'a day of host readings');
  assert.ok(one.logs24h.errors > 50 && one.activity.some((x) => x.kind === 'token'));
  const quiet = (await diego.call('GET', `/api/monitor/agents/${byName['plant-historian'].id}`)).json;
  assert.ok(quiet.activity.some((x) => /plant-mes/.test(x.message)), 'it says why its databases aren’t monitored');
  // the warehouse server's disk is over 90%: the host rule fired, and the scanner's failed sign-ins are in the log
  const inv = (await diego.call('GET', '/api/monitor/targets')).json.find((t) => t.name === 'inventory-pg');
  const s = (await diego.call('GET', `/api/monitor/targets/${inv.id}/series?metrics=host_disk_pct&range=24h`)).json;
  assert.ok(s.series.host_disk_pct.at(-1)[1] > 90);
  assert.ok(await db.one("SELECT 1 AS x FROM mon_incidents WHERE target_id = $1 AND metric = 'host_disk_pct' AND status <> 'resolved'", [inv.id]), 'the disk incident is already open');
  const L = (await diego.call('GET', `/api/monitor/targets/${inv.id}/logs?level=errors`)).json;
  assert.equal(L.hasAgent, true);
  assert.equal(L.top[0].pattern, 'password authentication failed for user "…"');
  const op = (await diego.call('GET', '/api/monitor/targets')).json.find((t) => t.name === 'orders-prod');
  const S = (await diego.call('GET', `/api/monitor/targets/${op.id}/logs?level=SLOW&range=24h`)).json;
  assert.ok(S.items.some((x) => /archived/.test(x.message) && x.durationMs >= 55000), 'the storm’s batch update is the slow statement');
  // live checks keep the agent current
  await db.q('UPDATE mon_targets SET last_poll = now() - interval \'5 minutes\' WHERE id = $1', [op.id]);
  await morgan.call('POST', `/api/monitor/targets/${op.id}/poll`);
  const after = (await diego.call('GET', `/api/monitor/agents/${byName['orders-db01'].id}`)).json;
  assert.ok(new Date(after.lastSeen) >= new Date(one.lastSeen) && after.host.cpuPct > 0);
});

test('removing the samples takes away everything they added', async () => {
  const r = (await alex.call('DELETE', '/api/monitor/sample')).json;
  assert.equal(r.removed, 7);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM mon_targets")).n, 0);
  assert.equal(await db.one("SELECT 1 FROM str_dbestate WHERE database = 'orders-prod'"), null);
  assert.equal(await db.one("SELECT 1 FROM str_dbpipes WHERE pipeline = 'orders-prod → PAL_DW'"), null);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM mon_problems")).n, 0);
  assert.equal((await db.one("SELECT count(*)::int AS n FROM mon_events")).n, 0, 'sample and per-database events go too');
  assert.equal((await db.one("SELECT count(*)::int AS n FROM mon_agents WHERE sample")).n, 0, 'and the sample agents');
});
