import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api.js';
import { Hero, Card, Pill, Field, Notice, useLoad, Loading } from '../components/ui.jsx';
import Comments from '../components/Comments.jsx';
import { dateTime } from '../format.js';

/** One row of any table page: its fields (editable with the right role), files, comments and history. */
export default function RecordPage({ area, page }) {
  const { rowId, page: pageId } = useParams();
  const [r, reload, err] = useLoad(() => api.get(`/api/records/${page.dataset}/${rowId}`), [page.dataset, rowId]);
  const [edit, setEdit] = useState(null), [msg, setMsg] = useState(null), [ask, setAsk] = useState(null), [why, setWhy] = useState(''), [need, setNeed] = useState({});
  const [mv, reloadMoves] = useLoad(() => api.get(`/api/records/${page.dataset}/${rowId}/moves`), [page.dataset, rowId]);
  const doMove = async (m) => { try { const r = await api.post(`/api/records/${page.dataset}/${rowId}/move`, { transition: m.id, comment: why, values: need }); setAsk(null); setWhy(''); setNeed({}); setMsg({ ok: r.pending ? `Sent to ${r.approver} for approval.` : `Now ${r.status}.` }); reload(); reloadMoves(); } catch (x) { setMsg({ err: x.message }); } };
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const cols = r.dataset.columns, title = r.row[cols[0].key];
  const save = async () => { try { const v = { ...edit }; if (mv?.workflow) delete v[r.dataset.status]; await api.patch(`/api/datasets/${page.dataset}/rows/${rowId}`, { values: v }); setEdit(null); setMsg({ ok: 'Saved.' }); reload(); } catch (x) { setMsg({ err: x.message }); } };
  const upload = async (e) => { const f = e.target.files[0]; if (!f) return; try { await api.upload('/api/records/files', f, { ref: r.ref }); reload(); } catch (x) { setMsg({ err: x.message }); } e.target.value = ''; };
  return (
    <>
      <Hero eyebrow={`${r.areaName} · ${r.dataset.name}`} title={[title, '']} sub={`Added by ${r.createdBy}${r.createdAt ? ' · ' + dateTime(r.createdAt) : ''}`}>
        <Link className="btn" to={`/${area.id}/${pageId}`}>Back to {r.dataset.name}</Link>
        {r.canEdit && !edit && <button className="btn primary" onClick={() => setEdit(Object.fromEntries(cols.map((c) => [c.key, r.row[c.key] ?? ''])))}>Edit</button>}
      </Hero>
      <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
      {mv?.workflow && <Card title="Workflow" sub={mv.pending ? `Waiting for approval to move to ${mv.pending}` : r.row[r.dataset.status] ? `Now: ${r.row[r.dataset.status]}` : ''}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>{mv.states.map((st, i) => <span key={st.name} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>{i > 0 && <span className="muted">›</span>}<span className={`pill ${st.name === r.row[r.dataset.status] ? st.tone : 'neutral'}`} style={{ opacity: st.name === r.row[r.dataset.status] ? 1 : 0.6 }}>{st.name}</span></span>)}</div>
        {!mv.pending && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>{mv.moves.map((m) => <button key={m.id} className="btn primary" onClick={() => (m.requireComment || m.requireFields.some((f) => !String(r.row[f] || '').trim()) ? setAsk(m) : doMove(m))}>{m.label}{m.needsApproval ? ' (needs approval)' : ''}</button>)}
          {!mv.moves.length && <span className="muted">There’s nothing you can do from here.</span>}</div>}
        {ask && <div className="form-grid">{ask.requireComment && <Field label="Comment"><input autoFocus value={why} onChange={(e) => setWhy(e.target.value)} /></Field>}
          {ask.requireFields.filter((f) => !String(r.row[f] || '').trim()).map((f) => <Field key={f} label={cols.find((c) => c.key === f)?.label || f}><input value={need[f] || ''} onChange={(e) => setNeed({ ...need, [f]: e.target.value })} /></Field>)}
          <div style={{ alignSelf: 'end', display: 'flex', gap: 8 }}><button className="btn primary" onClick={() => doMove(ask)}>{ask.label}</button><button className="btn" onClick={() => setAsk(null)}>Cancel</button></div></div>}
      </Card>}
      <div className="grid2">
        <Card title="Details">
          {edit ? <><div className="form-grid">{cols.filter((c) => !(mv?.workflow && c.key === r.dataset.status)).map((c) => <Field key={c.key} label={c.label}>{c.key === r.dataset.status && r.statusOptions.length
            ? <select value={edit[c.key]} onChange={(e) => setEdit({ ...edit, [c.key]: e.target.value })}>{[...new Set([edit[c.key], ...r.statusOptions])].map((o) => <option key={o}>{o}</option>)}</select>
            : <input value={edit[c.key]} onChange={(e) => setEdit({ ...edit, [c.key]: e.target.value })} />}</Field>)}</div>
            <div style={{ display: 'flex', gap: 8 }}><button className="btn primary" onClick={save}>Save</button><button className="btn" onClick={() => setEdit(null)}>Cancel</button></div></>
            : <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>{cols.map((c) => <div key={c.key}><div className="muted">{c.label}</div>{c.key === r.dataset.status ? <Pill status={r.row[c.key]} /> : <strong>{r.row[c.key] || '—'}</strong>}</div>)}</div>}
        </Card>
        <Card title="Files" end={<label className="btn small">Attach<input type="file" className="sr-only" onChange={upload} /></label>}>
          <div className="rows">{r.files.map((f) => <div className="row" key={f.id}><span className="main"><span className="title">{f.name}</span><span className="sub">{f.added_by} · {dateTime(f.added_at)}</span></span><button className="btn small" onClick={() => api.download(`/api/files/${f.id}`, f.name)}>Download</button></div>)}
            {!r.files.length && <p className="empty">No files.</p>}</div>
        </Card>
      </div>
      <Card title="Comments"><Comments refKey={r.ref} link={`/${area.id}/${pageId}/${rowId}`} /></Card>
      <Card title="History"><div className="rows">{r.history.map((h, i) => <div className="row" key={i}><span className="main"><span className="title">{h.action}</span>
        {h.details?.changed && <span className="sub">{Object.entries(h.details.changed).map(([k, v]) => `${cols.find((c) => c.key === k)?.label || k}: ${v.from ?? '—'} → ${v.to}`).join(' · ')}</span>}</span><span className="muted">{h.person} · {dateTime(h.at)}</span></div>)}
        {!r.history.length && <p className="empty">No changes recorded yet.</p>}</div></Card>
    </>
  );
}
