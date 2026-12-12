// Background jobs: every scheduled piece of work HEX does runs through runJob, so HEX can show
// when it last ran, how long it took, what it did and whether it failed.
import { one, q } from '../db.js';

/** Declare a job (once, at start-up). */
export async function registerJob(name, description, schedule, everySec) {
  await q(`INSERT INTO jobs (name, description, schedule, every_sec) VALUES ($1, $2, $3, $4)
    ON CONFLICT (name) DO UPDATE SET description = $2, schedule = $3, every_sec = $4`, [name, description, schedule, everySec]);
}

/** Run a job's function and record the outcome. fn returns a short result: a string, a count, or nothing. */
export async function runJob(name, fn, { history = true } = {}) {
  const started = new Date(), t0 = Date.now();
  let ok = true, result = '';
  try {
    const r = await fn();
    result = typeof r === 'string' ? r : typeof r === 'number' ? (r ? `${r} done` : 'Nothing due') : 'Done';
  } catch (e) { ok = false; result = String(e.message || e).slice(0, 500); }
  const took = Date.now() - t0;
  await q(`UPDATE jobs SET last_start = $2, took_ms = $3, ok = $4, result = $5, runs = runs + 1, failures = failures + CASE WHEN $4 THEN 0 ELSE 1 END WHERE name = $1`, [name, started, took, ok, result]);
  if (!ok || (history && result !== 'Nothing due')) await q('INSERT INTO job_runs (job, started, took_ms, ok, result) VALUES ($1, $2, $3, $4, $5)', [name, started, took, ok, result]);
  return { ok, result, took };
}

/** Keep 30 days of job history. */
export async function purgeJobRuns() {
  const r = await one("WITH d AS (DELETE FROM job_runs WHERE started < now() - interval '30 days' RETURNING 1) SELECT count(*)::int AS n FROM d");
  return r.n;
}
