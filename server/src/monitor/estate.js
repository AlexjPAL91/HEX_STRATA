// Running the estate: auto-discovery, dependency-aware alerts, synthetic checks, versions and support dates,
// scheduled jobs, and business services with their availability.
import crypto from 'node:crypto';
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound, badRequest, forbidden } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';
import { config } from '../config.js';
import { seal, open } from './secrets.js';
import { scan, PORTS, expand } from './collectors/discover.js';
import { runCheck, judge } from './collectors/synthetic.js';
import { awsRdsInstances, azureDatabases } from './cloud.js';
import { scopeFor, assertTarget, inScope } from './spaces.js';

const DAY = 86400e3;

// ======================================================================= dependencies
/** If something this database depends on is down, the incident about to open is held: { by, reason } or null. */
export async function heldBy(t) {
  const deps = (t.depends_on || []).filter((x) => x !== t.id);
  if (!deps.length) return null;
  const down = await one(`SELECT x.id, x.name, x.state, (SELECT i.id FROM mon_incidents i WHERE i.target_id = x.id AND i.status <> 'resolved' AND (i.metric = 'up' OR i.severity = 'critical')
      ORDER BY (i.metric = 'up') DESC, i.opened_at LIMIT 1) AS inc
    FROM mon_targets x WHERE x.id = ANY($1) AND x.enabled ORDER BY (x.state = 'down') DESC LIMIT 1`, [deps]);
  if (!down || (down.state !== 'down' && !down.inc)) return null;
  return { by: down.inc || null, reason: down.state === 'down' ? `${down.name} is down` : `${down.name} has a critical incident` };
}

/** Let held incidents go once what they depended on has recovered: any still open are sent as usual. */
export async function releaseHeld({ announce = true, now = new Date() } = {}) {
  const held = await many(`SELECT i.*, t.depends_on FROM mon_incidents i JOIN mon_targets t ON t.id = i.target_id WHERE i.status <> 'resolved' AND i.held_reason IS NOT NULL`);
  let n = 0;
  for (const i of held) {
    const t = await one('SELECT * FROM mon_targets WHERE id = $1', [i.target_id]);
    if (await heldBy(t)) continue;
    await q('UPDATE mon_incidents SET held_reason = NULL WHERE id = $1', [i.id]);
    await q("INSERT INTO mon_incident_events (incident_id, at, kind, text) VALUES ($1, $2, 'note', $3)", [i.id, now, `What it depended on has recovered and this is still open, so Hex sent it as usual. (It had been held: ${i.held_reason}.)`]);
    if (announce && !t.options?.sample) {
      const r = i.rule_id ? await one('SELECT * FROM mon_rules WHERE id = $1', [i.rule_id]) : null;
      const { announce: send } = await import('./channels.js');
      await send('opened', i, t, r).catch(() => {});
    }
    n++;
  }
  return n;
}

// ======================================================================= synthetic checks
const WRITES = /\b(insert|update|delete|merge|upsert|drop|alter|create|truncate|grant|revoke|exec|execute|call|copy|into|set|lock|vacuum|analyze|reindex|cluster|comment|refresh|attach|detach|shutdown|kill|dbcc|backup|restore|bulk|openrowset|xp_\w+|sp_\w+)\b/i;
/** A synthetic check runs one read-only statement: SELECT or WITH … SELECT, nothing that writes, one statement only. MongoDB: a find, count or ping. */
export function checkSql(engine, sql) {
  const s = String(sql || '').trim().replace(/;\s*$/, '');
  if (engine === 'mongodb') {
    let j; try { j = JSON.parse(s); } catch { throw badRequest('For MongoDB, write the check as a command in JSON, like {"count": "payments"} or {"ping": 1}.'); }
    const cmd = Object.keys(j)[0];
    if (!['ping', 'count', 'find', 'countDocuments', 'listCollections'].includes(cmd)) throw badRequest('A MongoDB check can be ping, count, find or listCollections.');
    if (JSON.stringify(j).includes('$out') || JSON.stringify(j).includes('$merge')) throw badRequest('A check can’t write.');
    return s;
  }
  if (!s) throw badRequest('Write the query the check runs.');
  if (s.includes(';')) throw badRequest('One statement only.');
  if (/--|\/\*/.test(s)) throw badRequest('Leave comments out of the check.');
  if (!/^(select|with)\b/i.test(s)) throw badRequest('A check runs a SELECT (or WITH … SELECT).');
  const m = WRITES.exec(s.replace(/'[^']*'/g, "''"));
  if (m) throw badRequest(`A check only reads; “${m[1]}” isn’t allowed.`);
  return s;
}

export { runCheck, judge };

/** Consecutive failures of each check from each site, newest first. */
async function streaks(checkIds) {
  if (!checkIds.length) return [];
  return many(`SELECT check_id, site, count(*)::int AS fails FROM (
      SELECT r.check_id, r.site, (r.ok OR r.state IN ('late', 'off')) AS ok, sum(CASE WHEN r.ok OR r.state IN ('late', 'off') THEN 1 ELSE 0 END) OVER (PARTITION BY r.check_id, r.site ORDER BY r.at DESC) AS oks
      FROM mon_synthetic_runs r WHERE r.check_id = ANY($1) AND r.at > now() - interval '2 days') x WHERE oks = 0 AND NOT ok GROUP BY 1, 2`, [checkIds]);
}

/** Store a run, then let the alert rules see the database's worst streak of failures. */
// ---- data freshness and volume
const tzOf = async () => (await import('../config.js')).config.timezone || 'America/New_York';
/** Was the data there in time? `value` is the newest timestamp the check returned. */
export async function judgeFreshness(check, value, at) {
  const o = check.options || {};
  const v = value ? new Date(value) : null;
  if (!v || Number.isNaN(v.getTime())) return { state: 'late', error: 'The check returned no timestamp: no data at all.' };
  if (o.maxAgeMin && at - v > o.maxAgeMin * 60e3) return { state: 'late', error: `The newest row is ${Math.round((at - v) / 60e3)} min old; allowed ${o.maxAgeMin} min.` };
  if (o.due) {
    const { partsIn, zoned } = await import('./holidays.js');
    const tz = o.tz || await tzOf();
    const p = partsIn(at, tz), [hh, mm] = o.due.split(':').map(Number);
    const days = o.days?.length ? o.days : [0, 1, 2, 3, 4, 5, 6];
    if (days.includes(p.weekday) && p.h * 60 + p.mi >= hh * 60 + mm && v < zoned(p.y, p.m, p.d, 0, 0, tz)) return { state: 'late', error: `Nothing from today yet; it was due by ${o.due}. The newest is from ${v.toISOString().slice(0, 16).replace('T', ' ')} UTC.` };
  }
  return { state: 'ok', error: null };
}
/** Is the count usual? Compared with the median of the same weekday and hour over the last four weeks. */
export async function judgeVolume(check, value, site, at) {
  const o = check.options || {}, n = Number(value);
  if (value === null || value === undefined || Number.isNaN(n)) return { state: 'fail', error: 'The check didn’t return a number.' };
  const tz = o.tz || await tzOf();
  const { partsIn } = await import('./holidays.js');
  const p = partsIn(at, tz);
  const hist = (await many(`SELECT at, value FROM mon_synthetic_runs WHERE check_id = $1 AND site = $2 AND at > $3::timestamptz - interval '29 days' AND at < $3::timestamptz - interval '6 days' AND state = 'ok'`, [check.id, site, at]))
    .filter((r) => { const q2 = partsIn(new Date(r.at), tz); return q2.weekday === p.weekday && q2.h === p.h; }).map((r) => Number(r.value)).filter((x) => !Number.isNaN(x)).sort((a, b) => a - b);
  if (hist.length < 2) return { state: 'ok', error: null, learning: true };
  const med = hist[Math.floor(hist.length / 2)];
  if (med < (o.minUsual ?? 10)) return { state: 'ok', error: null };
  const low = o.lowPct ?? 50, high = o.highPct ?? null;
  if (n < (med * low) / 100) return { state: 'off', error: `${n.toLocaleString('en-US')}: usually about ${Math.round(med).toLocaleString('en-US')} at this hour on this weekday (under ${low}%).` };
  if (high && n > (med * high) / 100) return { state: 'off', error: `${n.toLocaleString('en-US')}: usually about ${Math.round(med).toLocaleString('en-US')} at this hour on this weekday (over ${high}%).` };
  return { state: 'ok', error: null };
}
/** Data checks on a database: how many are late, and how many unusual, going by each one's latest result. */
async function dataMetrics(targetId) {
  const rows = await many(`SELECT s.kind, (SELECT state FROM mon_synthetic_runs r WHERE r.check_id = s.id ORDER BY r.at DESC LIMIT 1) AS state FROM mon_synthetics s WHERE s.target_id = $1 AND s.enabled AND s.kind <> 'check'`, [targetId]);
  if (!rows.length) return {};
  return { data_late: rows.filter((r) => r.kind === 'freshness' && r.state === 'late').length, data_volume_off: rows.filter((r) => r.kind === 'volume' && r.state === 'off').length };
}

export async function recordRun(check, site, r, at = new Date(), opts = {}) {
  let state = r.ok ? 'ok' : 'fail';
  if (r.ok && check.kind === 'freshness') { const j = await judgeFreshness(check, r.value, at); state = j.state; if (j.error) r = { ...r, ok: false, error: j.error }; }
  if (r.ok && check.kind === 'volume') { const j = await judgeVolume(check, r.value, site, at); state = j.state; if (j.error) r = { ...r, ok: false, error: j.error }; }
  await q('INSERT INTO mon_synthetic_runs (check_id, site, at, ok, ms, value, error, state) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [check.id, site, at, r.ok, r.ms ?? null, r.value ?? null, r.error ? String(r.error).slice(0, 900) : null, state]);
  const ids = (await many('SELECT id FROM mon_synthetics WHERE target_id = $1 AND enabled', [check.target_id])).map((x) => x.id);
  const st = await streaks(ids);
  const worst = st.reduce((a, s) => Math.max(a, s.fails), 0);
  const t = await one('SELECT * FROM mon_targets WHERE id = $1', [check.target_id]);
  const { evaluate } = await import('./index.js');
  const failing = st.filter((s) => s.fails === worst && worst > 0)[0];
  const evidence = failing ? { synthetic: { check: (await one('SELECT name FROM mon_synthetics WHERE id = $1', [failing.check_id]))?.name, site: failing.site, error: r.error } } : null;
  const data = await dataMetrics(t.id);
  const dataEvidence = state === 'late' || state === 'off' ? { synthetic: { check: check.name, site, error: r.error } } : evidence;
  await evaluate(t, { synthetic_failures: worst, ...data }, at, null, dataEvidence || evidence, { quiet: opts.quiet ?? t.mode === 'sample' });
  return worst;
}

const siteName = async (s) => (s === 'hex' ? 'Hex' : (await one('SELECT name FROM mon_agents WHERE id = $1', [Number(s.split(':')[1]) || 0]))?.name || s);

/** Run Hex's own due checks (site "hex") against databases it connects to directly. Sample databases are simulated, from every site. */
export async function syntheticTick(now = new Date()) {
  const checks = await many(`SELECT s.*, t.engine, t.mode, t.name AS target FROM mon_synthetics s JOIN mon_targets t ON t.id = s.target_id
    WHERE s.enabled AND t.enabled AND (('hex' = ANY(s.sites) AND t.mode = 'direct') OR t.mode = 'sample')`);
  if (!checks.length) return 0;
  // sample agents that only run checks stay online while the samples run
  const sampleSites = [...new Set(checks.filter((c) => c.mode === 'sample').flatMap((c) => c.sites).filter((x) => x.startsWith('agent:')).map((x) => Number(x.slice(6))))];
  if (sampleSites.length) await q("UPDATE mon_agents SET last_seen = $2 WHERE id = ANY($1) AND sample AND last_seen > $2::timestamptz - interval '1 day'", [sampleSites, now]);
  const last = await many(`SELECT check_id, site, max(at) AS at FROM mon_synthetic_runs WHERE check_id = ANY($1) GROUP BY 1, 2`, [checks.map((c) => c.id)]);
  const lastOf = (id, site) => last.find((l) => l.check_id === id && l.site === site)?.at;
  let n = 0;
  for (const s of checks) {
    for (const site of s.mode === 'sample' ? s.sites : ['hex']) {
      const l = lastOf(s.id, site);
      if (l && now - new Date(l) < (s.every_sec - 5) * 1000) continue;
      let r;
      if (s.mode === 'sample') r = (await import('./sample-ops.js')).sampleSynthetic({ ...s, siteName: site === 'hex' ? 'hex' : await siteName(site) }, site, now);
      else {
        const { COLLECTORS, connectWithin } = await import('./index.js');
        const t = await one('SELECT * FROM mon_targets WHERE id = $1', [s.target_id]);
        let c = null;
        try { c = await connectWithin(COLLECTORS[t.engine], t, await open(t.secret)); r = await runCheck(t.engine, c, s); }
        catch (e) { r = { ok: false, ms: null, value: null, error: String(e.message || e) }; }
        finally { if (c) await c.end().catch(() => {}); }
      }
      await recordRun(s, site, r, now);
      n++;
    }
  }
  return n;
}

// ======================================================================= versions and support
/** Engine and major version from a database's info snapshot. */
export function versionOf(engine, info) {
  const v = String(info?.version || info?.versionFull || '');
  if (engine === 'sqlserver') {
    if (/Azure SQL Database/i.test(v)) return { major: 'azure', build: v };
    const full = String(info?.versionFull || v);
    const m = /\b(1[0-9])\.\d+\.\d+/.exec(full) || /SQL Server (20\d\d)/.exec(full);
    const byYear = { 2025: '17', 2022: '16', 2019: '15', 2017: '14', 2016: '13', 2014: '12', 2012: '11' };
    const major = m ? (m[1].length === 4 ? byYear[m[1]] : m[1]) : null;
    const build = /\b1[0-9]\.\d+\.\d+(\.\d+)?/.exec(full)?.[0] || null;
    return { major, build, cu: /\b(CU\d+|RTM|GDR)[^)\s]*/.exec(full)?.[0] || null };
  }
  if (engine === 'postgres') { const m = /PostgreSQL (\d+)(?:\.(\d+))?/.exec(v); return { major: m?.[1] || null, build: m ? `${m[1]}.${m[2] || 0}` : null }; }
  if (engine === 'oracle') { const m = /(\d+)\.(\d+)\.\d+/.exec(v) || /(\d+)[cai]/.exec(v); return { major: m?.[1] || null, build: /\d+\.\d+\.\d+\.\d+\.\d+/.exec(v)?.[0] || m?.[0] || null }; }
  if (engine === 'mysql') { const m = /(\d+)\.(\d+)\.(\d+)/.exec(v); return { major: m ? (/mariadb/i.test(v) ? `mariadb-${m[1]}.${m[2]}` : `${m[1]}.${m[2]}`) : null, build: m?.[0] || null }; }
  if (engine === 'mongodb') { const m = /(\d+)\.(\d+)\.(\d+)/.exec(v); return { major: m ? `${m[1]}.${m[2]}` : null, build: m?.[0] || null }; }
  if (engine === 'snowflake') return { major: 'cloud', build: v.replace(/^Snowflake\s*/i, '') || null };
  return { major: null, build: null };
}
const cmpBuild = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); } return 0; };

/** Every database's version, its support dates, and whether it's behind the newest build of that version in the estate. */
export async function versionsView(scope = null, now = new Date()) {
  const ts = await many(`SELECT t.id, t.name, t.engine, t.mode, s.data AS info FROM mon_targets t LEFT JOIN mon_snapshots s ON s.target_id = t.id AND s.kind = 'info' ORDER BY t.name`);
  const life = await many('SELECT * FROM mon_lifecycle');
  const L = Object.fromEntries(life.map((l) => [`${l.engine}|${l.major}`, l]));
  const rows = ts.filter((t) => inScope(scope, t.id)).map((t) => {
    const v = versionOf(t.engine, t.info);
    const l = v.major ? L[`${t.engine}|${v.major}`] : null;
    const until = (d) => (d ? Math.round((new Date(d) - now) / DAY) : null);
    const main = l ? until(l.mainstream_end) : null, ext = l ? until(l.extended_end ?? l.mainstream_end) : null;
    const status = !t.info ? 'unknown' : !l ? (v.major ? 'not_listed' : 'unknown') : (l.mainstream_end === null && l.extended_end === null) ? 'evergreen'
      : ext !== null && ext < 0 ? 'unsupported' : main !== null && main < 0 ? 'extended' : (ext !== null && ext < 365) || (main !== null && main < 180) ? 'ending' : 'supported';
    return { id: t.id, name: t.name, engine: t.engine, sample: t.mode === 'sample', version: t.info?.version || null, versionFull: t.info?.versionFull || null, major: v.major, build: v.build, cu: v.cu || null,
      product: l?.name || null, mainstreamEnd: l?.mainstream_end || null, extendedEnd: l?.extended_end || null, daysToMainstream: main, daysToEnd: ext, note: l?.note || '', source: l?.source || '', status };
  });
  // patch level: the newest build of each version seen across the estate
  const newest = {};
  for (const r of rows) if (r.build && r.major) { const k = `${r.engine}|${r.major}`; if (!newest[k] || cmpBuild(r.build, newest[k]) > 0) newest[k] = r.build; }
  for (const r of rows) { const n = newest[`${r.engine}|${r.major}`]; r.newestInEstate = n || null; r.behind = !!(n && r.build && cmpBuild(r.build, n) < 0); }
  const tally = rows.reduce((a, r) => { a[r.status] = (a[r.status] || 0) + 1; return a; }, {});
  return { at: now, tally, items: rows, lifecycle: life.map((l) => ({ engine: l.engine, major: l.major, name: l.name, released: l.released, mainstreamEnd: l.mainstream_end, extendedEnd: l.extended_end, note: l.note, source: l.source })) };
}

// ======================================================================= scheduled jobs
/** Store the jobs and runs a check found. Returns the metrics for the job rules. */
export async function storeJobs(t, J, at = new Date()) {
  if (J?.jobs) for (const j of J.jobs) await q(`INSERT INTO mon_jobs (target_id, source, name, schedule, enabled, owner, next_run, last_seen) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    ON CONFLICT (target_id, source, name) DO UPDATE SET schedule = $4, enabled = $5, owner = $6, next_run = $7, last_seen = $8`, [t.id, j.source, j.name, j.schedule || '', j.enabled !== false, j.owner || '', j.nextRun || null, at]);
  for (const r of J?.runs || []) {
    let job = await one('SELECT id FROM mon_jobs WHERE target_id = $1 AND source = $2 AND name = $3', [t.id, r.source, r.name]);
    if (!job) job = await one("INSERT INTO mon_jobs (target_id, source, name, last_seen) VALUES ($1, $2, $3, $4) RETURNING id", [t.id, r.source, r.name, at]);
    await q(`INSERT INTO mon_job_runs (job_id, started_at, ended_at, status, duration_sec, message) VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (job_id, started_at) DO UPDATE SET ended_at = $3, status = $4, duration_sec = $5, message = $6`, [job.id, r.started, r.ended || null, r.status, r.durationSec ?? null, String(r.message || '').slice(0, 1000)]);
    // a run Hex saw running and now sees finished replaces the "running" row
    if (r.status !== 'running') await q("DELETE FROM mon_job_runs WHERE job_id = $1 AND status = 'running' AND started_at <= $2 AND started_at > $2::timestamptz - interval '5 seconds' AND started_at <> $2", [job.id, r.started]);
  }
  return jobMetrics(t.id, at);
}

/** Jobs whose latest run failed (in the last week), and jobs running three times longer than usual. */
export async function jobMetrics(targetId, at = new Date()) {
  const has = await one('SELECT count(*)::int AS n FROM mon_jobs WHERE target_id = $1', [targetId]);
  if (!has.n) return {};
  const failing = await one(`SELECT count(*)::int AS n FROM mon_jobs j, LATERAL (SELECT status, started_at FROM mon_job_runs r WHERE r.job_id = j.id AND r.status <> 'running' ORDER BY started_at DESC LIMIT 1) last
    WHERE j.target_id = $1 AND j.enabled AND last.status = 'failed' AND last.started_at > $2::timestamptz - interval '7 days'`, [targetId, at]);
  const long = await one(`SELECT count(*)::int AS n FROM mon_job_runs r JOIN mon_jobs j ON j.id = r.job_id,
      LATERAL (SELECT avg(duration_sec) AS avg FROM (SELECT duration_sec FROM mon_job_runs x WHERE x.job_id = j.id AND x.status = 'succeeded' ORDER BY started_at DESC LIMIT 20) y) u
    WHERE j.target_id = $1 AND r.status = 'running' AND u.avg IS NOT NULL AND extract(epoch FROM $2::timestamptz - r.started_at) > greatest(3 * u.avg, u.avg + 600)`, [targetId, at]);
  return { jobs_failing: failing.n, jobs_long: long.n };
}

export async function jobsView({ scope = null, targetId = null, days = 14 } = {}) {
  const jobs = await many(`SELECT j.*, t.name AS db, t.engine,
      (SELECT row_to_json(r) FROM (SELECT status, started_at, ended_at, duration_sec, message FROM mon_job_runs x WHERE x.job_id = j.id ORDER BY started_at DESC LIMIT 1) r) AS last,
      (SELECT avg(duration_sec) FROM (SELECT duration_sec FROM mon_job_runs x WHERE x.job_id = j.id AND x.status = 'succeeded' ORDER BY started_at DESC LIMIT 20) y) AS avg_sec,
      (SELECT count(*)::int FROM mon_job_runs x WHERE x.job_id = j.id AND x.started_at > now() - make_interval(days => $3)) AS runs,
      (SELECT count(*)::int FROM mon_job_runs x WHERE x.job_id = j.id AND x.status = 'failed' AND x.started_at > now() - make_interval(days => $3)) AS fails,
      (SELECT json_agg(json_build_object('at', started_at, 'status', status, 'sec', duration_sec) ORDER BY started_at) FROM (SELECT started_at, status, duration_sec FROM mon_job_runs x WHERE x.job_id = j.id ORDER BY started_at DESC LIMIT 30) z) AS recent
    FROM mon_jobs j JOIN mon_targets t ON t.id = j.target_id WHERE ($1::int[] IS NULL OR j.target_id = ANY($1)) AND ($2::int IS NULL OR j.target_id = $2)
    ORDER BY (SELECT status FROM mon_job_runs x WHERE x.job_id = j.id ORDER BY started_at DESC LIMIT 1) = 'failed' DESC, t.name, j.name`, [scope, targetId, days]);
  const items = jobs.map((j) => {
    const avg = j.avg_sec === null ? null : Number(j.avg_sec);
    const running = j.last?.status === 'running' ? (Date.now() - new Date(j.last.started_at)) / 1000 : null;
    const state = !j.enabled ? 'disabled' : j.last?.status === 'failed' ? 'failed' : running !== null && avg && running > Math.max(3 * avg, avg + 600) ? 'long' : running !== null ? 'running' : j.last ? 'ok' : 'never';
    return { id: j.id, targetId: j.target_id, db: j.db, engine: j.engine, source: j.source, name: j.name, schedule: j.schedule, enabled: j.enabled, owner: j.owner, nextRun: j.next_run,
      last: j.last, avgSec: avg, runningSec: running, runs: j.runs, fails: j.fails, successPct: j.runs ? (100 * (j.runs - j.fails)) / j.runs : null, recent: j.recent || [], state };
  });
  const tally = items.reduce((a, j) => { a[j.state] = (a[j.state] || 0) + 1; return a; }, {});
  return { days, tally, items };
}

// ======================================================================= business services and availability
const intervals = async (targetIds, from, to) => {
  const rows = await many(`SELECT target_id, greatest(opened_at, $2) AS s, least(coalesce(resolved_at, now()), $3) AS e FROM mon_incidents
    WHERE target_id = ANY($1) AND metric = 'up' AND opened_at < $3 AND coalesce(resolved_at, now()) > $2`, [targetIds, from, to]);
  const by = Object.fromEntries(targetIds.map((id) => [id, []]));
  for (const r of rows) by[r.target_id].push([new Date(r.s).getTime(), new Date(r.e).getTime()]);
  return by;
};
const union = (lists) => {
  const all = lists.flat().sort((a, b) => a[0] - b[0]), out = [];
  for (const [s, e] of all) { if (out.length && s <= out[out.length - 1][1]) out[out.length - 1][1] = Math.max(out[out.length - 1][1], e); else out.push([s, e]); }
  return out;
};
const intersect = (lists) => {
  if (!lists.length) return [];
  let cur = union([lists[0]]);
  for (const l of lists.slice(1)) {
    const u = union([l]), out = [];
    for (const [a, b] of cur) for (const [c, d] of u) { const s = Math.max(a, c), e = Math.min(b, d); if (s < e) out.push([s, e]); }
    cur = out;
  }
  return cur;
};
const clip = (iv, from, to) => iv.map(([s, e]) => [Math.max(s, from), Math.min(e, to)]).filter(([s, e]) => e > s);
const minutes = (iv) => iv.reduce((a, [s, e]) => a + (e - s), 0) / 60e3;

/** When a service was down: every member down at once ('any'), or any member down ('all'). Planned maintenance is listed apart. */
export async function serviceDowntime(svc, from, to) {
  if (!svc.target_ids.length) return { down: [], planned: [] };
  const by = await intervals(svc.target_ids, from, to);
  const down = svc.needs === 'any' ? intersect(svc.target_ids.map((id) => by[id])) : union(Object.values(by));
  const { occurrences } = await import('./maintenance.js');
  const planned = [];
  for (const w of await many("SELECT * FROM mon_maint WHERE status IN ('approved', 'done') AND target_ids && $1", [svc.target_ids])) {
    for (const o of occurrences(w, from, to)) planned.push([new Date(o.start).getTime(), new Date(o.end).getTime()]);
  }
  const plannedU = union([planned]);
  // time down inside planned windows doesn't count against availability
  const unplanned = [];
  for (const [s, e] of down) {
    let parts = [[s, e]];
    for (const [ps, pe] of plannedU) parts = parts.flatMap(([a, b]) => (pe <= a || ps >= b ? [[a, b]] : [[a, Math.min(b, ps)], [Math.max(a, pe), b]].filter(([x, y]) => y > x)));
    unplanned.push(...parts);
  }
  return { down: unplanned, planned: clip(plannedU, from.getTime(), to.getTime()), rawDown: down };
}

function monthBounds(month, tz) {
  const [y, m] = month.split('-').map(Number);
  const { zoned } = HOLIDAYS;
  return { from: zoned(y, m, 1, 0, 0, tz), to: m === 12 ? zoned(y + 1, 1, 1, 0, 0, tz) : zoned(y, m + 1, 1, 0, 0, tz), days: new Date(Date.UTC(y, m, 0)).getUTCDate(), y, m };
}
let HOLIDAYS = null;

/** One service's availability for one month, day by day, with the incidents and planned work behind it. */
export async function availability(svc, month, now = new Date()) {
  HOLIDAYS ||= await import('./holidays.js');
  const tz = config.timezone || 'UTC';
  const B = monthBounds(month, tz);
  const to = new Date(Math.min(B.to.getTime(), now.getTime()));
  if (to <= B.from) return { month, future: true };
  const D = await serviceDowntime(svc, B.from, to);
  const days = [];
  for (let d = 1; d <= B.days; d++) {
    const s = HOLIDAYS.zoned(B.y, B.m, d, 0, 0, tz).getTime(), e = d === B.days ? B.to.getTime() : HOLIDAYS.zoned(B.y, B.m, d + 1, 0, 0, tz).getTime();
    if (s >= to.getTime()) { days.push({ day: d, future: true }); continue; }
    const ee = Math.min(e, to.getTime());
    const down = minutes(clip(D.down, s, ee)), planned = minutes(clip(D.planned, s, ee)), span = (ee - s) / 60e3;
    days.push({ day: d, down: Math.round(down * 10) / 10, planned: Math.round(planned), pct: span - planned > 0 ? 100 * (1 - down / (span - planned)) : 100 });
  }
  const span = (to - B.from) / 60e3, planned = minutes(D.planned), down = minutes(D.down);
  const S = await (await import('./slo.js')).sloSettings();
  const tiers = (await many('SELECT options FROM mon_targets WHERE id = ANY($1)', [svc.target_ids])).map((t) => (S.tiers[t.options?.tier] ? Number(t.options.tier) : S.defaultTier));
  const target = tiers.length ? S.tiers[Math.min(...tiers)].avail : null; // the strictest member's tier
  const incidents = await many(`SELECT i.id, i.title, i.severity, i.opened_at, i.resolved_at, t.name AS db FROM mon_incidents i JOIN mon_targets t ON t.id = i.target_id
    WHERE i.target_id = ANY($1) AND i.metric = 'up' AND i.opened_at < $3 AND coalesce(i.resolved_at, now()) > $2 ORDER BY i.opened_at`, [svc.target_ids, B.from, to]);
  return { month, from: B.from, to, complete: to >= B.to, minutes: Math.round(span), plannedMin: Math.round(planned), downMin: Math.round(down * 10) / 10,
    pct: span - planned > 0 ? 100 * (1 - down / (span - planned)) : 100, target, met: target === null ? null : 100 * (1 - down / Math.max(1, span - planned)) >= target,
    outages: D.down.length, longestMin: D.down.length ? Math.round(Math.max(...D.down.map(([s, e]) => (e - s) / 60e3))) : 0, days,
    incidents: incidents.map((i) => ({ id: i.id, title: i.title, db: i.db, severity: i.severity, openedAt: i.opened_at, resolvedAt: i.resolved_at,
      minutes: Math.round(((i.resolved_at ? new Date(i.resolved_at) : now) - new Date(i.opened_at)) / 60e3) })) };
}

/** The service's state now, for the status page: down, degraded (a warning or critical incident on a member), maintenance, or operational. */
export async function serviceNow(svc, now = new Date()) {
  if (!svc.target_ids.length) return { state: 'unknown' };
  const ts = await many('SELECT id, state, enabled FROM mon_targets WHERE id = ANY($1)', [svc.target_ids]);
  const downN = ts.filter((t) => t.state === 'down').length;
  const live = await one("SELECT count(*) FILTER (WHERE severity = 'critical')::int AS c, count(*)::int AS n FROM mon_incidents WHERE target_id = ANY($1) AND status <> 'resolved' AND held_reason IS NULL", [svc.target_ids]);
  const { activeFor } = await import('./maintenance.js');
  let maint = false;
  for (const t of await many('SELECT * FROM mon_targets WHERE id = ANY($1)', [svc.target_ids])) if ((await activeFor(t, now).catch(() => [])).some((a) => !a.inGrace)) maint = true;
  const out = svc.needs === 'any' ? downN === ts.length : downN > 0;
  return { state: out ? (maint ? 'maintenance' : 'outage') : maint ? 'maintenance' : live.c ? 'degraded' : live.n ? 'degraded' : 'operational', down: downN, members: ts.length };
}

const shapeService = (s) => ({ id: s.id, name: s.name, about: s.about, targetIds: s.target_ids, needs: s.needs, ownerGroup: s.owner_group, statusPage: s.status_page, slug: s.slug, sample: s.sample, position: s.position });

/** 90 days of daily availability for a status page. */
export async function uptimeBars(svc, days = 90, now = new Date()) {
  const from = new Date(now.getTime() - days * DAY);
  const D = await serviceDowntime(svc, from, now);
  const out = [];
  for (let i = days - 1; i >= 0; i--) {
    const e = now.getTime() - i * DAY, s = e - DAY;
    const down = minutes(clip(D.down, s, e)), planned = minutes(clip(D.planned, s, e));
    out.push({ day: new Date(s), downMin: Math.round(down), plannedMin: Math.round(planned), pct: 100 * (1 - down / Math.max(1, 1440 - planned)) });
  }
  const totalDown = out.reduce((a, x) => a + x.downMin, 0), totalPlanned = out.reduce((a, x) => a + x.plannedMin, 0);
  return { days: out, pct: 100 * (1 - totalDown / Math.max(1, days * 1440 - totalPlanned)) };
}

/** What a status page shows: no database names, hosts or incident detail, only what a person wrote. */
export async function statusPage(svcs, { internal = false, now = new Date() } = {}) {
  const out = [];
  for (const s of svcs) {
    const nowState = await serviceNow(s, now);
    const bars = await uptimeBars(s, 90, now);
    const updates = await many(`SELECT at, state, impact, text FROM mon_status_updates WHERE service_id = $1 AND at > now() - interval '14 days' ORDER BY at DESC LIMIT 20`, [s.id]);
    const { occurrences } = await import('./maintenance.js');
    const upcoming = [];
    for (const w of await many("SELECT * FROM mon_maint WHERE status = 'approved' AND target_ids && $1", [s.target_ids])) {
      for (const o of occurrences(w, now, new Date(now.getTime() + 14 * DAY)).slice(0, 3)) upcoming.push({ title: internal ? w.title : 'Planned maintenance', start: o.start, end: o.end, impact: w.impact });
    }
    upcoming.sort((a, b) => new Date(a.start) - new Date(b.start));
    // outside the team, "degraded" is what a person said, not every warning Hex raised; outages and maintenance show as they are
    const open = updates.find((u) => u.state !== 'resolved' && Date.now() - new Date(u.at) < 86400e3 && updates.indexOf(u) === 0);
    const shown = internal || ['outage', 'maintenance'].includes(nowState.state) ? nowState.state : open && open.impact !== 'none' ? (open.impact === 'outage' ? 'outage' : open.impact === 'maintenance' ? 'maintenance' : 'degraded') : 'operational';
    out.push({ id: s.id, name: s.name, about: s.about, state: shown, uptime: bars.pct, days: bars.days.map((d) => ({ day: d.day, pct: d.pct, downMin: d.downMin, plannedMin: d.plannedMin })),
      updates, upcoming: upcoming.slice(0, 5), detail: internal ? { members: nowState.members, down: nowState.down } : undefined });
  }
  const worst = out.some((s) => s.state === 'outage') ? 'outage' : out.some((s) => s.state === 'degraded') ? 'degraded' : out.some((s) => s.state === 'maintenance') ? 'maintenance' : 'operational';
  return { at: now, overall: worst, services: out };
}

// ======================================================================= discovery
export async function saveFoundFor(scan, items) { return saveFound(scan, items); }
async function saveFound(scan, items) {
  let n = 0;
  const targets = await many('SELECT id, engine, host, port, dbname, name FROM mon_targets');
  for (const f of items) {
    const match = targets.find((t) => t.engine === f.engine && t.host && f.host && t.host.toLowerCase() === f.host.toLowerCase() && (!f.port || !t.port || Number(t.port) === Number(f.port)) && (!f.name || !t.dbname || t.dbname === f.name || t.name === f.name))
      || targets.find((t) => f.name && t.name.toLowerCase() === f.name.toLowerCase());
    await q(`INSERT INTO mon_discovered (scan_id, engine, host, port, name, version, where_, detail, target_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (engine, host, port, name) DO UPDATE SET scan_id = $1, version = $6, where_ = $7, detail = $8, last_seen = now(), target_id = coalesce(mon_discovered.target_id, $9)`,
    [scan.id, f.engine, f.host, f.port ?? null, f.name || '', f.version || '', f.where_ || '', JSON.stringify(f.detail || {}), match?.id || null]);
    n++;
  }
  return n;
}

/** Run one scan now (network from Hex, or a cloud account). A network scan assigned to an agent is queued for it instead. */
export async function runScan(id) {
  const s = await one('SELECT * FROM mon_discovery_scans WHERE id = $1', [id]);
  if (!s) throw notFound();
  if (s.kind === 'network' && s.agent_id) { await q("UPDATE mon_discovery_scans SET status = 'queued', error = NULL WHERE id = $1", [id]); return { queued: true }; }
  await q("UPDATE mon_discovery_scans SET status = 'running', started_at = now(), error = NULL WHERE id = $1", [id]);
  try {
    let items;
    if (s.kind === 'network') items = (await scan({ cidrs: s.cidrs, ports: s.ports.length ? s.ports : undefined, timeoutMs: Number(process.env.HEX_SCAN_TIMEOUT_MS || 1200) })).found.map((f) => ({ ...f, name: '', where_: `${s.name} (from Hex)` }));
    else {
      const a = await one('SELECT * FROM mon_cloud_accounts WHERE id = $1', [s.account_id]);
      if (!a) throw new Error('The cloud account was removed.');
      if (a.sample) items = (await import('./sample-ops.js')).sampleCloud(a);
      else if (a.provider === 'azure') items = await azureDatabases({ tenant: a.tenant, clientId: a.client_id, secret: await open(a.secret), subscription: a.scope });
      else items = await awsRdsInstances({ region: a.tenant, accessKey: a.client_id, secretKey: await open(a.secret) });
      await q('UPDATE mon_cloud_accounts SET last_run = now(), last_error = NULL WHERE id = $1', [a.id]);
    }
    const n = await saveFound(s, items);
    await q("UPDATE mon_discovery_scans SET status = 'done', finished_at = now(), found = $2 WHERE id = $1", [id, n]);
    return { found: n };
  } catch (e) {
    await q("UPDATE mon_discovery_scans SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1", [id, String(e.message || e).slice(0, 500)]);
    if (s.account_id) await q('UPDATE mon_cloud_accounts SET last_error = $2 WHERE id = $1', [s.account_id, String(e.message || e).slice(0, 500)]);
    return { error: String(e.message || e) };
  }
}

// ======================================================================= routes
const syntheticBody = z.object({ name: z.string().trim().min(1).max(120), targetId: z.coerce.number().int().positive(), sql: z.string().min(1).max(4000),
  expect: z.object({ minRows: z.coerce.number().int().min(0).max(100000).nullable().optional(), equals: z.string().max(200).nullable().optional(), maxMs: z.coerce.number().int().min(1).max(600000).nullable().optional() }).default({}),
  everySec: z.coerce.number().int().min(60).max(86400).default(300), sites: z.array(z.string().regex(/^(hex|agent:\d+)$/)).min(1).max(10).default(['hex']), enabled: z.boolean().default(true),
  kind: z.enum(['check', 'freshness', 'volume']).default('check'),
  options: z.object({ due: z.string().regex(/^[0-2]\d:[0-5]\d$/).nullable().optional(), days: z.array(z.number().int().min(0).max(6)).max(7).optional(), maxAgeMin: z.coerce.number().int().min(1).max(100000).nullable().optional(),
    lowPct: z.coerce.number().min(1).max(100).optional(), highPct: z.coerce.number().min(100).max(10000).nullable().optional(), minUsual: z.coerce.number().min(0).optional(), tz: z.string().max(60).optional() }).default({}) })
  .refine((b) => b.kind !== 'freshness' || b.options.due || b.options.maxAgeMin, { message: 'A freshness check needs a due time or a maximum age.' });
const serviceBody = z.object({ name: z.string().trim().min(1).max(120), about: z.string().max(500).default(''), targetIds: z.array(z.coerce.number().int().positive()).max(50).default([]),
  needs: z.enum(['all', 'any']).default('all'), ownerGroup: z.string().uuid().nullable().optional(), statusPage: z.enum(['off', 'internal', 'public']).default('off'), position: z.coerce.number().int().default(0) });

export default async function estateRoutes(app, { member, analyst, dba }) {
  // ---- discovery
  app.get('/api/discovery', { preHandler: dba }, async () => {
    const scans = await many(`SELECT s.*, a.name AS agent, c.name AS account, c.provider FROM mon_discovery_scans s LEFT JOIN mon_agents a ON a.id = s.agent_id LEFT JOIN mon_cloud_accounts c ON c.id = s.account_id ORDER BY s.created_at`);
    const found = await many(`SELECT d.*, t.name AS target, s.name AS scan FROM mon_discovered d LEFT JOIN mon_targets t ON t.id = d.target_id LEFT JOIN mon_discovery_scans s ON s.id = d.scan_id ORDER BY d.target_id IS NOT NULL, d.dismissed, d.engine, d.host`);
    const accounts = await many('SELECT id, provider, name, tenant, scope, client_id, sample, last_run, last_error, (secret IS NOT NULL) AS has_secret FROM mon_cloud_accounts ORDER BY name');
    const agents = await many('SELECT id, name FROM mon_agents WHERE enabled ORDER BY name');
    return { ports: PORTS, agents, accounts: accounts.map((a) => ({ id: a.id, provider: a.provider, name: a.name, tenant: a.tenant, scope: a.scope, clientId: a.client_id, hasSecret: a.has_secret, sample: a.sample, lastRun: a.last_run, lastError: a.last_error })),
      scans: scans.map((s) => ({ id: s.id, name: s.name, kind: s.kind, cidrs: s.cidrs, ports: s.ports, accountId: s.account_id, account: s.account, provider: s.provider, agentId: s.agent_id, agent: s.agent,
        status: s.status, startedAt: s.started_at, finishedAt: s.finished_at, found: s.found, error: s.error, sample: s.sample })),
      found: found.map((d) => ({ id: d.id, scan: d.scan, engine: d.engine, host: d.host, port: d.port, name: d.name, version: d.version, where: d.where_, detail: d.detail, firstSeen: d.first_seen, lastSeen: d.last_seen, targetId: d.target_id, target: d.target, dismissed: d.dismissed })) };
  });
  app.post('/api/discovery/accounts', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ provider: z.enum(['azure', 'aws']), name: z.string().trim().min(1).max(120), tenant: z.string().trim().min(1).max(200), scope: z.string().trim().max(200).default(''),
      clientId: z.string().trim().min(1).max(200), secret: z.string().min(1).max(2000) }), req.body);
    if (b.provider === 'azure' && !b.scope) throw badRequest('Give the subscription id to scan.');
    const a = await one('INSERT INTO mon_cloud_accounts (provider, name, tenant, scope, client_id, secret, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id', [b.provider, b.name, b.tenant, b.scope, b.clientId, await seal(b.secret), req.user.id]);
    await q("INSERT INTO mon_discovery_scans (name, kind, account_id, created_by) VALUES ($1, 'cloud', $2, $3)", [b.name, a.id, req.user.id]);
    await logActivity(req, 'Hex', 'Added a cloud account for discovery', `${b.provider}: ${b.name}`);
    return { id: a.id };
  });
  app.delete('/api/discovery/accounts/:id', { preHandler: dba }, async (req) => {
    const a = await one('DELETE FROM mon_cloud_accounts WHERE id = $1 RETURNING name', [Number(req.params.id) || 0]);
    if (!a) throw notFound();
    await logActivity(req, 'Hex', 'Removed a cloud account', a.name);
    return { ok: true };
  });
  app.post('/api/discovery/scans', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ name: z.string().trim().min(1).max(120), cidrs: z.array(z.string().trim().min(1).max(64)).min(1).max(16), ports: z.array(z.coerce.number().int().min(1).max(65535)).max(20).default([]),
      agentId: z.coerce.number().int().positive().nullable().optional() }), req.body);
    try { expand(b.cidrs); } catch (e) { throw badRequest(e.message); }
    const s = await one("INSERT INTO mon_discovery_scans (name, kind, cidrs, ports, agent_id, created_by) VALUES ($1, 'network', $2, $3, $4, $5) RETURNING id", [b.name, b.cidrs, b.ports, b.agentId || null, req.user.id]);
    await logActivity(req, 'Hex', 'Added a network discovery scan', `${b.name}: ${b.cidrs.join(', ')}`);
    return { id: s.id };
  });
  app.delete('/api/discovery/scans/:id', { preHandler: dba }, async (req) => {
    const s = await one('DELETE FROM mon_discovery_scans WHERE id = $1 RETURNING name', [Number(req.params.id) || 0]);
    if (!s) throw notFound();
    return { ok: true };
  });
  app.post('/api/discovery/scans/:id/run', { preHandler: dba }, async (req, reply) => {
    const s = await one('SELECT * FROM mon_discovery_scans WHERE id = $1', [Number(req.params.id) || 0]);
    if (!s) throw notFound();
    if (s.status === 'running' && s.started_at && Date.now() - new Date(s.started_at) < 15 * 60e3) return { status: 'running' };
    await logActivity(req, 'Hex', 'Ran a discovery scan', s.name);
    if (s.kind === 'network' && !s.agent_id) { runScan(s.id).catch((e) => req.log.error({ err: e }, 'scan failed')); reply.status(202); return { status: 'running' }; }
    return runScan(s.id);
  });
  app.post('/api/discovery/found/:id/dismiss', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ dismissed: z.boolean().default(true) }), req.body || {});
    const d = await one('UPDATE mon_discovered SET dismissed = $2 WHERE id = $1 RETURNING id', [Number(req.params.id) || 0, b.dismissed]);
    if (!d) throw notFound();
    return { ok: true };
  });
  // "Monitor it": a paused monitored database with the address filled in; a DBA adds the read-only login and switches it on
  app.post('/api/discovery/found/:id/monitor', { preHandler: dba }, async (req) => {
    const d = await one('SELECT * FROM mon_discovered WHERE id = $1', [Number(req.params.id) || 0]);
    if (!d) throw notFound();
    if (d.target_id) throw badRequest('Hex already monitors this one.');
    const b = parse(z.object({ name: z.string().trim().min(1).max(120), mode: z.enum(['direct', 'agent']).default('direct') }), req.body);
    if (await one('SELECT 1 FROM mon_targets WHERE name = $1', [b.name])) throw badRequest('A monitored database already has that name.');
    const t = await one(`INSERT INTO mon_targets (name, engine, mode, host, port, dbname, enabled, created_by, options) VALUES ($1, $2, $3, $4, $5, $6, false, $7, $8) RETURNING id`,
      [b.name, d.engine, b.mode, d.host, d.port, d.engine === 'sqlserver' && d.version === 'Azure SQL Database' ? d.name : '', req.user.id, JSON.stringify({ discovered: d.id })]);
    await q('UPDATE mon_discovered SET target_id = $2 WHERE id = $1', [d.id, t.id]);
    await logActivity(req, 'Hex', 'Added a discovered database', `${b.name} (${d.engine} at ${d.host})`);
    return { targetId: t.id };
  });

  // ---- dependencies
  app.put('/api/monitor/targets/:id/depends', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ dependsOn: z.array(z.coerce.number().int().positive()).max(20) }), req.body);
    const id = Number(req.params.id) || 0;
    if (b.dependsOn.includes(id)) throw badRequest('A database can’t depend on itself.');
    // no loops: nothing it depends on may (in turn) depend on it
    const all = await many('SELECT id, depends_on FROM mon_targets');
    const deps = Object.fromEntries(all.map((t) => [t.id, t.id === id ? b.dependsOn : t.depends_on || []]));
    const reach = (from, seen = new Set()) => { for (const n of deps[from] || []) { if (n === id) return true; if (!seen.has(n)) { seen.add(n); if (reach(n, seen)) return true; } } return false; };
    if (reach(id)) throw badRequest('That would make a loop: one of those already depends on this database.');
    const t = await one('UPDATE mon_targets SET depends_on = $2 WHERE id = $1 RETURNING name', [id, b.dependsOn]);
    if (!t) throw notFound();
    await logActivity(req, 'Hex', 'Changed what a database depends on', t.name);
    return { ok: true };
  });
  app.get('/api/monitor/dependencies', { preHandler: member }, async (req) => {
    const scope = await scopeFor(req);
    const ts = (await many('SELECT id, name, engine, state, depends_on FROM mon_targets ORDER BY name')).filter((t) => inScope(scope, t.id));
    const held = await many(`SELECT i.id, i.title, i.held_by, i.held_reason, i.opened_at, i.target_id, t.name AS db FROM mon_incidents i JOIN mon_targets t ON t.id = i.target_id
      WHERE i.status <> 'resolved' AND i.held_reason IS NOT NULL ORDER BY i.opened_at DESC`);
    const recent = await one("SELECT count(*)::int AS n FROM mon_incident_events WHERE kind = 'note' AND text LIKE 'Held:%' AND at > now() - interval '30 days'");
    return { targets: ts.map((t) => ({ id: t.id, name: t.name, engine: t.engine, state: t.state, dependsOn: t.depends_on })), held: held.filter((h) => inScope(scope, h.target_id)), heldLast30: recent.n };
  });

  // ---- synthetic checks
  app.get('/api/synthetics', { preHandler: member }, async (req) => {
    const scope = await scopeFor(req);
    const rows = (await many(`SELECT s.*, t.name AS target, t.engine FROM mon_synthetics s JOIN mon_targets t ON t.id = s.target_id ORDER BY t.name, s.name`)).filter((s) => inScope(scope, s.target_id));
    const ids = rows.map((r) => r.id);
    const lastRuns = ids.length ? await many(`SELECT DISTINCT ON (check_id, site) check_id, site, at, ok, ms, value, error, state FROM mon_synthetic_runs WHERE check_id = ANY($1) ORDER BY check_id, site, at DESC`, [ids]) : [];
    const hist = ids.length ? await many(`SELECT check_id, site, date_bin('1 hour', at, TIMESTAMPTZ '2000-01-01') AS h, count(*)::int AS n, count(*) FILTER (WHERE ok)::int AS good, avg(ms) AS ms
      FROM mon_synthetic_runs WHERE check_id = ANY($1) AND at > now() - interval '24 hours' GROUP BY 1, 2, 3 ORDER BY 3`, [ids]) : [];
    const st = await streaks(ids);
    // data checks: when each day's data arrived (freshness), and the count against what's usual (volume)
    const dataViews = {};
    const { partsIn } = await import('./holidays.js');
    const tz = await tzOf();
    for (const s of rows.filter((x) => x.kind !== 'check')) {
      const runs = await many(`SELECT site, at, value, state, error FROM mon_synthetic_runs WHERE check_id = $1 AND at > now() - interval '${s.kind === 'volume' ? 35 : 14} days' ORDER BY at`, [s.id]);
      if (s.kind === 'freshness') {
        const byDay = new Map();
        for (const r of runs) {
          const p = partsIn(new Date(r.at), tz), key = `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
          const d = byDay.get(key) || { day: key, weekday: p.weekday, arrivedAt: null, late: false, checks: 0 };
          d.checks++;
          const v = r.value ? new Date(r.value) : null;
          if (v && !d.arrivedAt) { const vp = partsIn(v, tz); if (`${vp.y}-${String(vp.m).padStart(2, '0')}-${String(vp.d).padStart(2, '0')}` === key) d.arrivedAt = v; }
          if (r.state === 'late') d.late = true;
          byDay.set(key, d);
        }
        dataViews[s.id] = { tz, days: [...byDay.values()] };
      } else {
        const hourly = new Map();
        for (const r of runs.filter((x) => Date.now() - new Date(x.at) < 7 * 86400e3)) { const h = new Date(Math.floor(new Date(r.at) / 3600e3) * 3600e3).toISOString(); const cur = hourly.get(h); if (!cur || new Date(r.at) > cur.at) hourly.set(h, { at: new Date(r.at), value: Number(r.value), state: r.state }); }
        // what's usual for each hour: the lowest and highest of the same weekday and hour over the four weeks before
        const slot = new Map();
        for (const r of runs) { if (r.state !== 'ok') continue; const p = partsIn(new Date(r.at), tz); const k = `${p.weekday}:${p.h}`; (slot.get(k) || slot.set(k, []).get(k)).push({ t: new Date(r.at).getTime(), v: Number(r.value) }); }
        dataViews[s.id] = { tz, lowPct: s.options?.lowPct ?? 50, highPct: s.options?.highPct ?? null, points: [...hourly.values()].map((x) => {
          const p = partsIn(x.at, tz), prior = (slot.get(`${p.weekday}:${p.h}`) || []).filter((y) => y.t < x.at.getTime() - 6 * 86400e3 && y.t > x.at.getTime() - 29 * 86400e3).map((y) => y.v);
          const srt = prior.sort((m, n) => m - n);
          return { at: x.at, value: x.value, off: x.state === 'off', usual: srt.length ? srt[Math.floor(srt.length / 2)] : null };
        }) };
      }
    }
    const names = {};
    for (const s of new Set(rows.flatMap((r) => r.sites))) names[s] = await siteName(s);
    const canSeeSql = ['analyst', 'dba'].includes(req.hexRole);
    return { sites: Object.entries(names).map(([id, name]) => ({ id, name })), agents: await many('SELECT id, name FROM mon_agents WHERE enabled ORDER BY name'),
      items: rows.map((s) => ({ id: s.id, name: s.name, kind: s.kind, options: s.options, targetId: s.target_id, target: s.target, engine: s.engine, sql: canSeeSql ? s.sql : undefined, expect: s.expect, everySec: s.every_sec, sites: s.sites, enabled: s.enabled,
        data: dataViews[s.id],
        last: lastRuns.filter((r) => r.check_id === s.id).map((r) => ({ site: r.site, siteName: names[r.site], at: r.at, ok: r.ok, ms: r.ms, value: r.value, error: r.error, state: r.state, fails: st.find((x) => x.check_id === s.id && x.site === r.site)?.fails || 0 })),
        hours: hist.filter((h) => h.check_id === s.id).map((h) => ({ site: h.site, at: h.h, n: h.n, good: h.good, ms: h.ms === null ? null : Number(h.ms) })) })) };
  });
  const saveSynthetic = async (req, id) => {
    const b = parse(syntheticBody, req.body);
    const t = await one('SELECT * FROM mon_targets WHERE id = $1', [b.targetId]);
    if (!t) throw notFound('No such monitored database.');
    const sql = checkSql(t.engine, b.sql);
    // Snowflake: a query needs a warehouse, which then bills for at least a minute; once an hour at most
    if (t.engine === 'snowflake' && b.everySec < 3600) throw badRequest('On Snowflake a check starts a warehouse, so run it once an hour at most.');
    const v = [b.name, b.targetId, sql, JSON.stringify(b.expect), b.everySec, b.sites, b.enabled, b.kind, JSON.stringify(b.options)];
    const s = id ? await one('UPDATE mon_synthetics SET name = $2, target_id = $3, sql = $4, expect = $5, every_sec = $6, sites = $7, enabled = $8, kind = $9, options = $10 WHERE id = $1 RETURNING id', [id, ...v])
      : await one('INSERT INTO mon_synthetics (name, target_id, sql, expect, every_sec, sites, enabled, kind, options, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id', [...v, req.user.id]);
    if (!s) throw notFound();
    await logActivity(req, 'Hex', id ? 'Changed a synthetic check' : 'Added a synthetic check', `${b.name} on ${t.name}`);
    return { id: s.id };
  };
  app.post('/api/synthetics', { preHandler: dba }, async (req) => saveSynthetic(req, null));
  app.put('/api/synthetics/:id', { preHandler: dba }, async (req) => saveSynthetic(req, Number(req.params.id) || 0));
  app.delete('/api/synthetics/:id', { preHandler: dba }, async (req) => {
    const s = await one('DELETE FROM mon_synthetics WHERE id = $1 RETURNING name', [Number(req.params.id) || 0]);
    if (!s) throw notFound();
    await logActivity(req, 'Hex', 'Removed a synthetic check', s.name);
    return { ok: true };
  });
  app.post('/api/synthetics/:id/run', { preHandler: dba }, async (req) => {
    const s = await one('SELECT s.*, t.engine, t.mode FROM mon_synthetics s JOIN mon_targets t ON t.id = s.target_id WHERE s.id = $1', [Number(req.params.id) || 0]);
    if (!s) throw notFound();
    if (s.mode !== 'sample' && !(s.sites.includes('hex') && s.mode === 'direct')) throw badRequest('Agents run this check; it runs on their next round.');
    // make it due now, then run the round
    await q("UPDATE mon_synthetic_runs SET at = at - make_interval(secs => $2) WHERE check_id = $1 AND at > now() - make_interval(secs => $2)", [s.id, s.every_sec]);
    await syntheticTick();
    return many("SELECT site, ok, ms, value, error, at FROM mon_synthetic_runs WHERE check_id = $1 AND at > now() - interval '1 minute' ORDER BY at DESC", [s.id]);
  });

  // ---- versions
  app.get('/api/versions', { preHandler: member }, async (req) => versionsView(await scopeFor(req)));
  app.put('/api/versions/lifecycle', { preHandler: dba }, async (req) => {
    if (!req.user.is_admin) throw forbidden('Only admins change support dates.');
    const d = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional();
    const b = parse(z.object({ engine: z.enum(['postgres', 'sqlserver', 'oracle', 'mysql', 'mongodb', 'snowflake']), major: z.string().trim().min(1).max(40), name: z.string().trim().min(1).max(120),
      released: d, mainstreamEnd: d, extendedEnd: d, note: z.string().max(300).default(''), source: z.string().max(300).default('') }), req.body);
    await q(`INSERT INTO mon_lifecycle (engine, major, name, released, mainstream_end, extended_end, note, source, edited_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (engine, major) DO UPDATE SET name = $3, released = $4, mainstream_end = $5, extended_end = $6, note = $7, source = $8, edited_by = $9`,
    [b.engine, b.major, b.name, b.released || null, b.mainstreamEnd || null, b.extendedEnd || null, b.note, b.source, req.user.id]);
    await logActivity(req, 'Hex', 'Changed support dates', b.name);
    return { ok: true };
  });

  // ---- jobs
  app.get('/api/jobs', { preHandler: member }, async (req) => {
    const b = parse(z.object({ target: z.coerce.number().int().optional(), days: z.coerce.number().int().min(1).max(90).default(14) }), req.query);
    if (b.target) await assertTarget(req, b.target);
    return jobsView({ scope: await scopeFor(req), targetId: b.target || null, days: b.days });
  });
  app.get('/api/jobs/:id', { preHandler: member }, async (req) => {
    const j = await one('SELECT j.*, t.name AS db FROM mon_jobs j JOIN mon_targets t ON t.id = j.target_id WHERE j.id = $1', [Number(req.params.id) || 0]);
    if (!j) throw notFound();
    await assertTarget(req, j.target_id);
    const runs = await many('SELECT started_at, ended_at, status, duration_sec, message FROM mon_job_runs WHERE job_id = $1 ORDER BY started_at DESC LIMIT 200', [j.id]);
    return { job: { id: j.id, name: j.name, db: j.db, targetId: j.target_id, source: j.source, schedule: j.schedule, enabled: j.enabled, owner: j.owner, nextRun: j.next_run },
      runs: runs.map((r) => ({ startedAt: r.started_at, endedAt: r.ended_at, status: r.status, sec: r.duration_sec, message: r.message })) };
  });

  // ---- services and availability
  app.get('/api/services', { preHandler: member }, async (req) => {
    const scope = await scopeFor(req);
    const rows = (await many('SELECT * FROM mon_services ORDER BY position, name')).filter((s) => !scope || s.target_ids.some((id) => scope.includes(id)));
    const names = Object.fromEntries((await many('SELECT id, name FROM mon_targets')).map((t) => [t.id, t.name]));
    const now = new Date(), month = now.toLocaleDateString('en-CA', { timeZone: config.timezone || 'UTC' }).slice(0, 7);
    const out = [];
    for (const s of rows) {
      const a = await availability(s, month, now);
      out.push({ ...shapeService(s), members: s.target_ids.map((id) => ({ id, name: names[id] || '?' })), now: await serviceNow(s, now),
        month: { pct: a.pct, downMin: a.downMin, target: a.target, met: a.met, outages: a.outages } });
    }
    return { month, items: out, groups: await many('SELECT id, name FROM user_groups ORDER BY name') };
  });
  app.get('/api/services/:id/availability', { preHandler: member }, async (req) => {
    const b = parse(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/).optional() }), req.query);
    const s = await one('SELECT * FROM mon_services WHERE id = $1', [Number(req.params.id) || 0]);
    if (!s) throw notFound();
    const now = new Date(), month = b.month || now.toLocaleDateString('en-CA', { timeZone: config.timezone || 'UTC' }).slice(0, 7);
    const months = [];
    for (let i = 0; i < 12; i++) { const d = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1 - i, 15)); const m = d.toISOString().slice(0, 7); const a = await availability(s, m, now); if (!a.future) months.push({ month: m, pct: a.pct, downMin: a.downMin, target: a.target, met: a.met }); }
    const names = Object.fromEntries((await many('SELECT id, name FROM mon_targets')).map((t) => [t.id, t.name]));
    return { service: { ...shapeService(s), members: s.target_ids.map((id) => ({ id, name: names[id] || '?' })) }, tz: config.timezone || 'UTC', report: await availability(s, month, now), trend: months.reverse() };
  });
  const saveService = async (req, id) => {
    const b = parse(serviceBody, req.body);
    let slug = null;
    if (b.statusPage === 'public') slug = (id && (await one('SELECT slug FROM mon_services WHERE id = $1', [id]))?.slug) || crypto.randomBytes(9).toString('base64url');
    const v = [b.name, b.about, b.targetIds, b.needs, b.ownerGroup || null, b.statusPage, slug, b.position];
    const s = id ? await one('UPDATE mon_services SET name = $2, about = $3, target_ids = $4, needs = $5, owner_group = $6, status_page = $7, slug = $8, position = $9 WHERE id = $1 RETURNING *', [id, ...v])
      : await one('INSERT INTO mon_services (name, about, target_ids, needs, owner_group, status_page, slug, position) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *', v).catch((e) => { if (e.code === '23505') throw badRequest('A service already has that name.'); throw e; });
    if (!s) throw notFound();
    await logActivity(req, 'Hex', id ? 'Changed a business service' : 'Added a business service', b.name, { statusPage: b.statusPage });
    return shapeService(s);
  };
  app.post('/api/services', { preHandler: dba }, async (req) => saveService(req, null));
  app.put('/api/services/:id', { preHandler: dba }, async (req) => saveService(req, Number(req.params.id) || 0));
  app.delete('/api/services/:id', { preHandler: dba }, async (req) => {
    const s = await one('DELETE FROM mon_services WHERE id = $1 RETURNING name', [Number(req.params.id) || 0]);
    if (!s) throw notFound();
    await logActivity(req, 'Hex', 'Removed a business service', s.name);
    return { ok: true };
  });

  // ---- status page: the internal one, updates, and the public one (outside sign-in, registered in app.js)
  app.get('/api/status', { preHandler: member }, async () => statusPage(await many("SELECT * FROM mon_services WHERE status_page <> 'off' ORDER BY position, name"), { internal: true }));
  app.post('/api/services/:id/updates', { preHandler: analyst }, async (req) => {
    const b = parse(z.object({ state: z.enum(['investigating', 'identified', 'monitoring', 'resolved', 'maintenance']), impact: z.enum(['none', 'degraded', 'outage', 'maintenance']).default('degraded'), text: z.string().trim().min(3).max(1000) }), req.body);
    const s = await one('SELECT id, name, status_page FROM mon_services WHERE id = $1', [Number(req.params.id) || 0]);
    if (!s) throw notFound();
    await q('INSERT INTO mon_status_updates (service_id, state, impact, text, by_user) VALUES ($1, $2, $3, $4, $5)', [s.id, b.state, b.impact, b.text, req.user.id]);
    await logActivity(req, 'Hex', 'Posted a status update', `${s.name}: ${b.state}`, { public: s.status_page === 'public' });
    return { ok: true };
  });
}

/** The public status page: no sign-in, rate limited, and nothing that names a database, a host or an internal incident. */
export async function publicStatusRoutes(app) {
  const pageFor = async (slug) => {
    const s = await one("SELECT * FROM mon_services WHERE slug = $1 AND status_page = 'public'", [slug]);
    return s ? statusPage([s]) : null;
  };
  app.get('/api/public/status/:slug', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const p = await pageFor(req.params.slug);
    if (!p) throw notFound('There’s no public status page at that address.');
    return p;
  });
  app.get('/status/:slug', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const p = await pageFor(req.params.slug);
    reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').header('x-robots-tag', 'noindex');
    if (!p) { reply.status(404); return '<!doctype html><title>Not found</title><p>There’s no public status page at that address.</p>'; }
    return renderStatusHtml(p);
  });
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const WORD = { operational: 'Operational', degraded: 'Degraded performance', outage: 'Outage', maintenance: 'Under maintenance', unknown: 'Unknown' };
export function renderStatusHtml(p) {
  const tz = config.timezone || 'UTC';
  const when = (d) => new Date(d).toLocaleString('en-US', { timeZone: tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  const svc = p.services.map((s) => `<section><header><h2>${esc(s.name)}</h2><span class="st ${s.state}">${WORD[s.state]}</span></header>
    ${s.about ? `<p class="about">${esc(s.about)}</p>` : ''}
    <div class="bars" role="img" aria-label="Uptime over the last 90 days: ${s.uptime.toFixed(2)}%">${s.days.map((d) => `<i class="${d.downMin > 30 ? 'bad' : d.downMin > 0 ? 'warn' : d.plannedMin ? 'plan' : 'ok'}" title="${esc(new Date(d.day).toLocaleDateString('en-US', { timeZone: tz, month: 'short', day: 'numeric' }))}: ${d.downMin ? `${d.downMin} min down` : 'no downtime'}${d.plannedMin ? `, ${d.plannedMin} min planned` : ''}"></i>`).join('')}</div>
    <div class="row"><span>90 days ago</span><span>${s.uptime.toFixed(2)}% uptime</span><span>Today</span></div>
    ${s.upcoming.length ? `<h3>Planned maintenance</h3><ul>${s.upcoming.map((u) => `<li>${esc(when(u.start))} to ${esc(when(u.end))}</li>`).join('')}</ul>` : ''}
    ${s.updates.length ? `<h3>Updates</h3><ul class="upd">${s.updates.map((u) => `<li><b>${esc(u.state[0].toUpperCase() + u.state.slice(1))}</b> <time>${esc(when(u.at))}</time><p>${esc(u.text)}</p></li>`).join('')}</ul>` : ''}</section>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(p.services.map((s) => s.name).join(', '))} status</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;background:#f5f7fb;color:#152038}main{max-width:760px;margin:0 auto;padding:32px 20px}
.overall{padding:16px 20px;border-radius:12px;font-weight:600;margin-bottom:20px;color:#fff}.overall.operational{background:#1e7a46}.overall.degraded{background:#a86200}.overall.outage{background:#b3261e}.overall.maintenance{background:#2f5bd8}
section{background:#fff;border:1px solid #dfe4ee;border-radius:12px;padding:18px 20px;margin-bottom:16px}header{display:flex;justify-content:space-between;align-items:center;gap:12px}h2{font-size:18px;margin:0}h3{font-size:14px;margin:18px 0 6px}
.st{font-size:13px;font-weight:600;padding:3px 10px;border-radius:99px}.st.operational{background:#e3f4ea;color:#155b33}.st.degraded{background:#fdebd3;color:#7a4300}.st.outage{background:#fbe4e2;color:#8e1f18}.st.maintenance{background:#e4ebfd;color:#1f3f9e}
.about{color:#4a5470;font-size:14px}.bars{display:flex;gap:2px;height:34px;margin-top:12px}.bars i{flex:1;border-radius:2px;background:#2e9e5e}.bars i.warn{background:#e0a030}.bars i.bad{background:#c8372d}.bars i.plan{background:#6b8de8}
.row{display:flex;justify-content:space-between;font-size:12px;color:#5b6480;margin-top:6px}ul{padding-left:18px;margin:0}.upd{list-style:none;padding:0}.upd li{border-left:3px solid #dfe4ee;padding:2px 0 2px 10px;margin-bottom:8px}.upd p{margin:4px 0 0}time{color:#5b6480;font-size:12px}
footer{font-size:12px;color:#5b6480;text-align:center}</style></head><body><main>
<div class="overall ${p.overall}">${p.overall === 'operational' ? 'All systems operational' : WORD[p.overall]}</div>${svc}
<footer>Updated ${esc(when(p.at))} · Hex by Strata</footer></main></body></html>`;
}
