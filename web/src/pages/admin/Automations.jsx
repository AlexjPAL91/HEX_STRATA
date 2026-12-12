import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Hero, Card, Field, Notice, Tabs, useLoad, Loading } from '../../components/ui.jsx';
import { dateTime } from '../../format.js';

const TRIG = [['status_changed', 'A status changes'], ['row_added', 'A row is added'], ['date_due', 'A date is coming up'], ['approval_requested', 'An approval is requested']];
const ACT = [['notify', 'Notify in Strata'], ['create_task', 'Create a task'], ['email', 'Send an email'], ['set_field', 'Set a field']];
const OPS = [['eq', 'is'], ['neq', 'is not'], ['contains', 'contains'], ['gt', 'is more than'], ['lt', 'is less than']];
const blank = () => ({ name: '', enabled: true, trigger: { type: 'status_changed', dataset: '', to: '' }, conditions: [], actions: [{ type: 'notify', to: { kind: 'module', target: '' }, message: '' }] });

function Who({ value, onChange, users, groups, areas, columns }) {
  const opts = value.kind === 'user' ? users.filter((u) => u.status === 'active').map((u) => [u.id, u.name]) : value.kind === 'group' ? groups.map((g) => [g.id, g.name]) : value.kind === 'module' ? areas.map((a) => [a.id, `Everyone with ${a.name}`]) : columns.map((c) => [c.key, `The person in “${c.label}”`]);
  return <span className="form-grid"><Field label="Who"><select value={value.kind} onChange={(e) => onChange({ kind: e.target.value, target: '' })}><option value="user">A person</option><option value="group">A user group</option><option value="module">Everyone in an area</option>{columns.length > 0 && <option value="field">A person named in the row</option>}</select></Field>
    <Field label=" "><select value={value.target} onChange={(e) => onChange({ ...value, target: e.target.value })}><option value="">Choose…</option>{opts.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field></span>;
}

export function Automations({ page }) {
  const [meta] = useLoad(() => api.get('/api/automations/meta'));
  const [rules, reload] = useLoad(() => api.get('/api/automations'));
  const [users] = useLoad(() => api.get('/api/admin/users'));
  const [groups] = useLoad(() => api.get('/api/admin/groups'));
  const [mods] = useLoad(() => api.get('/api/admin/modules'));
  const [f, setF] = useState(null), [editId, setEditId] = useState(null), [runs, setRuns] = useState({}), [msg, setMsg] = useState(null), [statuses, setStatuses] = useState([]);
  const table = meta?.tables.find((t) => t.id === f?.trigger.dataset);
  useEffect(() => { if (table?.status) api.get(`/api/datasets/${table.id}`).then((d) => setStatuses(d.statusOptions || [])).catch(() => setStatuses([])); else setStatuses([]); }, [table?.id]);
  if (!meta || !rules || !users || !groups || !mods) return <Loading />;
  const areas = mods.map((m) => ({ id: m.id, name: m.name }));
  const tablesBy = meta.tables.reduce((o, t) => { (o[t.areaName] = o[t.areaName] || []).push(t); return o; }, {});
  const setT = (o) => setF({ ...f, trigger: { ...f.trigger, ...o } });
  const setA = (i, o) => setF({ ...f, actions: f.actions.map((a, j) => (j === i ? { ...a, ...o } : a)) });
  const setC = (i, o) => setF({ ...f, conditions: f.conditions.map((c, j) => (j === i ? { ...c, ...o } : c)) });
  const clean = (r) => { const t = { ...r.trigger }; if (t.type === 'approval_requested') { delete t.dataset; delete t.to; delete t.column; delete t.days; } if (t.type !== 'status_changed') delete t.to; else if (!t.to) delete t.to; if (t.type !== 'date_due') { delete t.column; delete t.days; } if (t.app === '') delete t.app; return { ...r, trigger: t }; };
  const save = async () => { try { const body = clean(f); if (editId) await api.put(`/api/automations/${editId}`, body); else await api.post('/api/automations', body); setF(null); setEditId(null); setMsg({ ok: 'Saved. It runs from now on.' }); reload(); } catch (x) { setMsg({ err: x.message + (x.details ? ': ' + x.details.map((d) => d.path).join(', ') : '') }); } };
  const useTemplate = (t) => { const tt = JSON.parse(JSON.stringify(t)); tt.actions.forEach((a) => { if (a.to?.kind === 'group') a.to.target = groups.find((g) => g.name === a.to.target)?.id || ''; }); setF({ enabled: true, ...tt, trigger: { ...blank().trigger, ...tt.trigger } }); setEditId(null); };
  const cols = table?.columns || [];
  return (
    <>
      <Hero eyebrow="Admin · Automations" title={page.title} sub={page.sub}><button className="btn primary" onClick={() => { setF(blank()); setEditId(null); }}>New automation</button></Hero>
      <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
      {!f && <Card title="Start from an example"><div className="rows">{meta.templates.map((t) => <div className="row" key={t.name}><span className="main"><span className="title">{t.name}</span></span><button className="btn small" onClick={() => useTemplate(t)}>Use this</button></div>)}</div></Card>}
      {f && <Card title={editId ? 'Edit automation' : 'New automation'} end={<button className="btn small" onClick={() => setF(null)}>Cancel</button>}>
        <Field label="Name"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="For example: Critical incidents to the plant manager" /></Field>
        <strong>When</strong>
        <Tabs label="Trigger" value={f.trigger.type} onChange={(v) => setT({ type: v })} items={TRIG.map(([id, name]) => ({ id, name }))} />
        <div className="form-grid">
          {f.trigger.type !== 'approval_requested' ? <Field label="Table"><select value={f.trigger.dataset} onChange={(e) => setT({ dataset: e.target.value, to: '', column: '' })}><option value="">Choose…</option>{Object.entries(tablesBy).map(([a, ts]) => <optgroup key={a} label={a}>{ts.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>)}</select></Field>
            : <Field label="From the app"><select value={f.trigger.app || ''} onChange={(e) => setT({ app: e.target.value })}><option value="">Any app</option>{['Treasury', 'Cadence', 'Core'].map((a) => <option key={a}>{a}</option>)}</select></Field>}
          {f.trigger.type === 'status_changed' && <Field label="Changes to"><select value={f.trigger.to || ''} onChange={(e) => setT({ to: e.target.value })}><option value="">Any status</option>{statuses.map((s) => <option key={s}>{s}</option>)}</select></Field>}
          {f.trigger.type === 'date_due' && <><Field label="Date column"><select value={f.trigger.column || ''} onChange={(e) => setT({ column: e.target.value })}><option value="">Choose…</option>{cols.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field>
            <Field label="Days ahead"><input type="number" min="0" max="90" value={f.trigger.days ?? 7} onChange={(e) => setT({ days: Number(e.target.value) })} /></Field></>}
        </div>
        <strong>Only if</strong>
        {f.conditions.map((c, i) => <div className="form-grid" key={i}><Field label="Field">{f.trigger.type === 'approval_requested' ? <select value={c.field} onChange={(e) => setC(i, { field: e.target.value })}><option value="amount">Amount</option><option value="app">App</option><option value="title">Title</option></select>
          : <select value={c.field} onChange={(e) => setC(i, { field: e.target.value })}><option value="">Choose…</option>{cols.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>}</Field>
          <Field label=" "><select value={c.op} onChange={(e) => setC(i, { op: e.target.value })}>{OPS.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field>
          <Field label="Value"><input value={c.value} onChange={(e) => setC(i, { value: e.target.value })} /></Field><div style={{ alignSelf: 'end' }}><button className="btn small danger" onClick={() => setF({ ...f, conditions: f.conditions.filter((_, j) => j !== i) })}>Remove</button></div></div>)}
        <div><button className="btn small" onClick={() => setF({ ...f, conditions: [...f.conditions, { field: f.trigger.type === 'approval_requested' ? 'amount' : '', op: 'eq', value: '' }] })}>+ Add a condition</button></div>
        <strong>Then</strong>
        {f.actions.map((a, i) => <div key={i} className="card" style={{ background: 'var(--surface2)' }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}><Tabs label="Action" value={a.type} onChange={(v) => setA(i, v === 'notify' ? { type: v, to: { kind: 'module', target: '' }, message: '' } : v === 'email' ? { type: v, to: { kind: 'module', target: '' }, subject: '', body: '' } : v === 'create_task' ? { type: v, owner: { kind: 'user', target: '' }, title: '', due_days: 1, priority: 'normal' } : { type: v, field: '', value: '' })} items={ACT.filter(([v]) => v !== 'set_field' || f.trigger.type !== 'approval_requested').map(([id, name]) => ({ id, name }))} />
            {f.actions.length > 1 && <button className="btn small danger" onClick={() => setF({ ...f, actions: f.actions.filter((_, j) => j !== i) })}>Remove</button>}</div>
          {(a.type === 'notify' || a.type === 'email') && <Who value={a.to} onChange={(to) => setA(i, { to })} users={users} groups={groups} areas={areas} columns={f.trigger.type === 'approval_requested' ? [] : cols} />}
          {a.type === 'create_task' && <><Who value={a.owner} onChange={(owner) => setA(i, { owner })} users={users} groups={groups} areas={areas} columns={f.trigger.type === 'approval_requested' ? [] : cols} />
            <div className="form-grid"><Field label="Task title"><input value={a.title} onChange={(e) => setA(i, { title: e.target.value })} /></Field><Field label="Due in (days)"><input type="number" min="0" value={a.due_days} onChange={(e) => setA(i, { due_days: Number(e.target.value) })} /></Field>
              <Field label="Priority"><select value={a.priority} onChange={(e) => setA(i, { priority: e.target.value })}><option value="high">High</option><option value="normal">Normal</option><option value="low">Low</option></select></Field></div></>}
          {a.type === 'notify' && <Field label="Message"><input value={a.message} onChange={(e) => setA(i, { message: e.target.value })} /></Field>}
          {a.type === 'email' && <><Field label="Subject"><input value={a.subject} onChange={(e) => setA(i, { subject: e.target.value })} /></Field><Field label="Body"><textarea rows={3} value={a.body} onChange={(e) => setA(i, { body: e.target.value })} /></Field></>}
          {a.type === 'set_field' && <div className="form-grid"><Field label="Field"><select value={a.field} onChange={(e) => setA(i, { field: e.target.value })}><option value="">Choose…</option>{cols.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field><Field label="Set it to"><input value={a.value} onChange={(e) => setA(i, { value: e.target.value })} /></Field></div>}
        </div>)}
        <div><button className="btn small" disabled={f.actions.length >= 5} onClick={() => setF({ ...f, actions: [...f.actions, { type: 'notify', to: { kind: 'module', target: '' }, message: '' }] })}>+ Add another action</button></div>
        <p className="muted" style={{ margin: 0 }}>Use {'{{column}}'} in messages and titles to insert a value from the row{f.trigger.type === 'approval_requested' ? ', or {{title}} and {{amount}} for approvals' : ''}{f.trigger.type === 'date_due' ? ', and {{days_left}}' : ''}. Columns: {cols.map((c) => `{{${c.key}}}`).join(' ')}</p>
        <div><button className="btn primary" onClick={save} disabled={!f.name.trim()}>Save automation</button></div>
      </Card>}
      <Card title="Automations" sub={`${rules.filter((r) => r.enabled).length} on`}><div className="rows">{rules.map((r) => <div key={r.id}>
        <div className="row" style={{ opacity: r.enabled ? 1 : 0.6 }}><span className="main"><span className="title">{r.name}</span><span className="sub">{TRIG.find((t) => t[0] === r.trigger.type)?.[1]}{r.trigger.dataset ? ' · ' + (meta.tables.find((t) => t.id === r.trigger.dataset)?.name || r.trigger.dataset) : ''}{r.trigger.to ? ` → ${r.trigger.to}` : ''} · {r.actions.length} {r.actions.length === 1 ? 'action' : 'actions'}</span>
          <span className="sub">Ran {r.runs} {r.runs === 1 ? 'time' : 'times'}{r.last_run_at ? ', last ' + dateTime(r.last_run_at) : ''}</span></span>
          <button className="btn small" onClick={async () => setRuns({ ...runs, [r.id]: runs[r.id] ? null : await api.get(`/api/automations/${r.id}/runs`) })}>{runs[r.id] ? 'Hide runs' : 'Runs'}</button>
          <button className="btn small" onClick={async () => { await api.put(`/api/automations/${r.id}`, { name: r.name, enabled: !r.enabled, trigger: r.trigger, conditions: r.conditions, actions: r.actions }); reload(); }}>{r.enabled ? 'Pause' : 'Turn on'}</button>
          <button className="btn small" onClick={() => { setF({ name: r.name, enabled: r.enabled, trigger: { ...blank().trigger, ...r.trigger }, conditions: r.conditions, actions: r.actions }); setEditId(r.id); window.scrollTo(0, 0); }}>Edit</button>
          <button className="btn small danger" onClick={async () => { await api.del(`/api/automations/${r.id}`); reload(); }}>Delete</button></div>
        {runs[r.id] && <div className="rows" style={{ margin: '6px 0 0 20px' }}>{runs[r.id].map((x) => <div key={x.id} className="row"><span className="main"><span className="sub" style={{ color: x.ok ? undefined : 'var(--danger)' }}>{x.message}</span></span><span className="muted">{dateTime(x.at)}</span></div>)}{!runs[r.id].length && <p className="empty">Hasn’t run yet.</p>}</div>}
      </div>)}{!rules.length && <p className="empty">No automations yet. Start from an example above.</p>}</div></Card>
    </>
  );
}
