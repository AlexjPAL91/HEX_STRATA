import routes from './routes.js';
import seed from './seed.js';
import { boards } from './boards.js';

const TASK_STATUS = { open: 'Open', in_progress: 'In progress', waiting: 'Waiting', in_review: 'In review', done: 'Done' };

export default {
  id: 'core', name: 'Core', code: 'CORE', kind: 'area', order: 1, landing: 'pulse',
  description: 'Everyone’s home: Pulse, tasks, approvals from every app, calendar, time entry and settings.',
  nav: [
    ['TODAY', [['pulse', 'Pulse'], ['scorecards', 'Scorecards'], ['calendar', 'Calendar'], ['notifications', 'Notifications']]],
    ['WORK', [['tasks', 'Tasks'], ['approvals', 'Approvals'], ['waiting', 'Waiting on others'], ['reports', 'Reports'], ['reportRuns', 'Report runs']]],
    ['RECORDS', [['time', 'Time Entry'], ['forms', 'Forms'], ['import', 'Import a file']]],
    ['SETTINGS', [['prefs', 'Preferences'], ['landing', 'Landing page']]],
  ],
  pages: {
    scorecards: { title: ['How each site', 'is doing'], sub: 'The headline number from each module, for the group and for each site, against its target.', component: 'Scorecards' },
    forms: { title: ['Ask for', 'something'], sub: 'Every request form across Strata that you can fill in.', component: 'Forms' },
    pulse: { title: ['What needs you,', 'what you need'], sub: 'What needs you today, from every area you use.', component: 'Pulse' },
    calendar: { title: ['Your', 'calendar'], sub: 'Meetings, deadlines and events from Strata and imported calendars.', component: 'Calendar' },
    notifications: { title: ['Your', 'notifications'], sub: 'Alerts and updates from every app.', component: 'Notifications' },
    tasks: { title: ['Your', 'tasks'], sub: 'Everything assigned to you, with what each one is waiting on.', component: 'Tasks' },
    approvals: { title: ['Waiting for', 'your sign-off'], sub: 'Approvals from every area in one queue.', component: 'Approvals' },
    waiting: { title: ['Waiting on', 'others'], sub: 'Tasks where you’re waiting on someone else.', dataset: 'core_waiting' },
    reports: { title: ['Every report', 'you can see'], sub: 'Run any report from the areas you use, or a whole area’s pack, and download it.', component: 'Reports' },
    reportRuns: { title: ['Reports', 'sent to you'], sub: 'Reports you ran and reports scheduled to you.', component: 'ReportRuns' },
    time: { title: ['Time', 'entry'], sub: 'Log your hours by day; submit the week when you’re done.', component: 'Time' },
    import: { title: ['Bring it', 'into Strata'], sub: 'Import a file into any area you can change: bank statements, invoices, calendars, time, documents and more.', component: 'Import' },
    prefs: { title: ['Your', 'preferences'], sub: 'Colours, layout and notifications, just for you.', component: 'Preferences' },
    landing: { title: ['Make it', 'yours'], sub: 'Choose where Strata opens, and pick boards from any area for Pulse.', component: 'Landing' },
  },
  datasets: {
    core_tasks: { name: 'Tasks', description: 'Every task, with owner, due date and status.', status: 'status', statusLabels: TASK_STATUS,
      columns: [{ key: 'code', label: 'ID' }, { key: 'title', label: 'Task' }, { key: 'owner', label: 'Owner' }, { key: 'due_at', label: 'Due', type: 'date' }, { key: 'source', label: 'From' }, { key: 'priority', label: 'Priority', type: 'status' }, { key: 'status', label: 'Status', type: 'status' }],
      sql: `SELECT t.code, t.title, u.name AS owner, t.due_at, t.source, t.priority, t.status FROM tasks t LEFT JOIN users u ON u.id = t.owner_id ORDER BY t.status = 'done', t.due_at NULLS LAST` },
    core_waiting: { name: 'Waiting on others', description: 'Your tasks that are waiting on someone.', scope: 'user', status: 'status', statusLabels: TASK_STATUS,
      columns: [{ key: 'waiting_on', label: 'Who' }, { key: 'title', label: 'What you need' }, { key: 'code', label: 'Task' }, { key: 'due_at', label: 'Due', type: 'date' }, { key: 'status', label: 'Status', type: 'status' }],
      sql: `SELECT waiting_on, title, code, due_at, status FROM tasks WHERE owner_id = $1 AND waiting_on <> '' AND status <> 'done' ORDER BY due_at NULLS LAST` },
    core_approvals: { name: 'Approvals', description: 'Every approval across apps, pending and decided.', status: 'status',
      columns: [{ key: 'title', label: 'Request' }, { key: 'app', label: 'App' }, { key: 'requested_by', label: 'From' }, { key: 'amount', label: 'Amount', type: 'money', currency: 'currency' }, { key: 'due_at', label: 'Due', type: 'date' }, { key: 'status', label: 'Status', type: 'status' }],
      sql: `SELECT a.title, a.app, u.name AS requested_by, a.amount, a.currency, a.due_at, a.status FROM approvals a LEFT JOIN users u ON u.id = a.requested_by ORDER BY a.created_at DESC` },
    core_time: { name: 'Time entries', description: 'Your logged hours.', scope: 'user', status: 'status',
      columns: [{ key: 'work_date', label: 'Date', type: 'date' }, { key: 'item', label: 'Item' }, { key: 'category', label: 'Category' }, { key: 'hours', label: 'Hours', type: 'number' }, { key: 'billable', label: 'Billable', type: 'bool' }, { key: 'status', label: 'Status', type: 'status' }],
      sql: `SELECT work_date, item, category, hours, billable, status FROM time_entries WHERE user_id = $1 ORDER BY work_date DESC` },
  },
  importTargets: {
    calendar: {
      name: 'Core › Calendar', fields: [{ key: 'title', label: 'Title', required: true }, { key: 'starts_at', label: 'Start', type: 'datetime', required: true }, { key: 'ends_at', label: 'End', type: 'datetime' }, { key: 'location', label: 'Location' }],
      async insert(c, rows, ctx) {
        for (const r of rows) await c.q('INSERT INTO calendar_events (user_id, title, starts_at, ends_at, location, calendar, source, import_job) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
          [ctx.user.id, r.title, r.starts_at, r.ends_at || null, r.location || '', 'Imported', 'import', ctx.jobId]);
        return { table: 'calendar_events' };
      },
    },
    time: {
      name: 'Core › Time entry', fields: [{ key: 'work_date', label: 'Date', type: 'date', required: true }, { key: 'item', label: 'Item', required: true }, { key: 'category', label: 'Category' }, { key: 'hours', label: 'Hours', type: 'number', required: true }],
      async insert(c, rows, ctx) {
        for (const r of rows) await c.q('INSERT INTO time_entries (user_id, work_date, item, category, hours, import_job) VALUES ($1, $2, $3, $4, $5, $6)', [ctx.user.id, r.work_date, r.item, r.category || 'Project', r.hours, ctx.jobId]);
        return { table: 'time_entries' };
      },
    },
  },
  boards,
  routes,
  seed,
};
