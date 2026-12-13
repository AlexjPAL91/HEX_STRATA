// Problems: related incidents on one database grouped together, with the likely root cause, how they followed from it,
// a timeline and the charts behind them.
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../../api.js';
import { WriteupCard } from './Automate.jsx';
import { Hero, Card, Tabs, Notice, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { dateTime } from '../../format.js';
import { LineChart, LoadChart, WaitLegend, fmtUnit } from './charts.jsx';

const SEV = { critical: ['bad', 'Critical'], warning: ['warn', 'Warning'], info: ['info', 'Info'] };
const dur = (a, b) => { const s = ((b ? new Date(b) : new Date()) - new Date(a)) / 1000; return s < 60 ? `${Math.round(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${(s / 3600).toFixed(1)} h` : `${(s / 86400).toFixed(1)} days`; };
const Pill = ({ m, k }) => (m[k] ? <span className={`pill ${m[k][0]}`}>{m[k][1]}</span> : null);

export function MonitorProblems({ page }) {
  const { rowId } = useParams();
  return rowId ? <ProblemDetail id={rowId} /> : <ProblemList page={page} />;
}

function ProblemList({ page }) {
  const [st, setSt] = useState('open');
  const [r, , err] = useLoad(() => api.get(`/api/monitor/problems?status=${st}`), [st]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  return (
    <>
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub}><Link className="btn" to="/hex/incidents">All incidents</Link></Hero>
      <Card title="Problems" end={r && <Tabs label="Show" value={st} onChange={setSt} items={[{ id: 'open', name: 'Open', count: r.counts.open }, { id: 'resolved', name: 'Resolved', count: r.counts.resolved }, { id: 'all', name: 'All' }]} />}>
        {!r ? <Loading /> : !r.items.length ? <p className="empty">{st === 'open' ? 'No open problems. Every monitored database is within its rules.' : 'None.'}</p> :
          <div className="hx-plist">{r.items.map((p) => (
            <Link key={p.id} to={`/hex/problems/${p.id}`} className={`hx-prow sev-${p.severity} ${p.status}`}>
              <span className="hx-prow-sev"><Icon name={p.severity === 'critical' ? 'alert' : 'clock'} size={18} /></span>
              <span className="hx-prow-main"><strong>{p.title}</strong><span className="hx-prow-cause">{p.cause || 'Working out the cause…'}</span></span>
              <span className="hx-prow-meta"><Pill m={SEV} k={p.severity} />{p.status === 'resolved' ? <span className="pill good">Resolved</span> : null}
                <span className="muted">{p.incidents} {p.incidents === 1 ? 'incident' : 'incidents'} · {p.status === 'resolved' ? `lasted ${dur(p.openedAt, p.resolvedAt)}` : `for ${dur(p.openedAt)}`}</span></span>
            </Link>))}</div>}
      </Card>
    </>
  );
}

/** Lay incidents out left to right by how far down the chain of cause and effect they are. */
function layered(incs, edges) {
  // keep only direct links: drop a→c where a→b→c exists
  const has = (a, b) => edges.some(([x, y]) => x === a && y === b);
  const direct = edges.filter(([a, c]) => !incs.some((b) => b.id !== a && b.id !== c && has(a, b.id) && has(b.id, c)));
  const depth = {};
  const visit = (id, seen = new Set()) => {
    if (depth[id] !== undefined) return depth[id];
    if (seen.has(id)) return 0;
    seen.add(id);
    const parents = direct.filter(([, b]) => b === id).map(([a]) => a);
    return (depth[id] = parents.length ? 1 + Math.max(...parents.map((p) => visit(p, seen))) : 0);
  };
  incs.forEach((i) => visit(i.id));
  return { depth, direct };
}

function CauseGraph({ incs, edges, rootId }) {
  const { depth, direct } = layered(incs, edges);
  const cols = {};
  for (const i of incs) (cols[depth[i.id]] ||= []).push(i);
  const NW = 210, NH = 64, GX = 90, GY = 22;
  const nCols = Math.max(...Object.keys(cols).map(Number)) + 1, maxRows = Math.max(...Object.values(cols).map((c) => c.length));
  const W = nCols * NW + (nCols - 1) * GX + 20, H = maxRows * NH + (maxRows - 1) * GY + 20;
  const pos = {};
  for (const [c, list] of Object.entries(cols)) list.forEach((i, r) => { const off = (maxRows - list.length) * (NH + GY) / 2; pos[i.id] = { x: 10 + Number(c) * (NW + GX), y: 10 + off + r * (NH + GY) }; });
  return (
    <div className="hx-cause" style={{ overflowX: 'auto' }}>
      <svg width={W} height={H} role="img" aria-label="How the incidents in this problem follow from each other">
        <defs><marker id="hx-ca" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" className="hx-cause-head" /></marker></defs>
        {direct.map(([a, b]) => { const p = pos[a], q = pos[b]; if (!p || !q) return null; const x1 = p.x + NW, y1 = p.y + NH / 2, x2 = q.x - 4, y2 = q.y + NH / 2, mx = (x1 + x2) / 2;
          return <path key={`${a}-${b}`} d={`M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`} className="hx-cause-edge" markerEnd="url(#hx-ca)" />; })}
        {incs.map((i) => { const p = pos[i.id]; return (
          <g key={i.id} transform={`translate(${p.x},${p.y})`}>
            <rect width={NW} height={NH} rx={12} className={`hx-cause-node sev-${i.severity} ${i.id === rootId ? 'root' : ''} ${i.status}`} />
            {i.id === rootId && <text x={12} y={-6} className="hx-cause-tag">LIKELY ROOT CAUSE</text>}
            <text x={12} y={26} className="hx-cause-name">{i.metricName}{i.kind === 'baseline' ? ' (unusual)' : ''}</text>
            <text x={12} y={46} className="hx-cause-val">{`${i.peakText} at worst`}{i.status === 'resolved' ? ' · cleared' : ''}</text>
          </g>); })}
      </svg>
    </div>
  );
}

function Timeline({ incs, from, to, rootId }) {
  const t0 = new Date(from).getTime(), t1 = new Date(to).getTime(), span = t1 - t0;
  const pct = (t) => `${Math.max(0, Math.min(100, ((new Date(t).getTime() - t0) / span) * 100))}%`;
  const w = (a, b) => `${Math.max(0.6, ((new Date(b || Date.now()).getTime() - new Date(a).getTime()) / span) * 100)}%`;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => new Date(t0 + f * span));
  return (
    <div className="hx-tl">
      {incs.map((i) => (
        <div key={i.id} className="hx-tl-row">
          <Link to={`/hex/incidents/${i.id}`} className="hx-tl-name">{i.id === rootId && <span className="hx-tl-root" title="Likely root cause">●</span>}{i.metricName}{i.kind === 'baseline' ? ' (unusual)' : ''}</Link>
          <span className="hx-tl-track"><span className={`hx-tl-bar sev-${i.severity} ${i.status}`} style={{ left: pct(i.openedAt), width: w(i.openedAt, i.resolvedAt) }} title={`${dateTime(i.openedAt)} – ${i.resolvedAt ? dateTime(i.resolvedAt) : 'now'}`} /></span>
        </div>))}
      <div className="hx-tl-row hx-tl-axis"><span /><span className="hx-tl-track">{ticks.map((t, k) => <span key={k} style={{ left: `${k * 25}%` }}>{t.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span>)}</span></div>
    </div>
  );
}

function ProblemDetail({ id }) {
  const [r, reload, err] = useLoad(() => api.get(`/api/monitor/problems/${id}`), [id]);
  const [meta] = useLoad(() => api.get('/api/monitor/meta'));
  const [msg, setMsg] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const p = r.problem, root = r.incidents.find((i) => i.id === r.rootId);
  const resolve = async () => { if (!window.confirm('Resolve this problem and all its open incidents?')) return; try { await api.post(`/api/monitor/problems/${p.id}/resolve`); reload(); } catch (e) { setMsg(e.message); } };
  return (
    <>
      <Hero eyebrow={`Hex · Problem ${p.id}`} title={[p.title, '']} sub={p.status === 'resolved' ? `Resolved after ${dur(p.openedAt, p.resolvedAt)}.` : `Open for ${dur(p.openedAt)}, ${r.incidents.length} ${r.incidents.length === 1 ? 'incident' : 'incidents'}.`}>
        <Link className="btn" to={`/hex/monDb/${p.target.id}`}><Icon name="pulse" size={16} />{p.target.name}</Link>
        {meta.role === 'dba' && p.status === 'open' && <button className="btn" onClick={resolve}>Resolve</button>}
      </Hero>
      {msg && <Notice kind="error">{msg}</Notice>}
      <div className="hx-statusbar"><Pill m={SEV} k={p.severity} />{p.status === 'resolved' ? <span className="pill good">Resolved</span> : <span className="pill bad">Open</span>}
        <span className="muted">Opened {dateTime(p.openedAt)}{p.resolvedAt ? ` · resolved ${dateTime(p.resolvedAt)}` : ''}</span></div>
      {root && <section className={`hx-rootcard sev-${root.severity}`}>
        <div className="hx-rootcard-k">LIKELY ROOT CAUSE</div>
        <h2>{root.metricName}{root.kind === 'baseline' ? ', unusual for this hour' : ''}</h2>
        <p>{root.evidence?.text || `${root.metricName} reached ${root.peakText}.`}</p>
        {root.evidence?.query && <pre className="hx-code">{root.evidence.query}</pre>}
        <span className="muted" style={{ fontSize: 12.5 }}>{r.incidents.length > 1 ? `Chosen because none of the other ${r.incidents.length - 1} incidents can explain it, and it started first. Check it first.` : 'The only incident in this problem so far.'}</span>
      </section>}
      {r.incidents.length > 1 && <Card title="How it spread" sub="Arrows run from a cause to what it can lead to"><CauseGraph incs={r.incidents} edges={r.edges} rootId={r.rootId} /></Card>}
      <Card title="Timeline" sub="Each incident from when it opened until it cleared"><Timeline incs={r.incidents} from={r.from} to={r.to} rootId={r.rootId} /></Card>
      <WriteupCard problem={p} canEdit={meta.role !== 'viewer'} />
      <Card title="Database load during the problem" sub="Sessions busy at once, by what they waited on">
        <WaitLegend waits={r.waits} /><LoadChart data={{ from: r.from, to: r.to, step: r.step, waits: r.waits, points: r.load }} height={190} />
      </Card>
      <Card title="The readings behind it" sub="Shaded: normal for this hour. Dashed: a fixed rule.">
        <div className="hx-grid">{r.incidents.filter((i, k, a) => a.findIndex((x) => x.metric === i.metric) === k).map((i) => (
          <div key={i.metric} className="hx-panel"><div className="hx-panel-head"><Link className="link" to={`/hex/incidents/${i.id}`}><strong>{i.metricName}</strong></Link><span className="muted">worst {i.peakText}</span></div>
            <LineChart points={r.series[i.metric]} from={r.from} to={r.to} step={r.step} unit={i.unit} threshold={i.threshold} band={r.bands[i.metric] || null} label={i.metricName} height={140} /></div>))}</div>
      </Card>
    </>
  );
}
