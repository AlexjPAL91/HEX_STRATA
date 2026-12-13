// Monitoring › Search and logs: one search box over everything Hex keeps, saved searches (charted, and able to alert),
// error messages never seen before, the busiest users, apps and addresses, and the archive.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, Field, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';

export const KIND = { logs: ['Logs', 'var(--c1)'], events: ['Events', 'var(--c7)'], incidents: ['Incidents', 'var(--lv-bad)'], queries: ['Queries', 'var(--c2)'], security: ['Security', 'var(--c3)'], schema: ['Structure', 'var(--c5)'], jobs: ['Jobs', 'var(--c4)'] };
const LEVEL_TONE = { PANIC: 'bad', FATAL: 'bad', ERROR: 'bad', critical: 'bad', failed: 'bad', WARNING: 'warn', warning: 'warn', SLOW: 'info', running: 'info' };
export const when = (d) => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
export const ago = (d) => { const s = (Date.now() - new Date(d)) / 1000; return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`; };

/** Stacked bars over time, one colour per kind. */
export function StackBars({ data, keys, colours, height = 110, label }) {
  if (!data?.length) return <p className="muted" style={{ margin: 0 }}>Nothing in this range.</p>;
  const W = 720, H = height, B = 18, max = Math.max(1, ...data.map((d) => keys.reduce((a, k) => a + (d[k] || 0), 0)));
  const bw = Math.max(2, (W / data.length) - 2);
  return (
    <svg className="ops-bars" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      {data.map((d, i) => {
        let y = H - B;
        return <g key={i}>{keys.map((k) => { const h = ((d[k] || 0) / max) * (H - B - 6); y -= h; return h > 0 ? <rect key={k} x={i * (W / data.length) + 1} y={y} width={bw} height={h} rx="1.5" fill={colours[k]}><title>{`${when(d.at)}: ${d[k]} ${k}`}</title></rect> : null; })}</g>;
      })}
      <text x="0" y={H - 4} className="ops-axis">{when(data[0].at)}</text>
      <text x={W} y={H - 4} textAnchor="end" className="ops-axis">{when(data[data.length - 1].at)}</text>
    </svg>
  );
}
/** One horizontal bar per row, scaled to the largest. */
export function HBars({ rows, value, label, sub, colour = 'var(--c1)', empty = 'Nothing yet.' }) {
  if (!rows.length) return <p className="muted" style={{ margin: 0 }}>{empty}</p>;
  const max = Math.max(1, ...rows.map(value));
  return <ul className="ops-hbars">{rows.map((r, i) => <li key={i}><span className="ops-hb-label">{label(r)}</span><span className="ops-hb-track"><i style={{ width: `${(100 * value(r)) / max}%`, background: colour }} /></span><span className="ops-hb-sub">{sub(r)}</span></li>)}</ul>;
}

export function MonitorSearch({ page }) {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'search';
  const [meta] = useLoad(() => api.get('/api/monitor/meta'), []);
  if (!meta) return <Loading />;
  const role = meta.role, deep = ['analyst', 'dba'].includes(role);
  const set = (t, extra = {}) => setParams({ tab: t, ...extra });
  return (
    <>
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub} />
      <Tabs label="Search and logs" value={tab} onChange={(t) => set(t)} items={[{ id: 'search', name: 'Search' }, { id: 'saved', name: 'Saved searches' }, ...(deep ? [{ id: 'new', name: 'New errors' }, { id: 'talkers', name: 'Top talkers' }] : []), { id: 'archive', name: 'Archive' }]} />
      {tab === 'search' && <SearchTab params={params} setParams={setParams} role={role} />}
      {tab === 'saved' && <SavedTab role={role} run={(q) => set('search', { q })} />}
      {tab === 'new' && deep && <NewErrors />}
      {tab === 'talkers' && deep && <Talkers />}
      {tab === 'archive' && <ArchiveTab deep={deep} admin={meta.keySource !== undefined} />}
    </>
  );
}

function SearchTab({ params, setParams, role }) {
  const q = params.get('q') || '', range = params.get('range') || '24h', kind = params.get('kind') || '';
  const [text, setText] = useState(q);
  const [msg, setMsg] = useState(null);
  const [shown, setShown] = useState(40);
  useEffect(() => { setText(q); setShown(40); }, [q, range, kind]);
  const [r, , err] = useLoad(() => api.get(`/api/search?q=${encodeURIComponent(q)}&range=${range}${kind ? `&kind=${kind}` : ''}`), [q, range, kind]);
  const go = (e) => { e.preventDefault(); setParams({ tab: 'search', q: text, range, ...(kind ? { kind } : {}) }); };
  const save = async () => {
    const name = window.prompt('Name this search', q.slice(0, 60));
    if (!name) return;
    await api.post('/api/searches', { name, q, shared: false });
    setMsg('Saved. Find it under Saved searches, where you can share it, chart it or (DBAs) make it alert.');
  };
  const keys = Object.keys(KIND).filter((k) => r?.counts?.[k] !== undefined);
  return (
    <>
      <form className="ops-search" onSubmit={go} role="search">
        <label className="ops-search-box"><Icon name="search" size={18} /><input aria-label="Search" value={text} onChange={(e) => setText(e.target.value)} placeholder={'deadlock db:gtp level:ERROR "would be truncated" -warmup'} /></label>
        <select aria-label="Range" value={range} onChange={(e) => setParams({ tab: 'search', q, range: e.target.value })}>{['1h', '6h', '24h', '7d', '14d', '30d'].map((x) => <option key={x} value={x}>{{ '1h': 'Last hour', '6h': 'Last 6 hours', '24h': 'Last 24 hours', '7d': 'Last 7 days', '14d': 'Last 14 days', '30d': 'Last 30 days' }[x]}</option>)}</select>
        <button className="btn primary">Search</button>
        {q && <button type="button" className="btn" onClick={save}><Icon name="plus" size={16} />Save</button>}
      </form>
      <p className="muted ops-help">Every word must appear. <code>"a phrase"</code> · <code>-word</code> leaves it out · <code>db:name</code> · <code>level:ERROR</code> · <code>user:</code> · <code>app:</code> · <code>kind:logs</code> (events, incidents, queries, security, schema, jobs). Older than {r?.archive ? 'the retention period' : 'two weeks'}? Search the archive.</p>
      {msg && <Notice kind="ok">{msg}</Notice>}
      {err && <Notice kind="error">{err.message}</Notice>}
      {!r ? <Loading /> : <>
        <div className="ops-kinds">
          <button type="button" className={`ops-kind ${!kind ? 'on' : ''}`} onClick={() => setParams({ tab: 'search', q, range })}><strong>{r.total.toLocaleString('en-US')}</strong> all</button>
          {keys.map((k) => <button type="button" key={k} className={`ops-kind ${kind === k ? 'on' : ''}`} onClick={() => setParams({ tab: 'search', q, range, kind: k })}><i style={{ background: KIND[k][1] }} /><strong>{r.counts[k].toLocaleString('en-US')}</strong> {KIND[k][0].toLowerCase()}</button>)}
          {role === 'viewer' && <span className="muted">Query text is for analysts and DBAs.</span>}
        </div>
        <Card title="Over time" sub={`${r.step >= 86400 ? 'per day' : r.step >= 3600 ? `per ${r.step / 3600} h` : `per ${r.step / 60} min`}`}>
          <StackBars data={r.histogram} keys={keys} colours={Object.fromEntries(keys.map((k) => [k, KIND[k][1]]))} label={`${r.total} matches over time`} />
        </Card>
        <Card title={`Newest ${Math.min(r.items.length, 200)} of ${r.total.toLocaleString('en-US')}`}>
          {!r.items.length ? <p className="muted" style={{ margin: 0 }}>Nothing matches. Try fewer words or a longer range.</p> :
            <><ol className="ops-results">{r.items.slice(0, shown).map((x, i) => (
              <li key={`${x.kind}-${x.id}-${i}`}>
                <span className="ops-r-when" title={new Date(x.at).toLocaleString()}>{when(x.at)}</span>
                <span className="ops-r-kind" style={{ '--k': KIND[x.kind][1] }}>{KIND[x.kind][0]}</span>
                <div className="ops-r-body">
                  <div className="ops-r-top">{x.db && <Link className="link" to={`/hex/monDb/${x.targetId}`}>{x.db}</Link>}{x.level && <span className={`pill ${LEVEL_TONE[x.level] || 'neutral'}`}>{x.level}</span>}{x.user && <span className="muted">{x.user}</span>}{x.app && <span className="muted">· {x.app}</span>}{x.durationMs ? <span className="muted">· {(x.durationMs / 1000).toFixed(1)} s</span> : null}</div>
                  <Link className="ops-r-title" to={x.link}>{x.title}</Link>
                  {x.text && <div className="ops-r-text">{x.text}</div>}
                </div>
              </li>))}</ol>
            {r.items.length > shown && <button className="btn small" onClick={() => setShown(shown + 80)}>Show more ({r.items.length - shown} more of the newest {r.items.length})</button>}</>}
        </Card>
      </>}
    </>
  );
}

function SavedTab({ role, run }) {
  const [list, reload, err] = useLoad(() => api.get('/api/searches'), []);
  const [edit, setEdit] = useState(null);
  const [msg, setMsg] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!list) return <Loading />;
  const share = async (s) => { await api.put(`/api/searches/${s.id}`, { name: s.name, q: s.q, shared: !s.shared }); reload(); };
  const del = async (s) => { if (!window.confirm(`Delete “${s.name}”${s.alert ? ' and its alert rule' : ''}?`)) return; await api.del(`/api/searches/${s.id}`); reload(); };
  const saveAlert = async (e) => {
    e.preventDefault();
    try { await api.put(`/api/searches/${edit.id}/alert`, { on: edit.on, threshold: Number(edit.threshold), windowSec: Number(edit.windowMin) * 60, severity: edit.severity }); setMsg(edit.on ? `“${edit.name}” now alerts.` : `“${edit.name}” no longer alerts.`); setEdit(null); reload(); }
    catch (x) { setMsg(x.message); }
  };
  return (
    <>
      <Notice kind="ok">{msg}</Notice>
      {!list.length ? <Card><p className="muted" style={{ margin: 0 }}>No saved searches yet. Search, then choose Save.</p></Card> :
        <div className="ops-saved">{list.map((s) => (
          <article key={s.id} className="ops-saved-card">
            <header><strong>{s.name}</strong>{s.shared ? <span className="pill info">Shared</span> : <span className="pill neutral">Just you</span>}{s.alert?.enabled && <span className="pill warn"><Icon name="bell" size={12} /> Alerts over {s.alert.threshold} in {Math.round(s.alert.windowSec / 60)} min</span>}</header>
            <code className="ops-q">{s.q}</code>
            <StackBars data={s.week.histogram} keys={Object.keys(KIND)} colours={Object.fromEntries(Object.entries(KIND).map(([k, v]) => [k, v[1]]))} height={70} label={`${s.week.total} matches in the last week`} />
            <div className="ops-saved-foot"><span className="muted">{s.week.total.toLocaleString('en-US')} in the last 7 days{!s.mine ? ` · saved by ${s.owner}` : ''}</span>
              <span className="ops-actions"><button className="btn small" onClick={() => run(s.q)}>Search</button>
                {s.mine && <button className="btn small" onClick={() => share(s)}>{s.shared ? 'Stop sharing' : 'Share'}</button>}
                {role === 'dba' && <button className="btn small" onClick={() => setEdit({ id: s.id, name: s.name, on: true, threshold: s.alert?.threshold ?? 0, windowMin: Math.round((s.alert?.windowSec || 300) / 60), severity: s.alert?.severity || 'warning' })}><Icon name="bell" size={14} />Alert…</button>}
                {(s.mine || role === 'dba') && <button className="btn small danger" onClick={() => del(s)}>Delete</button>}</span></div>
            {edit?.id === s.id && <form className="ops-inline-form" onSubmit={saveAlert}>
              <label><input type="checkbox" checked={edit.on} onChange={(e) => setEdit({ ...edit, on: e.target.checked })} /> Alert when it matches</label>
              <Field label="More than"><input type="number" min="0" value={edit.threshold} onChange={(e) => setEdit({ ...edit, threshold: e.target.value })} /></Field>
              <Field label="Lines in (minutes)"><input type="number" min="1" max="1440" value={edit.windowMin} onChange={(e) => setEdit({ ...edit, windowMin: e.target.value })} /></Field>
              <Field label="Severity"><select value={edit.severity} onChange={(e) => setEdit({ ...edit, severity: e.target.value })}><option value="warning">Warning</option><option value="critical">Critical</option><option value="info">Info</option></select></Field>
              <button className="btn primary small">Save</button><button type="button" className="btn small" onClick={() => setEdit(null)}>Cancel</button>
            </form>}
          </article>))}</div>}
    </>
  );
}

function NewErrors() {
  const [days, setDays] = useState(7);
  const [list, reload, err] = useLoad(() => api.get(`/api/logs/patterns?days=${days}`), [days]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!list) return <Loading />;
  const fresh = list.filter((p) => p.isNew);
  const mark = async (p, known = true) => { await api.post('/api/logs/patterns/known', { targetId: p.targetId, fp: p.fp, known }); reload(); };
  const span = 7 * 86400e3;
  return (
    <>
      <Stats items={[{ k: 'NEW ERRORS', v: fresh.length, s: 'never seen on that database before, in the last 7 days' }, { k: 'KINDS OF MESSAGE', v: list.length, s: `seen in the last ${days} days` },
        { k: 'MARKED KNOWN', v: list.filter((p) => p.knownBy).length, s: 'no longer alert' }]} />
      <Card title="Error messages never seen before" sub="Hex learns each database’s usual messages over its first day; after that, an error it has never seen opens an incident for an hour, unless someone marks it as known."
        end={<select aria-label="Days" value={days} onChange={(e) => setDays(Number(e.target.value))}>{[1, 7, 30].map((d) => <option key={d} value={d}>{d === 1 ? 'Last day' : `Last ${d} days`}</option>)}</select>}>
        {!list.length ? <p className="muted" style={{ margin: 0 }}>No log lines yet. Logs come from Hex agents.</p> :
          <ul className="ops-patterns">{list.slice(0, 120).map((p) => (
            <li key={`${p.targetId}|${p.fp}`} className={p.isNew ? 'new' : ''}>
              <div className="ops-p-top">{p.isNew && <span className="pill bad">New</span>}<span className={`pill ${LEVEL_TONE[p.level] || 'neutral'}`}>{p.level}</span><Link className="link" to={`/hex/monDb/${p.targetId}?tab=logs`}>{p.db}</Link>
                <span className="muted">first seen {ago(p.firstSeen)} · {p.seen.toLocaleString('en-US')}× · last {ago(p.lastSeen)}</span></div>
              <code className="ops-p-msg">{p.sample}</code>
              <div className="ops-p-life" aria-hidden="true"><i style={{ left: `${Math.max(0, 100 - (100 * (Date.now() - new Date(p.firstSeen))) / span)}%`, right: `${Math.max(0, (100 * (Date.now() - new Date(p.lastSeen))) / span)}%` }} /></div>
              <div className="ops-p-foot">{p.knownBy ? <span className="muted">Marked as known by {p.knownBy} · <button className="linkish" onClick={() => mark(p, false)}>undo</button></span>
                : (p.isNew || ['ERROR', 'FATAL', 'PANIC'].includes(p.level)) && <button className="btn small" onClick={() => mark(p)}><Icon name="check" size={14} />Mark as known</button>}
                <Link className="link" to={`/hex/search?tab=search&q=${encodeURIComponent(`db:${p.db} "${p.sample.replace(/["'].*$/, '').slice(0, 50).trim()}"`)}&range=7d`}>Search for it →</Link></div>
            </li>))}</ul>}
      </Card>
    </>
  );
}

function Talkers() {
  const [hours, setHours] = useState(24);
  const [r, , err] = useLoad(() => api.get(`/api/logs/talkers?hours=${hours}`), [hours]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const pick = <select aria-label="Hours" value={hours} onChange={(e) => setHours(Number(e.target.value))}>{[1, 24, 168].map((h) => <option key={h} value={h}>{h === 1 ? 'Last hour' : h === 24 ? 'Last 24 hours' : 'Last 7 days'}</option>)}</select>;
  const sub = (x) => [x.lines ? `${x.lines.toLocaleString('en-US')} log lines` : null, x.errors ? `${x.errors} errors` : null, x.slowSec ? `${x.slowSec} s slow` : null, x.sessions ? `${x.sessions} sessions now${x.active ? ` (${x.active} active)` : ''}` : null].filter(Boolean).join(' · ');
  return (
    <div className="grid2">
      <Card title="Users" sub="Log lines they caused, and their sessions now" end={pick}><HBars rows={r.users} value={(x) => x.lines + x.sessions * 50} label={(x) => x.name} sub={sub} colour="var(--c1)" /></Card>
      <Card title="Applications"><HBars rows={r.apps} value={(x) => x.lines + x.sessions * 50} label={(x) => x.name} sub={sub} colour="var(--c2)" /></Card>
      <Card title="Client addresses" sub="Sessions now; first seen from the security signals"><HBars rows={r.clients} value={(x) => x.sessions} label={(x) => x.name} sub={(x) => `${x.sessions} sessions${x.active ? `, ${x.active} active` : ''} · ${x.dbs} ${x.dbs === 1 ? 'database' : 'databases'}${x.firstSeen ? ` · first seen ${ago(x.firstSeen)}` : ''}`} colour="var(--c3)" /></Card>
    </div>
  );
}

const bytes = (n) => { const k = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, x = Number(n); while (x >= 1024 && i < 4) { x /= 1024; i++; } return `${x.toFixed(x < 10 && i ? 1 : 0)} ${k[i]}`; };
function ArchiveTab({ deep, admin }) {
  const [s, reload, err] = useLoad(() => api.get('/api/archive'), []);
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ q: '', from: '', to: '' });
  const [res, setRes] = useState(null);
  const [busy, setBusy] = useState(false);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!s) return <Loading />;
  const L = s.kinds.logs, P = s.kinds.points;
  const run = async (e) => { e.preventDefault(); setBusy(true); try { setRes(await api.get(`/api/search/archive?q=${encodeURIComponent(f.q)}&from=${f.from || L?.first?.slice(0, 10) || today}&to=${f.to || L?.last?.slice(0, 10) || today}`)); } catch (x) { setRes({ error: x.message }); } setBusy(false); };
  const toggle = async () => { await api.put('/api/archive/settings', { enabled: !s.settings.enabled, keepDays: s.settings.keepDays }); reload(); };
  return (
    <>
      <Stats items={[{ k: 'ARCHIVE', v: s.settings.enabled ? 'On' : 'Off', s: `kept ${Math.round(s.settings.keepDays / 365)} years · ${{ folder: 'in a folder', s3: 'in an S3-compatible bucket', database: 'compressed in the database' }[s.storage]}` },
        { k: 'LOG DAYS', v: L?.days || 0, s: L ? `${L.rows.toLocaleString('en-US')} lines · ${bytes(L.bytes)}` : 'none yet' }, { k: 'READING DAYS', v: P?.days || 0, s: P ? `${P.rows.toLocaleString('en-US')} readings · ${bytes(P.bytes)}` : 'none yet' },
        { k: 'RANGE', v: L ? `${new Date(L.first).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${new Date(L.last).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : '—', s: 'of archived logs' }]} />
      <Card title="How it works" end={admin && <button className="btn small" onClick={toggle}>{s.settings.enabled ? 'Turn the archive off' : 'Turn the archive on'}</button>}>
        <p style={{ margin: 0 }}>Before Hex removes logs and readings older than its retention period, it writes each whole day to cheap storage as one compressed file. Nothing is removed until its day is safely archived. Search archived logs a month at a time below; archived readings can be charted again from a database’s page.</p>
      </Card>
      {deep ? <Card title="Search the archive">
        <form className="ops-search" onSubmit={run}>
          <label className="ops-search-box"><Icon name="search" size={18} /><input aria-label="Search the archive" value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} placeholder="db:gtp level:ERROR deadlock" /></label>
          <input type="date" aria-label="From" value={f.from || L?.first?.slice(0, 10) || ''} onChange={(e) => setF({ ...f, from: e.target.value })} />
          <input type="date" aria-label="To" value={f.to || L?.last?.slice(0, 10) || ''} onChange={(e) => setF({ ...f, to: e.target.value })} />
          <button className="btn primary" disabled={busy}>{busy ? 'Reading…' : 'Search'}</button>
        </form>
        {res?.error && <Notice kind="error">{res.error}</Notice>}
        {res && !res.error && <>
          <p className="muted" style={{ margin: 0 }}>{res.total.toLocaleString('en-US')} matches in {res.scanned.toLocaleString('en-US')} archived lines over {res.days} {res.days === 1 ? 'day' : 'days'}.</p>
          <ol className="ops-results">{res.items.slice(0, 200).map((x, i) => <li key={i}><span className="ops-r-when">{when(x.at)}</span><span className="ops-r-kind" style={{ '--k': KIND.logs[1] }}>Archived</span>
            <div className="ops-r-body"><div className="ops-r-top"><strong>{x.db}</strong><span className={`pill ${LEVEL_TONE[x.level] || 'neutral'}`}>{x.level}</span>{x.user && <span className="muted">{x.user}</span>}</div><div className="ops-r-title">{x.title}</div>{x.text && <div className="ops-r-text">{x.text}</div>}</div></li>)}</ol>
        </>}
      </Card> : <Notice>Searching the archive is for analysts and DBAs.</Notice>}
    </>
  );
}
