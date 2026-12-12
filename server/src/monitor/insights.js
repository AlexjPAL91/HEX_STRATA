// Hex insights: learned baselines, evidence for incidents, and problems (related incidents with a likely root cause).
import { one, many, q } from '../db.js';

/* ---------- Learned baselines ---------- */

// metrics that have a meaningful "normal" (not up/down, not counters of rare events)
export const BASELINED = ['response_ms', 'connections', 'connections_pct', 'active_sessions', 'db_load', 'tps', 'rollbacks_per_sec', 'rows_written_per_sec',
  'rows_read_per_sec', 'cache_hit_pct', 'temp_bytes_per_sec', 'longest_query_sec', 'blocked_sessions', 'replication_lag_sec', 'idle_in_tx', 'host_cpu_pct', 'host_mem_pct'];
// the smallest spread a band may have, so a metric that has never moved doesn't alert on the first wobble
const FLOOR = { response_ms: 5, connections: 1, connections_pct: 1, active_sessions: 0.5, db_load: 0.2, tps: 0.5, rollbacks_per_sec: 0.2, rows_written_per_sec: 1,
  rows_read_per_sec: 5, cache_hit_pct: 0.5, temp_bytes_per_sec: 1024, longest_query_sec: 2, blocked_sessions: 0.5, replication_lag_sec: 2, idle_in_tx: 0.5, host_cpu_pct: 3, host_mem_pct: 2 };

/** Hour of the week in UTC: 0 = Sunday 00:00 … 167 = Saturday 23:00. */
export const howOf = (d) => { const x = new Date(d); return x.getUTCDay() * 24 + x.getUTCHours(); };

/**
 * Learn what's normal from the readings, robustly: the median, and a spread from the middle half of the readings
 * (interquartile range ÷ 1.349, the standard deviation of a normal distribution), so trouble that recurs now and then
 * doesn't get learned as normal.
 * Learn what's normal from the readings: per metric and hour of the week over the last 4 weeks,
 * and over all hours of the last 7 days as a fallback while history is short. Runs hourly.
 */
export async function learnBaselines(targetId = null) {
  const r = await one(`WITH src AS (
      SELECT target_id, metric, at, value FROM mon_points
      WHERE at > now() - interval '28 days' AND metric = ANY($1) AND value IS NOT NULL AND ($2::int IS NULL OR target_id = $2)),
    rows AS (
      SELECT target_id, metric, (extract(dow FROM at AT TIME ZONE 'UTC') * 24 + extract(hour FROM at AT TIME ZONE 'UTC'))::int AS how,
        percentile_cont(0.5) WITHIN GROUP (ORDER BY value) AS mean,
        (percentile_cont(0.75) WITHIN GROUP (ORDER BY value) - percentile_cont(0.25) WITHIN GROUP (ORDER BY value)) / 1.349 AS sd, count(*)::int AS n FROM src GROUP BY 1, 2, 3
      UNION ALL
      SELECT target_id, metric, -1, percentile_cont(0.5) WITHIN GROUP (ORDER BY value),
        (percentile_cont(0.75) WITHIN GROUP (ORDER BY value) - percentile_cont(0.25) WITHIN GROUP (ORDER BY value)) / 1.349, count(*)::int FROM src WHERE at > now() - interval '7 days' GROUP BY 1, 2),
    up AS (
      INSERT INTO mon_baselines (target_id, metric, how, mean, sd, n, updated_at) SELECT target_id, metric, how, mean, sd, n, now() FROM rows
      ON CONFLICT (target_id, metric, how) DO UPDATE SET mean = EXCLUDED.mean, sd = EXCLUDED.sd, n = EXCLUDED.n, updated_at = now() RETURNING 1)
    SELECT count(*)::int AS n FROM up`, [BASELINED, targetId]);
  return r.n;
}

/** { metric: { how: {mean, sd, n} } } for one target. */
export async function baselinesOf(targetId) {
  const out = {};
  for (const b of await many('SELECT metric, how, mean, sd, n FROM mon_baselines WHERE target_id = $1', [targetId])) (out[b.metric] ||= {})[b.how] = b;
  return out;
}

/** Normal for a metric at a moment: the hour-of-week figure once it has 20 readings, else all hours once they have 30. */
export function normalAt(bl, metric, at, k = 2) {
  const m = bl?.[metric];
  if (!m) return null;
  const h = m[howOf(at)];
  const b = h && h.n >= 20 ? h : m[-1] && m[-1].n >= 30 ? m[-1] : null;
  if (!b) return null;
  const sd = Math.max(b.sd, Math.abs(b.mean) * 0.05, FLOOR[metric] ?? 0);
  return { mean: b.mean, sd, lo: Math.max(0, b.mean - k * sd), hi: b.mean + k * sd, n: b.n, hourly: b === h };
}

/* ---------- Evidence: what Hex saw when an incident opened ---------- */

const dur = (s) => (s == null ? '' : s >= 3600 ? `${(s / 3600).toFixed(1)} h` : s >= 90 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`);
const who = (s) => [s.user, s.app].filter(Boolean).join(' · ');
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0);

/** A short explanation and the rows behind it, from the poll that opened the incident. */
export function evidenceFor(metric, res, error) {
  if (metric === 'up') return { text: error ? `Hex couldn’t connect: ${error}` : 'Hex couldn’t run its checks.', items: [] };
  if (!res) return null;
  const S = res.snapshots, A = res.ash;
  const loadText = () => {
    if (!A || !A.load) return null;
    const [w, v] = Object.entries(A.waits).sort((a, b) => b[1] - a[1])[0];
    const t = A.top[0];
    return { text: `Database load ${A.load.toFixed(1)} sessions; ${pct(v, A.load)}% waiting on ${w}.${t ? ` Busiest: ${t.user}${t.app ? ' · ' + t.app : ''}, ${t.wait}.` : ''}`, query: t?.query || null, waits: A.waits, items: A.top.slice(0, 5) };
  };
  switch (metric) {
    case 'blocked_sessions': {
      const roots = (S.locks?.blockers || []).filter((b) => b.root).sort((a, b) => b.blocking - a.blocking);
      const r = roots[0];
      if (!r) return null;
      return { text: `Session ${r.pid} (${who(r)}) ${/idle in transaction/.test(r.state || '') ? 'is idle in a transaction and' : 'is'} holding locks that block ${r.blocking} ${r.blocking === 1 ? 'session' : 'sessions'}; its transaction has been open ${dur(r.xactSec)}.`,
        query: r.query, pid: r.pid, items: S.locks.blocked.slice(0, 10) };
    }
    case 'longest_query_sec': {
      const s = (S.sessions?.items || []).filter((x) => x.state === 'active').sort((a, b) => (b.querySec || 0) - (a.querySec || 0))[0];
      return s ? { text: `Session ${s.pid} (${who(s)}) has been running one query for ${dur(s.querySec)}${s.wait ? `, waiting on ${s.wait}` : ''}.`, query: s.query, pid: s.pid } : null;
    }
    case 'idle_in_tx_sec': case 'idle_in_tx': {
      const s = (S.sessions?.items || []).filter((x) => /transaction/.test(x.state || '')).sort((a, b) => (b.stateSec || 0) - (a.stateSec || 0))[0];
      return s ? { text: `Session ${s.pid} (${who(s)}) has done nothing inside an open transaction for ${dur(s.stateSec)}.`, query: s.query, pid: s.pid } : null;
    }
    case 'connections': case 'connections_pct': {
      const by = {};
      for (const s of S.sessions?.items || []) { const k = s.app || s.user || 'unknown'; by[k] = (by[k] || 0) + 1; }
      const top = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 5);
      return { text: top.length ? `Most connections come from ${top.map(([k, n]) => `${k} (${n})`).join(', ')}.` : 'No client connections to this database.', items: top.map(([app, n]) => ({ app, n })) };
    }
    case 'replication_lag_sec': {
      const st = (S.replication?.standbys || []).sort((a, b) => (b.replay_lag || 0) - (a.replay_lag || 0))[0];
      if (S.replication?.role === 'replica') return { text: `This replica is ${dur(res.metrics.replication_lag_sec)} behind ${S.replication.replica?.upstream || 'its primary'}.` };
      return st ? { text: `Replica ${st.name || st.client} is ${dur(st.replay_lag)} behind (${st.state}, ${st.sync_state}).` } : null;
    }
    case 'archive_age_sec': case 'archive_failures': {
      const a = S.backups?.archiver;
      return a ? { text: a.last_failed_wal ? `Last failure: ${a.last_failed_wal}. Last archived: ${a.last_archived_wal || 'none'}.` : `Last archived: ${a.last_archived_wal || 'none'}.` } : null;
    }
    case 'deadlocks': return { text: 'PostgreSQL broke a deadlock by cancelling a transaction. The database log has the two statements involved.' };
    default: return loadText();
  }
}

/* ---------- Problems: related incidents and their likely root cause ---------- */

// what can cause what: an incident on a metric on the right can be a result of one on the left
export const CAUSES = {
  up: ['*'],
  idle_in_tx_sec: ['blocked_sessions', 'longest_query_sec', 'xid_age_pct', 'db_load', 'active_sessions', 'connections', 'connections_pct', 'response_ms', 'tps'],
  blocked_sessions: ['longest_query_sec', 'db_load', 'active_sessions', 'connections', 'connections_pct', 'response_ms', 'tps', 'longest_tx_sec'],
  longest_query_sec: ['db_load', 'active_sessions', 'response_ms', 'temp_bytes_per_sec', 'connections', 'connections_pct', 'tps'],
  deadlocks: ['rollbacks_per_sec'],
  temp_bytes_per_sec: ['response_ms', 'db_load', 'active_sessions'],
  cache_hit_pct: ['response_ms', 'db_load', 'active_sessions', 'tps'],
  db_load: ['response_ms', 'connections', 'connections_pct', 'active_sessions', 'tps'],
  active_sessions: ['response_ms', 'connections', 'connections_pct', 'tps'],
  connections: ['connections_pct', 'response_ms'],
  connections_pct: ['response_ms'],
  archive_failures: ['archive_age_sec'],
};
const causes = (a, b) => a !== b && (CAUSES[a]?.includes('*') || CAUSES[a]?.includes(b));
export const WINDOW_MIN = 30; // incidents opening within this long of a live problem's last activity join it

/** The likely root among a problem's incidents: one nothing else in the problem can explain; the earliest of those. */
export function pickRoot(incs) {
  const cands = incs.filter((i) => !incs.some((o) => o.id !== i.id && causes(o.metric, i.metric)));
  return (cands.length ? cands : incs).slice().sort((a, b) => new Date(a.opened_at) - new Date(b.opened_at) || a.id - b.id)[0];
}
/** Edges between a problem's incidents: [fromId, toId]. */
export function edgesOf(incs) {
  const out = [];
  for (const a of incs) for (const b of incs) if (causes(a.metric, b.metric)) out.push([a.id, b.id]);
  return out;
}

const SEV = { critical: 0, warning: 1, info: 2 };
async function refreshProblem(pid) {
  const incs = await many('SELECT * FROM mon_incidents WHERE problem_id = $1 ORDER BY opened_at, id', [pid]);
  if (!incs.length) return;
  const t = await one('SELECT name FROM mon_targets WHERE id = $1', [incs[0].target_id]);
  const root = pickRoot(incs);
  const sev = incs.map((i) => i.severity).sort((a, b) => SEV[a] - SEV[b])[0];
  const others = incs.length - 1;
  const title = `${root.title.replace(` on ${t.name}`, '').replace(` is down`, ' down')} on ${t.name}${others ? ` (+${others} related)` : ''}`;
  const live = incs.filter((i) => i.status !== 'resolved');
  const lastSeen = incs.reduce((m, i) => (new Date(i.last_seen) > m ? new Date(i.last_seen) : m), new Date(0));
  await q(`UPDATE mon_problems SET title = $2, severity = $3, root_incident_id = $4, cause = $5, last_seen = $6,
      status = $7, resolved_at = CASE WHEN $7 = 'resolved' THEN coalesce(resolved_at, $8) ELSE NULL END WHERE id = $1`,
    [pid, title, sev, root.id, root.evidence?.text || '', lastSeen, live.length ? 'open' : 'resolved',
      live.length ? null : incs.reduce((m, i) => (i.resolved_at && new Date(i.resolved_at) > m ? new Date(i.resolved_at) : m), new Date(0))]);
}

/** Put a newly opened incident into its database's live problem, or start a new one. */
export async function attachToProblem(inc, at) {
  let p = await one(`SELECT id FROM mon_problems WHERE target_id = $1 AND status = 'open' AND last_seen > $2::timestamptz - make_interval(mins => $3) ORDER BY opened_at DESC LIMIT 1`,
    [inc.target_id, at, WINDOW_MIN]);
  if (!p) p = await one('INSERT INTO mon_problems (target_id, title, severity, opened_at, last_seen) VALUES ($1, $2, $3, $4, $4) RETURNING id', [inc.target_id, inc.title, inc.severity, at]);
  await q('UPDATE mon_incidents SET problem_id = $2 WHERE id = $1', [inc.id, p.id]);
  await refreshProblem(p.id);
  return p.id;
}
/** After an incident changes (still breaching, cleared, resolved by hand). */
export async function touchProblem(incidentId) {
  const r = await one('SELECT problem_id FROM mon_incidents WHERE id = $1', [incidentId]);
  if (r?.problem_id) await refreshProblem(r.problem_id);
}
