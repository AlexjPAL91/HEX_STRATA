// On-call schedules and escalation. A schedule rotates through its people daily or weekly, handing over at a set local
// time; overrides cover holidays and swaps. An escalation policy says who hears about an incident nobody has
// acknowledged, and after how long: the person on call, then the next in the rotation, then a named person or a team.
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound, badRequest } from '../lib/errors.js';
import { logActivity } from '../lib/activity.js';
import { zoned, partsIn } from './holidays.js';

const DAY = 86400e3;
// wall-clock arithmetic in the schedule's time zone, so a handover stays at 09:00 across daylight saving
const wall = (at, tz) => { const p = partsIn(at, tz); return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi); };
const fromWall = (w, tz) => { const d = new Date(w); return zoned(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), tz); };

/** The first handover on or after the schedule's start (wall time, as a UTC-encoded number). */
function epochOf(s) {
  const [hh, mm] = s.handoff_time.split(':').map(Number);
  const start = new Date(s.starts_on);
  let e = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate(), hh, mm);
  if (s.rotation === 'weekly') while (new Date(e).getUTCDay() !== s.handoff_dow) e += DAY;
  return e;
}

/** Who is on call at a moment: { userId, start, end, index, nextUserId, override }. */
export function shiftAt(s, at, overrides = []) {
  const members = s.members || [];
  const period = s.rotation === 'daily' ? DAY : 7 * DAY;
  const e = epochOf(s), w = wall(at, s.tz);
  const idx = Math.floor((w - e) / period);
  const pick = (i) => (members.length ? members[((i % members.length) + members.length) % members.length] : null);
  const ov = overrides.find((o) => o.schedule_id === s.id && new Date(o.starts_at) <= at && new Date(o.ends_at) > at);
  return { index: idx, start: fromWall(e + idx * period, s.tz), end: fromWall(e + (idx + 1) * period, s.tz), userId: ov ? ov.user_id : pick(idx), rotationUserId: pick(idx), nextUserId: pick(idx + 1), override: ov || null };
}

/** The shifts over a stretch of time, for the calendar. */
export function shiftsBetween(s, from, to) {
  const out = [];
  let at = new Date(from);
  for (let n = 0; n < 400 && at < to; n++) {
    const sh = shiftAt(s, at);
    out.push({ userId: sh.rotationUserId, start: sh.start, end: sh.end });
    at = new Date(sh.end.getTime() + 1000);
  }
  return out;
}

/** The escalation policy for a database: its owner group's, or the default. */
export async function policyFor(t) {
  if (t?.owner_group) { const p = await one('SELECT * FROM mon_escalation WHERE group_id = $1 AND enabled', [t.owner_group]); if (p) return p; }
  return one('SELECT * FROM mon_escalation WHERE group_id IS NULL AND enabled');
}

/** The people one step names, right now. */
export async function peopleFor(step, policy, at = new Date()) {
  const to = String(step.to || '');
  if (to.startsWith('user:')) return [to.slice(5)];
  if (to.startsWith('group:')) return (await many("SELECT m.user_id FROM user_group_members m JOIN users u ON u.id = m.user_id WHERE m.group_id = $1 AND u.status = 'active'", [to.slice(6)])).map((r) => r.user_id);
  if (!policy.schedule_id) return [];
  const s = await one('SELECT * FROM mon_oncall WHERE id = $1', [policy.schedule_id]);
  if (!s) return [];
  const ov = await many('SELECT * FROM mon_oncall_overrides WHERE schedule_id = $1 AND ends_at > $2 AND starts_at <= $2', [s.id, at]);
  const sh = shiftAt(s, at, ov);
  const u = to === 'next' ? sh.nextUserId : sh.userId;
  return u ? [u] : [];
}

const SEV = { info: 0, warning: 1, critical: 2 };
/** Every minute: incidents nobody has acknowledged move up their policy's steps, one step at a time as each comes due. */
export async function escalationTick(now = new Date()) {
  const open = await many(`SELECT i.*, t.name AS target_name, t.owner_group, t.mode FROM mon_incidents i JOIN mon_targets t ON t.id = i.target_id
    WHERE i.status = 'open' AND i.resolved_at IS NULL AND i.held_reason IS NULL AND coalesce(i.maint_action, 'notify') NOT IN ('expected', 'owner')
      AND t.mode <> 'sample' AND i.opened_at > $1::timestamptz - interval '1 day'`, [now]);
  let n = 0;
  for (const inc of open) {
    const t = { id: inc.target_id, name: inc.target_name, owner_group: inc.owner_group };
    const p = await policyFor(t);
    if (!p || (SEV[inc.severity] ?? 1) < SEV[p.min_severity]) continue;
    const done = new Set((await many('SELECT step FROM mon_escalation_log WHERE incident_id = $1', [inc.id])).map((r) => r.step));
    const mins = (now - new Date(inc.opened_at)) / 60e3;
    for (const [i, step] of (p.steps || []).entries()) {
      if (done.has(i) || mins < Number(step.afterMin || 0)) continue;
      const people = await peopleFor(step, p, now);
      // claim the step first, so two Hex processes never page twice
      const claimed = await one('INSERT INTO mon_escalation_log (incident_id, step, at, notified) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING step', [inc.id, i, now, people]);
      if (!claimed) continue;
      if (!people.length) { await q("INSERT INTO mon_incident_events (incident_id, at, kind, text) VALUES ($1, $2, 'escalated', $3)", [inc.id, now, `Step ${i + 1} of the escalation found nobody to tell (${describeTo(step.to)}).`]); continue; }
      const names = (await many('SELECT name FROM users WHERE id = ANY($1)', [people])).map((u) => u.name);
      const why = i === 0 && !Number(step.afterMin) ? 'on call' : `not acknowledged after ${Math.round(Number(step.afterMin))} min`;
      await q("INSERT INTO mon_incident_events (incident_id, at, kind, text) VALUES ($1, $2, 'escalated', $3)", [inc.id, now, `Escalated to ${names.join(', ')} (${describeTo(step.to)}): ${why}.`]);
      const title = `${i === 0 && !Number(step.afterMin) ? 'On call' : 'Escalated'}: ${inc.title}`;
      for (const u of people) await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Hex', 'alert', $2, $3, $4)", [u, title.slice(0, 200), `Nobody has acknowledged this yet. ${why[0].toUpperCase() + why.slice(1)}.`, `/hex/incidents/${inc.id}`]);
      // their own channels (email, text, call, push), unless that person was already sent this incident that way
      const sent = new Set((await many("SELECT DISTINCT user_id FROM mon_deliveries WHERE incident_id = $1 AND status = 'sent' AND user_id IS NOT NULL", [inc.id])).map((r) => r.user_id));
      const fresh = people.filter((u) => !sent.has(u) || Number(step.afterMin) > 0);
      if (fresh.length) {
        const { deliverPersonal, alertOf } = await import('./notify.js');
        const rule = inc.rule_id ? await one('SELECT * FROM mon_rules WHERE id = $1', [inc.rule_id]) : null;
        await deliverPersonal(fresh, { ...alertOf('opened', inc, t, rule), title, body: `Nobody has acknowledged this for ${Math.round(mins)} min. ${rule?.note || ''}`.trim() }).catch((e) => console.error('escalation', e.message));
      }
      n++;
    }
  }
  return n;
}
export const describeTo = (to) => (to === 'oncall' ? 'whoever is on call' : to === 'next' ? 'the next person on call' : String(to).startsWith('user:') ? 'a named person' : String(to).startsWith('group:') ? 'a team' : String(to));

// ======================================================================= routes
const scheduleBody = z.object({ name: z.string().trim().min(1).max(120), groupId: z.string().uuid().nullable().optional(), tz: z.string().max(60).default('America/New_York'),
  rotation: z.enum(['daily', 'weekly']).default('weekly'), handoffDow: z.coerce.number().int().min(0).max(6).default(1), handoffTime: z.string().regex(/^[0-2]\d:[0-5]\d$/).default('09:00'),
  startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), members: z.array(z.string().uuid()).max(30) });
const policyBody = z.object({ name: z.string().trim().min(1).max(120), groupId: z.string().uuid().nullable().optional(), scheduleId: z.coerce.number().int().nullable().optional(),
  minSeverity: z.enum(['critical', 'warning']).default('critical'), enabled: z.boolean().default(true),
  steps: z.array(z.object({ afterMin: z.coerce.number().min(0).max(1440), to: z.string().regex(/^(oncall|next|user:[0-9a-f-]{36}|group:[0-9a-f-]{36})$/) })).min(1).max(8) });

export default async function oncallRoutes(app, { member, dba }) {
  app.get('/api/oncall', { preHandler: member }, async (req) => {
    const now = new Date();
    const scheds = await many('SELECT s.*, g.name AS group_name FROM mon_oncall s LEFT JOIN user_groups g ON g.id = s.group_id ORDER BY s.name');
    const ov = await many('SELECT o.*, u.name AS user_name FROM mon_oncall_overrides o JOIN users u ON u.id = o.user_id WHERE o.ends_at > now() - interval \'7 days\' ORDER BY o.starts_at');
    const users = await many("SELECT u.id, u.name, u.email FROM users u WHERE u.status = 'active' ORDER BY u.name");
    const name = Object.fromEntries(users.map((u) => [u.id, u.name]));
    const groupName = Object.fromEntries((await many('SELECT id, name FROM user_groups')).map((g) => [g.id, g.name]));
    const policies = await many('SELECT e.*, g.name AS group_name FROM mon_escalation e LEFT JOIN user_groups g ON g.id = e.group_id ORDER BY e.group_id IS NOT NULL, g.name');
    const recent = await many(`SELECT l.incident_id, l.step, l.at, l.notified, i.title, i.status, i.ack_at FROM mon_escalation_log l JOIN mon_incidents i ON i.id = l.incident_id WHERE l.at > now() - interval '30 days' ORDER BY l.at DESC LIMIT 40`);
    const horizon = new Date(now.getTime() + 28 * DAY);
    return {
      me: req.user.id,
      users: users.map((u) => ({ id: u.id, name: u.name })),
      groups: Object.entries(groupName).map(([id, n]) => ({ id, name: n })).sort((a, b) => a.name.localeCompare(b.name)),
      schedules: scheds.map((s) => {
        const sh = shiftAt(s, now, ov);
        return { id: s.id, name: s.name, groupId: s.group_id, group: s.group_name, tz: s.tz, rotation: s.rotation, handoffDow: s.handoff_dow, handoffTime: s.handoff_time, startsOn: s.starts_on, members: s.members, sample: s.sample,
          now: { userId: sh.userId, name: name[sh.userId] || null, until: sh.end, next: sh.nextUserId, nextName: name[sh.nextUserId] || null, override: sh.override ? { note: sh.override.note, by: sh.override.user_name } : null },
          shifts: shiftsBetween(s, new Date(now.getTime() - 7 * DAY), horizon).map((x) => ({ ...x, name: name[x.userId] || '—' })),
          overrides: ov.filter((o) => o.schedule_id === s.id).map((o) => ({ id: o.id, userId: o.user_id, name: o.user_name, startsAt: o.starts_at, endsAt: o.ends_at, note: o.note })) };
      }),
      policies: policies.map((p) => ({ id: p.id, name: p.name, groupId: p.group_id, group: p.group_name, scheduleId: p.schedule_id, minSeverity: p.min_severity, enabled: p.enabled, sample: p.sample,
        steps: p.steps.map((s) => ({ ...s, label: s.to.startsWith('user:') ? name[s.to.slice(5)] || 'someone' : s.to.startsWith('group:') ? `everyone in ${groupName[s.to.slice(6)] || 'a team'}` : describeTo(s.to) })) })),
      recent: recent.map((r) => ({ incidentId: r.incident_id, title: r.title, step: r.step, at: r.at, people: r.notified.map((u) => name[u] || '?'), status: r.status, ackAt: r.ack_at })),
    };
  });
  const saveSchedule = async (req, id) => {
    const b = parse(scheduleBody, req.body);
    try { new Intl.DateTimeFormat('en-US', { timeZone: b.tz }); } catch { throw badRequest('That isn’t a time zone Hex knows.'); }
    const v = [b.name, b.groupId || null, b.tz, b.rotation, b.handoffDow, b.handoffTime, b.startsOn, b.members];
    const s = id ? await one('UPDATE mon_oncall SET name = $2, group_id = $3, tz = $4, rotation = $5, handoff_dow = $6, handoff_time = $7, starts_on = $8, members = $9 WHERE id = $1 RETURNING id', [id, ...v])
      : await one('INSERT INTO mon_oncall (name, group_id, tz, rotation, handoff_dow, handoff_time, starts_on, members) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id', v).catch((e) => { if (e.code === '23505') throw badRequest('A schedule already has that name.'); throw e; });
    if (!s) throw notFound();
    await logActivity(req, 'Hex', id ? 'Changed an on-call schedule' : 'Added an on-call schedule', b.name);
    return { id: s.id };
  };
  app.post('/api/oncall', { preHandler: dba }, async (req) => saveSchedule(req, null));
  app.put('/api/oncall/:id', { preHandler: dba }, async (req) => saveSchedule(req, Number(req.params.id) || 0));
  app.delete('/api/oncall/:id', { preHandler: dba }, async (req) => {
    const s = await one('DELETE FROM mon_oncall WHERE id = $1 RETURNING name', [Number(req.params.id) || 0]);
    if (!s) throw notFound();
    await logActivity(req, 'Hex', 'Removed an on-call schedule', s.name);
    return { ok: true };
  });
  // overrides: a DBA, or the person taking the shift (anyone signed in can cover for someone)
  app.post('/api/oncall/:id/overrides', { preHandler: member }, async (req) => {
    const b = parse(z.object({ userId: z.string().uuid(), startsAt: z.coerce.date(), endsAt: z.coerce.date(), note: z.string().max(200).default('') }), req.body);
    if (req.hexRole !== 'dba' && b.userId !== req.user.id) throw badRequest('You can only put yourself on call; a DBA can put anyone.');
    if (b.endsAt <= b.startsAt) throw badRequest('The cover ends before it starts.');
    const s = await one('SELECT name FROM mon_oncall WHERE id = $1', [Number(req.params.id) || 0]);
    if (!s) throw notFound();
    await q('INSERT INTO mon_oncall_overrides (schedule_id, user_id, starts_at, ends_at, note, created_by) VALUES ($1, $2, $3, $4, $5, $6)', [Number(req.params.id), b.userId, b.startsAt, b.endsAt, b.note, req.user.id]);
    await logActivity(req, 'Hex', 'Added on-call cover', s.name);
    return { ok: true };
  });
  app.delete('/api/oncall/overrides/:id', { preHandler: member }, async (req) => {
    const o = await one('SELECT * FROM mon_oncall_overrides WHERE id = $1', [Number(req.params.id) || 0]);
    if (!o) throw notFound();
    if (req.hexRole !== 'dba' && o.created_by !== req.user.id) throw badRequest('Only a DBA or whoever added it can remove it.');
    await q('DELETE FROM mon_oncall_overrides WHERE id = $1', [o.id]);
    return { ok: true };
  });
  const savePolicy = async (req, id) => {
    const b = parse(policyBody, req.body);
    const v = [b.name, b.groupId || null, b.scheduleId || null, b.minSeverity, JSON.stringify(b.steps), b.enabled];
    if (b.steps.some((s) => ['oncall', 'next'].includes(s.to)) && !b.scheduleId) throw badRequest('Steps that page whoever is on call need a schedule.');
    const p = id ? await one('UPDATE mon_escalation SET name = $2, group_id = $3, schedule_id = $4, min_severity = $5, steps = $6, enabled = $7 WHERE id = $1 RETURNING id', [id, ...v])
      : await one('INSERT INTO mon_escalation (name, group_id, schedule_id, min_severity, steps, enabled) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', v)
        .catch((e) => { if (e.code === '23505') throw badRequest(b.groupId ? 'That team already has a policy.' : 'There’s already a default policy.'); throw e; });
    if (!p) throw notFound();
    await logActivity(req, 'Hex', id ? 'Changed an escalation policy' : 'Added an escalation policy', b.name);
    return { id: p.id };
  };
  app.post('/api/escalation', { preHandler: dba }, async (req) => savePolicy(req, null));
  app.put('/api/escalation/:id', { preHandler: dba }, async (req) => savePolicy(req, Number(req.params.id) || 0));
  app.delete('/api/escalation/:id', { preHandler: dba }, async (req) => {
    const p = await one('DELETE FROM mon_escalation WHERE id = $1 RETURNING name', [Number(req.params.id) || 0]);
    if (!p) throw notFound();
    return { ok: true };
  });
}
