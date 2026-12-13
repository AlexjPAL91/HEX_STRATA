// Planned maintenance: windows a DBA schedules and a second DBA approves, the alert workflow that decides what still
// reaches people during a window, and change freezes recommended from regional holidays and the business calendar.
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound, forbidden, badRequest } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';
import { config } from '../config.js';
import { REGIONS, recommendFreezes, holidaysBetween, zoned, partsIn } from './holidays.js';

/* ---------- the alert workflow ---------- */
// what part of the database an alert is about
export const AREAS = {
  availability: { name: 'Availability', metrics: ['up', 'response_ms', 'connections_pct', 'warehouses_running', 'slo_burn_1h', 'slo_burn_6h'] },
  storage: { name: 'Storage', metrics: ['host_disk_pct', 'db_size_bytes', 'log_used_pct', 'tablespace_used_pct', 'cache_used_pct', 'xid_age_pct', 'temp_bytes_per_sec'] },
  backups: { name: 'Backups', metrics: ['archive_age_sec', 'archive_failures', 'backup_full_age_sec', 'backup_log_age_sec'] },
  replication: { name: 'Replication', metrics: ['replication_lag_sec', 'replicas'] },
  security: { name: 'Security', metrics: ['security'] },
  performance: { name: 'Performance', metrics: [] }, // everything else: load, locks, slow queries, CPU…
};
export const areaOf = (metric) => Object.entries(AREAS).find(([, a]) => a.metrics.includes(metric))?.[0] || 'performance';
export const ACTIONS = {
  notify: 'Send to everyone as usual',
  owner: 'Send to the window’s owner and approver only',
  expected: 'Show in Hex as expected; send nothing',
  hold: 'Hold it back: no incident unless it’s still true after the window',
};
const STRENGTH = { hold: 0, expected: 1, owner: 2, notify: 3 };
// the recommended workflow: real damage still reaches people, the noise the work itself makes doesn't
export const RECOMMENDED = [
  { severity: 'any', area: 'security', action: 'notify' },
  { severity: 'critical', area: 'storage', action: 'notify' },
  { severity: 'critical', area: 'backups', action: 'notify' },
  { severity: 'critical', area: 'any', action: 'owner' },
  { severity: 'any', area: 'any', action: 'expected' },
];
export const MODES = {
  silence: 'Turn alerts off: hold everything back',
  expected: 'Recommended: real damage still alerts; the rest is shown as expected',
  custom: 'My own workflow: rules you set, checked top to bottom',
};
/** The ordered rules a window uses. */
export const rulesOf = (alerts) => (alerts?.mode === 'silence' ? [{ severity: 'any', area: 'any', action: 'hold' }] : alerts?.mode === 'custom' && alerts.rules?.length ? alerts.rules : RECOMMENDED);
/** The first rule that matches wins; anything no rule matches is sent as usual. */
export function applyRules(rules, severity, area) {
  for (let i = 0; i < rules.length; i++) {
    const r = rules[i];
    if ((r.severity === 'any' || r.severity === severity) && (r.area === 'any' || r.area === area)) return { action: r.action, rule: i + 1 };
  }
  return { action: 'notify', rule: 0 };
}
const SHORT = { notify: 'send as usual', owner: 'owner and approver only', expected: 'show as expected, send nothing', hold: 'hold back' };
export const describeRule = (r) => `${r.severity === 'any' ? 'Any' : r.severity[0].toUpperCase() + r.severity.slice(1)} ${r.area === 'any' ? 'alert' : `${AREAS[r.area]?.name.toLowerCase()} alert`} → ${SHORT[r.action]}`;

/* ---------- when a window happens ---------- */
const DAY = 86400e3;
/**
 * Every time a window runs between from and to: [{ start, end }]. Repeats keep the local clock time in the window's time zone.
 * repeat: { freq: 'none' | 'daily' | 'weekly' | 'monthly_nth' | 'monthly_day', every: n, until: 'YYYY-MM-DD' }
 */
export function occurrences(w, from, to, max = 400) {
  const first = new Date(w.starts_at), len = w.minutes * 60e3, tz = w.tz || config.timezone, r = w.repeat || { freq: 'none' };
  const until = r.until ? zoned(...r.until.split('-').map(Number), 23, 59, tz) : null;
  const out = [];
  const push = (s) => { const e = new Date(s.getTime() + len); if (e > from && s < to) out.push({ start: s, end: e }); };
  if (!r.freq || r.freq === 'none') { push(first); return out; }
  const p = partsIn(first, tz), every = Math.max(1, Number(r.every) || 1);
  const nthOf = Math.ceil(p.d / 7), lastWeek = p.d + 7 > new Date(Date.UTC(p.y, p.m, 0)).getUTCDate();
  for (let i = 0; i < 2000 && out.length < max; i++) {
    let s;
    if (r.freq === 'daily' || r.freq === 'weekly') {
      const step = (r.freq === 'daily' ? 1 : 7) * every * i;
      const d = new Date(Date.UTC(p.y, p.m - 1, p.d + step));
      s = zoned(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), p.h, p.mi, tz);
    } else {
      const mm = new Date(Date.UTC(p.y, p.m - 1 + every * i, 1)), y = mm.getUTCFullYear(), m = mm.getUTCMonth() + 1, days = new Date(Date.UTC(y, m, 0)).getUTCDate();
      let day;
      if (r.freq === 'monthly_day') day = Math.min(p.d, days);
      else { // the same weekday in the same week of the month (or the last one)
        const firstDow = new Date(Date.UTC(y, m - 1, 1)).getUTCDay(), firstMatch = 1 + ((p.weekday - firstDow + 7) % 7);
        day = (r.week === 'last' || (r.week === undefined && lastWeek && nthOf > 4)) ? firstMatch + 7 * Math.floor((days - firstMatch) / 7) : firstMatch + 7 * ((Number(r.week) || nthOf) - 1);
        if (day > days) continue;
      }
      s = zoned(y, m, day, p.h, p.mi, tz);
    }
    if (until && s > until) break;
    if (s >= to) break;
    if (s.getTime() < Math.floor(first.getTime() / 60e3) * 60e3) continue; // repeats are worked out to the minute
    push(s);
  }
  return out;
}
const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'], ord = ['', 'first', 'second', 'third', 'fourth'];
/** "Every second Sunday of the month, 2:00 AM–4:00 AM ET" */
export function repeatText(w) {
  const tz = w.tz || config.timezone, p = partsIn(new Date(w.starts_at), tz), r = w.repeat || { freq: 'none' };
  const every = Math.max(1, Number(r.every) || 1);
  const week = r.week === 'last' ? 'last' : ord[Number(r.week) || Math.ceil(p.d / 7)] || 'last';
  const base = { none: 'Once', daily: every > 1 ? `Every ${every} days` : 'Every day', weekly: every > 1 ? `Every ${every} weeks on ${dayNames[p.weekday]}` : `Every ${dayNames[p.weekday]}`,
    monthly_day: `Monthly on day ${p.d}`, monthly_nth: `Every ${week} ${dayNames[p.weekday]} of the month` }[r.freq || 'none'];
  return `${base}${r.until && r.freq !== 'none' ? ` until ${r.until}` : ''}`;
}

/* ---------- which windows cover a database ---------- */
const approvedSql = "SELECT * FROM mon_maint WHERE status = 'approved' AND (target_ids && $1::int[] OR estate_ids && $2::int[])";
/** Windows covering a database at a moment, counting the grace period after each ends. */
export async function activeFor(t, at = new Date()) {
  const ws = await many(approvedSql, [[t.id], t.estate_id ? [t.estate_id] : []]);
  const out = [];
  for (const w of ws) for (const o of occurrences(w, new Date(at.getTime() - (w.minutes + w.grace_min) * 60e3 - DAY), new Date(at.getTime() + 60e3)))
    if (o.start <= at && at < new Date(o.end.getTime() + w.grace_min * 60e3) && !(await skipped(w, o))) out.push({ w, run: o, inGrace: at >= o.end });
  return out;
}
/** A run of an approved window that falls in a blocking freeze doesn't happen, unless the window is an emergency. */
export async function skipped(w, o) {
  if (w.emergency) return false;
  return (await clashesFor(w, [o])).some((c) => c.freeze.mode === 'block');
}
/**
 * What to do with an alert on a database during maintenance: null when no window covers it.
 * If two windows overlap, the one that tells more people wins.
 */
export async function decide(t, severity, metric, at = new Date()) {
  const act = await activeFor(t, at);
  if (!act.length) return null;
  const area = areaOf(metric);
  let best = null;
  for (const a of act) {
    const rules = rulesOf(a.w.alerts), r = applyRules(rules, severity, area);
    const d = { w: a.w, run: a.run, area, action: r.action, rule: r.rule ? describeRule(rules[r.rule - 1]) : 'No rule matched: sent as usual' };
    if (!best || STRENGTH[d.action] > STRENGTH[best.action]) best = d;
  }
  return best;
}
export async function logDecision(d, t, severity, metric, title, incidentId = null, at = new Date()) {
  await q('INSERT INTO mon_maint_log (maint_id, run_start, at, target_id, metric, severity, area, action, rule, title, incident_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)',
    [d.w.id, d.run.start, at, t.id, metric, severity, d.area, d.action, d.rule, String(title).slice(0, 300), incidentId]);
}
/** The owner and approver of a window, for alerts the workflow sends to them only. */
export async function notifyWindowPeople(w, title, body, link, severity = 'critical') {
  const ids = [...new Set([w.owner_id, w.decided_by].filter(Boolean))];
  for (const id of ids) await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', 'alert', $2, $3, $4)", [id, String(title).slice(0, 200), String(body).slice(0, 300), link]);
  // their email, text and call choices too; shared channels stay quiet for this
  const { deliverPersonal } = await import('./notify.js');
  const inc = /\/hex\/incidents\/(\d+)/.exec(link || '');
  await deliverPersonal(ids, { event: 'opened', severity, title, body, link, incidentId: inc ? Number(inc[1]) : null, at: new Date() }).catch(() => {});
  return ids.length;
}

/* ---------- freezes ---------- */
export async function regions() {
  const r = (await one("SELECT value FROM app_settings WHERE key = 'maintenance'"))?.value || {};
  return { regions: r.regions || ['US'], dismissed: r.dismissed || [] };
}
async function saveSetting(patch, userId) {
  await q(`INSERT INTO app_settings (key, value, updated_by) VALUES ('maintenance', $1, $2) ON CONFLICT (key) DO UPDATE SET value = app_settings.value || $1, updated_at = now(), updated_by = $2`, [JSON.stringify(patch), userId || null]);
}
/** Freezes that overlap a window's runs and apply to its databases: a region freeze covers that region's databases and any without a region. */
export async function clashesFor(w, runs) {
  if (!runs.length) return [];
  const from = runs[0].start, to = runs[runs.length - 1].end;
  const fz = await many('SELECT * FROM mon_freezes WHERE starts_at < $2 AND ends_at > $1 ORDER BY starts_at', [from, to]);
  if (!fz.length) return [];
  const ts = w.target_ids?.length ? await many('SELECT id, options FROM mon_targets WHERE id = ANY($1)', [w.target_ids]) : [];
  const regionsHere = new Set(ts.map((t) => t.options?.region || null));
  const applies = (f) => f.scope === 'all' || !ts.length || regionsHere.has(null) || regionsHere.has(f.region);
  const out = [];
  for (const o of runs) for (const f of fz) if (applies(f) && o.start < f.ends_at && o.end > f.starts_at)
    out.push({ start: o.start, end: o.end, freeze: { id: f.id, name: f.name, mode: f.mode, starts: f.starts_at, ends: f.ends_at, region: f.region } });
  return out;
}

/* ---------- the scheduler: note each start, and release what was held when a window (and its grace) ends ---------- */
export async function maintTick(now = new Date()) {
  const ws = await many("SELECT * FROM mon_maint WHERE status = 'approved'");
  let started = 0, ended = 0;
  for (const w of ws) {
    for (const o of occurrences(w, new Date(now.getTime() - 3 * DAY), new Date(now.getTime() + 60e3))) {
      if (await skipped(w, o)) continue;
      const run = await one('INSERT INTO mon_maint_runs (maint_id, starts_at, ends_at) VALUES ($1, $2, $3) ON CONFLICT (maint_id, starts_at) DO UPDATE SET ends_at = $3 RETURNING *', [w.id, o.start, o.end]);
      const targets = await many('SELECT * FROM mon_targets WHERE id = ANY($1) OR ($2::int[] <> \'{}\' AND estate_id = ANY($2))', [w.target_ids, w.estate_ids]);
      if (o.start <= now && !run.started_at) {
        await q('UPDATE mon_maint_runs SET started_at = $3 WHERE maint_id = $1 AND starts_at = $2', [w.id, o.start, now]);
        for (const t of targets) await q("INSERT INTO mon_events (target_id, at, kind, title, detail, source) VALUES ($1, $2, 'maintenance', $3, $4, 'hex')",
          [t.id, o.start, `Maintenance: ${w.title}`, `Planned until ${o.end.toISOString()}. Alerts follow the window’s workflow.`]);
        started++;
      }
      const release = new Date(o.end.getTime() + w.grace_min * 60e3);
      if (release <= now && !run.released_at) {
        // the safety net: anything still wrong once the window and its grace are over goes out as usual
        const open = await many("SELECT i.*, t.name AS target FROM mon_incidents i JOIN mon_targets t ON t.id = i.target_id WHERE i.maint_id = $1 AND i.status <> 'resolved' AND i.opened_at >= $2 AND i.maint_action IN ('expected', 'owner')", [w.id, o.start]);
        if (now.getTime() - release.getTime() < 2 * DAY) {
          const { announce } = await import('./channels.js');
          for (const inc of open) {
            await q("INSERT INTO mon_incident_events (incident_id, at, kind, text) VALUES ($1, $2, 'note', $3)", [inc.id, now, `Still open after the maintenance window “${w.title}” and its ${w.grace_min}-minute grace period, so Hex sent it as usual.`]);
            await q('UPDATE mon_incidents SET maint_action = $2 WHERE id = $1', [inc.id, 'released']);
            const t = targets.find((x) => x.id === inc.target_id);
            if (t?.mode !== 'sample') await announce('opened', inc, t, null).catch(() => {});
          }
        }
        const down = targets.filter((t) => t.state === 'down');
        const ok = !open.length && !down.length;
        const outcome = !targets.length ? 'Finished (no monitored databases to check)' : ok ? `Came back healthy: ${targets.length === 1 ? targets[0].name : `all ${targets.length} databases`} up with no open alerts`
          : `${[down.length ? `${down.map((t) => t.name).join(', ')} still down` : '', open.length ? `${open.length} ${open.length === 1 ? 'alert' : 'alerts'} still open` : ''].filter(Boolean).join('; ')} after the window`;
        await q('UPDATE mon_maint_runs SET released_at = $3, outcome = $4, outcome_ok = $5 WHERE maint_id = $1 AND starts_at = $2', [w.id, o.start, now, outcome, ok]);
        for (const t of targets) await q("INSERT INTO mon_events (target_id, at, kind, title, detail, source) VALUES ($1, $2, $3, $4, $5, 'hex')",
          [t.id, o.end, w.kind === 'release' ? 'deploy' : 'maintenance', w.kind === 'release' ? `Released: ${w.title}` : `Maintenance ended: ${w.title}`, outcome]);
        ended++;
      }
    }
  }
  return { started, ended };
}

/* ---------- routes ---------- */
const rule = z.object({ severity: z.enum(['any', 'critical', 'warning', 'info']), area: z.enum(['any', ...Object.keys(AREAS)]), action: z.enum(Object.keys(ACTIONS)) });
const body = z.object({
  title: z.string().trim().min(3).max(200), kind: z.enum(['patch', 'upgrade', 'config', 'index', 'backup', 'restore_test', 'hardware', 'release', 'other']).default('patch'),
  details: z.string().max(4000).default(''), targetIds: z.array(z.coerce.number().int()).max(200).default([]), estateIds: z.array(z.coerce.number().int()).max(200).default([]),
  startsAt: z.coerce.date(), minutes: z.coerce.number().int().min(5).max(10080), tz: z.string().max(64).default(config.timezone),
  repeat: z.object({ freq: z.enum(['none', 'daily', 'weekly', 'monthly_nth', 'monthly_day']).default('none'), every: z.coerce.number().int().min(1).max(12).default(1),
    week: z.union([z.literal('last'), z.coerce.number().int().min(1).max(4)]).optional(), until: z.string().regex(/^\d{4}-\d\d-\d\d$/).nullable().optional() }).default({ freq: 'none' }),
  impact: z.enum(['none', 'slower', 'read_only', 'downtime']).default('none'), ticket: z.string().max(200).default(''), ownerId: z.string().uuid().nullable().optional(),
  alerts: z.object({ mode: z.enum(Object.keys(MODES)).default('expected'), rules: z.array(rule).max(20).default([]) }).default({ mode: 'expected' }),
  graceMin: z.coerce.number().int().min(0).max(240).default(30), emergency: z.boolean().default(false), emergencyReason: z.string().max(1000).default(''),
});
const freezeBody = z.object({ name: z.string().trim().min(2).max(200), startsAt: z.coerce.date(), endsAt: z.coerce.date(), scope: z.enum(['all', 'region']).default('all'),
  region: z.string().max(8).nullable().optional(), mode: z.enum(['block', 'warn']).default('block'), why: z.string().max(1000).default(''), key: z.string().max(120).nullable().optional(),
  source: z.enum(['holiday', 'business', 'manual']).default('manual') });

const DBAS = `SELECT DISTINCT u.id FROM users u LEFT JOIN user_access a ON a.user_id = u.id AND a.area = 'hex' WHERE u.status = 'active' AND (u.is_admin OR a.role = 'dba')`;
const id = (req) => Number(req.params.id) || 0;

export async function shapeWindow(w, from, to, now = new Date()) {
  const runs = occurrences(w, from, to);
  const recent = await many('SELECT * FROM mon_maint_runs WHERE maint_id = $1 ORDER BY starts_at DESC LIMIT 12', [w.id]);
  const nextRun = occurrences(w, now, new Date(now.getTime() + 400 * DAY), 1)[0] || null;
  const current = occurrences(w, new Date(now.getTime() - w.minutes * 60e3 - DAY), new Date(now.getTime() + 60e3)).find((o) => o.start <= now && now < o.end) || null;
  const lastRun = [...occurrences(w, new Date(now.getTime() - 120 * DAY), now)].filter((o) => o.end <= now).pop() || null;
  const phase = ['rejected', 'cancelled'].includes(w.status) ? w.status : current ? (w.status === 'approved' ? 'in_progress' : 'not_approved_now') : nextRun ? (w.status === 'approved' ? 'upcoming' : 'waiting') : 'finished';
  const clashes = await clashesFor(w, nextRun ? [nextRun, ...runs.filter((r) => r.start > nextRun.start)].slice(0, 60) : runs.slice(0, 60));
  const blockedAt = new Set(w.emergency ? [] : clashes.filter((c) => c.freeze.mode === 'block').map((c) => c.start.getTime()));
  // the next run that will actually happen: runs in a blocking freeze are skipped
  let next = nextRun;
  if (next && blockedAt.has(next.start.getTime())) next = occurrences(w, next.end, new Date(now.getTime() + 400 * DAY), 60).find((o) => !blockedAt.has(o.start.getTime()) && o.start > nextRun.start) || null;
  const log = await many(`SELECT action, count(*)::int AS n FROM mon_maint_log WHERE maint_id = $1 AND run_start = $2 GROUP BY action`, [w.id, (current || lastRun)?.start || new Date(0)]);
  return {
    id: w.id, title: w.title, kind: w.kind, details: w.details, targetIds: w.target_ids, estateIds: w.estate_ids, targets: w.targets || [], estate: w.estate || [],
    startsAt: w.starts_at, minutes: w.minutes, tz: w.tz, repeat: w.repeat, repeatText: repeatText(w), impact: w.impact, ticket: w.ticket,
    owner: w.owner_id ? { id: w.owner_id, name: w.owner } : null, requestedBy: w.requested_by ? { id: w.requested_by, name: w.requester } : null,
    decidedBy: w.decided_by ? { id: w.decided_by, name: w.decider } : null, decidedAt: w.decided_at, decisionNote: w.decision_note,
    status: w.status, phase, emergency: w.emergency, emergencyReason: w.emergency_reason, alerts: w.alerts, rules: rulesOf(w.alerts).map((r) => ({ ...r, text: describeRule(r) })), graceMin: w.grace_min,
    runs: runs.map((r) => ({ start: r.start, end: r.end, blocked: blockedAt.has(r.start.getTime()) })), skippedRuns: blockedAt.size,
    next, current, last: lastRun ? { ...lastRun, ...(() => { const r = recent.find((x) => new Date(x.starts_at).getTime() === lastRun.start.getTime()); return r ? { outcome: r.outcome, ok: r.outcome_ok } : {}; })() } : null,
    clashes: clashes.slice(0, 20), held: Object.fromEntries(log.map((x) => [x.action, x.n])), createdAt: w.created_at,
  };
}
const SELECT = `SELECT m.*, o.name AS owner, r.name AS requester, d.name AS decider,
  (SELECT coalesce(json_agg(json_build_object('id', t.id, 'name', t.name, 'engine', t.engine, 'state', t.state, 'region', t.options->>'region') ORDER BY t.name), '[]') FROM mon_targets t WHERE t.id = ANY(m.target_ids)) AS targets,
  (SELECT coalesce(json_agg(json_build_object('id', e.id, 'name', e.database) ORDER BY e.database), '[]') FROM str_dbestate e WHERE e.id = ANY(m.estate_ids)) AS estate
  FROM mon_maint m LEFT JOIN users o ON o.id = m.owner_id LEFT JOIN users r ON r.id = m.requested_by LEFT JOIN users d ON d.id = m.decided_by`;

export default async function maintenanceRoutes(app, { member, dba }) {
  const getOne = async (mid) => one(`${SELECT} WHERE m.id = $1`, [mid]);
  app.get('/api/maintenance', { preHandler: member }, async (req) => {
    const b = parse(z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() }), req.query);
    const now = new Date(), from = b.from || new Date(now.getTime() - 30 * DAY), to = b.to || new Date(now.getTime() + 90 * DAY);
    const ws = await many(`${SELECT} WHERE m.status <> 'cancelled' OR m.updated_at > now() - interval '30 days' ORDER BY m.starts_at`);
    const items = []; for (const w of ws) items.push(await shapeWindow(w, from, to, now));
    const freezes = (await many('SELECT f.*, u.name AS who FROM mon_freezes f LEFT JOIN users u ON u.id = f.created_by WHERE f.ends_at > $1 AND f.starts_at < $2 ORDER BY f.starts_at', [new Date(Math.min(from, now)), new Date(Math.max(to, now.getTime() + 120 * DAY))]))
      .map((f) => ({ id: f.id, name: f.name, starts: f.starts_at, ends: f.ends_at, scope: f.scope, region: f.region, mode: f.mode, source: f.source, why: f.why, key: f.key, who: f.who }));
    const R = await regions();
    // releases and pushes as they happened: deploy events, and upgrades Hex noticed
    const releases = (await many(`SELECT e.*, t.name AS target, u.name AS who FROM mon_events e LEFT JOIN mon_targets t ON t.id = e.target_id LEFT JOIN users u ON u.id = e.created_by
      WHERE e.at >= $1 AND e.at <= $2 AND (e.kind = 'deploy' OR (e.kind = 'restart' AND e.title ~* 'upgrad|version')) ORDER BY e.at DESC LIMIT 400`, [from, to]))
      .map((e) => ({ id: e.id, at: e.at, title: e.title, detail: e.detail, kind: e.kind, source: e.source, who: e.who, target: e.target_id ? { id: e.target_id, name: e.target } : null }));
    return { items, freezes, releases, holidays: holidaysBetween(R.regions, from, to), regions: R.regions, allRegions: Object.entries(REGIONS).map(([k, v]) => ({ id: k, name: v.name, tz: v.tz })),
      from, to, tz: config.timezone, areas: Object.fromEntries(Object.entries(AREAS).map(([k, v]) => [k, v.name])), actions: ACTIONS, modes: MODES, recommended: RECOMMENDED.map((r) => ({ ...r, text: describeRule(r) })),
      role: req.hexRole, me: req.user.id };
  });
  app.get('/api/maintenance/:id', { preHandler: member }, async (req) => {
    const w = await getOne(id(req));
    if (!w) throw notFound('There’s no maintenance window with that number.');
    const now = new Date(), out = await shapeWindow(w, new Date(now.getTime() - 60 * DAY), new Date(now.getTime() + 180 * DAY), now);
    out.log = await many('SELECT l.*, t.name AS target FROM mon_maint_log l LEFT JOIN mon_targets t ON t.id = l.target_id WHERE l.maint_id = $1 ORDER BY l.at DESC LIMIT 100', [w.id]);
    out.history = await many('SELECT starts_at, ends_at, started_at, released_at, outcome, outcome_ok FROM mon_maint_runs WHERE maint_id = $1 AND released_at IS NOT NULL ORDER BY starts_at DESC LIMIT 24', [w.id]);
    return out;
  });
  /** Check a window before saving it: its next runs and any freezes they fall in. */
  app.post('/api/maintenance/check', { preHandler: dba }, async (req) => {
    const b = parse(body, req.body);
    const w = { ...toRow(b), id: 0 }, now = new Date();
    const runs = occurrences(w, now, new Date(now.getTime() + 370 * DAY), 60);
    return { runs: runs.slice(0, 12), repeatText: repeatText(w), clashes: (await clashesFor(w, runs)).slice(0, 20) };
  });
  const toRow = (b) => ({ title: b.title, kind: b.kind, details: b.details, target_ids: b.targetIds, estate_ids: b.estateIds, starts_at: b.startsAt, minutes: b.minutes, tz: b.tz,
    repeat: b.repeat, impact: b.impact, ticket: b.ticket, alerts: b.alerts, grace_min: b.graceMin, emergency: b.emergency, emergency_reason: b.emergencyReason });
  const checkBody = (b) => {
    if (!b.targetIds.length && !b.estateIds.length) throw badRequest('Choose at least one database.');
    if (b.alerts.mode === 'custom' && !b.alerts.rules.length) throw badRequest('Add at least one rule to the workflow, or choose another way to handle alerts.');
    if (b.emergency && b.emergencyReason.trim().length < 10) throw badRequest('Say why this can’t wait until the freeze ends.');
    if (!isTz(b.tz)) throw badRequest('That time zone isn’t one Hex knows.');
  };
  const askApproval = async (req, w, verb) => {
    for (const d of await many(DBAS)) if (d.id !== req.user.id)
      await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', 'approval', $2, $3, $4)", [d.id, `Maintenance to approve: ${w.title}`, `${req.user.name} ${verb} it. A DBA other than them approves it.`, `/hex/maint?id=${w.id}`]);
  };
  app.post('/api/maintenance', { preHandler: dba }, async (req) => {
    const b = parse(body, req.body); checkBody(b);
    const r = toRow(b);
    const w = await one(`INSERT INTO mon_maint (title, kind, details, target_ids, estate_ids, starts_at, minutes, tz, repeat, impact, ticket, owner_id, requested_by, alerts, grace_min, emergency, emergency_reason)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING *`,
      [r.title, r.kind, r.details, r.target_ids, r.estate_ids, r.starts_at, r.minutes, r.tz, JSON.stringify(r.repeat), r.impact, r.ticket, b.ownerId || req.user.id, req.user.id, JSON.stringify(r.alerts), r.grace_min, r.emergency, r.emergency_reason]);
    await askApproval(req, w, 'scheduled');
    await logActivity(req, 'Hex', 'Scheduled maintenance', w.title, { id: w.id });
    return shapeWindow(await getOne(w.id), new Date(Date.now() - 30 * DAY), new Date(Date.now() + 90 * DAY));
  });
  app.put('/api/maintenance/:id', { preHandler: dba }, async (req) => {
    const old = await one('SELECT * FROM mon_maint WHERE id = $1', [id(req)]);
    if (!old) throw notFound();
    if (['cancelled', 'rejected'].includes(old.status)) throw badRequest('That window was cancelled or turned down. Schedule a new one.');
    const b = parse(body, req.body); checkBody(b);
    const r = toRow(b);
    // changing when, where, how it alerts or what it does needs approving again; a typo in the details doesn't
    const material = ['starts_at', 'minutes', 'tz', 'impact', 'grace_min', 'emergency'].some((k) => String(old[k] instanceof Date ? old[k].toISOString() : old[k]) !== String(r[k] instanceof Date ? r[k].toISOString() : r[k]))
      || JSON.stringify([...old.target_ids].sort()) !== JSON.stringify([...r.target_ids].sort()) || JSON.stringify([...old.estate_ids].sort()) !== JSON.stringify([...r.estate_ids].sort())
      || JSON.stringify(old.repeat) !== JSON.stringify(r.repeat) || JSON.stringify(old.alerts) !== JSON.stringify(r.alerts);
    await q(`UPDATE mon_maint SET title = $2, kind = $3, details = $4, target_ids = $5, estate_ids = $6, starts_at = $7, minutes = $8, tz = $9, repeat = $10, impact = $11, ticket = $12, owner_id = $13,
      alerts = $14, grace_min = $15, emergency = $16, emergency_reason = $17, updated_at = now(),
      status = CASE WHEN $18 THEN 'requested' ELSE status END, requested_by = CASE WHEN $18 THEN $19 ELSE requested_by END,
      decided_by = CASE WHEN $18 THEN NULL ELSE decided_by END, decided_at = CASE WHEN $18 THEN NULL ELSE decided_at END WHERE id = $1`,
      [old.id, r.title, r.kind, r.details, r.target_ids, r.estate_ids, r.starts_at, r.minutes, r.tz, JSON.stringify(r.repeat), r.impact, r.ticket, b.ownerId || old.owner_id, JSON.stringify(r.alerts), r.grace_min, r.emergency, r.emergency_reason, material, req.user.id]);
    if (material && old.status === 'approved') await askApproval(req, old, 'changed');
    await logActivity(req, 'Hex', material ? 'Changed maintenance (needs approving again)' : 'Edited maintenance details', r.title, { id: old.id });
    return shapeWindow(await getOne(old.id), new Date(Date.now() - 30 * DAY), new Date(Date.now() + 90 * DAY));
  });
  const decideRoute = (approve) => async (req) => {
    const b = parse(z.object({ note: z.string().max(1000).default('') }), req.body || {});
    const w = await one('SELECT * FROM mon_maint WHERE id = $1', [id(req)]);
    if (!w) throw notFound();
    if (w.status !== 'requested') throw badRequest('That window has already been decided.');
    if (w.requested_by === req.user.id) throw forbidden('A DBA other than the person who scheduled or last changed it has to decide.');
    if (approve) {
      const now = new Date(), runs = occurrences(w, now, new Date(now.getTime() + 370 * DAY), 60);
      if (!runs.length) throw badRequest('Every time this window was due to run has passed. Change its dates first.');
      const blocks = (await clashesFor(w, runs)).filter((c) => c.freeze.mode === 'block');
      if (blocks.length && !w.emergency && blocks.length === runs.length)
        throw badRequest(`It falls in the freeze “${blocks[0].freeze.name}”. Move it, or mark it an emergency with a reason.`);
    }
    await q('UPDATE mon_maint SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4, updated_at = now() WHERE id = $1', [w.id, approve ? 'approved' : 'rejected', req.user.id, b.note]);
    for (const uid of [...new Set([w.requested_by, w.owner_id].filter(Boolean))])
      await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', 'info', $2, $3, $4)", [uid, `${approve ? 'Approved' : 'Turned down'}: ${w.title}`, `${req.user.name}${b.note ? `: ${b.note}` : ''}`, `/hex/maint?id=${w.id}`]);
    await logActivity(req, 'Hex', approve ? 'Approved maintenance' : 'Turned down maintenance', w.title, { id: w.id, note: b.note });
    return shapeWindow(await getOne(w.id), new Date(Date.now() - 30 * DAY), new Date(Date.now() + 90 * DAY));
  };
  app.post('/api/maintenance/:id/approve', { preHandler: dba }, decideRoute(true));
  app.post('/api/maintenance/:id/reject', { preHandler: dba }, decideRoute(false));
  app.post('/api/maintenance/:id/cancel', { preHandler: dba }, async (req) => {
    const w = await one("UPDATE mon_maint SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status NOT IN ('cancelled') RETURNING *", [id(req)]);
    if (!w) throw notFound();
    await logActivity(req, 'Hex', 'Cancelled maintenance', w.title, { id: w.id });
    return { ok: true };
  });

  /* freezes */
  app.get('/api/maintenance-freezes/recommended', { preHandler: member }, async (req) => {
    const R = await regions(), now = new Date();
    const have = new Set((await many('SELECT key FROM mon_freezes WHERE key IS NOT NULL')).map((x) => x.key));
    const recs = recommendFreezes(R.regions, now, new Date(now.getTime() + 370 * DAY)).filter((f) => !have.has(f.key) && !R.dismissed.includes(f.key));
    return { regions: R.regions, items: recs };
  });
  app.put('/api/maintenance-freezes/regions', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ regions: z.array(z.enum(Object.keys(REGIONS))).max(20) }), req.body);
    await saveSetting({ regions: b.regions }, req.user.id);
    await logActivity(req, 'Hex', 'Changed the regions for holiday freezes', b.regions.join(', '));
    return { regions: b.regions };
  });
  app.post('/api/maintenance-freezes/dismiss', { preHandler: dba }, async (req) => {
    const b = parse(z.object({ key: z.string().max(120) }), req.body);
    const R = await regions();
    await saveSetting({ dismissed: [...new Set([...R.dismissed, b.key])].slice(-500) }, req.user.id);
    return { ok: true };
  });
  app.post('/api/maintenance-freezes', { preHandler: dba }, async (req) => {
    const b = parse(freezeBody, req.body);
    if (b.endsAt <= b.startsAt) throw badRequest('A freeze has to end after it starts.');
    if (b.scope === 'region' && !REGIONS[b.region]) throw badRequest('Choose the region it applies to.');
    const f = await one(`INSERT INTO mon_freezes (name, starts_at, ends_at, scope, region, mode, source, key, why, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      ON CONFLICT (key) DO NOTHING RETURNING *`, [b.name, b.startsAt, b.endsAt, b.scope, b.scope === 'region' ? b.region : null, b.mode, b.source, b.key || null, b.why, req.user.id]);
    if (!f) throw badRequest('That freeze is already in place.');
    await logActivity(req, 'Hex', 'Added a change freeze', b.name, { mode: b.mode });
    return { id: f.id };
  });
  app.put('/api/maintenance-freezes/:id', { preHandler: dba }, async (req) => {
    const b = parse(freezeBody, req.body);
    if (b.endsAt <= b.startsAt) throw badRequest('A freeze has to end after it starts.');
    const f = await one('UPDATE mon_freezes SET name = $2, starts_at = $3, ends_at = $4, scope = $5, region = $6, mode = $7, why = $8 WHERE id = $1 RETURNING *', [id(req), b.name, b.startsAt, b.endsAt, b.scope, b.scope === 'region' ? b.region : null, b.mode, b.why]);
    if (!f) throw notFound();
    await logActivity(req, 'Hex', 'Changed a change freeze', b.name);
    return { ok: true };
  });
  app.delete('/api/maintenance-freezes/:id', { preHandler: dba }, async (req) => {
    const f = await one('DELETE FROM mon_freezes WHERE id = $1 RETURNING name', [id(req)]);
    if (!f) throw notFound();
    await logActivity(req, 'Hex', 'Removed a change freeze', f.name);
    return { ok: true };
  });
  /** Maintenance now and next for one database, for its monitoring page. */
  app.get('/api/monitor/targets/:id/maintenance', { preHandler: member }, async (req) => {
    const t = await one('SELECT * FROM mon_targets WHERE id = $1', [id(req)]);
    if (!t) throw notFound();
    const now = new Date(), act = await activeFor(t, now);
    const ws = await many(`${SELECT} WHERE m.status IN ('approved', 'requested') AND (m.target_ids && $1::int[] OR m.estate_ids && $2::int[])`, [[t.id], t.estate_id ? [t.estate_id] : []]);
    const next = ws.map((w) => ({ w, o: occurrences(w, now, new Date(now.getTime() + 60 * DAY), 1)[0] })).filter((x) => x.o).sort((a, b) => a.o.start - b.o.start)[0];
    return { active: act.map((a) => ({ id: a.w.id, title: a.w.title, start: a.run.start, end: a.run.end, inGrace: a.inGrace, graceMin: a.w.grace_min, mode: a.w.alerts?.mode || 'expected' })),
      next: next ? { id: next.w.id, title: next.w.title, start: next.o.start, end: next.o.end, status: next.w.status } : null };
  });
}
/**
 * Build pipelines report a push as it happens: POST /api/hooks/deploy with Authorization: Bearer <DEPLOY_WEBHOOK_SECRET>
 * and { database: 'orders-prod' (a monitored database's name), title: 'orders-api v4.13', detail?, at? }.
 */
export async function deployHook(app) {
  app.post('/api/hooks/deploy', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const secret = process.env.DEPLOY_WEBHOOK_SECRET || '';
    const got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const { timingSafeEqual } = await import('node:crypto');
    if (!secret || got.length !== secret.length || !timingSafeEqual(Buffer.from(got), Buffer.from(secret))) { reply.status(401); return { error: 'Set DEPLOY_WEBHOOK_SECRET on the server and send it as a bearer token.' }; }
    const b = parse(z.object({ database: z.string().trim().min(1).max(200), title: z.string().trim().min(1).max(200), detail: z.string().max(2000).default(''), at: z.coerce.date().optional() }), req.body);
    const t = await one('SELECT id FROM mon_targets WHERE lower(name) = lower($1)', [b.database]);
    if (!t) throw notFound(`Hex doesn’t monitor a database called “${b.database}”.`);
    const e = await one("INSERT INTO mon_events (target_id, at, kind, title, detail, source) VALUES ($1, coalesce($2, now()), 'deploy', $3, $4, 'pipeline') RETURNING id", [t.id, b.at || null, b.title, b.detail]);
    return { id: e.id };
  });
}
const isTz = (tz) => { try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; } };
