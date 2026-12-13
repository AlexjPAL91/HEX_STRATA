// The weekly report: Monday to Sunday in Hex's time zone, built from what Hex already records, compared with the week before.
// Saved every Monday morning, sent to the people who asked for it (email and the bell), and readable or printable any time.
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse } from '../lib/errors.js';
import { config } from '../config.js';
import { zoned, partsIn } from './holidays.js';

const DAY = 86400e3;
/** The Monday 00:00 (Hex's time zone) that starts the week holding `at`. */
export function weekStart(at = new Date(), tz = config.timezone) {
  const p = partsIn(at, tz), back = (p.weekday + 6) % 7;
  const d = new Date(Date.UTC(p.y, p.m - 1, p.d - back));
  return zoned(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 0, 0, tz);
}
const nextWeek = (s, tz = config.timezone) => { const p = partsIn(new Date(s.getTime() + 8 * DAY), tz); return weekStart(zoned(p.y, p.m, p.d, 12, 0, tz), tz); };

async function incidentsIn(from, to) {
  const rows = await many(`SELECT i.*, t.name AS target, i.ack_at AS acked
    FROM mon_incidents i JOIN mon_targets t ON t.id = i.target_id WHERE i.opened_at >= $1 AND i.opened_at < $2 ORDER BY i.opened_at`, [from, to]);
  const mins = (a, b) => (new Date(b) - new Date(a)) / 60e3;
  const resolved = rows.filter((r) => r.resolved_at), acked = rows.filter((r) => r.acked);
  const down = rows.filter((r) => r.metric === 'up').reduce((a, r) => a + mins(r.opened_at, r.resolved_at && new Date(r.resolved_at) < to ? r.resolved_at : to), 0);
  return {
    total: rows.length, critical: rows.filter((r) => r.severity === 'critical').length, warning: rows.filter((r) => r.severity === 'warning').length,
    duringMaintenance: rows.filter((r) => r.maint_id && r.maint_action !== 'notify').length,
    toAckMin: acked.length ? acked.reduce((a, r) => a + mins(r.opened_at, r.acked), 0) / acked.length : null,
    toResolveMin: resolved.length ? resolved.reduce((a, r) => a + mins(r.opened_at, r.resolved_at), 0) / resolved.length : null,
    downMin: down, stillOpen: rows.filter((r) => r.status !== 'resolved').length,
    worst: rows.filter((r) => r.severity === 'critical' || r.metric === 'up').map((r) => ({ id: r.id, title: r.title, database: r.target, severity: r.severity, opened: r.opened_at,
      minutes: Math.round(mins(r.opened_at, r.resolved_at || to)), open: r.status !== 'resolved' })).sort((a, b) => b.minutes - a.minutes).slice(0, 6),
    byDatabase: Object.entries(rows.reduce((m, r) => { m[r.target] = (m[r.target] || 0) + 1; return m; }, {})).sort((a, b) => b[1] - a[1]).slice(0, 8),
  };
}

/** Build the report for the week starting at `start`. Weeks still running cover up to now. */
export async function buildWeekly(start = weekStart(new Date(Date.now() - 7 * DAY))) {
  const from = new Date(start), to0 = nextWeek(from), to = new Date(Math.min(to0.getTime(), Date.now())), prevFrom = weekStart(new Date(from.getTime() - 3 * DAY));
  const [inc, prevInc] = await Promise.all([incidentsIn(from, to), incidentsIn(prevFrom, from)]);
  // SLOs: the week's own attainment, and where each 30-day budget stands
  const { sloView } = await import('./slo.js');
  const view = (await sloView()).items;
  const weekSli = await many(`SELECT target_id, sum(total)::int AS total, sum(good_up)::int AS up, sum(good_fast)::int AS fast FROM mon_slo_hours WHERE hour >= $1 AND hour < $2 GROUP BY 1`, [from, to]);
  const slo = view.filter((v) => v.checks).map((v) => { const w = weekSli.find((x) => x.target_id === v.id) || { total: 0 };
    return { id: v.id, name: v.name, tier: v.tier, status: v.status, availTarget: v.avail.target, latencyTarget: v.latency.target, latencyMs: v.latencyMs,
      weekAvail: w.total ? (100 * w.up) / w.total : null, weekLatency: w.up ? (100 * w.fast) / w.up : null, availLeft: v.avail.leftPct, latencyLeft: v.latency.leftPct }; });
  // problems and their causes
  const problems = (await many(`SELECT p.id, p.title, p.cause, p.status, p.opened_at, t.name AS target FROM mon_problems p JOIN mon_targets t ON t.id = p.target_id
    WHERE p.opened_at >= $1 AND p.opened_at < $2 ORDER BY p.opened_at DESC LIMIT 6`, [from, to]).catch(() => []));
  // maintenance this week and next
  const { occurrences, skipped } = await import('./maintenance.js');
  const ws = await many("SELECT m.*, (SELECT coalesce(json_agg(t.name), '[]') FROM mon_targets t WHERE t.id = ANY(m.target_ids)) AS dbs, (SELECT coalesce(json_agg(e.database), '[]') FROM str_dbestate e WHERE e.id = ANY(m.estate_ids)) AS est FROM mon_maint m WHERE status IN ('approved', 'requested')");
  const runs = await many('SELECT * FROM mon_maint_runs WHERE starts_at >= $1 AND starts_at < $2', [from, to]);
  const done = [], next = [];
  const nFrom = to0, nTo = nextWeek(to0);
  for (const w of ws) {
    const where = [...w.dbs, ...w.est].join(', ');
    if (w.status === 'approved') for (const o of occurrences(w, from, to)) if (o.end <= to) {
      const r = runs.find((x) => x.maint_id === w.id && new Date(x.starts_at).getTime() === o.start.getTime());
      if (!(await skipped(w, o))) done.push({ id: w.id, title: w.title, kind: w.kind, impact: w.impact, where, start: o.start, outcome: r?.outcome || null, ok: r?.outcome_ok ?? null });
    }
    for (const o of occurrences(w, nFrom, nTo)) if (!(await skipped(w, o))) next.push({ id: w.id, title: w.title, kind: w.kind, impact: w.impact, where, start: o.start, end: o.end, approved: w.status === 'approved' });
  }
  const freezes = await many('SELECT name, starts_at, ends_at, mode FROM mon_freezes WHERE starts_at < $2 AND ends_at > $1 ORDER BY starts_at', [nFrom, nTo]);
  // pushes
  const pushes = await many(`SELECT e.title, e.at, t.name AS target, e.source FROM mon_events e LEFT JOIN mon_targets t ON t.id = e.target_id WHERE e.kind = 'deploy' AND e.at >= $1 AND e.at < $2 ORDER BY e.at`, [from, to]);
  const prevPushes = (await one(`SELECT count(*)::int AS n FROM mon_events WHERE kind = 'deploy' AND at >= $1 AND at < $2`, [prevFrom, from])).n;
  // storage: databases that fill up within 90 days at the last month's pace
  const storage = [];
  for (const t of await many("SELECT id, name, options FROM mon_targets WHERE (options->>'storageLimitGb') IS NOT NULL")) {
    const days = await many(`SELECT date_trunc('day', at) AS d, max(value) AS v FROM mon_points WHERE target_id = $1 AND metric = 'db_size_bytes' AND at > $2::timestamptz - interval '30 days' AND at < $2::timestamptz GROUP BY 1 ORDER BY 1`, [t.id, to]);
    if (days.length < 2) continue;
    const xs = days.map((d) => new Date(d.d).getTime() / DAY), ys = days.map((d) => d.v), n = xs.length, mx = xs.reduce((a, b) => a + b, 0) / n, my = ys.reduce((a, b) => a + b, 0) / n;
    const den = xs.reduce((a, x) => a + (x - mx) ** 2, 0), perDay = den ? xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / den : 0;
    const limit = Number(t.options.storageLimitGb) * 1024 ** 3, nowV = ys[ys.length - 1], left = perDay > 0 ? (limit - nowV) / perDay : null;
    if (left !== null && left < 90) storage.push({ id: t.id, name: t.name, usedPct: (100 * nowV) / limit, daysToFull: Math.max(0, left) });
  }
  // security
  const sec = await one(`SELECT count(*)::int AS n, count(*) FILTER (WHERE severity = 'critical')::int AS critical, count(*) FILTER (WHERE reviewed_at IS NULL)::int AS open FROM mon_security WHERE at >= $1 AND at < $2`, [from, to]);
  const targets = (await one('SELECT count(*)::int AS n FROM mon_targets WHERE enabled')).n;
  // the headline, in words
  const headline = [];
  if (inc.total) headline.push(`${inc.total} ${inc.total === 1 ? 'incident' : 'incidents'} (${inc.critical} critical), ${inc.total > prevInc.total ? `up from ${prevInc.total}` : inc.total < prevInc.total ? `down from ${prevInc.total}` : 'the same as'} the week before.`);
  else headline.push('No incidents.');
  if (inc.downMin >= 1) headline.push(`Databases were down for ${Math.round(inc.downMin)} minutes in all.`);
  const missing = slo.filter((s) => s.status === 'exhausted'), risk = slo.filter((s) => s.status === 'at_risk');
  if (missing.length || risk.length) headline.push(`${missing.length ? `${missing.map((s) => s.name).join(', ')} ${missing.length === 1 ? 'has' : 'have'} used up the SLO budget` : ''}${missing.length && risk.length ? '; ' : ''}${risk.length ? `${risk.map((s) => s.name).join(', ')} ${risk.length === 1 ? 'is' : 'are'} at risk` : ''}.`);
  else if (slo.length) headline.push('Every database is meeting its SLO.');
  if (storage.length) headline.push(`${storage.map((s) => s.name).join(', ')} will fill ${storage.length === 1 ? 'its' : 'their'} storage within 90 days.`);
  if (next.length) headline.push(`${next.length} maintenance ${next.length === 1 ? 'window' : 'windows'} next week${next.some((x) => x.impact === 'downtime') ? `, ${next.filter((x) => x.impact === 'downtime').length} with downtime` : ''}.`);
  return {
    week: { start: from, end: to0, through: to, complete: to0 <= new Date(), tz: config.timezone }, targets, headline: headline.join(' '),
    incidents: inc, previous: { incidents: prevInc.total, critical: prevInc.critical, downMin: prevInc.downMin, toResolveMin: prevInc.toResolveMin, pushes: prevPushes },
    slo, problems: problems.map((p) => ({ id: p.id, title: p.title, database: p.target, cause: p.cause, status: p.status, started: p.opened_at })),
    maintenance: { done, next: next.sort((a, b) => a.start - b.start), freezes: freezes.map((f) => ({ name: f.name, starts: f.starts_at, ends: f.ends_at, mode: f.mode })) },
    pushes: pushes.map((p) => ({ title: p.title, at: p.at, database: p.target, source: p.source })), storage: storage.sort((a, b) => a.daysToFull - b.daysToFull), security: sec,
  };
}

/** The report as an email. */
export function asText(r) {
  const d = (x) => new Date(x).toLocaleDateString('en-US', { timeZone: config.timezone, weekday: 'short', month: 'short', day: 'numeric' });
  const L = [`Hex weekly report: ${d(r.week.start)} to ${d(new Date(new Date(r.week.end).getTime() - 1))}`, '', r.headline, ''];
  L.push(`INCIDENTS: ${r.incidents.total} (${r.incidents.critical} critical, ${r.incidents.warning} warning)${r.incidents.toResolveMin !== null ? `; resolved in ${Math.round(r.incidents.toResolveMin)} min on average` : ''}`);
  for (const w of r.incidents.worst) L.push(`  - ${w.title} (${w.minutes} min${w.open ? ', still open' : ''})`);
  if (r.slo.length) { L.push('', 'SLOs'); for (const s of r.slo) L.push(`  - ${s.name} (tier ${s.tier}): up ${s.weekAvail?.toFixed(3) ?? '—'}% this week, ${s.status.replace('_', ' ')}`); }
  if (r.maintenance.next.length) { L.push('', 'MAINTENANCE NEXT WEEK'); for (const m of r.maintenance.next) L.push(`  - ${d(m.start)}: ${m.title} on ${m.where} (${m.impact.replace('_', '-')})`); }
  if (r.storage.length) { L.push('', 'STORAGE'); for (const s of r.storage) L.push(`  - ${s.name}: full in about ${Math.round(s.daysToFull)} days`); }
  L.push('', `RELEASES: ${r.pushes.length} pushed (${r.previous.pushes} the week before)`, `SECURITY: ${r.security.n} signals, ${r.security.open} not reviewed`);
  return L.join('\n');
}

/** Monday morning: save last week's report and send it to everyone who asked. Returns how many people it went to. */
export async function weeklyDue(now = new Date()) {
  const p = partsIn(now, config.timezone);
  if (p.weekday !== 1 || p.h < 7) return 0;
  const start = weekStart(new Date(now.getTime() - 7 * DAY));
  const have = await one('SELECT sent_at FROM mon_reports WHERE week_start = $1', [start]);
  if (have?.sent_at) return 0;
  const r = await buildWeekly(start);
  await q(`INSERT INTO mon_reports (week_start, data, built_at, sent_at) VALUES ($1, $2, now(), now()) ON CONFLICT (week_start) DO UPDATE SET data = $2, built_at = now(), sent_at = now()`, [start, JSON.stringify(r)]);
  const people = await many(`SELECT u.id, u.email FROM mon_user_prefs p JOIN users u ON u.id = p.user_id WHERE p.weekly AND u.status = 'active'`);
  const { sendMail } = await import('../core/mail.js');
  const text = asText(r), subject = `Hex weekly report: ${r.headline.split('. ')[0]}.`.slice(0, 180);
  for (const x of people) {
    await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', 'info', 'Your weekly report is ready', $2, $3)", [x.id, r.headline.slice(0, 300), `/hex/weekly?week=${start.toISOString()}`]);
    const m = await sendMail({ to: x.email, subject, text: `${text}\n\nThe full report: ${config.publicUrl.replace(/\/$/, '')}/hex/weekly?week=${encodeURIComponent(start.toISOString())}\n` }).catch((e) => ({ status: 'failed', error: e.message }));
    await q("INSERT INTO mon_deliveries (channel, user_id, event, title, status, error) VALUES ('email', $1, 'report', $2, $3, $4)", [x.id, subject, m.status, m.error || null]);
  }
  return people.length;
}

export default async function reportRoutes(app, { member }) {
  app.get('/api/monitor/weekly', { preHandler: member }, async (req) => {
    const b = parse(z.object({ week: z.coerce.date().optional() }), req.query);
    const start = weekStart(b.week || new Date(Date.now() - 7 * DAY));
    const saved = await one('SELECT data, built_at FROM mon_reports WHERE week_start = $1', [start]);
    const thisWeek = weekStart(new Date());
    const report = saved && start < thisWeek ? saved.data : await buildWeekly(start);
    const weeks = Array.from({ length: 12 }, (_, i) => weekStart(new Date(thisWeek.getTime() - i * 7 * DAY + 3 * DAY)));
    return { report, weeks, saved: !!saved, builtAt: saved?.built_at || new Date() };
  });
  app.put('/api/me/weekly', { preHandler: member }, async (req) => {
    const b = parse(z.object({ weekly: z.boolean() }), req.body);
    await q('INSERT INTO mon_user_prefs (user_id, weekly) VALUES ($1, $2) ON CONFLICT (user_id) DO UPDATE SET weekly = $2, updated_at = now()', [req.user.id, b.weekly]);
    return { weekly: b.weekly };
  });
  app.get('/api/me/weekly', { preHandler: member }, async (req) => ({ weekly: !!(await one('SELECT weekly FROM mon_user_prefs WHERE user_id = $1', [req.user.id]))?.weekly }));
}
