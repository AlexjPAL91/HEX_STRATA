// Automations: "when this happens, and these conditions hold, do these things".
// Triggers: a row added, a status changed, a date coming due (checked daily), an approval requested.
// Actions: notify people, create a Core task, set a field, send an email.
import { z } from 'zod';
import { one, many, q } from '../db.js';
import { parse, notFound, badRequest } from '../lib/errors.js';
import { requireAdmin } from '../lib/access.js';
import { logActivity } from '../lib/activity.js';
import { parseDate } from '../lib/money.js';
import { allDatasets, datasetById, moduleById } from '../modules/registry.js';
import { recipients } from '../reporting/index.js';
import { sendMail } from './mail.js';
import { onEvent, emit } from './events.js';
import { config } from '../config.js';

const recipient = z.object({ kind: z.enum(['user', 'group', 'module', 'field']), target: z.string().max(120) });
const ruleSchema = z.object({
  name: z.string().min(2).max(120), enabled: z.boolean().default(true),
  trigger: z.discriminatedUnion('type', [
    z.object({ type: z.literal('row_added'), dataset: z.string() }),
    z.object({ type: z.literal('status_changed'), dataset: z.string(), to: z.string().max(80).optional() }),
    z.object({ type: z.literal('date_due'), dataset: z.string(), column: z.string(), days: z.number().int().min(0).max(90) }),
    z.object({ type: z.literal('approval_requested'), app: z.string().max(60).optional() }),
  ]),
  conditions: z.array(z.object({ field: z.string().max(80), op: z.enum(['eq', 'neq', 'contains', 'gt', 'lt']), value: z.string().max(200) })).max(10).default([]),
  actions: z.array(z.discriminatedUnion('type', [
    z.object({ type: z.literal('notify'), to: recipient, message: z.string().min(1).max(500) }),
    z.object({ type: z.literal('create_task'), owner: recipient, title: z.string().min(1).max(300), due_days: z.number().int().min(0).max(365).default(1), priority: z.enum(['high', 'normal', 'low']).default('normal') }),
    z.object({ type: z.literal('set_field'), field: z.string().max(80), value: z.string().max(200) }),
    z.object({ type: z.literal('email'), to: recipient, subject: z.string().min(1).max(200), body: z.string().min(1).max(4000) }),
  ])).min(1).max(5),
});

const fill = (tpl, vars) => String(tpl).replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k) => { const v = k.split('.').reduce((o, p) => (o == null ? o : o[p]), vars); return v == null ? '' : String(v); });
const num = (v) => { const n = Number(String(v).replace(/[^\d.-]/g, '')); return Number.isFinite(n) ? n : null; };
function matches(conds, vars) {
  return conds.every((c) => {
    const v = vars[c.field] ?? vars.row?.[c.field] ?? vars.approval?.[c.field];
    const s = String(v ?? '').toLowerCase(), t = String(c.value).toLowerCase();
    if (c.op === 'eq') return s === t;
    if (c.op === 'neq') return s !== t;
    if (c.op === 'contains') return s.includes(t);
    const a = num(v), b = num(c.value);
    return a !== null && b !== null && (c.op === 'gt' ? a > b : a < b);
  });
}
async function people(to, vars) {
  if (to.kind === 'field') {
    const name = String(vars.row?.[to.target] ?? '').split(/[,;]/)[0].trim();
    return name ? many("SELECT id, name, email FROM users WHERE status = 'active' AND (lower(name) = lower($1) OR lower(email) = lower($1))", [name]) : [];
  }
  return recipients(to.kind, to.target);
}

/** Run one rule against one record. Returns a short description of what it did. */
async function run(rule, vars, ref) {
  const done = [];
  for (const a of rule.actions) {
    if (a.type === 'notify') {
      const ps = await people(a.to, vars);
      for (const p of ps) await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Automations', 'automation', $2, $3, $4)", [p.id, rule.name, fill(a.message, vars), vars.link || '']);
      done.push(`notified ${ps.length}`);
    } else if (a.type === 'email') {
      const ps = await people(a.to, vars);
      for (const p of ps) await sendMail({ to: p.email, subject: fill(a.subject, vars), text: fill(a.body, vars) + (vars.link ? `\n\n${config.publicUrl}${vars.link}` : '') });
      done.push(`emailed ${ps.length}`);
    } else if (a.type === 'create_task') {
      const ps = await people(a.owner, vars);
      const owner = ps[0];
      if (!owner) { done.push('no task owner found'); continue; }
      const t = await one(`INSERT INTO tasks (code, title, owner_id, from_text, source, priority, due_at) VALUES ('T-' || nextval('task_code_seq'), $1, $2, $3, 'Automation', $4, date_trunc('day', now()) + ($5 || ' days')::interval + interval '17 hours') RETURNING code`,
        [fill(a.title, vars).slice(0, 300), owner.id, rule.name, a.priority, String(a.due_days)]);
      await q("INSERT INTO notifications (user_id, app, kind, title, body, link) VALUES ($1, 'Automations', 'task', $2, $3, '/core/tasks')", [owner.id, `New task: ${fill(a.title, vars).slice(0, 120)}`, `From the automation “${rule.name}”`]);
      done.push(`task ${t.code} for ${owner.name}`);
    } else if (a.type === 'set_field' && vars.ds) {
      if (!vars.ds.editable.columns.includes(a.field)) { done.push(`no field ${a.field}`); continue; }
      const row = await one(`UPDATE ${vars.ds.editable.table} SET ${a.field} = $2 WHERE id = $1 RETURNING *`, [vars.row.id, fill(a.value, vars)]);
      await q("INSERT INTO activity (app, action, record, details) VALUES ('Automations', 'Changed a row', $1, $2)", [rule.name, { ref, changed: { [a.field]: { to: a.value } } }]);
      emit({ type: 'status_changed', dataset: vars.ds.id, area: vars.ds.area, row, fromAutomation: true });
      done.push(`set ${a.field} to ${a.value}`);
    }
  }
  const msg = done.join(', ') || 'nothing to do';
  await q('INSERT INTO automation_runs (automation_id, ref, ok, message) VALUES ($1, $2, true, $3)', [rule.id, ref, msg]);
  await q('UPDATE automations SET runs = runs + 1, last_run_at = now() WHERE id = $1', [rule.id]);
  return msg;
}
const varsForRow = (ds, row, extra = {}) => ({ ...row, row, ds, dataset: ds.name, link: `/${ds.area}/${pageOf(ds)}/${row.id}`, ...extra });
const pageOf = (ds) => { const m = moduleById(ds.area); return Object.entries(m.pages || {}).find(([, p]) => p.dataset === ds.id)?.[0] || ''; };

/** Handle an event from anywhere in Strata. */
export async function handle(ev) {
  const rules = await many("SELECT * FROM automations WHERE enabled AND trigger->>'type' = $1", [ev.type]);
  for (const r of rules) {
    try {
      if (ev.type === 'approval_requested') {
        if (r.trigger.app && r.trigger.app !== ev.approval.app) continue;
        const vars = { approval: ev.approval, ...ev.approval, link: '/core/approvals' };
        if (matches(r.conditions, vars)) await run(r, vars, `approval:${ev.approval.id}`);
        continue;
      }
      if (r.trigger.dataset !== ev.dataset) continue;
      const ds = datasetById(ev.dataset);
      if (ev.type === 'status_changed' && r.trigger.to && String(ev.row[ds.editable.status]) !== r.trigger.to) continue;
      const vars = varsForRow(ds, ev.row, { from: ev.from || '', by: ev.user?.name || '' });
      if (matches(r.conditions, vars)) await run(r, vars, `ds:${ds.id}#${ev.row.id}`);
    } catch (e) {
      await q('INSERT INTO automation_runs (automation_id, ok, message) VALUES ($1, false, $2)', [r.id, e.message.slice(0, 500)]);
    }
  }
}
onEvent(handle);

/** Daily: dates coming due. Each rule fires once per record per day. */
export async function tickAutomations() {
  const rules = await many("SELECT * FROM automations WHERE enabled AND trigger->>'type' = 'date_due'");
  let fired = 0;
  const today = new Date().toISOString().slice(0, 10);
  for (const r of rules) {
    const ds = datasetById(r.trigger.dataset);
    if (!ds?.editable) continue;
    const rows = await many(`SELECT * FROM ${ds.editable.table}`);
    for (const row of rows) {
      const d = parseDate(row[r.trigger.column]);
      if (!d) continue;
      const days = Math.round((Date.parse(d) - Date.parse(today)) / 864e5);
      if (days < 0 || days > r.trigger.days) continue;
      const ref = `ds:${ds.id}#${row.id}`;
      const seen = await one('INSERT INTO automation_seen (automation_id, ref, day) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING ref', [r.id, ref, today]);
      if (!seen) continue;
      const vars = varsForRow(ds, row, { days_left: days });
      if (!matches(r.conditions, vars)) continue;
      try { await run(r, vars, ref); fired++; } catch (e) { await q('INSERT INTO automation_runs (automation_id, ref, ok, message) VALUES ($1, $2, false, $3)', [r.id, ref, e.message]); }
    }
  }
  return fired;
}

export const TEMPLATES = [
  { name: 'Pipeline failed: tell the DBAs', trigger: { type: 'status_changed', dataset: 'str_dbpipes', to: 'Failed' }, conditions: [],
    actions: [{ type: 'notify', to: { kind: 'group', target: 'DBAs' }, message: '{{pipeline}} failed.' }] },
  { name: 'Backups failing: tell everyone in Strata', trigger: { type: 'status_changed', dataset: 'str_dbbackups', to: 'Failing' }, conditions: [],
    actions: [{ type: 'notify', to: { kind: 'module', target: 'paldb' }, message: 'Backups for {{database}} are failing.' }] },
  { name: 'Database needs action: alert the DBAs', trigger: { type: 'status_changed', dataset: 'str_dbestate', to: 'Unsupported' }, conditions: [],
    actions: [{ type: 'notify', to: { kind: 'group', target: 'DBAs' }, message: '{{database}} is now marked unsupported.' }] },
];

export default async function automationRoutes(app) {
  const admin = { preHandler: requireAdmin };
  const check = (b) => {
    if (b.trigger.dataset !== undefined && !datasetById(b.trigger.dataset)?.editable) throw badRequest('Pick a table that can trigger automations.');
    if (b.trigger.type === 'date_due' && !datasetById(b.trigger.dataset).editable.columns.includes(b.trigger.column)) throw badRequest('Pick the date column.');
    for (const a of b.actions) if (a.type === 'set_field' && b.trigger.type === 'approval_requested') throw badRequest('“Set a field” only works on table triggers.');
  };
  app.get('/api/automations/meta', admin, async () => ({
    tables: allDatasets().filter((d) => d.editable).map((d) => ({ id: d.id, name: d.name, area: d.area, areaName: moduleById(d.area).name, columns: d.columns.map((c) => ({ key: c.key, label: c.label })), status: d.editable.status })),
    templates: TEMPLATES,
  }));
  app.get('/api/automations', admin, async () => many('SELECT a.*, u.name AS created_by_name FROM automations a LEFT JOIN users u ON u.id = a.created_by ORDER BY a.created_at'));
  app.post('/api/automations', admin, async (req) => {
    const b = parse(ruleSchema, req.body); check(b);
    const r = await one('INSERT INTO automations (name, enabled, trigger, conditions, actions, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING *', [b.name, b.enabled, b.trigger, JSON.stringify(b.conditions), JSON.stringify(b.actions), req.user.id]);
    await logActivity(req, 'Automations', 'Created an automation', b.name);
    return r;
  });
  app.put('/api/automations/:id', admin, async (req) => {
    const b = parse(ruleSchema, req.body); check(b);
    const r = await one('UPDATE automations SET name = $2, enabled = $3, trigger = $4, conditions = $5, actions = $6 WHERE id = $1 RETURNING *', [req.params.id, b.name, b.enabled, b.trigger, JSON.stringify(b.conditions), JSON.stringify(b.actions)]);
    if (!r) throw notFound();
    await logActivity(req, 'Automations', 'Changed an automation', b.name);
    return r;
  });
  app.delete('/api/automations/:id', admin, async (req) => {
    const r = await one('DELETE FROM automations WHERE id = $1 RETURNING name', [req.params.id]);
    if (!r) throw notFound();
    await logActivity(req, 'Automations', 'Deleted an automation', r.name);
    return { ok: true };
  });
  app.get('/api/automations/:id/runs', admin, async (req) => many('SELECT * FROM automation_runs WHERE automation_id = $1 ORDER BY at DESC LIMIT 100', [req.params.id]));
  app.post('/api/automations/tick', admin, async () => ({ fired: await tickAutomations() }));
}
