// Hourly roll-ups: each metric's average, low and high per hour, kept for a year (an admin setting), so long ranges
// (30 days, 90 days, a year) stay fast and the raw readings can be cleared after their 14 days.
import { one, many, q } from '../db.js';

const KEY = 'monitor_rollup';
/** Roll up every complete hour since the last run (at most 30 days back), then drop roll-ups past their retention. */
export async function rollUp({ now = new Date(), keepDays = null } = {}) {
  const st = (await one('SELECT value FROM app_settings WHERE key = $1', [KEY]))?.value || {};
  const end = new Date(Math.floor(now.getTime() / 3600e3) * 3600e3);
  const start = st.upTo ? new Date(Math.max(new Date(st.upTo).getTime() - 3600e3, end.getTime() - 30 * 86400e3)) : new Date(end.getTime() - 30 * 86400e3);
  const r = await one(`WITH x AS (
      INSERT INTO mon_points_hourly (target_id, metric, hour, avg, min, max, n)
      SELECT target_id, metric, date_trunc('hour', at), avg(value), min(value), max(value), count(*)::int FROM mon_points WHERE at >= $1 AND at < $2 GROUP BY 1, 2, 3
      ON CONFLICT (target_id, metric, hour) DO UPDATE SET avg = EXCLUDED.avg, min = EXCLUDED.min, max = EXCLUDED.max, n = EXCLUDED.n RETURNING 1)
    SELECT count(*)::int AS n FROM x`, [start, end]);
  await q('INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = now()', [KEY, JSON.stringify({ upTo: end, at: new Date() })]);
  const { settings } = await import('./index.js');
  const days = keepDays ?? (await settings()).rollupDays ?? 400;
  await q('DELETE FROM mon_points_hourly WHERE hour < now() - make_interval(days => $1)', [days]);
  return { rows: r.n, from: start, to: end };
}

/** Readings from the roll-ups in buckets of `step` seconds: averages, except the metrics where the worst reading matters. */
export async function hourlySeries(id, metrics, span, step) {
  return many(`SELECT metric, date_bin(make_interval(secs => $3), hour, TIMESTAMPTZ '2000-01-01') AS t,
      CASE WHEN metric = 'up' THEN min(min) WHEN metric ~ '^(longest|idle_in_tx_sec|blocked|deadlocks|archive_failures)' THEN max(max) ELSE sum(avg * n) / nullif(sum(n), 0) END AS v
    FROM mon_points_hourly WHERE target_id = $1 AND metric = ANY($2) AND hour > now() - make_interval(secs => $4) GROUP BY 1, 2 ORDER BY 2`, [id, metrics, step, span]);
}
