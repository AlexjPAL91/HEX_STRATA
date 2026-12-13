import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { Hero, Card, DataTable, useLoad, Notice, Bars, Field } from '../components/ui.jsx';
import { money, date } from '../format.js';

/** Any page defined by a dataset: hero, the table, and a chart when the page asks for one. */
export default function DatasetPage({ area, page, pageId, heroExtra = null }) {
  const [data, reload, err] = useLoad(() => api.get(`/api/datasets/${page.dataset}`), [page.dataset]);
  const nav = useNavigate();
  const [form, setForm] = useState({}), [msg, setMsg] = useState(null), [adding, setAdding] = useState(false);
  const add = async (e) => { e.preventDefault(); try { await api.post(`/api/datasets/${page.dataset}/rows`, { values: form }); setForm({}); setAdding(false); setMsg({ ok: 'Added.' }); reload(); } catch (x) { setMsg({ err: x.message }); } };
  const setStatus = async (row, v) => { try { await api.patch(`/api/datasets/${page.dataset}/rows/${row.id}`, { values: { [data.status]: v } }); reload(); } catch (x) { setMsg({ err: x.message }); } };
  return (
    <>
      <Hero eyebrow={[area.name, (area.nav || []).find((g) => (g[1] || []).some((it) => (Array.isArray(it) ? it[0] : it) === pageId))?.[0]].filter(Boolean).map((x, i) => (i ? x.charAt(0) + x.slice(1).toLowerCase() : x)).join(' · ')} title={page.title} sub={page.sub}>
        {data?.form && <Link className="btn primary" to={`/forms/${page.dataset}`}>Fill in the form</Link>}
        {data?.canEdit && <button className={`btn ${data?.form ? '' : 'primary'}`} onClick={() => setAdding(!adding)}>{adding ? 'Cancel' : 'Add a row'}</button>}
        {(page.actions || []).map((a) => <Link key={a.label} className="btn" to={a.to}>{a.label}</Link>)}
        <Link className="btn" to="/admin/rpt">Reports</Link>
        {heroExtra}
      </Hero>
      <Notice kind="error">{err?.message}</Notice>
      <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
      {adding && data && <Card title="Add a row"><form className="form-grid" onSubmit={add}>
        {data.columns.filter((c) => !(data.workflow && c.key === data.status)).map((c, i) => <Field key={c.key} label={c.label + (i === 0 ? ' *' : '')}>{c.key === data.status && data.statusOptions?.length
          ? <select value={form[c.key] || ''} onChange={(e) => setForm({ ...form, [c.key]: e.target.value })}><option value="">Choose…</option>{data.statusOptions.map((o) => <option key={o}>{o}</option>)}</select>
          : <input required={i === 0} value={form[c.key] || ''} onChange={(e) => setForm({ ...form, [c.key]: e.target.value })} />}</Field>)}
        <div style={{ alignSelf: 'end' }}><button className="btn primary">Add</button></div></form></Card>}
      {page.chart && data && <Card title="Trend"><Bars items={data.rows.map((r) => ({ name: date(r[page.chart.x]), value: Number(r[page.chart.y]), text: money(r[page.chart.y]) }))} /></Card>}
      <Card title={data?.name} sub={data ? `${data.rows.length} rows` : ''}><DataTable data={data} onStatus={data?.canEdit && !data?.workflow && data?.statusOptions?.length ? setStatus : null} onOpen={data?.editable ? (row) => nav(`/${area.id}/${pageId}/${row.id}`) : null} /></Card>
    </>
  );
}
