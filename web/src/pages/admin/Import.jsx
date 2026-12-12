import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Field, Notice, Tabs, useLoad, Loading, DataTable } from '../../components/ui.jsx';

const Step = ({ n, title, sub, children }) => (
  <section className="card"><div className="card-head"><span className="code-badge" style={{ width: 28, borderRadius: '50%' }}>{n}</span><h2>{title}</h2>{sub && <span className="sub">{sub}</span>}</div>{children}</section>
);

export function Import({ page, area }) {
  const nav = useNavigate();
  const [targets] = useLoad(() => api.get('/api/import/targets'));
  const [formats] = useLoad(() => api.get('/api/import/formats'));
  const [job, setJob] = useState(null), [dest, setDest] = useState(''), [mapping, setMapping] = useState({}), [fromTpl, setFromTpl] = useState(false);
  const [check, setCheck] = useState(null), [skip, setSkip] = useState(true), [tpl, setTpl] = useState(false), [busy, setBusy] = useState(false), [msg, setMsg] = useState(null), [done, setDone] = useState(null);
  const target = (targets || []).find((t) => t.id === dest);

  const stage = async (file) => {
    setBusy(true); setMsg(null); setDone(null); setCheck(null);
    try { const j = await api.upload('/api/import/stage', file); setJob(j); setDest(j.suggested || ''); setMapping(j.mapping || {}); setFromTpl(false); } catch (x) { setMsg({ err: x.message }); } finally { setBusy(false); }
  };
  const reparse = async (body) => { const j = await api.post(`/api/import/${job.id}/reparse`, body); setJob(j); if (dest) pickDest(dest, j); };
  const pickDest = async (id, j = job) => { setDest(id); setCheck(null); if (!id) return; const m = await api.post(`/api/import/${j.id}/mapping`, { destination: id }); setMapping(m.mapping); setFromTpl(m.fromTemplate); };
  useEffect(() => { if (!job || !dest) return; api.post(`/api/import/${job.id}/check`, { destination: dest, mapping, skipErrors: skip }).then(setCheck).catch((x) => setMsg({ err: x.message })); }, [job, dest, JSON.stringify(mapping), skip]);
  const commit = async () => {
    setBusy(true); setMsg(null);
    try { const r = await api.post(`/api/import/${job.id}/commit`, { destination: dest, mapping, skipErrors: skip, saveTemplate: tpl }); setDone({ ...r, job: job.id, area: target.area }); setJob(null); setDest(''); }
    catch (x) { setMsg({ err: x.message }); } finally { setBusy(false); }
  };
  const undo = async () => { const r = await api.post(`/api/import/${done.job}/undo`); setDone(null); setMsg({ ok: `Undone: ${r.removed} ${r.removed === 1 ? 'record' : 'records'} removed.` }); };
  const accept = (formats || []).flatMap((f) => f.exts.map((e) => '.' + e)).join(',');
  const preview = job && { columns: job.fields.map((f, i) => ({ key: String(i), label: f })), rows: job.rows.slice(0, 10).map((r) => Object.fromEntries(r.map((v, i) => [String(i), v]))), statusLabels: {} };

  return (
    <>
      <Hero eyebrow={`${area.name} · Import`} title={page.title} sub={page.sub}>{area.id === 'admin' && <><Link className="btn" to="/admin/impFormats">Supported formats</Link><Link className="btn" to="/admin/impHist">Import history</Link></>}</Hero>
      <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
      {done && <div className="notice ok" role="status" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}><strong style={{ flex: 1 }}>Imported: {done.summary}{done.skipped ? ` · ${done.skipped} rows with errors skipped` : ''}.</strong><button className="btn small" onClick={undo}>Undo</button><button className="btn small" onClick={() => nav(`/${done.area}`)}>Open</button></div>}
      <Step n="1" title="Choose a file" sub={formats ? `Any of ${formats.length} formats` : ''}>
        <label className="card" style={{ alignItems: 'center', textAlign: 'center', border: '2px dashed var(--line)', background: 'var(--surface2)', cursor: 'pointer' }}>
          <strong>{busy ? 'Reading…' : job ? job.fileName : 'Choose a file to import'}</strong>
          <span className="muted">Spreadsheets, CSV and text, JSON and XML, bank statements, e-invoices and EDI, PDFs and scans, calendars, contacts, email and archives</span>
          <input type="file" accept={accept} onChange={(e) => e.target.files[0] && stage(e.target.files[0])} />
        </label>
      </Step>
      {job && <Step n="2" title="What Strata found" sub={`${job.total} records · ${job.fields.length} fields`}>
        <div className="form-grid">
          <Field label="Format"><select value={job.format} onChange={(e) => reparse({ format: e.target.value })}>{(formats || []).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}{!(formats || []).some((f) => f.id === job.format) && <option value={job.format}>{job.formatName}</option>}</select></Field>
          {job.sheets && <Field label="Sheet"><select onChange={(e) => reparse({ options: { sheet: e.target.value } })}>{job.sheets.map((s) => <option key={s}>{s}</option>)}</select></Field>}
        </div>
        <p className="muted" style={{ margin: 0 }}>{job.detail}</p>
        {job.options.includes('delimiter') && <Tabs label="Delimiter" value="" onChange={(d) => reparse({ options: { delimiter: d } })} items={[['', 'Detect'], ['comma', 'Comma'], ['semicolon', 'Semicolon'], ['tab', 'Tab'], ['pipe', 'Pipe']].map(([id, name]) => ({ id, name }))} />}
        {job.options.includes('header') && <Tabs label="Headings" value="yes" onChange={(v) => reparse({ options: { header: v === 'yes' } })} items={[{ id: 'yes', name: 'First row is headings' }, { id: 'no', name: 'No headings' }]} />}
        <Notice kind="error">{job.error}</Notice>
        {job.archive && <p style={{ margin: 0 }}>Files inside: {job.archive.join(', ')}</p>}
        {job.text && !job.fields.length && <pre className="mono" style={{ whiteSpace: 'pre-wrap', fontSize: 12, margin: 0 }}>{job.text.slice(0, 1200)}</pre>}
        {job.fields.length > 0 && <DataTable data={preview} filterable={false} maxHeight={320} />}
      </Step>}
      {job && !job.error && <Step n="3" title="Where it goes">
        <Field label="Destination"><select value={dest} onChange={(e) => pickDest(e.target.value)}><option value="">Choose…</option>{job.destinations.map((d) => <option key={d.id} value={d.id}>{d.name}{d.id === job.suggested ? ' (suggested)' : ''}</option>)}</select></Field>
        {target && !target.storesFile && <>
          <span className="muted">{fromTpl ? 'Filled in from a saved template.' : 'Matched by column name. Change anything that’s wrong.'}</span>
          <div className="rows">{target.fields.map((f) => (
            <div className="row" key={f.key}><span className="main"><span className="title">{f.label}{f.required ? ' *' : ''}</span></span>
              <select className="input" aria-label={`Column for ${f.label}`} value={mapping[f.key] || ''} onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value })} style={{ borderColor: mapping[f.key] ? 'var(--accent)' : undefined }}><option value="">Leave empty</option>{job.fields.map((s) => <option key={s} value={s}>{s}</option>)}</select></div>
          ))}</div>
        </>}
        {target?.storesFile && <p className="muted" style={{ margin: 0 }}>The file{job.archive ? 's' : ''} will be stored in the Document Vault{job.text ? ', with the text indexed for search' : ''}.</p>}
      </Step>}
      {job && dest && check && <Step n="4" title="Check and import" sub={`${check.ready} ready · ${check.errors} with errors · ${check.warnings} warnings`}>
        {check.issues.length > 0 && <div className="rows">{check.issues.slice(0, 12).map((i, k) => <span key={k} style={{ color: i.kind === 'error' ? 'var(--danger)' : 'var(--warn-fg)', fontSize: 13 }}>{i.kind === 'error' ? '✕' : '!'} Row {i.row}: {i.text}</span>)}{check.issues.length > 12 && <span className="muted">…and {check.issues.length - 12} more</span>}</div>}
        {check.errors > 0 && <Tabs label="Rows with errors" value={skip ? 'skip' : 'all'} onChange={(v) => setSkip(v === 'skip')} items={[{ id: 'skip', name: 'Skip rows with errors' }, { id: 'all', name: 'Stop if there are errors' }]} />}
        {target && !target.storesFile && <label className="check"><input type="checkbox" checked={tpl} onChange={(e) => setTpl(e.target.checked)} />Save this mapping as a template for next time</label>}
        <div><button className="btn primary" disabled={busy || !check.ready} onClick={commit}>Import {check.ready} {check.ready === 1 ? 'record' : 'records'}</button></div>
      </Step>}
    </>
  );
}

export function ImportFormats({ page }) {
  const [formats] = useLoad(() => api.get('/api/import/formats'));
  if (!formats) return <Loading />;
  const how = { parse: 'Read directly', office: 'Converted with LibreOffice', ocr: 'Text recognition (OCR)', store: 'Stored as is' };
  return (
    <>
      <Hero eyebrow="Admin · Supported formats" title={page.title} sub={page.sub}><Link className="btn primary" to="/admin/imp">Import a file</Link></Hero>
      <Card title="Formats" sub={`${formats.length} formats · ${formats.reduce((n, f) => n + f.exts.length, 0)} extensions`}>
        <DataTable data={{ columns: [{ key: 'name', label: 'Format' }, { key: 'exts', label: 'Extensions' }, { key: 'family', label: 'Family' }, { key: 'use', label: 'Used for' }, { key: 'read', label: 'How it’s read', type: 'status' }],
          rows: formats.map((f) => ({ ...f, exts: f.exts.map((e) => '.' + e).join(', ') || 'Found by content' })), status: 'read', statusLabels: how }} />
      </Card>
    </>
  );
}
