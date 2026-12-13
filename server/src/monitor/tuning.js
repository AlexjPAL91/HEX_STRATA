// Find and fix faster: index advisor, plan changes, vacuum and bloat, waits per query, and plain-language plan advice
// (which Dex uses too). Everything here reads what the collector already keeps; only the plan watcher connects.
import crypto from 'node:crypto';
import { one, many, q } from '../db.js';
import { COLLECTORS } from './index.js';
import { open } from './secrets.js';

const GB = 1024 ** 3, MB = 1024 ** 2;
const qi = (s) => (/^[a-z_][a-z0-9_]*$/.test(s) ? s : `"${String(s).replace(/"/g, '""')}"`);
const bytes = (b) => (b >= GB ? `${(b / GB).toFixed(1)} GB` : b >= MB ? `${Math.round(b / MB)} MB` : `${Math.round((b || 0) / 1024)} kB`);

/* ---------- plans ---------- */

/** Walk a plan tree (EXPLAIN FORMAT JSON), depth first. */
export function* nodes(n, depth = 0) { if (!n) return; yield [n, depth]; for (const c of n.Plans || []) yield* nodes(c, depth + 1); }

/** A plan's shape: its node types, tables and indexes, without costs. Two plans with the same shape are the same plan. */
export function planShape(plan) {
  const root = plan?.Plan || plan;
  const parts = [...nodes(root)].map(([n, d]) => `${d}:${n['Node Type']}${n['Join Type'] ? `/${n['Join Type']}` : ''}${n['Relation Name'] ? `@${n['Relation Name']}` : ''}${n['Index Name'] ? `#${n['Index Name']}` : ''}`);
  return crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16);
}

/** Columns compared with a parameter or constant in a filter: "(customer_id = $1)" → customer_id. */
export function filterColumns(filter) {
  const cols = [];
  for (const m of String(filter || '').matchAll(/\(?\(?(?:[a-z_][a-z0-9_]*\.)?([a-z_][a-z0-9_]*)\)?(?:::[a-z ]+)?\s*(=|<|>|<=|>=|~~|IN|= ANY)\s*/gi)) if (!cols.includes(m[1]) && !/^\$|^\d/.test(m[1])) cols.push(m[1]);
  return cols;
}

/**
 * Plain-language advice for one plan: the costliest steps, full-table reads that an index would avoid, sorts and hashes
 * that may spill, and row-estimate misses. tables: the database's tables snapshot (for sizes and row counts).
 */
export function planAdvice(plan, tables = []) {
  const root = plan?.Plan || plan;
  if (!root) return { steps: [], advice: [], indexes: [] };
  const total = root['Total Cost'] || 1;
  const tab = (name) => tables.find((t) => t.name === name);
  const steps = [], advice = [], indexes = [];
  for (const [n] of nodes(root)) {
    const own = (n['Total Cost'] || 0) - (n.Plans || []).reduce((a, c) => a + (c['Total Cost'] || 0), 0);
    steps.push({ node: n['Node Type'], relation: n['Relation Name'] || null, index: n['Index Name'] || null, rows: n['Plan Rows'], share: Math.max(0, own) / total, filter: n.Filter || n['Index Cond'] || n['Hash Cond'] || null });
    if (n['Node Type'] === 'Seq Scan' && n['Relation Name']) {
      const t = tab(n['Relation Name']), cols = filterColumns(n.Filter);
      const big = t ? t.live > 50000 || t.size > 100 * MB : (n['Plan Rows'] || 0) > 1000 || (n['Total Cost'] || 0) > 10000;
      if (cols.length && big) {
        const sql = `CREATE INDEX CONCURRENTLY ON ${t?.schema && t.schema !== 'public' ? `${qi(t.schema)}.` : ''}${qi(n['Relation Name'])} (${cols.slice(0, 3).map(qi).join(', ')});`;
        indexes.push({ table: n['Relation Name'], schema: t?.schema || 'public', columns: cols.slice(0, 3), sql });
        advice.push(`It reads all of **${n['Relation Name']}**${t ? ` (${Number(t.live).toLocaleString('en-US')} rows, ${bytes(t.size)})` : ''} to find the rows where ${cols.join(' and ')} match. An index on ${n['Relation Name']} (${cols.slice(0, 3).join(', ')}) would let it read only those rows.`);
      } else if (big && !cols.length) advice.push(`It reads all of **${n['Relation Name']}**${t ? ` (${Number(t.live).toLocaleString('en-US')} rows)` : ''} with no filter: that’s expected only if it really needs every row.`);
    }
    if (/Sort/.test(n['Node Type']) && (n['Plan Rows'] || 0) * (n['Plan Width'] || 0) > 4 * MB) advice.push(`It sorts about ${Number(n['Plan Rows']).toLocaleString('en-US')} rows (${n['Sort Key']?.join(', ') || ''}). A sort that big may spill to disk; an index in that order, or more work_mem for this query, avoids it.`);
    if (n['Node Type'] === 'Nested Loop' && (n.Plans?.[0]?.['Plan Rows'] || 0) > 10000) advice.push(`A nested loop runs its inner step for each of ~${Number(n.Plans[0]['Plan Rows']).toLocaleString('en-US')} rows. If that estimate is right, a hash join would be cheaper: check the join columns are indexed and statistics are fresh (ANALYZE).`);
  }
  const top = steps.filter((s) => s.share > 0.15).sort((a, b) => b.share - a.share).slice(0, 3);
  return { steps: top, advice: [...new Set(advice)].slice(0, 5), indexes };
}

/** The plan watcher: every hour, re-plan the 5 queries using the most time on each directly monitored database; note any whose shape changed. */
export async function watchPlans(log = () => {}) {
  const targets = await many("SELECT * FROM mon_targets WHERE enabled AND mode = 'direct' AND state = 'up'");
  let changed = 0;
  for (const t of targets) {
    const col = COLLECTORS[t.engine];
    if (!col?.explain) continue;
    const top = await many(`SELECT s.queryid, q.query, q.plan, q.plan_shape, sum(s.total_ms) AS ms FROM mon_query_stats s JOIN mon_queries q ON q.target_id = s.target_id AND q.queryid = s.queryid
      WHERE s.target_id = $1 AND s.bucket > now() - interval '1 hour' GROUP BY 1, 2, 3, 4 ORDER BY ms DESC LIMIT 5`, [t.id]);
    if (!top.length) continue;
    let c;
    try {
      c = await col.connect(t, await open(t.secret));
      for (const x of top) {
        let plan;
        try { plan = await col.explain(c, x.query); } catch { continue; }
        changed += await notePlan(t, x.queryid, plan);
      }
    } catch (e) { log(`plan watch ${t.name}: ${e.message}`); }
    finally { if (c) await c.end().catch(() => {}); }
  }
  return changed;
}

/** Keep a query's latest plan; if its shape differs from the last one, record the change with its speed before and after. */
export async function notePlan(t, queryid, plan, at = new Date()) {
  const shape = planShape(plan);
  const qr = await one('SELECT plan, plan_shape FROM mon_queries WHERE target_id = $1 AND queryid = $2', [t.id, queryid]);
  await q('UPDATE mon_queries SET plan = $3, plan_at = $4, plan_shape = $5 WHERE target_id = $1 AND queryid = $2', [t.id, queryid, JSON.stringify(plan), at, shape]);
  if (!qr?.plan_shape || qr.plan_shape === shape) return 0;
  const speed = async (from, to) => (await one(`SELECT sum(total_ms) / nullif(sum(calls), 0) AS m FROM mon_query_stats WHERE target_id = $1 AND queryid = $2 AND bucket > $3 AND bucket <= $4`, [t.id, queryid, from, to]))?.m ?? null;
  const before = await speed(new Date(at - 7 * 86400e3), new Date(at - 3600e3)), after = await speed(new Date(at - 3600e3), at);
  await q('INSERT INTO mon_plan_changes (target_id, queryid, at, old_plan, new_plan, old_shape, new_shape, before_ms, after_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)',
    [t.id, queryid, at, qr.plan ? JSON.stringify(qr.plan) : null, JSON.stringify(plan), qr.plan_shape, shape, before, after]);
  const slower = before && after && after > 1.5 * before;
  await q("INSERT INTO mon_events (target_id, at, kind, title, detail, source) VALUES ($1, $2, 'config', $3, $4, 'hex')", [t.id, at, `Query plan changed${slower ? ` and is ${(after / before).toFixed(1)}× slower` : ''}`, `Query ${queryid}`]);
  if (slower) {
    const { notifyRouted } = await import('./automate.js');
    await notifyRouted(t, 'warning', 'plan', `A query’s plan changed on ${t.name} and it’s ${(after / before).toFixed(1)}× slower`, 'See Tuning › Plan changes.', `/hex/tuning?db=${t.id}&tab=plans`).catch(() => {});
  }
  return 1;
}

/* ---------- index advisor ---------- */

/** Unused, duplicate and missing indexes for one database. */
export async function indexAdvice(targetId) {
  const ix = (await one("SELECT data FROM mon_snapshots WHERE target_id = $1 AND kind = 'indexes'", [targetId]))?.data;
  const tb = (await one("SELECT data FROM mon_snapshots WHERE target_id = $1 AND kind = 'tables'", [targetId]))?.data;
  const indexes = ix?.items || [], tables = tb?.items || [];
  const since = ix?.statsReset || null;
  const t = await one('SELECT engine FROM mon_targets WHERE id = $1', [targetId]);
  const engine = t?.engine || 'postgres';
  const { fixSql } = await import('./automate.js');
  const sqlFor = (kind, p) => { try { return fixSql(kind, p, engine); } catch { return null; } };
  const own = (i) => (i.schema && i.schema !== 'public' && i.schema !== 'dbo' ? { schema: i.schema } : engine === 'oracle' ? { schema: i.schema } : {});
  // an index whose use isn't known (scans null) is never called unused
  const unused = indexes.filter((i) => !i.unique && !i.primary && i.scans !== null && i.scans !== undefined && Number(i.scans) === 0 && i.size >= MB)
    .map((i) => ({ ...i, sql: sqlFor('drop_index', { name: i.name, table: i.table, ...own(i) }), why: `Not used since statistics were last reset${since ? ` (${new Date(since).toISOString().slice(0, 10)})` : ''}; it takes ${bytes(i.size)} and slows every write to ${i.table}.` }))
    .sort((a, b) => b.size - a.size);
  // duplicates: same table and the same leading columns as another index
  const colsOf = (def) => (String(def).match(/USING \w+ \((.+)\)/) || [])[1]?.split(',').map((c) => c.trim()) || [];
  const dup = [];
  for (const a of indexes) for (const b of indexes) {
    if (a === b || a.table !== b.table || a.schema !== b.schema || a.primary || a.unique) continue;
    const ca = colsOf(a.def), cb = colsOf(b.def);
    if (ca.length && ca.length <= cb.length && ca.every((c, i) => c === cb[i]) && !(ca.length === cb.length && a.name > b.name))
      dup.push({ ...a, coveredBy: b.name, sql: sqlFor('drop_index', { name: a.name, table: a.table, ...own(a) }), why: `${b.name} already starts with (${ca.join(', ')}), so it serves the same lookups.` });
  }
  // missing: full-table reads in the plans Hex holds, then tables read mostly by full scans
  const plans = await many(`SELECT q.queryid, q.query, q.plan, (SELECT sum(total_ms) FROM mon_query_stats s WHERE s.target_id = q.target_id AND s.queryid = q.queryid AND s.bucket > now() - interval '24 hours') AS ms
    FROM mon_queries q WHERE q.target_id = $1 AND q.plan IS NOT NULL`, [targetId]);
  const missing = [];
  for (const p of plans) for (const s of planAdvice(p.plan, tables).indexes) {
    const exists = indexes.some((i) => i.table === s.table && colsOf(i.def)[0] === s.columns[0]);
    if (exists) continue;
    const m = missing.find((x) => x.sql === s.sql);
    if (m) { m.queries.push({ id: p.queryid, query: p.query.slice(0, 200), ms: p.ms }); m.ms += p.ms || 0; }
    else missing.push({ ...s, ms: p.ms || 0, queries: [{ id: p.queryid, query: p.query.slice(0, 200), ms: p.ms }], why: `Queries filter ${s.table} on ${s.columns.join(', ')} but have to read the whole table.` });
  }
  // SQL Server's own wish list of indexes, with how much cheaper it expects the queries to be
  for (const m of ix?.missing || []) {
    const cols = m.columns.slice(0, 5);
    if (!cols.length || missing.some((x) => x.table === m.table && x.columns.join() === cols.join())) continue;
    missing.push({ table: m.table, schema: m.schema, columns: cols, include: m.include, sql: sqlFor('create_index', { table: m.table, columns: cols, ...(m.schema ? { schema: m.schema } : {}) }), ms: (m.uses || 0) * (m.impact || 0),
      queries: [], why: `SQL Server expects queries on ${m.table} to be ${Math.round(m.impact || 0)}% cheaper with this index; it would have used it ${Number(m.uses || 0).toLocaleString('en-US')} times since the server started.${m.include?.length ? ` It also suggests including ${m.include.join(', ')}.` : ''}` });
  }
  const scanned = tables.filter((t) => t.live > 100000 && t.seq_scan > 50 && t.seq_read / Math.max(1, t.seq_scan) > 0.5 * t.live && t.seq_scan > 2 * t.idx_scan && !missing.some((m) => m.table === t.name))
    .map((t) => ({ table: t.name, schema: t.schema, seqScans: t.seq_scan, idxScans: t.idx_scan, rows: t.live, why: `${Number(t.seq_scan).toLocaleString('en-US')} full reads of ${Number(t.live).toLocaleString('en-US')} rows, against ${Number(t.idx_scan).toLocaleString('en-US')} index reads. Find the queries filtering it and check their plans.` }));
  return { at: ix ? new Date() : null, engine, statsReset: since, unused, duplicate: dup, missing: missing.sort((a, b) => b.ms - a.ms), scanned, totals: { indexes: indexes.length, unusedBytes: unused.reduce((n, i) => n + Number(i.size), 0) } };
}

/* ---------- vacuum and bloat ---------- */
export async function vacuumView(targetId) {
  const tb = (await one("SELECT data, at FROM mon_snapshots WHERE target_id = $1 AND kind = 'tables'", [targetId]));
  const engine = tb?.data?.engine || 'postgres';
  // only PostgreSQL vacuums; MySQL and MongoDB have free space inside tables instead; SQL Server and Oracle have statistics to keep fresh
  const deadWord = engine === 'postgres' ? 'dead rows' : 'free space inside it';
  const canVacuum = engine === 'postgres' || engine === 'mysql', canAnalyze = ['postgres', 'sqlserver', 'mysql', 'oracle'].includes(engine);
  const items = (tb?.data?.items || []).map((t) => {
    const deadPct = t.live + t.dead ? (100 * t.dead) / (t.live + t.dead) : 0;
    const vacAgeH = t.vacuumed ? (Date.now() - new Date(t.vacuumed)) / 3600e3 : null;
    const flags = [];
    if (deadPct >= 20 && t.dead > 10000) flags.push({ level: deadPct >= 40 ? 'bad' : 'warn', text: `${Math.round(deadPct)}% ${deadWord}` });
    if (engine === 'postgres' && t.live > 10000 && (vacAgeH === null || vacAgeH > 7 * 24)) flags.push({ level: 'warn', text: vacAgeH === null ? 'never vacuumed' : `not vacuumed for ${Math.round(vacAgeH / 24)} days` });
    if (engine === 'postgres' && t.xid_age > 1.2e9) flags.push({ level: t.xid_age > 1.6e9 ? 'bad' : 'warn', text: `transaction ID age ${(t.xid_age / 1e9).toFixed(2)} billion` });
    if (t.live > 10000 && t.mod_since_analyze > 0.2 * t.live) flags.push({ level: 'warn', text: 'statistics out of date' });
    return { ...t, deadPct, wasteBytes: Math.round(t.heap * deadPct / 100), vacAgeH, flags,
      fix: canVacuum && flags.some((f) => /dead|vacuum|free space/.test(f.text)) ? 'vacuum' : canAnalyze && flags.some((f) => /statistics/.test(f.text)) ? 'analyze' : null };
  }).sort((a, b) => b.flags.length - a.flags.length || b.wasteBytes - a.wasteBytes);
  return { at: tb?.at || null, engine, items, totals: { tables: items.length, flagged: items.filter((t) => t.flags.length).length, wasteBytes: items.reduce((n, t) => n + t.wasteBytes, 0) } };
}

/* ---------- waits per query ---------- */
/** What each query waited on in the last `hours`, against its own normal (the 7 days before). From the load samples. */
export async function waitsPerQuery(targetId, hours = 24) {
  const agg = async (from, to) => many(`SELECT x->>'qid' AS qid, max(x->>'query') AS query, x->>'wait' AS wait, sum((x->>'aas')::float * a.samples) / greatest(1, $4::float) AS v
    FROM mon_ash a, jsonb_array_elements(a.top) x WHERE a.target_id = $1 AND a.at > $2 AND a.at <= $3 GROUP BY 1, 3, x->>'query'`, [targetId, from, to, 1]);
  const now = new Date(), from = new Date(now - hours * 3600e3);
  const recent = await agg(from, now), before = await agg(new Date(from - 7 * 86400e3), from);
  const key = (r) => r.qid || r.query;
  const byQ = new Map();
  for (const [rows, side] of [[recent, 'now'], [before, 'before']]) for (const r of rows) {
    const k = key(r); if (!k) continue;
    const e = byQ.get(k) || { id: r.qid, query: r.query, now: {}, before: {} };
    e[side][r.wait] = (e[side][r.wait] || 0) + r.v;
    byQ.set(k, e);
  }
  const share = (o) => { const t = Object.values(o).reduce((a, b) => a + b, 0) || 1; return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v / t])); };
  const items = [...byQ.values()].filter((e) => Object.keys(e.now).length).map((e) => {
    const n = share(e.now), b = Object.keys(e.before).length ? share(e.before) : null;
    const total = Object.values(e.now).reduce((a, c) => a + c, 0);
    let shift = null;
    if (b) { for (const w of Object.keys(n)) { const d = n[w] - (b[w] || 0); if (d > 0.2 && (!shift || d > shift.by)) shift = { wait: w, by: d, now: n[w], before: b[w] || 0 }; } }
    return { id: e.id, query: e.query, samples: total, now: n, before: b, shift };
  }).sort((a, b) => b.samples - a.samples).slice(0, 40);
  return { hours, items, shifted: items.filter((i) => i.shift).length };
}
