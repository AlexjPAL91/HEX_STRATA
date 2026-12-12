import { useState } from 'react';
import { api } from '../../api.js';
import { Hero, Card, Field, Notice, Tabs, Pill, useLoad, Loading } from '../../components/ui.jsx';

const TONES = [['info', 'Blue'], ['good', 'Green'], ['warn', 'Amber'], ['bad', 'Red'], ['neutral', 'Grey']];
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'move';

function WhoPick({ value, onChange, users, groups, columns, roleNames }) {
  const v = value || { kind: 'user', target: '' };
  const opts = v.kind === 'user' ? users.filter((u) => u.status === 'active').map((u) => [u.id, u.name]) : v.kind === 'group' ? groups.map((g) => [g.id, g.name]) : v.kind === 'module' ? [[roleNames.area, `Everyone with ${roleNames.areaName}`]] : columns.map((c) => [c.key, `Person in “${c.label}”`]);
  return <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}><select value={v.kind} onChange={(e) => onChange({ kind: e.target.value, target: e.target.value === 'module' ? roleNames.area : '' })}><option value="user">A person</option><option value="group">A group</option><option value="module">Everyone in the area</option><option value="field">Person named in the record</option></select>
    <select value={v.target} onChange={(e) => onChange({ ...v, target: e.target.value })}><option value="">Choose…</option>{opts.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></span>;
}

function Editor({ dataset, onDone }) {
  const [d] = useLoad(() => api.get(`/api/workflows/${dataset}`), [dataset]);
  const [users] = useLoad(() => api.get('/api/admin/users'));
  const [groups] = useLoad(() => api.get('/api/admin/groups'));
  const [w, setW] = useState(null), [tab, setTab] = useState('states'), [msg, setMsg] = useState(null);
  if (!d || !users || !groups) return <Loading />;
  const wf = w || d.workflow, set = (o) => setW({ ...wf, ...o });
  const names = wf.states.map((s) => s.name), cols = d.columns.filter((c) => c.key !== d.status);
  const ctx = { users, groups, columns: cols, roleNames: { area: d.area, areaName: d.area } };
  const setS = (i, o) => set({ states: wf.states.map((s, j) => (j === i ? { ...s, ...o } : o.start ? { ...s, start: false } : s)) });
  const setT = (i, o) => set({ transitions: wf.transitions.map((t, j) => (j === i ? { ...t, ...o } : t)) });
  const setF = (o) => set({ form: { ...wf.form, ...o } });
  const save = async () => { try { await api.put(`/api/workflows/${dataset}`, wf); setMsg({ ok: 'Saved. The table follows this workflow from now on.' }); onDone(); } catch (x) { setMsg({ err: x.message }); } };
  return (
    <Card title={`Workflow: ${d.name}`} sub={d.saved ? 'Saved workflow' : 'Not saved yet: this draft starts from the statuses already in the table, with every move allowed'} end={<span className="tabs"><button className="btn small" onClick={() => onDone(true)}>Close</button><button className="btn primary small" onClick={save}>Save</button></span>}>
      <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
      <Tabs label="Part" value={tab} onChange={setTab} items={[{ id: 'states', name: 'Statuses', count: wf.states.length }, { id: 'moves', name: 'Moves and routing', count: wf.transitions.length }, { id: 'form', name: 'Intake form' }, { id: 'map', name: 'Map' }]} />
      {tab === 'states' && <div className="rows">{wf.states.map((s, i) => <div key={i} className="card" style={{ background: 'var(--surface2)', gap: 8 }}>
        <div className="form-grid"><Field label="Status"><input value={s.name} onChange={(e) => { const old = s.name, nv = e.target.value; set({ states: wf.states.map((x, j) => (j === i ? { ...x, name: nv } : x)), transitions: wf.transitions.map((t) => ({ ...t, to: t.to === old ? nv : t.to, from: t.from.map((f) => (f === old ? nv : f)) })) }); }} /></Field>
          <Field label="Colour"><select value={s.tone} onChange={(e) => setS(i, { tone: e.target.value })}>{TONES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field>
          <label className="check" style={{ alignSelf: 'end' }}><input type="radio" name="start" checked={!!s.start} onChange={() => setS(i, { start: true })} /> New records start here</label>
          <label className="check" style={{ alignSelf: 'end' }}><input type="checkbox" checked={!!s.final} onChange={(e) => setS(i, { final: e.target.checked })} /> Finished</label>
          <div style={{ alignSelf: 'end' }}><button className="btn small danger" disabled={wf.states.length <= 2} onClick={() => set({ states: wf.states.filter((_, j) => j !== i), transitions: wf.transitions.filter((t) => t.to !== s.name).map((t) => ({ ...t, from: t.from.filter((f) => f !== s.name) })).filter((t) => t.from.length) })}>Remove</button></div></div>
        <details><summary className="muted" style={{ cursor: 'pointer' }}>When a record arrives here{s.onEnter?.notify || s.onEnter?.assignTo ? ' (set)' : ''}</summary>
          <div className="form-grid" style={{ marginTop: 8 }}>
            <Field label="Assign it by setting"><select value={s.onEnter?.assignField || ''} onChange={(e) => setS(i, { onEnter: { ...s.onEnter, assignField: e.target.value || undefined } })}><option value="">Don’t assign</option>{cols.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field>
            {s.onEnter?.assignField && <Field label="to"><WhoPick value={s.onEnter.assignTo} onChange={(v) => setS(i, { onEnter: { ...s.onEnter, assignTo: v } })} {...ctx} /></Field>}
            <Field label="Tell"><span style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}><label className="check"><input type="checkbox" checked={!!s.onEnter?.notify} onChange={(e) => setS(i, { onEnter: { ...s.onEnter, notify: e.target.checked ? { kind: 'field', target: '' } : undefined } })} /> Notify someone</label>
              {s.onEnter?.notify && <WhoPick value={s.onEnter.notify} onChange={(v) => setS(i, { onEnter: { ...s.onEnter, notify: v } })} {...ctx} />}</span></Field>
            {s.onEnter?.notify && <Field label="Message"><input value={s.onEnter.message || ''} placeholder="{{column}} inserts a value" onChange={(e) => setS(i, { onEnter: { ...s.onEnter, message: e.target.value } })} /></Field>}
          </div></details>
      </div>)}<div><button className="btn small" onClick={() => set({ states: [...wf.states, { name: `Status ${wf.states.length + 1}`, tone: 'info', start: false, final: false, onEnter: {} }] })}>+ Add a status</button></div></div>}
      {tab === 'moves' && <div className="rows">{wf.transitions.map((t, i) => <div key={i} className="card" style={{ background: 'var(--surface2)', gap: 8 }}>
        <div className="form-grid"><Field label="Button label"><input value={t.label} onChange={(e) => setT(i, { label: e.target.value })} /></Field>
          <Field label="Goes to"><select value={t.to} onChange={(e) => setT(i, { to: e.target.value })}>{names.map((n) => <option key={n}>{n}</option>)}</select></Field>
          <div style={{ alignSelf: 'end' }}><button className="btn small danger" disabled={wf.transitions.length <= 1} onClick={() => set({ transitions: wf.transitions.filter((_, j) => j !== i) })}>Remove</button></div></div>
        <div><span className="muted">From </span>{['*', ...names].map((n) => <label key={n} className="check" style={{ display: 'inline-flex', marginRight: 12 }}><input type="checkbox" checked={t.from.includes(n)} onChange={(e) => setT(i, { from: e.target.checked ? [...t.from.filter((x) => (n === '*' ? false : x !== '*')), n] : t.from.filter((x) => x !== n) })} /> {n === '*' ? 'Any status' : n}</label>)}</div>
        <div><span className="muted">Who can do it </span>{d.roles.map((r) => <label key={r.id} className="check" style={{ display: 'inline-flex', marginRight: 12 }}><input type="checkbox" checked={t.roles.includes(r.id)} onChange={(e) => setT(i, { roles: e.target.checked ? [...t.roles, r.id] : t.roles.filter((x) => x !== r.id) })} /> {r.name}</label>)}<span className="muted">{t.roles.length ? '' : '(none ticked: anyone who can change records)'}</span></div>
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}><label className="check"><input type="checkbox" checked={t.requireComment} onChange={(e) => setT(i, { requireComment: e.target.checked })} /> Needs a comment</label>
          <label className="check"><input type="checkbox" checked={!!t.approval} onChange={(e) => setT(i, { approval: e.target.checked ? { to: { kind: 'user', target: '' }, note: '' } : undefined })} /> Needs approval first</label></div>
        {t.approval && <div className="form-grid"><Field label="Approved by (routing)"><WhoPick value={t.approval.to} onChange={(v) => setT(i, { approval: { ...t.approval, to: v } })} {...ctx} /></Field><Field label="Note for the approver"><input value={t.approval.note} onChange={(e) => setT(i, { approval: { ...t.approval, note: e.target.value } })} /></Field></div>}
        <div><span className="muted">Must be filled in </span>{cols.map((c) => <label key={c.key} className="check" style={{ display: 'inline-flex', marginRight: 12 }}><input type="checkbox" checked={t.requireFields.includes(c.key)} onChange={(e) => setT(i, { requireFields: e.target.checked ? [...t.requireFields, c.key] : t.requireFields.filter((x) => x !== c.key) })} /> {c.label}</label>)}</div>
      </div>)}<div><button className="btn small" onClick={() => { const label = `Move ${wf.transitions.length + 1}`; set({ transitions: [...wf.transitions, { id: slug(label) + '_' + Date.now().toString(36).slice(-4), label, from: [names[0]], to: names[1], roles: [], requireComment: false, requireFields: [] }] }); }}>+ Add a move</button></div></div>}
      {tab === 'form' && <div className="rows">
        <label className="check"><input type="checkbox" checked={!!wf.form.enabled} onChange={(e) => setF({ enabled: e.target.checked })} /> People can add records with a form</label>
        {wf.form.enabled && <><div className="form-grid"><Field label="Form title"><input value={wf.form.title} onChange={(e) => setF({ title: e.target.value })} /></Field>
          <Field label="Who can use it"><select value={wf.form.audience} onChange={(e) => setF({ audience: e.target.value })}><option value="area">People with this area</option><option value="everyone">Everyone at the company</option></select></Field></div>
          <Field label="Intro"><textarea rows={2} value={wf.form.intro} onChange={(e) => setF({ intro: e.target.value })} /></Field>
          {wf.form.fields.map((f, i) => <div key={i} className="form-grid"><Field label="Field"><select value={f.key} onChange={(e) => setF({ fields: wf.form.fields.map((x, j) => (j === i ? { ...x, key: e.target.value, label: cols.find((c) => c.key === e.target.value)?.label || x.label } : x)) })}>{cols.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}</select></Field>
            <Field label="Question"><input value={f.label} onChange={(e) => setF({ fields: wf.form.fields.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} /></Field>
            <Field label="Help text"><input value={f.help} onChange={(e) => setF({ fields: wf.form.fields.map((x, j) => (j === i ? { ...x, help: e.target.value } : x)) })} /></Field>
            <label className="check" style={{ alignSelf: 'end' }}><input type="checkbox" checked={f.required} onChange={(e) => setF({ fields: wf.form.fields.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)) })} /> Required</label>
            <div style={{ alignSelf: 'end', display: 'flex', gap: 4 }}><button className="btn small" disabled={!i} aria-label="Move up" onClick={() => { const a = [...wf.form.fields]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; setF({ fields: a }); }}>▲</button><button className="btn small danger" onClick={() => setF({ fields: wf.form.fields.filter((_, j) => j !== i) })}>Remove</button></div></div>)}
          <div><button className="btn small" onClick={() => setF({ fields: [...wf.form.fields, { key: cols[0].key, label: cols[0].label, required: false, help: '' }] })}>+ Add a question</button></div>
          <p className="muted" style={{ margin: 0 }}>New records from the form start in “{wf.states.find((s) => s.start)?.name}”.</p></>}
      </div>}
      {tab === 'map' && <div className="table-wrap"><table className="data"><thead><tr><th>From \ to</th>{names.map((n) => <th key={n}>{n}</th>)}</tr></thead>
        <tbody>{names.map((f) => <tr key={f}><th style={{ textAlign: 'left' }}><Pill status={f} /></th>{names.map((t) => { const ms = wf.transitions.filter((x) => x.to === t && (x.from.includes('*') || x.from.includes(f)) && f !== t); return <td key={t} style={{ fontSize: 12 }}>{ms.map((m) => m.label + (m.approval ? ' ✓' : '')).join(', ')}</td>; })}</tr>)}</tbody></table>
        <p className="muted">✓ needs approval. Empty cells are moves nobody can make.</p></div>}
    </Card>
  );
}

export function Workflows({ page }) {
  const [list, reload] = useLoad(() => api.get('/api/workflows'));
  const [open, setOpen] = useState(null), [q, setQ] = useState('');
  if (!list) return <Loading />;
  const by = list.filter((x) => !q || (x.name + x.areaName).toLowerCase().includes(q.toLowerCase())).reduce((o, x) => { (o[x.areaName] = o[x.areaName] || []).push(x); return o; }, {});
  return (
    <>
      <Hero eyebrow="Admin · Workflows" title={page.title} sub={page.sub} />
      {open && <Editor key={open} dataset={open} onDone={(close) => { reload(); if (close) setOpen(null); }} />}
      <Card title="Tables" sub={`${list.filter((x) => x.workflow).length} with a workflow`} end={<input className="input" placeholder="Find a table" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 200 }} />}>
        {Object.entries(by).map(([area, xs]) => <div key={area}><div className="eyebrow" style={{ margin: '10px 0 6px' }}>{area}</div><div className="rows">{xs.map((x) => <div className="row" key={x.dataset}>
          <span className="main"><span className="title">{x.name}</span><span className="sub">{x.workflow ? `${x.workflow.states.length} statuses · ${x.workflow.transitions.length} moves${x.workflow.form?.enabled ? ' · form on' : ''}${x.workflow.enabled ? '' : ' · paused'}` : 'Statuses can be set freely'}</span></span>
          {x.workflow && <Pill status={x.workflow.enabled ? 'active' : 'paused'} />}
          <button className="btn small" onClick={() => { setOpen(x.dataset); window.scrollTo(0, 0); }}>{x.workflow ? 'Edit' : 'Add a workflow'}</button>
          {x.workflow && <button className="btn small danger" onClick={async () => { await api.del(`/api/workflows/${x.dataset}`); reload(); }}>Remove</button>}</div>)}</div></div>)}
      </Card>
    </>
  );
}
