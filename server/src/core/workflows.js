// Workflow builder: for any table with a status, admins define the statuses, the moves between them (who may make
// each move, whether it needs an approval, what must be filled in), what happens on arriving in a status, and an
// intake form. Once a table has a workflow, its status only changes through these moves.
import { z } from 'zod';
import { one, many, q, tx } from '../db.js';
import { parse, notFound, badRequest, forbidden } from '../lib/errors.js';
import { accessFor, requireAdmin } from '../lib/access.js';
import { logActivity } from '../lib/activity.js';
import { datasetById, moduleById, allDatasets } from '../modules/registry.js';
import { recipients } from '../reporting/index.js';
import { requestApproval, notify } from '../modules/core/routes.js';
import { emit, approvalHooks } from './events.js';
import { sendMail } from './mail.js';

const who = z.object({ kind: z.enum(['user', 'group', 'module', 'field']), target: z.string().max(120) });
const schema = z.object({
  enabled: z.boolean().default(true),
  states: z.array(z.object({ name: z.string().trim().min(1).max(60), tone: z.enum(['good', 'warn', 'bad', 'info', 'neutral']).default('neutral'), start: z.boolean().default(false), final: z.boolean().default(false),
    onEnter: z.object({ notify: who.optional(), message: z.string().max(400).optional(), assignField: z.string().max(80).optional(), assignTo: who.optional() }).default({}) })).min(2).max(20),
  transitions: z.array(z.object({ id: z.string().regex(/^[a-z0-9_-]{1,40}$/), label: z.string().trim().min(1).max(60), from: z.array(z.string()).min(1), to: z.string(),
    roles: z.array(z.string()).default([]), requireComment: z.boolean().default(false), requireFields: z.array(z.string()).default([]),
    approval: z.object({ to: who, note: z.string().max(300).default('') }).optional() })).min(1).max(60),
  form: z.object({ enabled: z.boolean().default(false), title: z.string().max(120).default(''), intro: z.string().max(1000).default(''), audience: z.enum(['area', 'everyone']).default('area'),
    fields: z.array(z.object({ key: z.string(), label: z.string().max(80), required: z.boolean().default(false), help: z.string().max(200).default('') })).max(30).default([]) }).default({ enabled: false }),
});

export async function getWorkflow(dataset) { const w = await one('SELECT * FROM workflows WHERE dataset = $1 AND enabled', [dataset]); return w || null; }
const stateOf = (w, name) => w.states.find((s) => s.name === name);
async function people(to, row) {
  if (to.kind === 'field') { const n = String(row?.[to.target] ?? '').split(/[,;]/)[0].trim(); return n ? many("SELECT id, name, email FROM users WHERE status = 'active' AND lower(name) = lower($1)", [n]) : []; }
  return recipients(to.kind, to.target);
}

/** The moves this person can make on this record now. */
export async function movesFor(user, ds, row, w) {
  const acc = await accessFor(user), role = acc[ds.area], m = moduleById(ds.area);
  const writer = user.is_admin || (m.writeRoles || []).includes(role);
  const cur = row[ds.editable.status];
  const pending = await one('SELECT to_state FROM workflow_pending WHERE dataset = $1 AND row_id = $2', [ds.id, row.id]);
  if (pending) return { pending: pending.to_state, moves: [] };
  return { pending: null, moves: w.transitions.filter((t) => (t.from.includes('*') || t.from.includes(cur)) && t.to !== cur && (user.is_admin || (t.roles.length ? t.roles.includes(role) : writer)))
    .map((t) => ({ id: t.id, label: t.label, to: t.to, requireComment: t.requireComment, requireFields: t.requireFields, needsApproval: !!t.approval })) };
}

/** Arrive in a state: set the status, assign, notify, log, and tell automations. */
async function arrive(ds, w, rowId, to, by, note) {
  const st = stateOf(w, to) || {};
  const sets = { [ds.editable.status]: to };
  const before = await one(`SELECT * FROM ${ds.editable.table} WHERE id = $1`, [rowId]);
  if (st.onEnter?.assignField && st.onEnter.assignTo && ds.editable.columns.includes(st.onEnter.assignField)) {
    const p = (await people(st.onEnter.assignTo, before))[0];
    if (p) sets[st.onEnter.assignField] = p.name;
  }
  const keys = Object.keys(sets);
  const row = await one(`UPDATE ${ds.editable.table} SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [rowId, ...keys.map((k) => sets[k])]);
  const ref = `ds:${ds.id}#${rowId}`, title = row[ds.editable.columns[0]];
  await q('INSERT INTO activity (user_id, app, action, record, details) VALUES ($1, $2, $3, $4, $5)', [by?.id || null, moduleById(ds.area).name, `Moved to ${to}`, `${ds.name}: ${title}`,
    { ref, changed: Object.fromEntries(keys.map((k) => [k, { from: before[k], to: sets[k] }])), note: note || '' }]);
  if (st.onEnter?.notify) {
    const page = Object.entries(moduleById(ds.area).pages).find(([, p]) => p.dataset === ds.id)?.[0];
    for (const p of await people(st.onEnter.notify, row)) {
      await notify(null, p.id, moduleById(ds.area).name, `${title}: ${to}`, (st.onEnter.message || '').replace(/\{\{(\w+)\}\}/g, (_, k) => row[k] ?? ''), page ? `/${ds.area}/${page}/${rowId}` : '');
    }
  }
  emit({ type: 'status_changed', dataset: ds.id, area: ds.area, row, from: before[ds.editable.status], user: by });
  return row;
}

/** Make a move. Returns { row } when done, or { pending } when it went for approval. */
export async function move(user, dsId, rowId, transitionId, { comment = '', values = {} } = {}) {
  const ds = datasetById(dsId);
  if (!ds?.editable?.status) throw notFound();
  const w = await getWorkflow(dsId);
  if (!w) throw badRequest('This table has no workflow.');
  const row = await one(`SELECT * FROM ${ds.editable.table} WHERE id = $1`, [rowId]);
  if (!row) throw notFound();
  const { moves, pending } = await movesFor(user, ds, row, w);
  if (pending) throw badRequest(`This is waiting for approval to move to ${pending}.`);
  const t = w.transitions.find((x) => x.id === transitionId);
  if (!t) throw badRequest('No such action.');
  if (!moves.some((m) => m.id === t.id)) throw forbidden(`You can’t “${t.label}” from ${row[ds.editable.status] || 'here'}.`);
  if (t.requireComment && !String(comment).trim()) throw badRequest('Add a comment to do this.');
  const fill = {};
  for (const f of t.requireFields) {
    const v = values[f] !== undefined ? String(values[f]).trim() : String(row[f] ?? '').trim();
    if (!v) throw badRequest(`Fill in ${ds.columns.find((c) => c.key === f)?.label || f} first.`);
    if (values[f] !== undefined) fill[f] = v;
  }
  if (Object.keys(fill).length) await q(`UPDATE ${ds.editable.table} SET ${Object.keys(fill).map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [row.id, ...Object.values(fill)]);
  if (comment) await q('INSERT INTO comments (ref, area, user_id, body) VALUES ($1, $2, $3, $4)', [`ds:${ds.id}#${row.id}`, ds.area, user.id, `${t.label}: ${comment}`]);
  if (t.approval) {
    const approver = (await people(t.approval.to, row)).find((p) => p.id !== user.id);
    if (!approver) throw badRequest('Nobody else is set up to approve this. An admin can change the workflow.');
    const a = await tx(async (c) => {
      const ap = await requestApproval(c, { app: moduleById(ds.area).name, ref: `${row[ds.editable.columns[0]]}`, title: `${t.label}: ${row[ds.editable.columns[0]]}`, detail: [t.approval.note, comment].filter(Boolean).join(' · '),
        requestedBy: user.id, approverId: approver.id, callback: 'workflow.transition' });
      await c.q('INSERT INTO workflow_pending (approval_id, dataset, row_id, transition_id, to_state, requested_by, comment) VALUES ($1, $2, $3, $4, $5, $6, $7)', [ap.id, ds.id, row.id, t.id, t.to, user.id, comment]);
      return ap;
    });
    await q('INSERT INTO activity (user_id, app, action, record, details) VALUES ($1, $2, $3, $4, $5)', [user.id, moduleById(ds.area).name, `Asked to move to ${t.to}`, `${ds.name}: ${row[ds.editable.columns[0]]}`, { ref: `ds:${ds.id}#${row.id}`, approver: approver.name }]);
    return { pending: t.to, approver: approver.name, approvalId: a.id };
  }
  return { row: await arrive(ds, w, row.id, t.to, user, comment) };
}

approvalHooks['workflow.transition'] = async (c, approval, decider) => {
  const p = await c.one('DELETE FROM workflow_pending WHERE approval_id = $1 RETURNING *', [approval.id]);
  if (!p) return;
  if (approval.status !== 'approved') { if (p.requested_by) await notify(c, p.requested_by, 'Workflow', `Not approved: move to ${p.to_state}`, approval.reason, ''); return; }
  const ds = datasetById(p.dataset), w = await getWorkflow(p.dataset);
  if (ds && w) setImmediate(() => arrive(ds, w, p.row_id, p.to_state, decider, `Approved by ${decider.name}`).catch((e) => console.error('workflow arrive failed', e.message)));
};

/** Starting point: the table's current statuses, with every move allowed. */
async function draftFor(ds) {
  const st = (await many(`SELECT DISTINCT ${ds.editable.status} AS s FROM ${ds.editable.table} WHERE ${ds.editable.status} <> ''`)).map((r) => r.s);
  const tone = (s) => (/(closed|done|complete|resolved|approved|received|active|healthy|passed|signed|filled)/i.test(s) ? 'good' : /(overdue|critical|failed|blocked|declined|rejected|expired|late|lost)/i.test(s) ? 'bad' : /(review|waiting|pending|approval|watch|soon)/i.test(s) ? 'warn' : 'info');
  const rank = (s) => (/^(new|open|draft|planned|requested|submitted|posted|not started|pending)$/i.test(s) ? 0 : tone(s) === 'good' ? 3 : tone(s) === 'bad' ? 2 : 1);
  st.sort((a, b) => rank(a) - rank(b));
  const states = st.map((s, i) => ({ name: s, tone: tone(s), start: i === 0, final: tone(s) === 'good', onEnter: {} }));
  return { enabled: true, states, transitions: states.map((s) => ({ id: s.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40), label: `Move to ${s.name}`, from: ['*'], to: s.name, roles: [], requireComment: false, requireFields: [] })),
    form: { enabled: false, title: `New ${ds.name.toLowerCase().replace(/s$/, '')}`, intro: '', audience: 'area', fields: ds.editable.columns.filter((k) => k !== ds.editable.status).slice(0, 5).map((k, i) => ({ key: k, label: ds.columns.find((c) => c.key === k).label, required: i === 0, help: '' })) } };
}

export default async function workflowRoutes(app) {
  const admin = { preHandler: requireAdmin };
  app.get('/api/workflows', admin, async () => {
    const saved = Object.fromEntries((await many('SELECT dataset, enabled, states, transitions, form, updated_at FROM workflows')).map((w) => [w.dataset, w]));
    return allDatasets().filter((d) => d.editable?.status).map((d) => ({ dataset: d.id, name: d.name, area: d.area, areaName: moduleById(d.area).name, workflow: saved[d.id] || null }));
  });
  app.get('/api/workflows/:dataset', admin, async (req) => {
    const ds = datasetById(req.params.dataset);
    if (!ds?.editable?.status) throw notFound();
    const w = await one('SELECT * FROM workflows WHERE dataset = $1', [ds.id]);
    return { dataset: ds.id, name: ds.name, area: ds.area, columns: ds.columns, status: ds.editable.status, roles: moduleById(ds.area).roles || [], workflow: w || (await draftFor(ds)), saved: !!w };
  });
  app.put('/api/workflows/:dataset', admin, async (req) => {
    const ds = datasetById(req.params.dataset);
    if (!ds?.editable?.status) throw notFound();
    const b = parse(schema, req.body);
    const names = b.states.map((s) => s.name);
    if (new Set(names).size !== names.length) throw badRequest('Two statuses have the same name.');
    if (b.states.filter((s) => s.start).length !== 1) throw badRequest('Mark exactly one status as where new records start.');
    for (const t of b.transitions) {
      if (!names.includes(t.to)) throw badRequest(`“${t.label}” goes to a status that doesn’t exist.`);
      if (t.from.some((f) => f !== '*' && !names.includes(f))) throw badRequest(`“${t.label}” starts from a status that doesn’t exist.`);
      if (t.requireFields.some((f) => !ds.editable.columns.includes(f))) throw badRequest(`“${t.label}” asks for a field that isn’t in this table.`);
    }
    if (b.form.fields.some((f) => !ds.editable.columns.includes(f.key))) throw badRequest('The form has a field that isn’t in this table.');
    await one(`INSERT INTO workflows (dataset, enabled, states, transitions, form, updated_by) VALUES ($1, $2, $3, $4, $5, $6)
      ON CONFLICT (dataset) DO UPDATE SET enabled = $2, states = $3, transitions = $4, form = $5, updated_by = $6, updated_at = now() RETURNING dataset`, [ds.id, b.enabled, JSON.stringify(b.states), JSON.stringify(b.transitions), b.form, req.user.id]);
    await logActivity(req, 'Workflows', 'Saved a workflow', ds.name, { states: names.length, moves: b.transitions.length, form: b.form.enabled });
    return { ok: true };
  });
  app.delete('/api/workflows/:dataset', admin, async (req) => { await q('DELETE FROM workflows WHERE dataset = $1', [req.params.dataset]); await logActivity(req, 'Workflows', 'Removed a workflow', req.params.dataset); return { ok: true }; });

  // the record page asks what moves are possible
  app.get('/api/records/:dataset/:rowId/moves', async (req) => {
    const ds = datasetById(req.params.dataset);
    if (!ds?.editable) throw notFound();
    if (!(await accessFor(req.user))[ds.area]) throw forbidden();
    const w = await getWorkflow(ds.id);
    if (!w) return { workflow: false };
    const row = await one(`SELECT * FROM ${ds.editable.table} WHERE id = $1`, [Number(req.params.rowId) || 0]);
    if (!row) throw notFound();
    return { workflow: true, states: w.states.map((s) => ({ name: s.name, tone: s.tone, final: s.final })), ...(await movesFor(req.user, ds, row, w)) };
  });
  app.post('/api/records/:dataset/:rowId/move', async (req) => {
    const b = parse(z.object({ transition: z.string(), comment: z.string().max(2000).default(''), values: z.record(z.string().max(2000)).default({}) }), req.body);
    const out = await move(req.user, req.params.dataset, Number(req.params.rowId) || 0, b.transition, b);
    return out.row ? { ok: true, status: out.row[datasetById(req.params.dataset).editable.status] } : out;
  });

  // intake forms
  app.get('/api/forms', async (req) => {
    const acc = await accessFor(req.user);
    const rows = await many("SELECT dataset, form FROM workflows WHERE enabled AND (form->>'enabled')::boolean");
    return rows.map((r) => ({ ...r, ds: datasetById(r.dataset) })).filter((r) => r.ds && (r.form.audience === 'everyone' || acc[r.ds.area]))
      .map((r) => ({ dataset: r.dataset, title: r.form.title || r.ds.name, intro: r.form.intro, area: r.ds.area, areaName: moduleById(r.ds.area).name }));
  });
  app.get('/api/forms/:dataset', async (req) => {
    const w = await getWorkflow(req.params.dataset), ds = datasetById(req.params.dataset);
    if (!w || !w.form.enabled || !ds) throw notFound('This form isn’t open.');
    if (w.form.audience !== 'everyone' && !(await accessFor(req.user))[ds.area]) throw forbidden();
    return { dataset: ds.id, title: w.form.title || ds.name, intro: w.form.intro, areaName: moduleById(ds.area).name, fields: w.form.fields };
  });
  app.post('/api/forms/:dataset', async (req) => {
    const w = await getWorkflow(req.params.dataset), ds = datasetById(req.params.dataset);
    if (!w || !w.form.enabled || !ds) throw notFound('This form isn’t open.');
    if (w.form.audience !== 'everyone' && !(await accessFor(req.user))[ds.area]) throw forbidden();
    const { values } = parse(z.object({ values: z.record(z.string().max(4000)) }), req.body);
    for (const f of w.form.fields) if (f.required && !String(values[f.key] || '').trim()) throw badRequest(`${f.label} is needed.`);
    const start = w.states.find((s) => s.start).name, keys = w.form.fields.map((f) => f.key).filter((k) => values[k] !== undefined && k !== ds.editable.status);
    const row = await one(`INSERT INTO ${ds.editable.table} (${[...keys, ds.editable.status].join(', ')}, created_by) VALUES (${[...keys, 0].map((_, i) => '$' + (i + 1)).join(', ')}, $${keys.length + 2}) RETURNING *`,
      [...keys.map((k) => String(values[k]).trim()), start, req.user.id]);
    await logActivity(req, moduleById(ds.area).name, 'Submitted a form', `${ds.name}: ${row[ds.editable.columns[0]]}`, { ref: `ds:${ds.id}#${row.id}` });
    emit({ type: 'row_added', dataset: ds.id, area: ds.area, row, user: req.user });
    const st = stateOf(w, start);
    if (st?.onEnter?.notify || st?.onEnter?.assignTo) await arrive(ds, w, row.id, start, req.user, 'Submitted through the form');
    return { id: row.id, title: row[ds.editable.columns[0]], status: start };
  });
}
export { sendMail };
