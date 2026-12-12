import { z } from 'zod';
import { q, one, many, tx } from '../../db.js';
import { parse, notFound, badRequest, forbidden } from '../../lib/errors.js';
import { logActivity } from '../../lib/activity.js';
import { accessFor } from '../../lib/access.js';
import { MODULES } from '../registry.js';
import { emit, approvalHooks } from '../../core/events.js';

const approvalHandler = (key) => { if (approvalHooks[key]) return approvalHooks[key]; for (const m of MODULES) if (m.approvalHandlers?.[key]) return m.approvalHandlers[key]; return null; };

/** Tell someone about something, in Strata. */
export async function notify(c, userId, app, title, body = '', link = '', kind = 'info') {
  await (c ? c.q : q)('INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, $2, $3, $4, $5, $6)', [userId, app, kind, title, body, link]);
}

/** Ask someone to approve something. Modules call this; the decision comes back through their approvalHandlers. */
export async function requestApproval(c, { app, ref, title, detail = '', amount = null, currency = null, requestedBy, approverId, dueAt = null, callback = '' }) {
  const a = await c.one(`INSERT INTO approvals (app, ref, title, detail, amount, currency, requested_by, approver_id, due_at, callback)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`, [app, ref, title, detail, amount, currency, requestedBy, approverId, dueAt, callback]);
  await notify(c, approverId, app, 'Approval needed: ' + title, detail, '/core/approvals', 'approval');
  emit({ type: 'approval_requested', area: 'core', approval: a });
  return a;
}

export default async function coreRoutes(app) {
  // ---------- Pulse ----------
  app.get('/api/core/pulse', async (req) => {
    const me = req.user.id;
    const [tasks, approvals, events, unread] = await Promise.all([
      many(`SELECT code, title, summary, due_at, priority, status, waiting_on, from_text FROM tasks WHERE owner_id = $1 AND status <> 'done' ORDER BY priority = 'high' DESC, due_at NULLS LAST LIMIT 20`, [me]),
      many(`SELECT id, app, ref, title, detail, amount, currency, due_at FROM approvals WHERE approver_id = $1 AND status = 'pending' ORDER BY due_at NULLS LAST`, [me]),
      many(`SELECT title, starts_at, ends_at, location, calendar FROM calendar_events WHERE user_id = $1 AND starts_at >= date_trunc('day', now()) AND starts_at < date_trunc('day', now()) + interval '1 day' ORDER BY starts_at`, [me]),
      one('SELECT count(*)::int AS n FROM notifications WHERE user_id = $1 AND read_at IS NULL', [me]),
    ]);
    return { tasks, approvals, events, unread: unread.n };
  });

  // Boards from every area this person can see; the Landing page decides which show
  app.get('/api/core/boards', async (req) => {
    const access = await accessFor(req.user);
    return MODULES.filter((m) => access[m.id]).flatMap((m) => (m.boards || []).map((b) => ({ id: b.id, area: m.id, areaName: m.name, name: b.name, description: b.description, options: b.options || [], width: b.width || 'half', default: !!b.default })));
  });
  app.post('/api/core/boards/:id', async (req) => {
    const access = await accessFor(req.user);
    for (const m of MODULES) for (const b of m.boards || []) {
      if (b.id !== req.params.id) continue;
      if (!access[m.id]) throw forbidden();
      return b.load(req.user, (req.body && req.body.options) || {});
    }
    throw notFound();
  });

  // ---------- Tasks ----------
  app.get('/api/core/tasks', async (req) => {
    const f = parse(z.object({ scope: z.enum(['mine', 'all']).default('mine'), status: z.string().optional() }), req.query);
    const p = [], w = [];
    if (f.scope === 'mine') { p.push(req.user.id); w.push(`t.owner_id = $${p.length}`); }
    if (f.status) { p.push(f.status); w.push(`t.status = $${p.length}`); }
    return many(`SELECT t.*, u.name AS owner FROM tasks t LEFT JOIN users u ON u.id = t.owner_id ${w.length ? 'WHERE ' + w.join(' AND ') : ''}
      ORDER BY t.status = 'done', t.priority = 'high' DESC, t.due_at NULLS LAST LIMIT 500`, p);
  });
  const taskBody = z.object({ title: z.string().min(1).max(300), summary: z.string().max(5000).default(''), owner_id: z.string().uuid().optional(), from_text: z.string().max(200).default(''),
    priority: z.enum(['high', 'normal', 'low']).default('normal'), due_at: z.string().datetime({ offset: true }).nullable().optional(), client_due_at: z.string().datetime({ offset: true }).nullable().optional(), waiting_on: z.string().max(200).default('') });
  app.post('/api/core/tasks', async (req) => {
    const b = parse(taskBody, req.body);
    const t = await tx(async (c) => {
      const owner = b.owner_id || req.user.id;
      const row = await c.one(`INSERT INTO tasks (code, title, summary, owner_id, from_text, priority, due_at, client_due_at, waiting_on)
        VALUES ('T-' || nextval('task_code_seq'), $1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`, [b.title, b.summary, owner, b.from_text, b.priority, b.due_at || null, b.client_due_at || null, b.waiting_on]);
      if (owner !== req.user.id) await notify(c, owner, 'Core', 'New task for you: ' + b.title, '', '/core/tasks');
      return row;
    });
    await logActivity(req, 'Core', 'Created a task', t.code);
    return t;
  });
  app.patch('/api/core/tasks/:code', async (req) => {
    const b = parse(taskBody.partial().extend({ status: z.enum(['open', 'in_progress', 'waiting', 'in_review', 'done']).optional() }), req.body);
    const keys = Object.keys(b);
    if (!keys.length) return { ok: true };
    const t = await one(`UPDATE tasks SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE code = $1 RETURNING *`, [req.params.code, ...keys.map((k) => b[k] ?? null)]);
    if (!t) throw notFound();
    await logActivity(req, 'Core', 'Changed a task', t.code, b);
    return t;
  });

  // ---------- Approvals (every app) ----------
  app.get('/api/core/approvals', async (req) => {
    const f = parse(z.object({ status: z.enum(['pending', 'approved', 'rejected', 'all']).default('pending') }), req.query);
    return many(`SELECT a.*, r.name AS requested_by_name, d.name AS decided_by_name FROM approvals a LEFT JOIN users r ON r.id = a.requested_by LEFT JOIN users d ON d.id = a.decided_by
      WHERE (a.approver_id = $1 OR a.requested_by = $1) ${f.status === 'all' ? '' : 'AND a.status = $2'} ORDER BY a.status = 'pending' DESC, a.due_at NULLS LAST, a.created_at DESC LIMIT 300`,
    f.status === 'all' ? [req.user.id] : [req.user.id, f.status]);
  });
  app.post('/api/core/approvals/:id/decide', async (req) => {
    let after = null; // a handler may return work to do once the decision is committed (e.g. sending email)
    const b = parse(z.object({ decision: z.enum(['approved', 'rejected']), reason: z.string().max(2000).default('') }), req.body);
    if (b.decision === 'rejected' && !b.reason.trim()) throw badRequest('Say why you’re rejecting it.');
    const a = await tx(async (c) => {
      const row = await c.one('SELECT * FROM approvals WHERE id = $1 FOR UPDATE', [req.params.id]);
      if (!row) throw notFound();
      if (row.approver_id !== req.user.id) throw forbidden('This approval isn’t yours to decide.');
      if (row.status !== 'pending') throw badRequest('This was already decided.');
      if (row.requested_by === req.user.id) throw forbidden('You can’t approve your own request.');
      const upd = await c.one('UPDATE approvals SET status = $2, decided_by = $3, decided_at = now(), reason = $4 WHERE id = $1 RETURNING *', [row.id, b.decision, req.user.id, b.reason]);
      const h = row.callback && approvalHandler(row.callback);
      if (h) after = await h(c, upd, req.user);
      if (row.requested_by) await notify(c, row.requested_by, row.app, (b.decision === 'approved' ? 'Approved: ' : 'Rejected: ') + row.title, b.reason, '/core/approvals');
      return upd;
    });
    await logActivity(req, a.app, b.decision === 'approved' ? 'Approved' : 'Rejected', a.ref || a.title, { reason: b.reason });
    if (typeof after === 'function') await after();
    return a;
  });

  // ---------- Calendar ----------
  app.get('/api/core/calendar', async (req) => {
    const f = parse(z.object({ from: z.string().date(), to: z.string().date() }), req.query);
    return many(`SELECT id, title, starts_at, ends_at, all_day, location, calendar, source FROM calendar_events WHERE user_id = $1 AND starts_at >= $2::date AND starts_at < $3::date + 1 ORDER BY starts_at`, [req.user.id, f.from, f.to]);
  });
  app.post('/api/core/calendar', async (req) => {
    const b = parse(z.object({ title: z.string().min(1).max(300), starts_at: z.string().datetime({ offset: true }), ends_at: z.string().datetime({ offset: true }).optional(), location: z.string().max(300).default(''), all_day: z.boolean().default(false) }), req.body);
    const e = await one('INSERT INTO calendar_events (user_id, title, starts_at, ends_at, location, all_day) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *', [req.user.id, b.title, b.starts_at, b.ends_at || null, b.location, b.all_day]);
    await logActivity(req, 'Core', 'Added an event', b.title);
    return e;
  });
  app.delete('/api/core/calendar/:id', async (req) => {
    const e = await one('DELETE FROM calendar_events WHERE id = $1 AND user_id = $2 RETURNING title', [req.params.id, req.user.id]);
    if (!e) throw notFound();
    return { ok: true };
  });

  // ---------- Time entry ----------
  app.get('/api/core/time', async (req) => {
    const f = parse(z.object({ week: z.string().date() }), req.query);
    return many(`SELECT * FROM time_entries WHERE user_id = $1 AND work_date >= $2::date AND work_date < $2::date + 7 ORDER BY work_date, created_at`, [req.user.id, f.week]);
  });
  const timeBody = z.object({ work_date: z.string().date(), item: z.string().min(1).max(300), category: z.string().max(60).default('Project'), hours: z.number().min(0).max(24), billable: z.boolean().default(true) });
  app.post('/api/core/time', async (req) => {
    const b = parse(timeBody, req.body);
    const day = await one('SELECT coalesce(sum(hours), 0) AS h FROM time_entries WHERE user_id = $1 AND work_date = $2', [req.user.id, b.work_date]);
    if (day.h + b.hours > 24) throw badRequest('That would be more than 24 hours on one day.');
    return one('INSERT INTO time_entries (user_id, work_date, item, category, hours, billable) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *', [req.user.id, b.work_date, b.item, b.category, b.hours, b.billable]);
  });
  app.delete('/api/core/time/:id', async (req) => {
    const r = await one("DELETE FROM time_entries WHERE id = $1 AND user_id = $2 AND status = 'draft' RETURNING id", [req.params.id, req.user.id]);
    if (!r) throw badRequest('Only draft entries you own can be deleted.');
    return { ok: true };
  });
  app.post('/api/core/time/submit', async (req) => {
    const f = parse(z.object({ week: z.string().date() }), req.body);
    const r = await q("UPDATE time_entries SET status = 'submitted' WHERE user_id = $1 AND status = 'draft' AND work_date >= $2::date AND work_date < $2::date + 7", [req.user.id, f.week]);
    await logActivity(req, 'Core', 'Submitted a timesheet', f.week, { entries: r.rowCount });
    return { submitted: r.rowCount };
  });
}
