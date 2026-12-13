// Find and fix faster: one database's index advisor, vacuum and bloat, plan changes, deadlocks and waits per query.
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { dateTime } from '../../format.js';
import { PlanTree, fmtUnit, WAIT_COLOURS, WaitLegend } from './charts.jsx';
import { FixButton } from './Automate.jsx';
import { DexText, askDex } from '../../dex.jsx';

const TABS = [{ id: 'indexes', name: 'Index advisor' }, { id: 'vacuum', name: 'Vacuum and bloat' }, { id: 'plans', name: 'Plan changes' }, { id: 'deadlocks', name: 'Deadlocks' }, { id: 'waits', name: 'Waits per query' }];
const bytes = (b) => fmtUnit('bytes', b);
const n = (v) => Number(v || 0).toLocaleString('en-US');
const ago = (v) => { if (!v) return 'never'; const s = (Date.now() - new Date(v).getTime()) / 1000; return s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`; };

export function MonitorTuning({ page }) {
  const qs = new URLSearchParams(window.location.search);
  const nav = useNavigate();
  const [targets] = useLoad(() => api.get('/api/monitor/targets'));
  const meta = useLoad(() => api.get('/api/monitor/meta'))[0];
  const [db, setDb] = useState(qs.get('db') || ''), [tab, setTab] = useState(qs.get('tab') || 'indexes');
  useEffect(() => { if (!db && targets?.length) setDb(String((targets.find((t) => t.name === 'billing-pg') || targets[0]).id)); }, [targets, db]);
  useEffect(() => { if (db) nav(`/hex/tuning?db=${db}&tab=${tab}`, { replace: true }); }, [db, tab]);
  if (!targets || !meta) return <Loading />;
  if (meta.role === 'viewer') return <><Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub} /><Notice>Tuning shows query text and table names, so it’s for Hex analysts and DBAs.</Notice></>;
  const t = targets.find((x) => String(x.id) === db);
  return (
    <>
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub}>
        <select className="input" value={db} onChange={(e) => setDb(e.target.value)} aria-label="Database" style={{ minWidth: 200 }}>{targets.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
        {t && <button className="btn" onClick={() => askDex(`Tune ${t.name}`)}><Icon name="spark" size={16} />Ask Dex</button>}
      </Hero>
      <Tabs label="Sections" value={tab} onChange={setTab} items={TABS} />
      {t && tab === 'indexes' && <Indexes t={t} />}
      {t && tab === 'vacuum' && <Vacuum t={t} />}
      {t && tab === 'plans' && <Plans t={t} />}
      {t && tab === 'deadlocks' && <Deadlocks t={t} />}
      {t && tab === 'waits' && <Waits t={t} />}
    </>
  );
}

function useTuning(t, kind, extra = '') { return useLoad(() => api.get(`/api/monitor/targets/${t.id}/tuning/${kind}${extra}`), [t.id, kind, extra]); }

function Indexes({ t }) {
  const [r, , err] = useTuning(t, 'indexes');
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  if (!r.totals.indexes) return <Notice>Hex reads each database’s tables and indexes every 10 minutes; {t.name} hasn’t been read yet.</Notice>;
  return (
    <>
      <Stats items={[{ k: 'TO ADD', v: r.missing.length, s: 'from the plans of slow queries' }, { k: 'UNUSED', v: r.unused.length, s: `${bytes(r.totals.unusedBytes)} that every write still updates` },
        { k: 'DUPLICATE', v: r.duplicate.length, s: 'covered by another index' }, { k: 'INDEXES', v: r.totals.indexes, s: r.statsReset ? `use counted since ${new Date(r.statsReset).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : '' }]} />
      <Card title="Indexes to add" sub="Queries that read a whole table to find a few rows. Built concurrently, so writes carry on.">
        {r.missing.map((m) => <div key={`${m.table}:${m.columns.join()}`} className="tn-item">
          {m.sql && <pre className="hx-code">{m.sql}</pre>}<p>{m.why}</p>
          {m.queries.length > 0 && <p className="muted tn-q">For: {m.queries.map((q) => <code key={q.id}>{q.query.slice(0, 110)}{q.query.length > 110 ? '…' : ''}</code>)}</p>}
          <FixButton targetId={t.id} preset={{ kind: 'create_index', params: { table: m.table, columns: m.columns, ...(m.schema !== 'public' ? { schema: m.schema } : {}) }, reason: m.why }} label="Ask to create it" /></div>)}
        {!r.missing.length && <p className="muted">None found in the plans Hex holds. Open a query’s plan (Queries tab) to add it to what Hex checks.</p>}
        {r.scanned.length > 0 && <><div className="ag-label" style={{ marginTop: 14 }}>Tables read mostly by full scans</div>
          <ul className="ag-does">{r.scanned.map((s) => <li key={s.table}><Icon name="database" size={15} /><span><strong>{s.table}</strong>: {s.why}</span></li>)}</ul></>}
      </Card>
      <div className="grid2" style={{ alignItems: 'start' }}>
        <Card title="Unused indexes" sub="Never used since statistics were reset; keys and unique indexes are never listed">
          <div className="table-wrap"><table className="data"><thead><tr><th>Index</th><th style={{ textAlign: 'right' }}>Size</th><th /></tr></thead>
            <tbody>{r.unused.map((i) => <tr key={i.name}><td><strong>{i.name}</strong><div className="muted" style={{ fontSize: 12 }}>on {i.table}</div></td><td style={{ textAlign: 'right' }}>{bytes(i.size)}</td>
              <td style={{ textAlign: 'right' }}><FixButton targetId={t.id} preset={{ kind: 'drop_index', params: { name: i.name, table: i.table, ...(i.schema && i.schema !== 'public' ? { schema: i.schema } : {}) }, reason: i.why }} label="Ask to drop" /></td></tr>)}
              {!r.unused.length && <tr><td colSpan={3} className="muted">Every index is used.</td></tr>}</tbody></table></div>
        </Card>
        <Card title="Duplicate indexes" sub="Another index starts with the same columns">
          <div className="table-wrap"><table className="data"><thead><tr><th>Index</th><th>Covered by</th><th /></tr></thead>
            <tbody>{r.duplicate.map((i) => <tr key={i.name}><td><strong>{i.name}</strong><div className="muted" style={{ fontSize: 12 }}>{bytes(i.size)} on {i.table}</div></td><td>{i.coveredBy}</td>
              <td style={{ textAlign: 'right' }}><FixButton targetId={t.id} preset={{ kind: 'drop_index', params: { name: i.name, table: i.table, ...(i.schema && i.schema !== 'public' ? { schema: i.schema } : {}) }, reason: i.why }} label="Ask to drop" /></td></tr>)}
              {!r.duplicate.length && <tr><td colSpan={3} className="muted">No duplicates.</td></tr>}</tbody></table></div>
        </Card>
      </div>
    </>
  );
}

function Vacuum({ t }) {
  const [r, , err] = useTuning(t, 'vacuum');
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const max = Math.max(1, ...r.items.map((x) => x.live + x.dead));
  return (
    <>
      <Stats items={[{ k: 'NEED ATTENTION', v: r.totals.flagged, s: `of ${r.totals.tables} tables` }, { k: 'DEAD ROW SPACE', v: bytes(r.totals.wasteBytes), s: 'reusable once vacuumed' }, { k: 'READ', v: r.at ? ago(r.at) : '—', s: 'every 10 minutes' }]} />
      <Card title="Tables" sub="Live rows (dark) and dead rows (light) to scale; dead rows waste space and slow scans until vacuumed">
        <div className="table-wrap"><table className="data vc-table"><thead><tr><th>Table</th><th style={{ width: '32%' }}>Rows</th><th style={{ textAlign: 'right' }}>Dead</th><th>Vacuumed</th><th>Size</th><th>Needs</th><th /></tr></thead>
          <tbody>{r.items.map((x) => <tr key={x.schema + x.name}>
            <td><strong>{x.name}</strong>{x.schema !== 'public' && <span className="muted"> · {x.schema}</span>}</td>
            <td><div className="vc-bar" role="img" aria-label={`${n(x.live)} live rows, ${n(x.dead)} dead`}><i style={{ width: `${(100 * x.live) / max}%` }} /><b style={{ width: `${(100 * x.dead) / max}%` }} /></div><span className="muted" style={{ fontSize: 12 }}>{n(x.live)} live</span></td>
            <td style={{ textAlign: 'right' }}>{Math.round(x.deadPct)}%</td><td>{ago(x.vacuumed)}</td><td>{bytes(x.size)}</td>
            <td>{x.flags.map((f) => <span key={f.text} className={`pill ${f.level}`} style={{ margin: '0 4px 4px 0' }}>{f.text}</span>)}{!x.flags.length && <span className="muted">—</span>}</td>
            <td style={{ textAlign: 'right' }}>{x.fix && <FixButton targetId={t.id} preset={{ kind: x.fix, params: { table: x.name, ...(x.schema !== 'public' ? { schema: x.schema } : {}) }, reason: `${x.name}: ${x.flags.map((f) => f.text).join(', ')}` }} label={x.fix === 'vacuum' ? 'Ask to vacuum' : 'Ask to analyze'} />}</td></tr>)}</tbody></table></div>
      </Card>
    </>
  );
}

function Plans({ t }) {
  const [r, , err] = useTuning(t, 'plans');
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  if (!r.items.length) return <Notice>No plan changes on {t.name}. Every hour Hex re-plans the five queries using the most time on databases it connects to directly, and notes any plan that changed.</Notice>;
  return r.items.map((c) => (
    <Card key={c.id} title={c.slower > 1.5 ? `Plan changed, ${c.slower.toFixed(1)}× slower` : c.slower && c.slower < 0.8 ? `Plan changed, ${(1 / c.slower).toFixed(1)}× faster` : 'Plan changed'} sub={`${dateTime(c.at)} · ${c.beforeMs != null ? `${fmtUnit('ms', c.beforeMs)} a call before, ${fmtUnit('ms', c.afterMs)} after` : ''}`}
      end={<button className="btn small" onClick={() => askDex(`Tune ${t.name}`)}><Icon name="spark" size={14} />Ask Dex</button>}>
      <pre className="hx-code">{c.query}</pre>
      {c.advice?.advice?.length > 0 && <div className="tn-advice"><div className="ag-label">What the new plan does</div><DexText text={c.advice.advice.map((a) => `- ${a}`).join('\n')} />
        {c.advice.indexes.map((ix) => <div key={ix.sql} className="tabs" style={{ marginTop: 6 }}><code>{ix.sql}</code><FixButton targetId={t.id} preset={{ kind: 'create_index', params: { table: ix.table, columns: ix.columns }, reason: `Plan change: ${ix.table} is read in full` }} label="Ask to create it" /></div>)}</div>}
      <div className="grid2" style={{ alignItems: 'start' }}>
        <div><div className="ag-label">Before</div>{c.oldPlan ? <PlanTree plan={c.oldPlan} /> : <p className="muted">Not kept.</p>}</div>
        <div><div className="ag-label">After</div><PlanTree plan={c.newPlan} /></div>
      </div>
    </Card>
  ));
}

/** Who waited for whom: each process a node, each wait an arrow to the process holding the lock. */
function DeadlockGraph({ procs }) {
  const W = 520, H = 220, cx = W / 2, cy = H / 2, R = 78;
  const pos = Object.fromEntries(procs.map((p, i) => { const a = (2 * Math.PI * i) / procs.length - Math.PI; return [p.pid, [cx + (procs.length === 2 ? (i ? 150 : -150) : R * 2 * Math.cos(a)), cy + (procs.length === 2 ? 0 : R * Math.sin(a))]]; }));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" style={{ maxWidth: W }} role="img" aria-label={procs.map((p) => `Process ${p.pid} waits for ${p.lock || 'a lock'} held by ${p.blockedBy}`).join('. ')}>
      <defs><marker id="dlh" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" fill="var(--lv-bad)" /></marker></defs>
      {procs.filter((p) => pos[p.blockedBy]).map((p, i) => {
        const [x1, y1] = pos[p.pid], [x2, y2] = pos[p.blockedBy], bend = (i % 2 ? -1 : 1) * 46;
        const mx = (x1 + x2) / 2 + (y2 - y1 ? bend : 0), my = (y1 + y2) / 2 + (y2 - y1 ? 0 : bend);
        const sh = (x, y, tx, ty) => { const d = Math.hypot(tx - x, ty - y) || 1; return [x + ((tx - x) * 36) / d, y + ((ty - y) * 36) / d]; };
        const [sx, sy] = sh(x1, y1, mx, my), [ex, ey] = sh(x2, y2, mx, my);
        return <g key={p.pid}><path d={`M${sx},${sy} Q${mx},${my} ${ex},${ey}`} fill="none" stroke="var(--lv-bad)" strokeWidth="2" markerEnd="url(#dlh)" />
          <text x={mx} y={my + (bend > 0 ? 16 : -8)} textAnchor="middle" className="dl-label">waits for {p.lock || 'a lock'}</text></g>;
      })}
      {procs.map((p) => { const [x, y] = pos[p.pid]; return <g key={p.pid}><circle cx={x} cy={y} r="34" className="dl-node" /><text x={x} y={y - 2} textAnchor="middle" className="dl-pid">{p.pid}</text><text x={x} y={y + 14} textAnchor="middle" className="dl-sub">process</text></g>; })}
    </svg>
  );
}
function Deadlocks({ t }) {
  const [r, , err] = useTuning(t, 'deadlocks');
  const [pick, setPick] = useState(0);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  if (!r.hasLogs) return <Notice>Deadlock details come from the database’s log, which Hex reads through a Hex agent on its server. {t.name} is checked directly, so Hex only counts its deadlocks (see the Overview charts).</Notice>;
  if (!r.items.length) return <Notice kind="ok">No deadlocks in {t.name}’s log in the last 90 days.</Notice>;
  const d = r.items[pick];
  const same = r.items.filter((x) => x.processes.map((p) => p.query).sort().join('|') === d.processes.map((p) => p.query).sort().join('|')).length;
  return (
    <>
      <Stats items={[{ k: 'LAST 24 HOURS', v: r.items.filter((x) => Date.now() - new Date(x.at) < 86400e3).length, s: 'deadlocks' }, { k: 'LAST 30 DAYS', v: r.daily.reduce((a, x) => a + x.n, 0), s: `on ${r.daily.length} days` }, { k: 'THIS PATTERN', v: same, s: 'with the same statements' }]} />
      <div className="grid2" style={{ alignItems: 'start', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.6fr)' }}>
        <Card title="Deadlocks" sub="Newest first">
          <ul className="dl-list">{r.items.slice(0, 40).map((x, i) => <li key={x.id}><button className={i === pick ? 'on' : ''} onClick={() => setPick(i)} aria-pressed={i === pick}>{dateTime(x.at)}<span className="muted">{x.processes.length} processes</span></button></li>)}</ul>
        </Card>
        <Card title={`Deadlock at ${dateTime(d.at)}`} sub="PostgreSQL ended one transaction so the others could go on">
          <DeadlockGraph procs={d.processes} />
          <div className="table-wrap"><table className="data"><thead><tr><th>Process</th><th>Waited for</th><th>Was running</th></tr></thead>
            <tbody>{d.processes.map((p) => <tr key={p.pid}><td><strong>{p.pid}</strong>{p.pid === d.victim && <div><span className="pill bad">ended</span></div>}</td><td>{p.lock} on {p.waitsFor}<div className="muted" style={{ fontSize: 12 }}>held by {p.blockedBy}</div></td><td><code style={{ fontSize: 12 }}>{p.query || '—'}</code></td></tr>)}</tbody></table></div>
          <p className="muted" style={{ fontSize: 13 }}>Two transactions updating the same rows in opposite orders deadlock. Making every path update tables (and rows) in the same order prevents it.</p>
        </Card>
      </div>
    </>
  );
}

function Waits({ t }) {
  const [hours, setHours] = useState(24);
  const [r, , err] = useTuning(t, 'waits', `?hours=${hours}`);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const waits = ['CPU', 'IO', 'Lock', 'LWLock', 'IPC', 'Client', 'Other'];
  const Bar = ({ s, label }) => <div className="wq-bar" role="img" aria-label={`${label}: ${Object.entries(s || {}).map(([w, v]) => `${w} ${Math.round(v * 100)}%`).join(', ')}`}>
    {waits.filter((w) => s?.[w] > 0).map((w) => <i key={w} style={{ width: `${s[w] * 100}%`, background: WAIT_COLOURS[w] }} title={`${w} ${Math.round(s[w] * 100)}%`} />)}</div>;
  return (
    <Card title="What each query waits on" sub={`The last ${hours} hours against the week before. ${r.shifted ? `${r.shifted} ${r.shifted === 1 ? 'query waits' : 'queries wait'} on something new.` : 'No query’s waits have shifted.'}`}
      end={<Tabs label="Period" value={String(hours)} onChange={(v) => setHours(Number(v))} items={[{ id: '6', name: '6h' }, { id: '24', name: '24h' }, { id: '72', name: '3d' }]} />}>
      <WaitLegend waits={waits} />
      <div className="wq-list">{r.items.map((x) => (
        <div key={x.id || x.query} className={`wq-item ${x.shift ? 'shift' : ''}`}>
          <code className="wq-q">{(x.query || '').slice(0, 160)}</code>
          <div className="wq-rows"><span className="muted">Now</span><Bar s={x.now} label="Now" /><span className="muted">Before</span>{x.before ? <Bar s={x.before} label="Before" /> : <span className="muted" style={{ fontSize: 12 }}>new this period</span>}</div>
          {x.shift && <p className="wq-shift"><Icon name="alert" size={14} /> Waits on <strong>{x.shift.wait}</strong> {Math.round(x.shift.now * 100)}% of the time, up from {Math.round(x.shift.before * 100)}%.{x.shift.wait === 'IO' ? ' Reading more from disk than it used to: check its plan.' : x.shift.wait === 'Lock' ? ' Something is holding locks it needs.' : ''}</p>}
        </div>))}
        {!r.items.length && <p className="muted">No load samples in this period.</p>}</div>
    </Card>
  );
}
