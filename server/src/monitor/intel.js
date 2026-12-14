// What to check on one database, gathered from everywhere Hex looks: open alerts, storage, SLOs, security, expiry dates,
// late or unusual data, failing checks and jobs, support dates, tuning advice, recent changes and planned work.
// The hover panel on Live monitoring shows the counts; the Inteli-Board lists every item with a link to its detail.
import { one, many } from '../db.js';
import { notFound } from '../lib/errors.js';
import { assertTarget } from './spaces.js';

const DAY = 86400e3;
const rank = { critical: 0, warning: 1, info: 2 };
const days = (n) => `${Math.round(n)} ${Math.round(n) === 1 ? 'day' : 'days'}`;

export async function itemsFor(targetId, { role = 'viewer', now = new Date() } = {}) {
  const t = await one('SELECT * FROM mon_targets WHERE id = $1', [targetId]);
  if (!t) return null;
  const out = [];
  const add = (sev, area, title, detail = '', link = null, at = null) => out.push({ sev, area, title, detail, link, at });
  const deep = role !== 'viewer';

  // open alerts (held ones are still open, but say why they weren't sent)
  for (const i of await many("SELECT id, title, severity, status, opened_at, held_reason FROM mon_incidents WHERE target_id = $1 AND status <> 'resolved' ORDER BY opened_at DESC", [t.id]))
    add(i.severity === 'critical' ? 'critical' : i.severity === 'warning' ? 'warning' : 'info', 'Alert', i.title,
      `${i.status === 'acknowledged' ? 'Acknowledged' : 'Open'} since ${i.opened_at.toISOString()}${i.held_reason ? ` · held: ${i.held_reason}` : ''}`, `/hex/incidents/${i.id}`, i.opened_at);

  // storage reaching its limit
  const cap = await (await import('./insights-routes.js')).capacityFor(t.id).catch(() => null);
  if (cap?.daysToFull !== null && cap?.daysToFull !== undefined && cap.daysToFull < 60)
    add(cap.daysToFull < 7 ? 'critical' : cap.daysToFull < 30 ? 'warning' : 'info', 'Storage', `Storage full in about ${days(cap.daysToFull)}`,
      `${cap.usedPct !== null ? `${cap.usedPct.toFixed(0)}% of its ${cap.limitGb} GB limit used` : ''}, growing ${(cap.perDay / 1024 ** 3).toFixed(2)} GB a day`, `/hex/monDb/${t.id}`);

  // SLO error budget
  const slo = (await (await import('./slo.js')).sloView({ targetId: t.id, now }).catch(() => ({ items: [] }))).items[0];
  if (slo && (slo.status === 'exhausted' || slo.status === 'at_risk')) {
    const w = (slo.avail.leftPct ?? 100) < (slo.latency.leftPct ?? 100) ? ['up time', slo.avail] : ['response time', slo.latency];
    add(slo.status === 'exhausted' ? 'critical' : 'warning', 'SLO', slo.status === 'exhausted' ? `SLO missed: ${w[0]} budget used up` : `SLO at risk on ${w[0]}`,
      `${Math.max(0, w[1].leftPct ?? 0).toFixed(0)}% of the error budget left${w[1].runsOutInDays ? `, runs out in about ${days(w[1].runsOutInDays)}` : ''}`, '/hex/slo');
  }

  // keys on this database's pipelines and links that need attention (expiry is already in Expiry dates)
  try {
    const { keysFor } = await import('./keyring.js');
    for (const k of (await keysFor(null, now)).filter((x) => x.targetId === t.id && !x.retiredAt)) {
      const c = k.checks.find((x) => (x.level === 'critical' || x.level === 'warning') && !/^Expire/.test(x.text));
      if (c) add(c.level, 'Keys', `${k.name}: ${c.text.split('. ')[0]}`, c.text, `/hex/keyring?key=${k.id}`, k.observed?.at || null);
    }
  } catch { /* the Keyring isn't there yet */ }
  // expiry dates
  for (const e of await many('SELECT * FROM mon_expiries WHERE target_id = $1 AND expires_at < $2::timestamptz + make_interval(days => warn_days) ORDER BY expires_at', [t.id, now])) {
    const d = Math.ceil((new Date(e.expires_at) - now) / DAY);
    add(d <= 14 ? 'critical' : 'warning', 'Expiry', d < 0 ? `${e.name} expired ${days(-d)} ago` : `${e.name} expires in ${days(d)}`, e.detail, '/hex/expiries', e.expires_at);
  }

  // synthetic and data checks whose latest run wasn't good
  for (const c of await many(`SELECT s.id, s.name, s.kind, r.state, r.ok, r.error, r.at FROM mon_synthetics s
      JOIN LATERAL (SELECT state, ok, error, at FROM mon_synthetic_runs WHERE check_id = s.id ORDER BY at DESC LIMIT 1) r ON true WHERE s.target_id = $1 AND s.enabled`, [t.id]))
    if (!c.ok) add('warning', c.kind === 'check' ? 'Check' : 'Data', c.state === 'late' ? `Data late: ${c.name}` : c.state === 'off' ? `Unusual volume: ${c.name}` : `Check failing: ${c.name}`,
      c.error || '', c.kind === 'check' ? '/hex/synthetics' : '/hex/freshness', c.at);

  // scheduled jobs
  const { jobsView } = await import('./estate.js');
  for (const j of (await jobsView({ targetId: t.id, days: 7 }).catch(() => ({ items: [] }))).items)
    if (j.state === 'failed' || j.state === 'long') add('warning', 'Job', j.state === 'failed' ? `Job failed: ${j.name}` : `Job running long: ${j.name}`, j.last?.message || '', '/hex/jobs');

  // security: unreviewed signals and settings that fail their check
  // signals that differ only in their numbers ("39 failed sign-ins…", "42 failed sign-ins…") are one item
  const seen = new Map();
  for (const s of await many("SELECT id, severity, title, at FROM mon_security WHERE target_id = $1 AND reviewed_at IS NULL AND at > $2::timestamptz - interval '30 days' ORDER BY at DESC LIMIT 50", [t.id, now])) {
    const k = s.title.replace(/\d+/g, '#');
    if (seen.has(k)) { seen.get(k).n++; continue; }
    const item = { s, n: 1 }; seen.set(k, item);
  }
  for (const { s, n } of seen.values()) add(s.severity === 'critical' ? 'critical' : s.severity === 'warning' ? 'warning' : 'info', 'Security', s.title, n > 1 ? `Not reviewed yet · ${n - 1} more like it` : 'Not reviewed yet', '/hex/security', s.at);
  const snap = await one(`SELECT (SELECT data FROM mon_snapshots WHERE target_id = $1 AND kind = 'settings') AS settings, (SELECT data FROM mon_snapshots WHERE target_id = $1 AND kind = 'roles') AS roles`, [t.id]);
  if (snap?.settings || snap?.roles) {
    const { postureOf } = await import('./governance.js');
    for (const c of postureOf(snap.settings || {}, snap.roles || [], t.engine).filter((x) => x.ok === false)) add(c.severity === 'warning' ? 'warning' : 'info', 'Security', `Setting to fix: ${c.name}`, deep ? c.fix || '' : '', '/hex/security');
  }

  // support dates
  const { versionsView } = await import('./estate.js');
  const v = (await versionsView([t.id], now).catch(() => ({ items: [] }))).items[0];
  if (v?.status === 'unsupported') add('critical', 'Version', `${v.product || v.version} is out of support`, 'No more security fixes from the vendor', '/hex/versions');
  else if (v?.status === 'ending' || v?.status === 'extended') add('warning', 'Version', v.status === 'extended' ? `${v.product} gets security fixes only` : `${v.product} support ends soon`, v.extendedEnd ? `Security fixes until ${String(v.extendedEnd).slice(0, 10)}` : '', '/hex/versions');
  if (v?.behind) add('info', 'Version', `Behind on patches: newest here is ${v.newestInEstate}`, '', '/hex/versions');

  // tuning: plan changes, deadlocks and index advice (analysts and DBAs see the advice)
  for (const p of await many("SELECT id, queryid, at, before_ms, after_ms FROM mon_plan_changes WHERE target_id = $1 AND at > $2::timestamptz - interval '7 days' ORDER BY at DESC LIMIT 5", [t.id, now]))
    add(p.after_ms && p.before_ms && p.after_ms > 1.5 * p.before_ms ? 'warning' : 'info', 'Tuning', `A query’s plan changed${p.after_ms && p.before_ms ? `: ${(p.after_ms / p.before_ms).toFixed(1)}× ${p.after_ms > p.before_ms ? 'slower' : 'faster'}` : ''}`, `Query ${p.queryid}`, `/hex/tuning?db=${t.id}&tab=plans`, p.at);
  const dl = await one("SELECT count(*)::int AS n, max(at) AS at FROM mon_deadlocks WHERE target_id = $1 AND at > $2::timestamptz - interval '1 day'", [t.id, now]);
  if (dl.n) add('warning', 'Tuning', `${dl.n} ${dl.n === 1 ? 'deadlock' : 'deadlocks'} in the last day`, '', `/hex/tuning?db=${t.id}&tab=deadlocks`, dl.at);
  if (deep) {
    const ix = await (await import('./tuning.js')).indexAdvice(t.id).catch(() => null);
    if (ix?.missing?.length) add('info', 'Tuning', `${ix.missing.length} ${ix.missing.length === 1 ? 'index' : 'indexes'} to add`, ix.missing.slice(0, 2).map((m) => `${m.table} (${(m.columns || []).join(', ')})`).join('; '), `/hex/tuning?db=${t.id}`);
    if (ix?.unused?.length) add('info', 'Tuning', `${ix.unused.length} unused ${ix.unused.length === 1 ? 'index' : 'indexes'}`, ix.totals?.unusedBytes ? `${(ix.totals.unusedBytes / 1024 ** 2).toFixed(0)} MB that could be freed` : '', `/hex/tuning?db=${t.id}`);
    if (ix?.duplicate?.length) add('info', 'Tuning', `${ix.duplicate.length} duplicate ${ix.duplicate.length === 1 ? 'index' : 'indexes'}`, '', `/hex/tuning?db=${t.id}`);
  }

  // recent structure changes and planned work
  const sc = await one("SELECT count(*)::int AS n, max(at) AS at FROM mon_schema_changes WHERE target_id = $1 AND at > $2::timestamptz - interval '1 day'", [t.id, now]);
  if (sc.n) add('info', 'Change', `${sc.n} structure ${sc.n === 1 ? 'change' : 'changes'} in the last day`, '', '/hex/schema', sc.at);
  const m = await many(`SELECT m.id, m.title, m.status, m.kind FROM mon_maint m WHERE m.status IN ('approved', 'requested') AND (m.target_ids && $1::int[] OR m.estate_ids && $2::int[])`, [[t.id], t.estate_id ? [t.estate_id] : []]).catch(() => []);
  if (m.length) {
    const { occurrences } = await import('./maintenance.js');
    const full = await many('SELECT * FROM mon_maint WHERE id = ANY($1)', [m.map((x) => x.id)]);
    const next = full.map((w) => ({ w, o: occurrences(w, now, new Date(now.getTime() + 7 * DAY), 1)[0] })).filter((x) => x.o).sort((a, b) => a.o.start - b.o.start)[0];
    if (next) add(next.w.status === 'requested' ? 'warning' : 'info', 'Maintenance', `${next.w.status === 'requested' ? 'Not yet approved: ' : 'Planned: '}${next.w.title}`, `Starts ${next.o.start.toISOString()}`, `/hex/maint?id=${next.w.id}`, next.o.start);
  }

  out.sort((a, b) => rank[a.sev] - rank[b.sev] || (b.at ? new Date(b.at) : 0) - (a.at ? new Date(a.at) : 0));
  const counts = { critical: 0, warning: 0, info: 0 };
  for (const x of out) counts[x.sev]++;
  return { counts, items: out, slo: slo ? { status: slo.status, tier: slo.tierName } : null };
}

/** Who is on call for a database now: its owner group's policy, else the default. */
export async function onCallFor(t, now = new Date()) {
  const { policyFor, shiftAt } = await import('./oncall.js');
  const p = await policyFor(t).catch(() => null);
  if (!p?.schedule_id) return null;
  const s = await one('SELECT * FROM mon_oncall WHERE id = $1', [p.schedule_id]);
  if (!s) return null;
  const ov = await many('SELECT * FROM mon_oncall_overrides WHERE schedule_id = $1 AND ends_at > $2 AND starts_at <= $2', [s.id, now]);
  const sh = shiftAt(s, now, ov);
  const u = sh.userId ? await one('SELECT name FROM users WHERE id = $1', [sh.userId]) : null;
  return u ? { name: u.name, schedule: s.name, until: sh.end } : null;
}

export default async function intelRoutes(app, { member }) {
  app.get('/api/monitor/targets/:id/intel', { preHandler: member }, async (req) => {
    await assertTarget(req, req.params.id);
    const id = Number(req.params.id) || 0;
    const r = await itemsFor(id, { role: req.hexRole });
    if (!r) throw notFound();
    const t = await one('SELECT t.*, g.name AS team FROM mon_targets t LEFT JOIN user_groups g ON g.id = t.owner_group WHERE t.id = $1', [id]);
    const info = await one("SELECT data FROM mon_snapshots WHERE target_id = $1 AND kind = 'info'", [id]);
    return { ...r, team: t.team || null, onCall: await onCallFor(t).catch(() => null), version: info?.data?.version || null, role: info?.data?.role || null };
  });
}
