// One search box over logs, events, incidents, queries, security signals, schema changes and job runs; saved searches;
// log-count rules; new-error patterns; and top talkers.
//
// The search language, kept small enough to explain in one line under the box:
//   words            every word must appear (any case)
//   "a phrase"       the exact phrase
//   -word            leave out lines with this word
//   db:name          one database (name, or the start of it); several db: terms mean any of them
//   level:ERROR      log level (PANIC, FATAL, ERROR, WARNING, SLOW, LOG); several mean any
//   user:x  app:x    who or what wrote the line
//   kind:logs        logs, events, incidents, queries, security, schema, jobs
import { one, many } from '../db.js';

export const KINDS = ['logs', 'events', 'incidents', 'queries', 'security', 'schema', 'jobs'];
const FIELDS = ['db', 'level', 'user', 'app', 'kind'];

/** Parse a search into { words, phrases, not, db, level, user, app, kind }. */
export function parseQuery(text) {
  const out = { words: [], phrases: [], not: [], db: [], level: [], user: [], app: [], kind: [] };
  const re = /(-?)(?:(\w+):)?(?:"([^"]*)"|(\S+))/g;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const [, neg, field, quoted, bare] = m;
    const v = (quoted ?? bare ?? '').trim();
    if (!v) continue;
    const f = field?.toLowerCase();
    if (f && FIELDS.includes(f)) {
      const val = f === 'level' ? v.toUpperCase() : f === 'kind' ? v.toLowerCase() : v;
      if (f === 'kind' && !KINDS.includes(val)) continue;
      out[f].push(val);
    } else {
      const word = field ? `${field}:${v}` : v; // "ORA-00060:" or "http://…" are words, not fields
      if (neg) out.not.push(word); else if (quoted !== undefined) out.phrases.push(word); else out.words.push(word);
    }
  }
  return out;
}

/** The same test in JavaScript, for archived lines. */
export function matchLine(P, line, dbName = '') {
  const hay = `${line.message || ''} ${line.detail || ''}`.toLowerCase();
  if (P.db.length && !P.db.some((d) => dbName.toLowerCase().startsWith(d.toLowerCase()))) return false;
  if (P.level.length && !P.level.includes(String(line.level).toUpperCase())) return false;
  if (P.user.length && !P.user.some((u) => String(line.user_name || line.user || '').toLowerCase() === u.toLowerCase())) return false;
  if (P.app.length && !P.app.some((a) => String(line.app || '').toLowerCase().startsWith(a.toLowerCase()))) return false;
  return [...P.words, ...P.phrases].every((w) => hay.includes(w.toLowerCase())) && !P.not.some((w) => hay.includes(w.toLowerCase()));
}

const like = (s) => `%${String(s).replace(/[\\%_]/g, (c) => '\\' + c)}%`;
const startsLike = (s) => `${String(s).replace(/[\\%_]/g, (c) => '\\' + c)}%`;

/** SQL for the text part of a search against an expression; pushes parameters onto p. */
function textSql(P, expr, p) {
  const w = [];
  for (const x of [...P.words, ...P.phrases]) { p.push(like(x)); w.push(`${expr} ILIKE $${p.length}`); }
  for (const x of P.not) { p.push(like(x)); w.push(`${expr} NOT ILIKE $${p.length}`); }
  return w;
}
function anyOf(vals, expr, p, how = 'eq') {
  if (!vals.length) return null;
  const parts = vals.map((v) => { p.push(how === 'start' ? startsLike(v) : how === 'ci' ? v.toLowerCase() : v); return how === 'start' ? `${expr} ILIKE $${p.length}` : how === 'ci' ? `lower(${expr}) = $${p.length}` : `${expr} = $${p.length}`; });
  return `(${parts.join(' OR ')})`;
}

/** Which kinds a search can match: a level, user or app only makes sense for logs (and jobs for nothing). */
function kindsFor(P) {
  let k = P.kind.length ? P.kind : KINDS;
  if (P.level.length || P.user.length || P.app.length) k = k.filter((x) => x === 'logs');
  return k;
}

/** Each kind's rows as { kind, at, target, title, text, level, link }. scope: target ids the person may see (null: all). */
const SOURCES = {
  logs: { table: 'mon_logs x', at: 'x.at', text: "x.message || ' ' || x.detail", target: 'x.target_id',
    select: "x.id, x.at, x.target_id, x.level, x.message AS title, x.detail AS text, x.user_name, x.app, x.duration_ms", extra: (P, p) => [anyOf(P.level, 'x.level', p), anyOf(P.user, 'x.user_name', p, 'ci'), anyOf(P.app, 'x.app', p, 'start')] },
  events: { table: 'mon_events x', at: 'x.at', text: "x.title || ' ' || x.detail", target: 'x.target_id', select: "x.id, x.at, x.target_id, x.kind AS level, x.title, x.detail AS text" },
  incidents: { table: 'mon_incidents x', at: 'x.opened_at', text: "x.title || ' ' || x.metric", target: 'x.target_id', select: "x.id, x.opened_at AS at, x.target_id, x.severity AS level, x.title, x.status AS text" },
  queries: { table: 'mon_queries x', at: 'x.last_seen', text: 'x.query', target: 'x.target_id', select: "x.queryid AS id, x.last_seen AS at, x.target_id, 'query' AS level, x.query AS title, '' AS text" },
  security: { table: 'mon_security x', at: 'x.at', text: "x.title || ' ' || x.detail", target: 'x.target_id', select: "x.id, x.at, x.target_id, x.severity AS level, x.title, x.detail AS text" },
  schema: { table: 'mon_schema_changes x', at: 'x.at', text: "x.object || ' ' || x.detail || ' ' || x.kind", target: 'x.target_id', select: "x.id, x.at, x.target_id, x.kind AS level, x.object AS title, x.detail AS text" },
  jobs: { table: 'mon_job_runs x JOIN mon_jobs j ON j.id = x.job_id', at: 'x.started_at', text: "j.name || ' ' || x.message || ' ' || x.status", target: 'j.target_id',
    select: "x.id, x.started_at AS at, j.target_id, x.status AS level, j.name AS title, x.message AS text, j.id AS job_id" },
};

function whereFor(kind, P, from, to, scope, dbIds, p) {
  const s = SOURCES[kind];
  p.push(from, to);
  const w = [`${s.at} >= $${p.length - 1}`, `${s.at} < $${p.length}`, ...textSql(P, `(${s.text})`, p)];
  if (s.extra) w.push(...s.extra(P, p).filter(Boolean));
  if (dbIds) { p.push(dbIds); w.push(`${s.target} = ANY($${p.length})`); }
  if (scope) { p.push(scope); w.push(`${s.target} = ANY($${p.length})`); }
  return w;
}

async function dbIdsFor(P) {
  if (!P.db.length) return null;
  const rows = await many('SELECT id, name FROM mon_targets');
  return rows.filter((t) => P.db.some((d) => t.name.toLowerCase() === d.toLowerCase() || t.name.toLowerCase().startsWith(d.toLowerCase()))).map((t) => t.id);
}

const LINK = { logs: (r) => `/hex/monDb/${r.target_id}?tab=logs`, events: (r) => (r.target_id ? `/hex/monDb/${r.target_id}` : '/hex/monitor'), incidents: (r) => `/hex/incidents/${r.id}`,
  queries: (r) => `/hex/monDb/${r.target_id}?tab=queries&q=${encodeURIComponent(r.id)}`, security: () => '/hex/security', schema: (r) => `/hex/schema?db=${r.target_id}`, jobs: (r) => `/hex/jobs?job=${r.job_id}` };

/** Run a search. Returns counts per kind, a histogram, and the newest matches. */
export async function search(text, { from, to = new Date(), scope = null, limit = 200, kinds = null } = {}) {
  const P = parseQuery(text);
  const dbIds = await dbIdsFor(P);
  if (dbIds && !dbIds.length) return { query: P, counts: {}, total: 0, items: [], histogram: [], from, to };
  const ks = (kinds || kindsFor(P)).filter((k) => kindsFor(P).includes(k));
  const span = (to - from) / 1000;
  const step = span <= 3 * 3600 ? 300 : span <= 2 * 86400 ? 3600 : span <= 15 * 86400 ? 6 * 3600 : 86400;
  const counts = {}, items = [], hist = new Map();
  const names = Object.fromEntries((await many('SELECT id, name FROM mon_targets')).map((t) => [t.id, t.name]));
  for (const k of ks) {
    const s = SOURCES[k];
    const p = [];
    const where = whereFor(k, P, from, to, scope, dbIds, p).join(' AND ');
    const c = await one(`SELECT count(*)::int AS n FROM ${s.table} WHERE ${where}`, p);
    counts[k] = c.n;
    if (!c.n) continue;
    const pb = [...p, step];
    for (const r of await many(`SELECT date_bin(make_interval(secs => $${pb.length}), ${s.at}, TIMESTAMPTZ '2000-01-01') AS b, count(*)::int AS n FROM ${s.table} WHERE ${where} GROUP BY 1`, pb)) {
      const key = new Date(r.b).toISOString(), h = hist.get(key) || { at: r.b };
      h[k] = r.n; hist.set(key, h);
    }
    for (const r of await many(`SELECT ${s.select} FROM ${s.table} WHERE ${where} ORDER BY ${s.at} DESC LIMIT ${Number(limit)}`, p))
      items.push({ kind: k, id: String(r.id), at: r.at, targetId: r.target_id, db: names[r.target_id] || null, level: r.level, title: r.title, text: r.text || '',
        user: r.user_name || undefined, app: r.app || undefined, durationMs: r.duration_ms ?? undefined, link: LINK[k](r) });
  }
  items.sort((a, b) => new Date(b.at) - new Date(a.at));
  return { query: P, counts, total: Object.values(counts).reduce((a, b) => a + b, 0), items: items.slice(0, limit), step,
    histogram: [...hist.values()].sort((a, b) => new Date(a.at) - new Date(b.at)), from, to };
}

/** How many of a target's log lines in the window match a search: the value a log-count rule compares. */
export async function countLogs(targetId, text, windowSec, at = new Date()) {
  const P = parseQuery(text);
  const p = [];
  const w = whereFor('logs', P, new Date(at.getTime() - windowSec * 1000), new Date(at.getTime() + 1000), null, null, p);
  p.push(targetId); w.push(`x.target_id = $${p.length}`);
  if (P.db.length) {
    const ids = await dbIdsFor(P);
    if (!ids.includes(targetId)) return 0;
  }
  return (await one(`SELECT count(*)::int AS n FROM mon_logs x WHERE ${w.join(' AND ')}`, p)).n;
}

/** A saved search's matches per hour for the last week, for its chart. */
export async function searchSeries(text, scope = null, hours = 168) {
  const to = new Date(), from = new Date(to.getTime() - hours * 3600e3);
  const r = await search(text, { from, to, scope, limit: 1 });
  return { total: r.total, counts: r.counts, histogram: r.histogram, step: r.step, from, to };
}

// ---------- new-error patterns
export const fingerprint = (m) => String(m || '').replace(/"[^"]*"/g, '"…"').replace(/'[^']*'/g, "'…'").replace(/\b0x[0-9a-f]+\b/gi, '#')
  .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '#').replace(/\b\d+(\.\d+)?\b/g, '#').replace(/\s+/g, ' ').trim().slice(0, 240);
const ERRORISH = new Set(['ERROR', 'FATAL', 'PANIC']);
export const LEARN_HOURS = 24;

/** Record the kinds of message in some log lines. Returns the error patterns never seen before (outside the learning day). */
export async function learnPatterns(targetId, lines) {
  if (!lines?.length) return [];
  const groups = new Map();
  for (const l of lines) {
    const level = String(l.level || 'LOG').toUpperCase(), fp = `${level}|${fingerprint(l.message)}`;
    const at = new Date(l.at || Date.now());
    const g = groups.get(fp) || { fp, level, sample: String(l.message || '').slice(0, 500), first: at, last: at, n: 0 };
    if (at < g.first) g.first = at; if (at > g.last) g.last = at; g.n++;
    groups.set(fp, g);
  }
  // still learning: the database's first patterns arrived less than a day before these lines
  const since = (await one('SELECT min(first_seen) AS m FROM mon_log_patterns WHERE target_id = $1', [targetId]))?.m;
  const G = [...groups.values()];
  const learning = G.map((g) => !since || g.first - new Date(since) < LEARN_HOURS * 3600e3);
  const rows = await many(`INSERT INTO mon_log_patterns (target_id, fp, level, sample, first_seen, last_seen, seen, learning)
    SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::timestamptz[], $6::timestamptz[], $7::bigint[], $8::boolean[])
    ON CONFLICT (target_id, fp) DO UPDATE SET last_seen = greatest(mon_log_patterns.last_seen, EXCLUDED.last_seen), seen = mon_log_patterns.seen + EXCLUDED.seen,
      first_seen = least(mon_log_patterns.first_seen, EXCLUDED.first_seen)
    RETURNING fp, level, sample, first_seen, learning, (xmax = 0) AS inserted`,
  [targetId, G.map((g) => g.fp), G.map((g) => g.level), G.map((g) => g.sample), G.map((g) => g.first), G.map((g) => g.last), G.map((g) => g.n), learning]);
  return rows.filter((r) => r.inserted && !r.learning && ERRORISH.has(r.level));
}

/** Error patterns first seen in the last hour and not marked as known: the value of new_errors. */
export async function newErrorCount(targetId, at = new Date()) {
  return (await one(`SELECT count(*)::int AS n FROM mon_log_patterns WHERE target_id = $1 AND NOT learning AND known_at IS NULL AND level IN ('ERROR', 'FATAL', 'PANIC')
    AND first_seen > $2::timestamptz - interval '1 hour' AND first_seen <= $2::timestamptz + interval '1 minute'`, [targetId, at])).n;
}

export async function patternList({ targetId = null, scope = null, days = 7 } = {}) {
  return (await many(`SELECT p.*, t.name AS db, u.name AS known_name FROM mon_log_patterns p JOIN mon_targets t ON t.id = p.target_id LEFT JOIN users u ON u.id = p.known_by
    WHERE ($1::int IS NULL OR p.target_id = $1) AND ($2::int[] IS NULL OR p.target_id = ANY($2)) AND p.last_seen > now() - make_interval(days => $3)
    ORDER BY (NOT p.learning AND p.known_at IS NULL AND p.level IN ('ERROR', 'FATAL', 'PANIC') AND p.first_seen > now() - interval '7 days') DESC, p.first_seen DESC LIMIT 300`, [targetId, scope, days]))
    .map((p) => ({ targetId: p.target_id, db: p.db, fp: p.fp, level: p.level, sample: p.sample, firstSeen: p.first_seen, lastSeen: p.last_seen, seen: Number(p.seen),
      isNew: !p.learning && !p.known_at && ERRORISH.has(p.level) && Date.now() - new Date(p.first_seen) < 7 * 86400e3, learning: p.learning, knownBy: p.known_name || null, knownAt: p.known_at }));
}

// ---------- top talkers
/** The busiest users, applications and client addresses over a window, from logs, sessions and first-seen clients. */
export async function topTalkers({ targetId = null, scope = null, hours = 24 } = {}) {
  const p = [hours, targetId, scope];
  const logUsers = await many(`SELECT user_name AS k, count(*)::int AS lines, count(*) FILTER (WHERE level IN ('ERROR', 'FATAL', 'PANIC'))::int AS errors,
      count(*) FILTER (WHERE level = 'SLOW')::int AS slow, coalesce(sum(duration_ms) FILTER (WHERE level = 'SLOW'), 0) AS slow_ms, count(DISTINCT target_id)::int AS dbs
    FROM mon_logs WHERE at > now() - make_interval(hours => $1) AND user_name <> '' AND ($2::int IS NULL OR target_id = $2) AND ($3::int[] IS NULL OR target_id = ANY($3)) GROUP BY 1 ORDER BY lines DESC LIMIT 15`, p);
  const logApps = await many(`SELECT app AS k, count(*)::int AS lines, count(*) FILTER (WHERE level IN ('ERROR', 'FATAL', 'PANIC'))::int AS errors,
      count(*) FILTER (WHERE level = 'SLOW')::int AS slow, coalesce(sum(duration_ms) FILTER (WHERE level = 'SLOW'), 0) AS slow_ms, count(DISTINCT target_id)::int AS dbs
    FROM mon_logs WHERE at > now() - make_interval(hours => $1) AND app <> '' AND ($2::int IS NULL OR target_id = $2) AND ($3::int[] IS NULL OR target_id = ANY($3)) GROUP BY 1 ORDER BY lines DESC LIMIT 15`, p);
  // sessions right now, from each database's latest sessions snapshot
  const snaps = await many(`SELECT s.target_id, t.name, s.data FROM mon_snapshots s JOIN mon_targets t ON t.id = s.target_id
    WHERE s.kind = 'sessions' AND ($1::int IS NULL OR s.target_id = $1) AND ($2::int[] IS NULL OR s.target_id = ANY($2))`, [targetId, scope]);
  const sess = { user: new Map(), app: new Map(), client: new Map() };
  for (const s of snaps) for (const x of s.data?.items || []) {
    for (const [k, v] of [['user', x.user], ['app', x.app], ['client', x.client]]) {
      if (!v) continue;
      const cur = sess[k].get(v) || { sessions: 0, active: 0, dbs: new Set() };
      cur.sessions++; if (x.state === 'active') cur.active++; cur.dbs.add(s.name);
      sess[k].set(v, cur);
    }
  }
  const merge = (logRows, m) => {
    const out = new Map(logRows.map((r) => [r.k, { name: r.k, lines: r.lines, errors: r.errors, slow: r.slow, slowSec: Math.round(Number(r.slow_ms) / 1000), dbs: r.dbs, sessions: 0, active: 0 }]));
    for (const [k, v] of m) { const cur = out.get(k) || { name: k, lines: 0, errors: 0, slow: 0, slowSec: 0, dbs: 0, sessions: 0, active: 0 }; cur.sessions = v.sessions; cur.active = v.active; cur.dbs = Math.max(cur.dbs, v.dbs.size); out.set(k, cur); }
    return [...out.values()].sort((a, b) => (b.lines + b.sessions * 50) - (a.lines + a.sessions * 50)).slice(0, 12);
  };
  const known = await many(`SELECT addr, min(first_seen) AS first_seen FROM mon_known_clients WHERE ($1::int IS NULL OR target_id = $1) AND ($2::int[] IS NULL OR target_id = ANY($2)) GROUP BY 1`, [targetId, scope]);
  const firstSeen = Object.fromEntries(known.map((k) => [k.addr, k.first_seen]));
  const clients = [...sess.client.entries()].map(([addr, v]) => ({ name: addr, sessions: v.sessions, active: v.active, dbs: v.dbs.size, firstSeen: firstSeen[addr] || null }))
    .sort((a, b) => b.sessions - a.sessions).slice(0, 12);
  return { hours, users: merge(logUsers, sess.user), apps: merge(logApps, sess.app), clients };
}

// ---------- saved searches
export async function savedSearches(userId) {
  return (await many(`SELECT s.*, u.name AS owner_name, r.threshold, r.options AS rule_options, r.enabled AS rule_enabled, r.severity AS rule_severity
    FROM mon_searches s LEFT JOIN users u ON u.id = s.owner LEFT JOIN mon_rules r ON r.id = s.rule_id WHERE s.owner = $1 OR s.shared ORDER BY s.name`, [userId]))
    .map((s) => ({ id: s.id, name: s.name, q: s.q, shared: s.shared, mine: s.owner === userId, owner: s.owner_name,
      alert: s.rule_id ? { ruleId: s.rule_id, threshold: s.threshold, windowSec: s.rule_options?.windowSec, enabled: s.rule_enabled, severity: s.rule_severity } : null }));
}
