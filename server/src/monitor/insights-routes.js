// /api/monitor: database load, query intelligence, problems and the topology map.
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound, badRequest } from '../lib/errors.js';
import { open } from './secrets.js';
import { COLLECTORS, METRICS, fmt } from './index.js';
import { baselinesOf, normalAt, edgesOf, pickRoot, learnBaselines, touchProblem } from './insights.js';
import { WAIT_CLASSES } from './collectors/postgres.js';
import { config } from '../config.js';

export const RANGES = { '1h': [3600, 60], '6h': [6 * 3600, 300], '24h': [86400, 900], '7d': [7 * 86400, 3600], '14d': [14 * 86400, 7200] };
const id = (req) => Number(req.params.id) || 0;
const EPOCH = "TIMESTAMPTZ '2000-01-01'";

/** The normal band, [t, lo, hi], for each bucket of a series. */
export async function bandsFor(targetId, metrics, from, to, step) {
  const bl = await baselinesOf(targetId);
  const out = {};
  for (const m of metrics) {
    if (!bl[m]) continue;
    const pts = [];
    for (let t = Math.ceil(from / (step * 1000)) * step * 1000; t <= to; t += step * 1000) {
      const n = normalAt(bl, m, new Date(t), 2);
      if (n) pts.push([new Date(t), n.lo, n.hi]);
    }
    if (pts.length) out[m] = pts;
  }
  return out;
}

export default async function insightRoutes(app, { member, analyst, dba }) {
  /* ---- database load ---- */
  app.get('/api/monitor/targets/:id/load', { preHandler: member }, async (req) => {
    const b = parse(z.object({ range: z.enum(Object.keys(RANGES)).default('1h') }), req.query);
    const [span, step] = RANGES[b.range];
    const rows = await many(`SELECT date_bin(make_interval(secs => $2), a.at, ${EPOCH}) AS t, w.key AS wait, avg(w.value::float) AS v
      FROM mon_ash a, jsonb_each_text(a.waits) w WHERE a.target_id = $1 AND a.at > now() - make_interval(secs => $3) GROUP BY 1, 2 ORDER BY 1`, [id(req), step, span]);
    const by = new Map();
    for (const r of rows) { const k = r.t.toISOString(); if (!by.has(k)) by.set(k, { t: r.t, ...Object.fromEntries(WAIT_CLASSES.map((w) => [w, 0])) }); by.get(k)[r.wait] = r.v; }
    const to = Date.now(), from = to - span * 1000;
    const bands = await bandsFor(id(req), ['db_load'], from, to, step);
    return { range: b.range, step, from: new Date(from), to: new Date(to), waits: WAIT_CLASSES, points: [...by.values()], band: bands.db_load || [] };
  });

  app.get('/api/monitor/targets/:id/load/top', { preHandler: analyst }, async (req) => {
    const b = parse(z.object({ from: z.coerce.date(), to: z.coerce.date() }), req.query);
    const n = await one('SELECT count(*)::int AS n, avg(load) AS load FROM mon_ash WHERE target_id = $1 AND at BETWEEN $2 AND $3', [id(req), b.from, b.to]);
    if (!n.n) return { from: b.from, to: b.to, checks: 0, load: 0, waits: {}, items: [] };
    const waits = Object.fromEntries((await many(`SELECT w.key, sum(w.value::float) / $4 AS v FROM mon_ash a, jsonb_each_text(a.waits) w
      WHERE a.target_id = $1 AND a.at BETWEEN $2 AND $3 GROUP BY 1`, [id(req), b.from, b.to, n.n])).map((r) => [r.key, r.v]));
    const items = await many(`SELECT x->>'qid' AS qid, x->>'query' AS query, x->>'user' AS "user", x->>'app' AS app, x->>'wait' AS wait, sum((x->>'aas')::float) / $4 AS load
      FROM mon_ash a, jsonb_array_elements(a.top) x WHERE a.target_id = $1 AND a.at BETWEEN $2 AND $3 GROUP BY 1, 2, 3, 4, 5 ORDER BY 6 DESC LIMIT 25`, [id(req), b.from, b.to, n.n]);
    return { from: b.from, to: b.to, checks: n.n, load: n.load, waits, items };
  });

  /* ---- query intelligence ---- */
  app.get('/api/monitor/targets/:id/queries', { preHandler: analyst }, async (req) => {
    const t = id(req);
    // last 24 hours per query, the 7 days before as its normal, and an hourly trend of time per call
    const rows = await many(`WITH r AS (
        SELECT queryid, sum(calls)::bigint AS calls, sum(total_ms) AS ms, sum(rows)::bigint AS rows FROM mon_query_stats
        WHERE target_id = $1 AND bucket > now() - interval '24 hours' GROUP BY 1),
      p AS (
        SELECT queryid, sum(calls)::bigint AS calls, sum(total_ms) AS ms FROM mon_query_stats
        WHERE target_id = $1 AND bucket > now() - interval '8 days' AND bucket <= now() - interval '24 hours' GROUP BY 1)
      SELECT q.queryid, q.query, q.first_seen, q.plan_at IS NOT NULL AS has_plan, r.calls, r.ms, r.rows, p.calls AS pcalls, p.ms AS pms
      FROM r JOIN mon_queries q ON q.target_id = $1 AND q.queryid = r.queryid LEFT JOIN p ON p.queryid = r.queryid
      ORDER BY r.ms DESC LIMIT 100`, [t]);
    const ids = rows.map((r) => r.queryid);
    const spark = {};
    for (const s of await many(`SELECT queryid, date_bin('1 hour', bucket, ${EPOCH}) AS h, sum(total_ms) / nullif(sum(calls), 0) AS mean
      FROM mon_query_stats WHERE target_id = $1 AND queryid = ANY($2) AND bucket > now() - interval '24 hours' GROUP BY 1, 2 ORDER BY 2`, [t, ids])) (spark[s.queryid] ||= []).push(s.mean);
    const total = rows.reduce((n, r) => n + r.ms, 0) || 1;
    const items = rows.map((r) => {
      const mean = r.calls ? r.ms / r.calls : 0, pmean = r.pcalls ? r.pms / r.pcalls : null;
      const slower = pmean !== null && r.calls >= 20 && r.pcalls >= 20 && mean >= 2 * pmean && mean - pmean >= 5 ? mean / pmean : null;
      return { id: r.queryid, query: r.query, calls: Number(r.calls), totalMs: r.ms, share: r.ms / total, meanMs: mean, rows: Number(r.rows), before: pmean, slower,
        isNew: new Date(r.first_seen) > new Date(Date.now() - 86400e3) && !r.pcalls, hasPlan: r.has_plan, spark: spark[r.queryid] || [] };
    });
    return { window: '24h', items, regressions: items.filter((x) => x.slower).length };
  });

  app.get('/api/monitor/targets/:id/queries/:qid', { preHandler: analyst }, async (req) => {
    const b = parse(z.object({ range: z.enum(Object.keys(RANGES)).default('24h') }), req.query);
    const [span, step0] = RANGES[b.range];
    const step = Math.max(300, step0);
    const qr = await one('SELECT * FROM mon_queries WHERE target_id = $1 AND queryid = $2', [id(req), req.params.qid]);
    if (!qr) throw notFound('Hex hasn’t seen that query on this database.');
    const pts = await many(`SELECT date_bin(make_interval(secs => $3), bucket, ${EPOCH}) AS t, sum(calls)::bigint AS calls, sum(total_ms) AS ms, sum(rows)::bigint AS rows
      FROM mon_query_stats WHERE target_id = $1 AND queryid = $2 AND bucket > now() - make_interval(secs => $4) GROUP BY 1 ORDER BY 1`, [id(req), req.params.qid, step, span]);
    return { id: qr.queryid, query: qr.query, firstSeen: qr.first_seen, lastSeen: qr.last_seen, plan: qr.plan, planAt: qr.plan_at, step, from: new Date(Date.now() - span * 1000), to: new Date(),
      series: { meanMs: pts.map((p) => [p.t, p.calls ? p.ms / Number(p.calls) : null]), callsPerMin: pts.map((p) => [p.t, (Number(p.calls) * 60) / step]), rowsPerCall: pts.map((p) => [p.t, p.calls ? Number(p.rows) / Number(p.calls) : null]) } };
  });

  app.post('/api/monitor/targets/:id/queries/:qid/plan', { preHandler: analyst }, async (req) => {
    const t = await one('SELECT * FROM mon_targets WHERE id = $1', [id(req)]);
    const qr = await one('SELECT query FROM mon_queries WHERE target_id = $1 AND queryid = $2', [id(req), req.params.qid]);
    if (!t || !qr) throw notFound();
    const col = COLLECTORS[t.engine];
    if (!col?.explain) throw badRequest('Plans for this engine come later.');
    if (t.mode !== 'direct') throw badRequest('Hex can only fetch plans from databases it connects to directly.');
    let c;
    try {
      c = await col.connect(t, await open(t.secret));
      const plan = await col.explain(c, qr.query);
      await q('UPDATE mon_queries SET plan = $3, plan_at = now() WHERE target_id = $1 AND queryid = $2', [t.id, req.params.qid, JSON.stringify(plan)]);
      return { ok: true, plan, planAt: new Date() };
    } catch (e) {
      const msg = String(e.message || e);
      return { ok: false, error: /permission denied/i.test(msg) ? `The monitoring login can’t read the tables in this query (${msg}). To allow plans, run: GRANT pg_read_all_data TO hex_monitor;` : msg };
    } finally { if (c) await c.end().catch(() => {}); }
  });

  /* ---- problems ---- */
  const shapeProblem = (p) => ({ id: p.id, title: p.title, severity: p.severity, status: p.status, cause: p.cause, target: { id: p.target_id, name: p.target }, openedAt: p.opened_at,
    lastSeen: p.last_seen, resolvedAt: p.resolved_at, incidents: p.incidents ?? undefined, rootIncidentId: p.root_incident_id });
  app.get('/api/monitor/problems', { preHandler: member }, async (req) => {
    const b = parse(z.object({ status: z.enum(['open', 'resolved', 'all']).default('open'), target: z.coerce.number().int().optional() }), req.query);
    const rows = await many(`SELECT p.*, t.name AS target, (SELECT count(*)::int FROM mon_incidents i WHERE i.problem_id = p.id) AS incidents
      FROM mon_problems p JOIN mon_targets t ON t.id = p.target_id
      WHERE ($1 = 'all' OR p.status = $1) AND ($2::int IS NULL OR p.target_id = $2)
      ORDER BY CASE p.status WHEN 'open' THEN 0 ELSE 1 END, CASE p.severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, p.opened_at DESC LIMIT 200`, [b.status, b.target ?? null]);
    const counts = await one("SELECT count(*) FILTER (WHERE status = 'open')::int AS open, count(*) FILTER (WHERE status = 'resolved')::int AS resolved, count(*)::int AS all FROM mon_problems");
    return { counts, items: rows.map(shapeProblem) };
  });

  app.get('/api/monitor/problems/:id', { preHandler: member }, async (req) => {
    const p = await one('SELECT p.*, t.name AS target FROM mon_problems p JOIN mon_targets t ON t.id = p.target_id WHERE p.id = $1', [id(req)]);
    if (!p) throw notFound('There’s no problem with that number.');
    const incs = await many('SELECT * FROM mon_incidents WHERE problem_id = $1 ORDER BY opened_at, id', [p.id]);
    const root = pickRoot(incs);
    const from = new Date(new Date(p.opened_at).getTime() - 30 * 60e3), to = p.resolved_at ? new Date(new Date(p.resolved_at).getTime() + 30 * 60e3) : new Date();
    const metrics = [...new Set(incs.map((i) => i.metric))];
    const pts = await many('SELECT metric, at, value FROM mon_points WHERE target_id = $1 AND metric = ANY($2) AND at BETWEEN $3 AND $4 ORDER BY at', [p.target_id, metrics, from, to]);
    const series = Object.fromEntries(metrics.map((m) => [m, pts.filter((x) => x.metric === m).map((x) => [x.at, x.value])]));
    const span = to - from, step = Math.max(60, Math.round(span / 1000 / 120));
    const bands = await bandsFor(p.target_id, metrics, from.getTime(), to.getTime(), step);
    const load = await many(`SELECT date_bin(make_interval(secs => $4), a.at, ${EPOCH}) AS t, w.key AS wait, avg(w.value::float) AS v
      FROM mon_ash a, jsonb_each_text(a.waits) w WHERE a.target_id = $1 AND a.at BETWEEN $2 AND $3 GROUP BY 1, 2 ORDER BY 1`, [p.target_id, from, to, step]);
    const lp = new Map();
    for (const r of load) { const k = r.t.toISOString(); if (!lp.has(k)) lp.set(k, { t: r.t, ...Object.fromEntries(WAIT_CLASSES.map((w) => [w, 0])) }); lp.get(k)[r.wait] = r.v; }
    return {
      problem: shapeProblem(p), from, to, step, waits: WAIT_CLASSES, load: [...lp.values()], series, bands,
      rootId: root?.id ?? null, edges: edgesOf(incs),
      incidents: incs.map((i) => ({ id: i.id, title: i.title, metric: i.metric, metricName: METRICS[i.metric]?.name || i.metric, unit: METRICS[i.metric]?.unit, severity: i.severity,
        status: i.status, kind: i.kind, openedAt: i.opened_at, resolvedAt: i.resolved_at, lastSeen: i.last_seen, valueText: fmt(i.metric, i.value), peakText: fmt(i.metric, i.peak),
        threshold: i.kind === 'threshold' ? i.threshold : null, normal: i.normal, evidence: i.evidence })),
    };
  });

  app.post('/api/monitor/problems/:id/resolve', { preHandler: dba }, async (req) => {
    const p = await one('SELECT * FROM mon_problems WHERE id = $1', [id(req)]);
    if (!p) throw notFound();
    const live = await many("UPDATE mon_incidents SET status = 'resolved', resolved_at = now(), resolved_by = $2 WHERE problem_id = $1 AND status <> 'resolved' RETURNING id, rule_id, target_id", [p.id, req.user.id]);
    for (const i of live) {
      await q("INSERT INTO mon_incident_events (incident_id, user_id, kind, text) VALUES ($1, $2, 'resolved', 'Resolved with its problem')", [i.id, req.user.id]);
      if (i.rule_id) await q('DELETE FROM mon_rule_state WHERE rule_id = $1 AND target_id = $2', [i.rule_id, i.target_id]);
    }
    if (live.length) await touchProblem(live[0].id);
    else await q("UPDATE mon_problems SET status = 'resolved', resolved_at = coalesce(resolved_at, now()) WHERE id = $1", [p.id]);
    return { ok: true, resolved: live.length };
  });

  await visualRoutes(app, { member, analyst, dba });

  app.post('/api/monitor/baselines/learn', { preHandler: dba }, async () => ({ updated: await learnBaselines() }));

  /* ---- topology ---- */
  app.get('/api/monitor/topology', { preHandler: member }, async () => {
    const ts = await many(`SELECT t.id, t.name, t.engine, t.enabled, t.state, t.host, t.estate_id, e.database AS estate_name, e.where_ AS place
      FROM mon_targets t LEFT JOIN str_dbestate e ON e.id = t.estate_id ORDER BY t.name`);
    const ids = ts.map((t) => t.id);
    const snaps = await many("SELECT target_id, kind, data FROM mon_snapshots WHERE target_id = ANY($1) AND kind IN ('sessions', 'replication', 'info')", [ids]);
    const snap = (tid, k) => snaps.find((s) => s.target_id === tid && s.kind === k)?.data;
    const latest = await many(`SELECT DISTINCT ON (target_id, metric) target_id, metric, value FROM mon_points
      WHERE target_id = ANY($1) AND metric IN ('db_load', 'connections', 'tps', 'response_ms') AND at > now() - interval '1 hour' ORDER BY target_id, metric, at DESC`, [ids]);
    const live = await many("SELECT target_id, severity, count(*)::int AS n FROM mon_incidents WHERE status <> 'resolved' GROUP BY 1, 2");
    const status = (t) => { const L = live.filter((x) => x.target_id === t.id); return !t.enabled ? 'paused' : t.state === 'down' ? 'down' : L.some((x) => x.severity === 'critical') ? 'critical' : L.some((x) => x.severity === 'warning') ? 'warning' : t.state === 'up' ? 'ok' : 'unknown'; };
    const nodes = [], links = [];
    for (const t of ts) {
      const m = Object.fromEntries(latest.filter((x) => x.target_id === t.id).map((x) => [x.metric, x.value]));
      const info = snap(t.id, 'info');
      nodes.push({ id: `db:${t.id}`, kind: 'db', name: t.name, engine: t.engine, status: status(t), role: info?.role || null, place: t.place || null, estateName: t.estate_name, targetId: t.id,
        load: m.db_load ?? null, connections: m.connections ?? null, tps: m.tps ?? null, response: m.response_ms ?? null });
      // applications: client sessions grouped by application name (or user)
      const apps = {};
      for (const s of snap(t.id, 'sessions')?.items || []) { const k = s.app || `user ${s.user}`; const a = (apps[k] ||= { n: 0, active: 0, waiting: 0 }); a.n++; if (s.state === 'active') a.active++; if (s.blockedBy?.length) a.waiting++; }
      for (const [k, a] of Object.entries(apps).sort((x, y) => y[1].n - x[1].n).slice(0, 8)) {
        const aid = `app:${k}`;
        if (!nodes.some((n) => n.id === aid)) nodes.push({ id: aid, kind: 'app', name: k });
        links.push({ from: aid, to: `db:${t.id}`, kind: 'conn', connections: a.n, active: a.active, waiting: a.waiting });
      }
      // replicas streaming from this database, or the primary it follows
      const rep = snap(t.id, 'replication');
      for (const s of rep?.standbys || []) {
        const match = ts.find((o) => o.id !== t.id && (o.host === s.client || o.name === s.name));
        const rid = match ? `db:${match.id}` : `rep:${t.id}:${s.name || s.client}`;
        if (!match) nodes.push({ id: rid, kind: 'replica', name: s.name || s.client || 'replica', state: s.state });
        links.push({ from: `db:${t.id}`, to: rid, kind: 'replication', lag: s.replay_lag ?? s.flush_lag ?? 0, state: s.state, sync: s.sync_state });
      }
      if (rep?.role === 'replica' && rep.replica?.upstream) {
        const up = ts.find((o) => o.host === rep.replica.upstream);
        if (!up) { const uid = `up:${rep.replica.upstream}`; if (!nodes.some((n) => n.id === uid)) nodes.push({ id: uid, kind: 'primary', name: rep.replica.upstream }); links.push({ from: uid, to: `db:${t.id}`, kind: 'replication', lag: m.replication_lag_sec ?? null }); }
      }
    }
    // pipelines between monitored databases' estate rows, from HEX › Pipelines
    const est = ts.filter((t) => t.estate_name);
    if (est.length) {
      for (const p of await many('SELECT id, pipeline, how, status FROM str_dbpipes').catch(() => [])) {
        const m = String(p.pipeline).match(/^(.*?)\s*(→|↔|->|<->)\s*(.*)$/);
        if (!m) continue;
        const end = (x) => est.find((t) => x.trim().toLowerCase().startsWith(t.estate_name.toLowerCase()));
        const a = end(m[1]), b = end(m[3]);
        if (a || b) {
          const side = (t, x) => { if (t) return `db:${t.id}`; const pid = `ext:${x.trim()}`; if (!nodes.some((n) => n.id === pid)) nodes.push({ id: pid, kind: 'external', name: x.trim() }); return pid; };
          links.push({ from: side(a, m[1]), to: side(b, m[3]), kind: 'pipeline', name: p.pipeline, how: p.how, status: p.status, both: /↔|<->/.test(m[2]), link: `/hex/dbPipes/${p.id}` });
        }
      }
    }
    return { at: new Date(), nodes, links };
  });
}

/* ---------- Wave 1 visuals: fleet heatmap, response-time heatmap, capacity forecast, incident calendar, events ---------- */
// fleet heatmap columns: which way is bad for each
export const FLEET = [['db_load', 'up'], ['response_ms', 'up'], ['connections_pct', 'up'], ['tps', 'down'], ['cache_hit_pct', 'down'], ['blocked_sessions', 'up'], ['longest_query_sec', 'up'], ['replication_lag_sec', 'up']];
const LAT_EDGES = [0.1, 0.3, 1, 3, 10, 30, 100, 300, 1000, 3000];
const LAT_STEP = { '1h': 300, '6h': 900, '24h': 1800, '7d': 3 * 3600, '14d': 6 * 3600 };
const EVENT_KINDS = ['deploy', 'config', 'maintenance', 'restart', 'note'];

export async function visualRoutes(app, { member, analyst, dba }) {
  app.get('/api/monitor/fleet', { preHandler: member }, async () => {
    const ts = await many('SELECT id, name, enabled, state, mode FROM mon_targets ORDER BY name');
    const ids = ts.map((t) => t.id), metrics = FLEET.map((f) => f[0]);
    const last = await many(`SELECT DISTINCT ON (target_id, metric) target_id, metric, value FROM mon_points
      WHERE target_id = ANY($1) AND metric = ANY($2) AND at > now() - interval '1 hour' ORDER BY target_id, metric, at DESC`, [ids, metrics]);
    const bl = {};
    for (const b of await many('SELECT target_id, metric, how, mean, sd, n FROM mon_baselines WHERE target_id = ANY($1) AND metric = ANY($2)', [ids, metrics])) ((bl[b.target_id] ||= {})[b.metric] ||= {})[b.how] = b;
    const live = await many("SELECT target_id, metric, severity FROM mon_incidents WHERE status <> 'resolved' AND target_id = ANY($1)", [ids]);
    const now = new Date();
    return {
      columns: FLEET.map(([m, dir]) => ({ metric: m, name: METRICS[m]?.name || m, unit: METRICS[m]?.unit, bad: dir })),
      rows: ts.map((t) => ({
        id: t.id, name: t.name, sample: t.mode === 'sample', down: t.enabled && t.state === 'down', paused: !t.enabled,
        cells: FLEET.map(([m, dir]) => {
          const v = last.find((x) => x.target_id === t.id && x.metric === m)?.value;
          if (v === undefined || v === null) return { metric: m, v: null };
          const nrm = normalAt(bl[t.id], m, now, 2);
          const z = nrm ? Math.max(0, ((dir === 'up' ? v - nrm.mean : nrm.mean - v) / nrm.sd)) : null;
          const inc = live.find((x) => x.target_id === t.id && x.metric === m);
          return { metric: m, v, text: fmt(m, v), z, normal: nrm ? { lo: nrm.lo, hi: nrm.hi, text: `${fmt(m, nrm.lo)}–${fmt(m, nrm.hi)}` } : null, incident: inc?.severity || null };
        }),
      })),
    };
  });

  app.get('/api/monitor/targets/:id/latency', { preHandler: member }, async (req) => {
    const b = parse(z.object({ range: z.enum(Object.keys(RANGES)).default('24h') }), req.query);
    const [span] = RANGES[b.range], step = LAT_STEP[b.range];
    const rows = await many(`SELECT date_bin(make_interval(secs => $2), bucket, ${EPOCH}) AS t, calls, total_ms FROM mon_query_stats
      WHERE target_id = $1 AND bucket > now() - make_interval(secs => $3) AND calls > 0`, [id(req), step, span]);
    const cols = new Map();
    for (const r of rows) {
      const k = r.t.toISOString();
      if (!cols.has(k)) cols.set(k, { t: r.t, counts: new Array(LAT_EDGES.length + 1).fill(0), calls: 0 });
      const mean = r.total_ms / Number(r.calls);
      let bin = LAT_EDGES.findIndex((e) => mean < e);
      if (bin < 0) bin = LAT_EDGES.length;
      const c = cols.get(k);
      c.counts[bin] += Number(r.calls); c.calls += Number(r.calls);
    }
    const list = [...cols.values()].sort((a, b) => a.t - b.t);
    return { range: b.range, step, from: new Date(Date.now() - span * 1000), to: new Date(), edges: LAT_EDGES, cols: list, max: Math.max(1, ...list.flatMap((c) => c.counts)) };
  });

  app.get('/api/monitor/targets/:id/capacity', { preHandler: member }, async (req) => {
    const r = await capacityFor(id(req));
    if (!r) throw notFound();
    return r;
  });

  app.get('/api/monitor/incidents/calendar', { preHandler: member }, async (req) => {
    const b = parse(z.object({ days: z.coerce.number().int().min(28).max(400).default(182), target: z.coerce.number().int().optional() }), req.query);
    const rows = await many(`SELECT to_char(opened_at AT TIME ZONE $3, 'YYYY-MM-DD') AS d, severity, count(*)::int AS n FROM mon_incidents
      WHERE opened_at > now() - make_interval(days => $1) AND ($2::int IS NULL OR target_id = $2) GROUP BY 1, 2`, [b.days, b.target ?? null, config.timezone]);
    const by = {};
    for (const r of rows) { const d = (by[r.d] ||= { d: r.d, critical: 0, warning: 0, info: 0 }); d[r.severity] = r.n; }
    return { days: b.days, timezone: config.timezone, items: Object.values(by).sort((a, c) => a.d.localeCompare(c.d)) };
  });

  app.get('/api/monitor/events', { preHandler: member }, async (req) => {
    const b = parse(z.object({ target: z.coerce.number().int().optional(), from: z.coerce.date().optional(), to: z.coerce.date().optional() }), req.query);
    const rows = await many(`SELECT e.*, u.name AS who, t.name AS target FROM mon_events e LEFT JOIN users u ON u.id = e.created_by LEFT JOIN mon_targets t ON t.id = e.target_id
      WHERE ($1::int IS NULL OR e.target_id = $1 OR e.target_id IS NULL) AND e.at >= coalesce($2::timestamptz, now() - interval '30 days') AND e.at <= coalesce($3::timestamptz, now() + interval '1 day')
      ORDER BY e.at DESC LIMIT 500`, [b.target ?? null, b.from ?? null, b.to ?? null]);
    return rows.map((e) => ({ id: e.id, targetId: e.target_id, target: e.target, at: e.at, kind: e.kind, title: e.title, detail: e.detail, source: e.source, who: e.who }));
  });
  app.post('/api/monitor/events', { preHandler: analyst }, async (req) => {
    const b = parse(z.object({ targetId: z.coerce.number().int().nullable().optional(), at: z.coerce.date().optional(), kind: z.enum(EVENT_KINDS), title: z.string().trim().min(1).max(200), detail: z.string().max(2000).default('') }), req.body);
    const e = await one('INSERT INTO mon_events (target_id, at, kind, title, detail, source, created_by) VALUES ($1, coalesce($2, now()), $3, $4, $5, $6, $7) RETURNING id', [b.targetId || null, b.at || null, b.kind, b.title, b.detail, 'person', req.user.id]);
    return { id: e.id };
  });
  app.delete('/api/monitor/events/:id', { preHandler: dba }, async (req) => {
    const e = await one('DELETE FROM mon_events WHERE id = $1 RETURNING id', [id(req)]);
    if (!e) throw notFound();
    return { ok: true };
  });
}

/** Storage now, its growth per day (a least-squares line over 30 days of daily sizes) and when it reaches its limit. */
export async function capacityFor(targetId) {
  const t = await one('SELECT id, options FROM mon_targets WHERE id = $1', [targetId]);
  if (!t) return null;
    const days = await many(`SELECT date_trunc('day', at) AS d, max(value) AS v FROM mon_points WHERE target_id = $1 AND metric = 'db_size_bytes' AND at > now() - interval '30 days' GROUP BY 1 ORDER BY 1`, [t.id]);
    const latest = await one(`SELECT at, value FROM mon_points WHERE target_id = $1 AND metric = 'db_size_bytes' ORDER BY at DESC LIMIT 1`, [t.id]);
    const limitGb = Number(t.options?.storageLimitGb) || null, limit = limitGb ? limitGb * 1024 ** 3 : null;
    let perDay = null;
    if (days.length >= 2) { // least-squares slope over the daily sizes
      const xs = days.map((d) => new Date(d.d).getTime() / 86400e3), ys = days.map((d) => d.v), n = xs.length;
      const mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
      const den = xs.reduce((a, x) => a + (x - mx) ** 2, 0);
      perDay = den ? xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / den : 0;
    }
    const now = latest?.value ?? null;
    const daysToFull = limit && now !== null && perDay > 0 ? Math.max(0, (limit - now) / perDay) : null;
    const horizon = Math.min(180, Math.max(30, daysToFull ? Math.ceil(daysToFull * 1.15) : 90));
    const projection = now !== null && perDay !== null ? [[new Date(latest.at), now], [new Date(new Date(latest.at).getTime() + horizon * 86400e3), now + perDay * horizon]] : [];
    return { history: days.map((d) => [d.d, d.v]), now, at: latest?.at || null, perDay, limit, limitGb, usedPct: limit && now !== null ? (100 * now) / limit : null,
      daysToFull, fullOn: daysToFull !== null ? new Date(Date.now() + daysToFull * 86400e3) : null, in30: now !== null && perDay !== null ? now + perDay * 30 : null, in90: now !== null && perDay !== null ? now + perDay * 90 : null, projection };
}
