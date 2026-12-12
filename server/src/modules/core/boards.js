import { many } from '../../db.js';

// Boards Core offers for Pulse. Other areas add their own in their manifests.
export const boards = [
  { id: 'tasks', name: 'Tasks', description: 'Your open tasks, most urgent first.', width: 'half', default: true,
    options: [{ key: 'which', label: 'Show', choices: [['open', 'All open'], ['high', 'High priority only']], default: 'open' }],
    async load(user, o) {
      const rows = await many(`SELECT code, title, due_at, status, priority FROM tasks WHERE owner_id = $1 AND status <> 'done' ${o.which === 'high' ? "AND priority = 'high'" : ''} ORDER BY due_at NULLS LAST LIMIT 8`, [user.id]);
      return { title: 'Tasks', link: '/core/tasks', rows: rows.map((r) => ({ title: r.title, sub: r.code, when: r.due_at, status: r.status })) };
    } },
  { id: 'approvals', name: 'Approvals waiting', description: 'Requests waiting for your sign-off, from every app.', width: 'half', default: true,
    async load(user) {
      const rows = await many(`SELECT app, ref, title, amount, currency, due_at FROM approvals WHERE approver_id = $1 AND status = 'pending' ORDER BY due_at NULLS LAST LIMIT 8`, [user.id]);
      return { title: 'Approvals waiting', link: '/core/approvals', rows: rows.map((r) => ({ title: r.title, sub: r.app + (r.ref ? ' · ' + r.ref : ''), when: r.due_at, amount: r.amount, currency: r.currency, status: 'pending' })) };
    } },
  { id: 'calendar', name: 'Today’s calendar', description: 'Today’s meetings and events.', width: 'half',
    async load(user) {
      const rows = await many(`SELECT title, starts_at, location FROM calendar_events WHERE user_id = $1 AND starts_at >= date_trunc('day', now()) AND starts_at < date_trunc('day', now()) + interval '1 day' ORDER BY starts_at`, [user.id]);
      return { title: 'Today’s calendar', link: '/core/calendar', rows: rows.map((r) => ({ title: r.title, sub: r.location, when: r.starts_at })) };
    } },
  { id: 'waiting', name: 'Waiting on others', description: 'Tasks where you’re waiting on someone.', width: 'half',
    async load(user) {
      const rows = await many(`SELECT code, title, waiting_on, due_at FROM tasks WHERE owner_id = $1 AND waiting_on <> '' AND status <> 'done' ORDER BY due_at NULLS LAST LIMIT 8`, [user.id]);
      return { title: 'Waiting on others', link: '/core/waiting', rows: rows.map((r) => ({ title: r.waiting_on + ': ' + r.title, sub: r.code, when: r.due_at, status: 'waiting' })) };
    } },
];
