// Automate with Dex: runbooks on incidents, fixes with approval, write-ups, the fixes queue, runbook editing, alert routing,
// and setting up Dex in Teams and Slack.
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, Field, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { dateTime } from '../../format.js';
import { DexText, askDex } from '../../dex.jsx';

const useMeta = () => useLoad(() => api.get('/api/monitor/meta'))[0];
const FST = { requested: ['warn', 'Waiting for approval'], approved: ['info', 'Approved'], running: ['info', 'Running'], done: ['good', 'Done'], by_hand: ['good', 'Done by hand'], failed: ['bad', 'Failed'], rejected: ['neutral', 'Turned down'] };
const ago = (v) => { const s = (Date.now() - new Date(v).getTime()) / 1000; return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`; };

/* ---------- asking for a fix ---------- */
// serial: Oracle only; table for drop and rebuild: SQL Server and MySQL name the index's table
const FIX_FIELDS = { cancel_query: ['pid', 'serial'], end_session: ['pid', 'serial'], analyze: ['schema', 'table'], vacuum: ['schema', 'table'], create_index: ['schema', 'table', 'columns'], drop_index: ['schema', 'table', 'name'], reindex: ['schema', 'table', 'name'] };
const FIX_NAMES = { cancel_query: 'Cancel a query', end_session: 'End a session', analyze: 'Refresh statistics', vacuum: 'Vacuum a table', create_index: 'Create an index', drop_index: 'Drop an unused index', reindex: 'Rebuild an index' };
/** A button that asks for a fix (a DBA other than you approves it). `preset` fills the form: { kind, params, reason, incidentId }. */
export function FixButton({ targetId, preset = {}, label, small = true, onDone }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={`btn${small ? ' small' : ''}`} onClick={() => setOpen(true)}><Icon name="wrench" size={14} />{label || 'Ask for this fix'}</button>
      {open && <FixDialog targetId={targetId} preset={preset} onClose={(ok) => { setOpen(false); if (ok) onDone?.(); }} />}
    </>
  );
}
function FixDialog({ targetId, preset, onClose }) {
  const [kind, setKind] = useState(preset.kind || 'analyze');
  const [p, setP] = useState({ schema: '', table: '', name: '', pid: '', serial: '', columns: '', ...Object.fromEntries(Object.entries(preset.params || {}).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : String(v)])) });
  const [reason, setReason] = useState(preset.reason || ''), [msg, setMsg] = useState(null), [busy, setBusy] = useState(false), [sent, setSent] = useState(false);
  const params = () => { const o = {}; for (const f of FIX_FIELDS[kind]) { const v = p[f]?.trim(); if (!v) continue; o[f] = f === 'pid' || f === 'serial' ? Number(v) : f === 'columns' ? v.split(',').map((x) => x.trim()).filter(Boolean) : v; } return o; };
  const send = async () => { setBusy(true); setMsg(null); try { await api.post('/api/monitor/fixes', { targetId, kind, params: params(), reason, incidentId: preset.incidentId || null }); setSent(true); } catch (e) { setMsg(e.message); } setBusy(false); };
  useEffect(() => { const k = (e) => { if (e.key === 'Escape') onClose(false); }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, [onClose]);
  return (
    <div className="fx-scrim" role="presentation" onClick={(e) => { if (e.target === e.currentTarget) onClose(false); }}>
      <div className="fx-dialog" role="dialog" aria-modal="true" aria-label="Ask for a fix">
        <h2>Ask for a fix</h2>
        {sent ? <><Notice kind="ok">Sent. A DBA other than you approves it; then Hex, or the database’s agent, runs it. You’ll get a notification. Follow it under Monitoring › Fixes.</Notice>
          <div className="tabs"><Link className="btn" to="/hex/fixes">Open Fixes</Link><button className="btn primary" onClick={() => onClose(true)}>Done</button></div></> : <>
          <div className="hx-form">
            <Field label="Fix"><select value={kind} onChange={(e) => setKind(e.target.value)}>{Object.entries(FIX_NAMES).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></Field>
            {FIX_FIELDS[kind].map((f) => <Field key={f} label={{ pid: 'Session (process number)', serial: 'Serial number (Oracle only)', schema: 'Schema (optional; Oracle: the owner)', table: ['drop_index', 'reindex'].includes(kind) ? 'Table (not needed on PostgreSQL or Oracle)' : 'Table', name: 'Index', columns: 'Columns, in order' }[f]}>
              <input value={p[f] || ''} onChange={(e) => setP({ ...p, [f]: e.target.value })} placeholder={f === 'columns' ? 'customer_id, status' : f === 'schema' ? 'public' : ''} inputMode={f === 'pid' || f === 'serial' ? 'numeric' : undefined} /></Field>)}
          </div>
          <Field label="Why" hint="The approver sees this"><textarea rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          {msg && <Notice kind="error">{msg}</Notice>}
          <div className="tabs"><button className="btn primary" onClick={send} disabled={busy}>{busy ? 'Sending…' : 'Ask for approval'}</button><button className="btn" onClick={() => onClose(false)}>Cancel</button></div>
          <span className="muted" style={{ fontSize: 12 }}>Hex builds the SQL itself from these names; nothing else can be run this way. The monitoring login stays read-only: fixes run with a separate fix login, or by hand.</span></>}
      </div>
    </div>
  );
}

/* ---------- runbooks on an incident ---------- */
export function RunbookPanel({ incident, canAct }) {
  const [rbs, reload] = useLoad(() => api.get(`/api/monitor/incidents/${incident.id}/runbooks`), [incident.id]);
  if (!rbs?.length) return null;
  const tick = async (rb, s, done) => { await api.post(`/api/monitor/incidents/${incident.id}/steps`, { runbookId: rb.id, step: s.n, done }); reload(); };
  const presetFor = (fix) => ({ kind: fix, incidentId: incident.id, reason: `For incident ${incident.id}: ${incident.title}`, params: incident.evidence?.pid ? { pid: incident.evidence.pid, ...(incident.evidence.serial ? { serial: incident.evidence.serial } : {}) } : {} });
  return rbs.map((rb) => {
    const done = rb.steps.filter((s) => s.done).length;
    return (
      <Card key={rb.id} title={`Runbook: ${rb.name}`} sub={`${done} of ${rb.steps.length} steps done`} end={<button className="btn small" onClick={() => askDex(`Explain incident ${incident.id} (${incident.title}) and what to do first`)}><Icon name="spark" size={14} />Ask Dex</button>}>
        {rb.summary && <p style={{ marginTop: 0 }}>{rb.summary}</p>}
        <ol className="rb-steps">{rb.steps.map((s) => (
          <li key={s.n} className={s.done ? 'done' : ''}>
            <label><input type="checkbox" checked={!!s.done} disabled={!canAct} onChange={(e) => tick(rb, s, e.target.checked)} /> <span>{s.text}</span></label>
            {s.done && <span className="muted rb-who">{s.done.name} · {ago(s.done.done_at)}</span>}
            {s.fix && canAct && !s.done && <FixButton targetId={incident.target.id} preset={presetFor(s.fix)} label={FIX_NAMES[s.fix]} />}
          </li>))}</ol>
      </Card>
    );
  });
}

/* ---------- write-up on a problem ---------- */
export function WriteupCard({ problem, canEdit }) {
  const [w, reload] = useLoad(() => api.get(`/api/monitor/problems/${problem.id}/writeup`), [problem.id]);
  const [edit, setEdit] = useState(null), [msg, setMsg] = useState(null);
  if (!w?.text) return null;
  const save = async () => { try { await api.put(`/api/monitor/problems/${problem.id}/writeup`, { text: edit }); setEdit(null); reload(); } catch (e) { setMsg(e.message); } };
  const redo = async () => { if (!window.confirm('Write it again from scratch? Your edits are replaced.')) return; await api.post(`/api/monitor/problems/${problem.id}/writeup/redo`); reload(); };
  return (
    <Card title={w.draft ? 'Write-up (draft while it’s open)' : 'Write-up'} sub={w.editedBy ? `Edited by ${w.editedBy} · ${dateTime(w.editedAt)}` : w.draft ? 'Dex keeps it up to date; it’s saved once the problem resolves' : `Drafted by Dex · ${dateTime(w.createdAt)}`}
      end={!edit && <span className="tabs"><button className="btn small" onClick={() => navigator.clipboard?.writeText(w.text)}><Icon name="copy" size={14} />Copy</button>
        {canEdit && !w.draft && <><button className="btn small" onClick={() => setEdit(w.text)}>Edit</button><button className="btn small" onClick={redo}>Write again</button></>}</span>}>
      {edit !== null ? <>
        <textarea className="wu-edit" rows={18} value={edit} onChange={(e) => setEdit(e.target.value)} aria-label="Write-up text" />
        {msg && <Notice kind="error">{msg}</Notice>}
        <div className="tabs"><button className="btn primary" onClick={save}>Save</button><button className="btn" onClick={() => setEdit(null)}>Cancel</button></div>
      </> : <div className="wu"><DexText text={w.text} /></div>}
    </Card>
  );
}

/* ---------- Fixes ---------- */
export function MonitorFixes({ page }) {
  const meta = useMeta();
  const [st, setSt] = useState('all');
  const [r, reload, err] = useLoad(() => api.get(`/api/monitor/fixes?status=${st}`), [st]);
  const [msg, setMsg] = useState(null), [note, setNote] = useState({});
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const dba = meta.role === 'dba';
  const act = async (f, what) => { setMsg(null); try { await api.post(`/api/monitor/fixes/${f.id}/${what}`, { note: note[f.id] || '' }); reload(); } catch (e) { setMsg(e.message); } };
  const counts = r.items.reduce((o, f) => ({ ...o, [f.status]: (o[f.status] || 0) + 1 }), {});
  return (
    <>
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub} />
      <Stats items={[{ k: 'WAITING', v: r.counts.waiting, s: dba ? 'for a DBA to approve' : 'for approval' }, { k: 'DONE', v: (counts.done || 0) + (counts.by_hand || 0), s: 'by Hex, an agent or by hand' },
        { k: 'TURNED DOWN', v: counts.rejected || 0, s: 'with the reason' }, { k: 'FAILED', v: counts.failed || 0, s: 'see the result' }]} />
      {msg && <Notice kind="error">{msg}</Notice>}
      <Card title="Fixes" end={<Tabs label="Show" value={st} onChange={setSt} items={[{ id: 'all', name: 'All' }, { id: 'waiting', name: 'Waiting', count: r.counts.waiting || undefined }, { id: 'open', name: 'Not finished' }]} />}>
        <div className="fx-list">{r.items.map((f) => (
          <article key={f.id} className={`fx-item st-${f.status}`}>
            <header><strong>{f.kindName}</strong> on <Link className="link" to={`/hex/monDb/${f.target.id}`}>{f.target.name}</Link><span className={`pill ${FST[f.status][0]}`}>{FST[f.status][1]}</span>
              <span className="muted">asked by {f.requestedBy} · {ago(f.requestedAt)}{f.incidentId && <> · <Link className="link" to={`/hex/incidents/${f.incidentId}`}>incident {f.incidentId}</Link></>}</span></header>
            <pre className="hx-code">{f.sql}</pre>
            {f.reason && <p className="fx-reason">{f.reason}</p>}
            <p className="muted fx-about">{f.about}</p>
            {f.decidedBy && <p className="fx-decision">{f.status === 'rejected' ? 'Turned down' : 'Approved'} by <strong>{f.decidedBy}</strong> · {ago(f.decidedAt)}{f.note && `: “${f.note}”`}</p>}
            {f.result && <p className={`fx-result ${f.status === 'failed' ? 'hx-err' : ''}`}>{f.result}</p>}
            {dba && f.status === 'requested' && <div className="tabs">
              <input className="input" placeholder="Note (optional)" value={note[f.id] || ''} onChange={(e) => setNote({ ...note, [f.id]: e.target.value })} style={{ minWidth: 240 }} aria-label="Note" />
              <button className="btn primary small" onClick={() => act(f, 'approve')}>Approve and run</button><button className="btn small" onClick={() => act(f, 'reject')}>Turn down</button></div>}
            {dba && f.status === 'approved' && f.target.mode === 'direct' && <div className="tabs"><button className="btn small" onClick={() => act(f, 'done')}>I ran it by hand</button><button className="btn small" onClick={() => navigator.clipboard?.writeText(f.sql)}><Icon name="copy" size={14} />Copy SQL</button></div>}
          </article>))}
          {!r.items.length && <p className="muted">No fixes yet. Ask for one from an incident’s runbook, the Sessions tab or the Tuning pages.</p>}</div>
      </Card>
    </>
  );
}

/* ---------- Runbooks (DBAs edit) ---------- */
export function MonitorRunbooks({ page }) {
  const meta = useMeta();
  const [list, reload, err] = useLoad(() => api.get('/api/monitor/runbooks'));
  const [edit, setEdit] = useState(null), [msg, setMsg] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!list || !meta) return <Loading />;
  const dba = meta.role === 'dba';
  const save = async () => {
    setMsg(null);
    const body = { name: edit.name, metrics: edit.metrics, summary: edit.summary, steps: edit.steps.filter((s) => s.text.trim()).map((s) => ({ text: s.text, ...(s.fix ? { fix: s.fix } : {}) })) };
    try { if (edit.id) await api.put(`/api/monitor/runbooks/${edit.id}`, body); else await api.post('/api/monitor/runbooks', body); setEdit(null); reload(); } catch (e) { setMsg(e.message); }
  };
  const del = async () => { if (!window.confirm(`Remove the runbook “${edit.name}”?`)) return; await api.del(`/api/monitor/runbooks/${edit.id}`); setEdit(null); reload(); };
  return (
    <>
      <Hero eyebrow="Hex · Admin" title={page.title} sub={page.sub}>{dba && !edit && <button className="btn primary" onClick={() => setEdit({ name: '', metrics: [], summary: '', steps: [{ text: '' }] })}><Icon name="plus" size={16} />Add a runbook</button>}</Hero>
      {edit && <Card title={edit.id ? `Change “${edit.name}”` : 'New runbook'}>
        <div className="hx-form">
          <Field label="Name"><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
          <Field label="Shows on incidents about" hint="Hold Ctrl or ⌘ to pick several"><select multiple size={5} value={edit.metrics} onChange={(e) => setEdit({ ...edit, metrics: [...e.target.selectedOptions].map((o) => o.value) })}>
            {Object.entries(meta.metrics).map(([k, m]) => <option key={k} value={k}>{m.name}</option>)}</select></Field>
        </div>
        <Field label="What it’s about"><textarea rows={2} value={edit.summary} onChange={(e) => setEdit({ ...edit, summary: e.target.value })} /></Field>
        <div className="ag-label" style={{ margin: '10px 0 6px' }}>Steps</div>
        <ol className="rb-edit">{edit.steps.map((s, i) => <li key={i}>
          <textarea rows={2} value={s.text} aria-label={`Step ${i + 1}`} onChange={(e) => setEdit({ ...edit, steps: edit.steps.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} />
          <select value={s.fix || ''} aria-label={`Fix offered at step ${i + 1}`} onChange={(e) => setEdit({ ...edit, steps: edit.steps.map((x, j) => (j === i ? { ...x, fix: e.target.value || null } : x)) })}><option value="">No fix</option>{Object.entries(FIX_NAMES).map(([k, n]) => <option key={k} value={k}>Offer: {n}</option>)}</select>
          <button className="btn small" aria-label={`Remove step ${i + 1}`} onClick={() => setEdit({ ...edit, steps: edit.steps.filter((_, j) => j !== i) })}><Icon name="close" size={14} /></button></li>)}</ol>
        <button className="btn small" onClick={() => setEdit({ ...edit, steps: [...edit.steps, { text: '' }] })}><Icon name="plus" size={14} />Add a step</button>
        {msg && <Notice kind="error">{msg}</Notice>}
        <div className="tabs" style={{ marginTop: 12 }}><button className="btn primary" onClick={save} disabled={!edit.name.trim()}>Save</button><button className="btn" onClick={() => setEdit(null)}>Cancel</button>{edit.id && <button className="btn danger" style={{ marginLeft: 'auto' }} onClick={del}>Remove</button>}</div>
      </Card>}
      <div className="rb-grid">{list.map((rb) => (
        <Card key={rb.id} title={rb.name} sub={rb.metrics.map((m) => meta.metrics[m]?.name || m).join(' · ')} end={dba && <button className="btn small" onClick={() => { setEdit({ ...rb, steps: rb.steps.map((s) => ({ ...s })) }); window.scrollTo(0, 0); }}>Change</button>}>
          {rb.summary && <p style={{ marginTop: 0 }}>{rb.summary}</p>}
          <ol className="rb-steps view">{rb.steps.map((s, i) => <li key={i}><span>{s.text}</span>{s.fix && <span className="pill info">Offers: {FIX_NAMES[s.fix]}</span>}</li>)}</ol>
        </Card>))}</div>
    </>
  );
}

/* ---------- Alert routing (DBAs) ---------- */
export function MonitorRouting({ page }) {
  const meta = useMeta();
  const [r, reload, err] = useLoad(() => api.get('/api/monitor/routing'));
  const [routes, setRoutes] = useState(null), [owners, setOwners] = useState({}), [msg, setMsg] = useState(null);
  const [pv, setPv] = useState({ target: '', severity: 'warning' }), [preview, setPreview] = useState(null);
  useEffect(() => { if (r) { setRoutes(r.routes); setOwners(Object.fromEntries(r.targets.map((t) => [t.id, t.ownerGroup || '']))); } }, [r]);
  useEffect(() => { if (pv.target) api.get(`/api/monitor/routing/preview?target=${pv.target}&severity=${pv.severity}`).then(setPreview).catch(() => setPreview(null)); }, [pv, r]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !routes || !meta) return <Loading />;
  const dba = meta.role === 'dba';
  const set = (i, k, v) => setRoutes(routes.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const save = async () => { setMsg(null); try { await api.put('/api/monitor/routing', { routes: routes.map(({ id, ...x }) => x), owners: Object.entries(owners).map(([t, g]) => ({ targetId: Number(t), groupId: g || null })) }); setMsg(['ok', 'Saved.']); reload(); } catch (e) { setMsg(['error', e.message]); } };
  const group = (id) => r.groups.find((g) => g.id === id);
  return (
    <>
      <Hero eyebrow="Hex · Admin" title={page.title} sub={page.sub}>{dba && <button className="btn primary" onClick={save}>Save routing</button>}</Hero>
      {msg && <Notice kind={msg[0]}>{msg[1]}</Notice>}
      <div className="grid2" style={{ alignItems: 'start' }}>
        <Card title="Who owns each database" sub="Owner groups are user groups (Admin › User groups)">
          <div className="table-wrap"><table className="data"><thead><tr><th>Database</th><th>Owner group</th></tr></thead>
            <tbody>{r.targets.map((t) => <tr key={t.id}><td><Link className="link" to={`/hex/monDb/${t.id}`}>{t.name}</Link></td>
              <td><select disabled={!dba} value={owners[t.id] || ''} aria-label={`Owner of ${t.name}`} onChange={(e) => setOwners({ ...owners, [t.id]: e.target.value })}><option value="">No owner</option>{r.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
                {owners[t.id] && <div className="muted" style={{ fontSize: 12 }}>{group(owners[t.id])?.members.join(', ') || 'No members'}</div>}</td></tr>)}</tbody></table></div>
        </Card>
        <Card title="Who hears about it" sub="Pick a database and a severity to see who would be notified">
          <div className="tabs"><select value={pv.target} onChange={(e) => setPv({ ...pv, target: e.target.value })} aria-label="Database"><option value="">Pick a database</option>{r.targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
            <Tabs label="Severity" value={pv.severity} onChange={(v) => setPv({ ...pv, severity: v })} items={[{ id: 'warning', name: 'Warning' }, { id: 'critical', name: 'Critical' }]} /></div>
          {preview && <><p><strong>{preview.people.length ? preview.people.map((p) => p.name).join(', ') : 'Nobody'}</strong></p>
            <p className="muted" style={{ fontSize: 13 }}>{preview.routes.length ? `Through: ${preview.routes.join('; ')}.` : 'No route matched, so it goes to every DBA.'} People who muted the database or chose a higher severity for themselves are left out.</p></>}
          {!pv.target && <p className="muted">Each person can also mute databases and pick the lowest severity they hear about, under Configure › Alerts and digest.</p>}
        </Card>
      </div>
      <Card title="Routes" sub="Each matching route adds people. If none matches, every DBA is told.">
        <div className="rt-list">{routes.map((x, i) => (
          <div key={i} className={`rt-item ${x.enabled ? '' : 'off'}`}>
            <span className="rt-n">{i + 1}</span>
            <input value={x.name} disabled={!dba} onChange={(e) => set(i, 'name', e.target.value)} aria-label={`Route ${i + 1} name`} className="rt-name" />
            <span>Alerts at</span><select disabled={!dba} value={x.minSeverity} onChange={(e) => set(i, 'minSeverity', e.target.value)} aria-label="Lowest severity"><option value="info">info or worse</option><option value="warning">warning or worse</option><option value="critical">critical</option></select>
            <span>on</span><select disabled={!dba} value={x.targetIds.length ? String(x.targetIds[0]) : ''} onChange={(e) => set(i, 'targetIds', e.target.value ? [Number(e.target.value)] : [])} aria-label="Which database"><option value="">any database</option>{r.targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
            <span>go to</span><select disabled={!dba} value={x.groupId || ''} onChange={(e) => set(i, 'groupId', e.target.value || null)} aria-label="Which group"><option value="">its owner group</option>{r.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
            <label className="hx-check"><input type="checkbox" disabled={!dba} checked={x.alsoDbas} onChange={(e) => set(i, 'alsoDbas', e.target.checked)} /> and every DBA</label>
            <label className="hx-check"><input type="checkbox" disabled={!dba} checked={x.enabled} onChange={(e) => set(i, 'enabled', e.target.checked)} /> On</label>
            {dba && <button className="btn small" aria-label={`Remove route ${i + 1}`} onClick={() => setRoutes(routes.filter((_, j) => j !== i))}><Icon name="close" size={14} /></button>}
          </div>))}</div>
        {dba && <button className="btn small" onClick={() => setRoutes([...routes, { name: 'New route', targetIds: [], minSeverity: 'warning', metrics: [], groupId: null, alsoDbas: false, enabled: true }])}><Icon name="plus" size={14} />Add a route</button>}
      </Card>
    </>
  );
}

/* ---------- Dex in Teams and Slack: setup (admins and DBAs) ---------- */
export function MonitorChatApps({ page }) {
  const [s, , err] = useLoad(() => api.get('/api/dex/chat/status'));
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!s) return <Loading />;
  const Row = ({ ok, children }) => <li className={ok ? 'ok' : ''}><Icon name={ok ? 'check' : 'minus'} size={15} /><span>{children}</span></li>;
  return (
    <>
      <Hero eyebrow="Hex · Admin" title={page.title} sub={page.sub} />
      <Stats items={[{ k: 'SLACK', v: s.slack.ready ? 'Ready' : 'Not set up', s: s.slack.ready ? 'signing secret set' : 'needs SLACK_SIGNING_SECRET' }, { k: 'TEAMS', v: s.teams.ready ? 'Ready' : 'Not set up', s: s.teams.ready ? 'webhook secret set' : 'needs TEAMS_WEBHOOK_SECRET' },
        { k: 'PEOPLE LINKED', v: s.linked, s: 'chat accounts tied to Hex people' }]} />
      <div className="grid2" style={{ alignItems: 'start' }}>
        <Card title="Slack" sub="A slash command: /dex how is everything?">
          <ol className="ag-steps">
            <li>At <strong>api.slack.com/apps</strong>, create an app for your workspace and add a <strong>slash command</strong> <code>/dex</code>, with the request URL:<pre className="hx-code">{s.slack.url}</pre></li>
            <li>Copy the app’s <strong>Signing Secret</strong> (Basic Information) into Hex’s settings as <code>SLACK_SIGNING_SECRET</code>, and restart Hex.</li>
            <li>Install the app. Each person types <code>/dex link CODE</code> once, with a code from Configure › Dex in Teams and Slack.</li>
          </ol>
          <ul className="ca-check"><Row ok={s.slack.ready}>Signing secret set</Row></ul>
        </Card>
        <Card title="Microsoft Teams" sub="An outgoing webhook: @Dex how is everything?">
          <ol className="ag-steps">
            <li>In the team, open <strong>Manage team › Apps › Create an outgoing webhook</strong>. Name it <strong>Dex</strong> and use the callback URL:<pre className="hx-code">{s.teams.url}</pre></li>
            <li>Teams shows a <strong>security token</strong> once. Put it into Hex’s settings as <code>TEAMS_WEBHOOK_SECRET</code>, and restart Hex.</li>
            <li>Each person sends <code>@Dex link CODE</code> once, with a code from Configure › Dex in Teams and Slack.</li>
          </ol>
          <ul className="ca-check"><Row ok={s.teams.ready}>Webhook secret set</Row></ul>
        </Card>
      </div>
      <Card title="How it stays safe">
        <ul className="ag-does">
          <li><Icon name="lock" size={15} /><span>Every request must carry the platform’s signature for that exact message; Slack’s must be less than 5 minutes old. Anything else is refused.</span></li>
          <li><Icon name="user" size={15} /><span>Dex answers only people who linked their chat account to Hex, and answers as them: a viewer still can’t see query text.</span></li>
          <li><Icon name="shield" size={15} /><span>Dex only reads. It can’t change Hex or a database from chat. Hex must be reachable from Slack or Teams over HTTPS.</span></li>
        </ul>
      </Card>
    </>
  );
}
