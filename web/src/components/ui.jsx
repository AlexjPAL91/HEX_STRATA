import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { cell, label, tone } from '../format.js';

/** Load data and re-load on demand: const [data, reload, error] = useLoad(() => api.get(url), [deps]) */
export function useLoad(fn, deps = []) {
  const [state, setState] = useState({ data: null, error: null });
  const load = useCallback(() => { fn().then((data) => setState({ data, error: null })).catch((error) => setState((s) => ({ data: s.data, error }))); }, deps); // eslint-disable-line
  useEffect(() => { load(); }, [load]);
  return [state.data, load, state.error];
}

export function Hero({ eyebrow, title, sub, children }) {
  return (
    <header className="hero">
      <div className="hero-text">
        <div className="eyebrow">{eyebrow}</div>
        <h1>{title[0]} <em>{title[1]}</em></h1>
        {sub && <p>{sub}</p>}
      </div>
      {children && <div className="hero-actions">{children}</div>}
    </header>
  );
}
export const Stats = ({ items }) => (
  <div className="stats">{items.map((s) => <div className="stat" key={s.k}><div className="k">{s.k}</div><div className="v">{s.v}</div>{s.s && <div className="s">{s.s}</div>}</div>)}</div>
);
export function Tabs({ items, value, onChange, label: aria }) {
  return (
    <div className="tabs" role="group" aria-label={aria}>
      {items.map((t) => (
        <button key={t.id} type="button" className="tab" aria-pressed={t.id === value} onClick={() => onChange(t.id)}>
          {t.name}{t.count !== undefined && <span className="n">{t.count}</span>}
        </button>
      ))}
    </div>
  );
}
export const Pill = ({ status, labels }) => (status ? <span className={`pill ${tone(status)}`}>{label(status, labels)}</span> : null);
export function Card({ title, sub, end, children, id }) {
  return (
    <section className="card" aria-labelledby={id}>
      {(title || end) && <div className="card-head">{title && <h2 id={id}>{title}</h2>}{sub && <span className="sub">{sub}</span>}{end && <span className="end">{end}</span>}</div>}
      {children}
    </section>
  );
}
export const Notice = ({ kind = '', children }) => (children ? <div className={`notice ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div> : null);
export const Field = ({ label: l, hint, children }) => <label className="field">{l}{children}{hint ? <span className="muted" style={{ fontSize: 12, fontWeight: 400 }}>{hint}</span> : null}</label>;
export const Loading = () => <div className="skeleton" aria-label="Loading" />;
export function Bars({ items }) {
  const max = Math.max(1, ...items.map((i) => Math.abs(i.value)));
  return <div className="bars">{items.map((i) => <div className="bar" key={i.name}><span>{i.name}</span><span className="track"><span className="fill" style={{ width: `${(Math.abs(i.value) / max) * 100}%`, display: 'block' }} /></span><strong>{i.text}</strong></div>)}</div>;
}

/** A status shown as a pill; selecting it turns it into a list of the allowed statuses. */
function StatusCell({ value, label: aria, options, labels, onChange }) {
  const [edit, setEdit] = useState(false);
  if (!edit) return <button type="button" className={`pill pill-btn ${tone(value)}`} aria-label={`${aria}: ${value || 'none'}. Change`} onClick={() => setEdit(true)}>{label(value, labels) || '—'}<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="M6 9l6 6 6-6" /></svg></button>;
  return <select className="input" autoFocus aria-label={aria} value={value || ''} onBlur={() => setEdit(false)} onKeyDown={(e) => e.key === 'Escape' && setEdit(false)}
    onChange={(e) => { setEdit(false); if (e.target.value !== value) onChange(e.target.value); }} style={{ height: 30, fontSize: 13, maxWidth: 200 }}>
    {[...new Set([value, ...(options || [])])].filter(Boolean).map((o) => <option key={o} value={o}>{label(o, labels)}</option>)}</select>;
}

/** A dataset as a table, with a filter by status. */
export function DataTable({ data, filterable = true, maxHeight = 560, onStatus = null, onOpen = null }) {
  const [f, setF] = useState('all');
  if (!data) return <Loading />;
  const st = data.status;
  const counts = {};
  if (st) data.rows.forEach((r) => { counts[r[st]] = (counts[r[st]] || 0) + 1; });
  const rows = f === 'all' ? data.rows : data.rows.filter((r) => r[st] === f);
  return (
    <>
      {filterable && st && Object.keys(counts).length > 1 && (
        <Tabs label="Filter" value={f} onChange={setF} items={[{ id: 'all', name: 'All', count: data.rows.length }, ...Object.keys(counts).map((k) => ({ id: k, name: label(k, data.statusLabels), count: counts[k] }))]} />
      )}
      <div className="table-wrap" style={{ maxHeight }}>
        <table className="data">
          <thead><tr>{data.columns.map((c) => <th key={c.key} scope="col">{c.label}</th>)}</tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>{data.columns.map((c, ci) => <td key={c.key} className={['money', 'number', 'percent'].includes(c.type) ? 'num' : ''}>
                {c.type === 'status' ? (onStatus && c.key === data.status ? <StatusCell value={r[c.key]} label={`${c.label} for ${r[data.columns[0].key]}`} options={data.statusOptions} labels={data.statusLabels} onChange={(v) => onStatus(r, v)} /> : <Pill status={r[c.key]} labels={data.statusLabels} />)  : ci === 0 && onOpen ? <a href="#" className="link" onClick={(e) => { e.preventDefault(); onOpen(r); }}>{cell(c, r, data.statusLabels) || 'Open'}</a> : cell(c, r, data.statusLabels)}</td>)}</tr>
            ))}
            {!rows.length && <tr><td colSpan={data.columns.length} className="muted">Nothing here yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
export const More = ({ to, children }) => <Link className="link" to={to}>{children} →</Link>;
