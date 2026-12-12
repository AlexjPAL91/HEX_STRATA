// Live topology: the applications connected to each monitored database, the databases themselves (as hexagons,
// coloured by live health and sized by load), their replicas and the pipelines between them.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Notice, Loading, useLoad } from '../../components/ui.jsx';
import { fmtUnit } from './charts.jsx';

const ST = { ok: 'Up', warning: 'Alert open', critical: 'Critical alert', down: 'Down', paused: 'Paused', unknown: 'Waiting' };
const hexPath = (r) => [0, 1, 2, 3, 4, 5].map((k) => { const a = (Math.PI / 3) * k - Math.PI / 2; return `${(r * Math.cos(a)).toFixed(1)},${(r * Math.sin(a)).toFixed(1)}`; }).join(' ');

function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(1000);
  useEffect(() => { if (!ref.current) return; const ro = new ResizeObserver(([e]) => setW(Math.max(560, Math.round(e.contentRect.width)))); ro.observe(ref.current); return () => ro.disconnect(); }, []);
  return [ref, w];
}

export function MonitorTopology({ page }) {
  const [T, reload, err] = useLoad(() => api.get('/api/monitor/topology'));
  const [sel, setSel] = useState(null);
  const [ref, W] = useWidth();
  useEffect(() => { const t = setInterval(reload, 30000); return () => clearInterval(t); }, [reload]);
  const L = useMemo(() => {
    if (!T) return null;
    const dbs = T.nodes.filter((n) => n.kind === 'db');
    const left = T.nodes.filter((n) => n.kind === 'app' || n.kind === 'primary');
    const right = T.nodes.filter((n) => n.kind === 'replica' || n.kind === 'external');
    // order the side columns by the databases they touch, so lines cross as little as possible
    const dbIndex = Object.fromEntries(dbs.map((d, i) => [d.id, i]));
    const bary = (n) => { const ls = T.links.filter((l) => l.from === n.id || l.to === n.id).map((l) => dbIndex[l.from === n.id ? l.to : l.from]).filter((x) => x !== undefined); return ls.length ? ls.reduce((a, b) => a + b, 0) / ls.length : 99; };
    left.sort((a, b) => bary(a) - bary(b)); right.sort((a, b) => bary(a) - bary(b));
    const rowH = 92, rows = Math.max(dbs.length * 1.6, left.length, right.length, 3), H = rows * rowH + 60;
    const col = (list, x, gap) => list.forEach((n, i) => { n.x = x; n.y = 50 + (H - 100) * ((i + 0.5) / list.length) + 0 * gap; });
    col(left, 150, rowH); col(dbs, W / 2, rowH * 1.6); col(right, W - 150, rowH);
    const at = Object.fromEntries(T.nodes.map((n) => [n.id, n]));
    return { H, at, dbs, left, right };
  }, [T, W]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  const S = sel && L?.at[sel];
  const linksOf = (id) => T.links.filter((l) => l.from === id || l.to === id);
  return (
    <>
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub}><button className="btn" onClick={reload}>Refresh</button></Hero>
      <Card title="Who talks to what" sub={T ? `${L.dbs.length} monitored ${L.dbs.length === 1 ? 'database' : 'databases'} · ${L.left.filter((n) => n.kind === 'app').length} applications · refreshed every 30 s` : ''}>
        <div className="hx-topo-legend">{['ok', 'warning', 'critical', 'down', 'paused'].map((s) => <span key={s}><i className={`st-${s}`} />{ST[s]}</span>)}
          <span><svg width="34" height="8"><line x1="0" y1="4" x2="34" y2="4" className="hx-topo-l conn" /></svg>Connections</span>
          <span><svg width="34" height="8"><line x1="0" y1="4" x2="34" y2="4" className="hx-topo-l replication" /></svg>Replication</span>
          <span><svg width="34" height="8"><line x1="0" y1="4" x2="34" y2="4" className="hx-topo-l pipeline" /></svg>Pipeline</span></div>
        <div className="hx-topo-wrap">
          <div ref={ref} className="hx-topo">
            {!T ? <Loading /> : !L.dbs.length ? <p className="empty">Nothing monitored yet. Add a database under Monitored databases and it appears here with the applications connected to it.</p> :
            <svg width={W} height={L.H} role="img" aria-label="Map of applications, monitored databases and their replicas">
              <text x={150} y={22} textAnchor="middle" className="hx-topo-col">APPLICATIONS</text>
              <text x={W / 2} y={22} textAnchor="middle" className="hx-topo-col">DATABASES</text>
              <text x={W - 150} y={22} textAnchor="middle" className="hx-topo-col">REPLICAS AND PIPELINES</text>
              {T.links.map((l, i) => {
                const a = L.at[l.from], b = L.at[l.to]; if (!a || !b) return null;
                const hot = sel && (l.from === sel || l.to === sel), dim = sel && !hot;
                const x1 = a.x + (a.kind === 'db' ? 34 : 70), x2 = b.x - (b.kind === 'db' ? 34 : 70), mx = (x1 + x2) / 2;
                const d = l.kind === 'pipeline' && a.kind === 'db' && b.kind === 'db' ? `M${a.x + 30},${a.y} C${a.x + 160},${a.y} ${b.x + 160},${b.y} ${b.x + 30},${b.y}` : `M${x1},${a.y} C${mx},${a.y} ${mx},${b.y} ${x2},${b.y}`;
                const w = l.kind === 'conn' ? Math.min(7, 1.2 + Math.log2(1 + l.connections) * 1.3) : 2;
                const tone = l.kind === 'conn' ? (l.waiting ? 'bad' : l.active ? 'busy' : '') : l.kind === 'pipeline' ? (/fail|critical/i.test(l.status) ? 'bad' : /lag|watch|behind/i.test(l.status) ? 'warn' : '') : (l.lag > 60 ? 'bad' : l.lag > 10 ? 'warn' : '');
                return <g key={i} opacity={dim ? 0.18 : 1}>
                  <path d={d} className={`hx-topo-l ${l.kind} ${tone}`} strokeWidth={w}><title>{l.kind === 'conn' ? `${l.connections} connections, ${l.active} running${l.waiting ? `, ${l.waiting} waiting on locks` : ''}` : l.kind === 'replication' ? `Replication${l.lag != null ? `, ${fmtUnit('s', l.lag)} behind` : ''}` : `${l.name} · ${l.how} · ${l.status}`}</title></path>
                  {l.kind === 'replication' && l.lag != null && <text x={mx} y={(a.y + b.y) / 2 - 8} textAnchor="middle" className={`hx-topo-lag ${tone}`}>{fmtUnit('s', l.lag)} behind</text>}
                  {l.kind === 'conn' && <text x={x1 + 10} y={a.y - 6} className="hx-topo-n">{l.connections}</text>}
                </g>;
              })}
              {T.nodes.map((n) => {
                if (n.x === undefined) return null;
                const dim = sel && sel !== n.id && !linksOf(sel).some((l) => l.from === n.id || l.to === n.id);
                const pick = () => setSel(sel === n.id ? null : n.id);
                if (n.kind === 'db') {
                  const r = 30 + Math.min(14, (n.load || 0) * 4);
                  return <g key={n.id} transform={`translate(${n.x},${n.y})`} opacity={dim ? 0.3 : 1} className="hx-topo-node" tabIndex={0} role="button" aria-label={`${n.name}, ${ST[n.status]}`} onClick={pick} onKeyDown={(e) => e.key === 'Enter' && pick()}>
                    {(n.status === 'critical' || n.status === 'down') && <polygon points={hexPath(r + 9)} className="hx-topo-pulse" />}
                    <polygon points={hexPath(r)} className={`hx-topo-db st-${n.status} ${sel === n.id ? 'sel' : ''}`} />
                    <text y={4} textAnchor="middle" className="hx-topo-dbload">{n.load != null ? n.load.toFixed(1) : '–'}</text>
                    <text y={r + 18} textAnchor="middle" className="hx-topo-name">{n.name}</text>
                    <text y={r + 33} textAnchor="middle" className="hx-topo-sub">{ST[n.status]}{n.role === 'replica' ? ' · replica' : ''}{n.tps != null ? ` · ${fmtUnit('rate', n.tps)}` : ''}</text>
                  </g>;
                }
                const w = 140;
                return <g key={n.id} transform={`translate(${n.x},${n.y})`} opacity={dim ? 0.3 : 1} className="hx-topo-node" tabIndex={0} role="button" aria-label={n.name} onClick={pick} onKeyDown={(e) => e.key === 'Enter' && pick()}>
                  {n.kind === 'replica' || n.kind === 'primary' ? <polygon points={hexPath(20)} className={`hx-topo-db small ${sel === n.id ? 'sel' : ''}`} transform="translate(0,0)" />
                    : <rect x={-w / 2} y={-18} width={w} height={36} rx={n.kind === 'external' ? 4 : 18} className={`hx-topo-app ${n.kind} ${sel === n.id ? 'sel' : ''}`} />}
                  <text y={n.kind === 'replica' || n.kind === 'primary' ? 36 : 5} textAnchor="middle" className="hx-topo-appname">{n.name.length > 20 ? n.name.slice(0, 19) + '…' : n.name}</text>
                </g>;
              })}
            </svg>}
          </div>
          {S && <aside className="hx-topo-panel">
            <div style={{ display: 'flex', alignItems: 'center' }}><span className="muted" style={{ flex: 1 }}>{{ db: 'Monitored database', app: 'Application', replica: 'Replica', primary: 'Primary', external: 'Outside Hex' }[S.kind]}</span><button className="link" onClick={() => setSel(null)}>Clear</button></div>
            <strong style={{ fontSize: 18 }}>{S.name}</strong>
            {S.kind === 'db' && <><div className="strata-mini">{[['Status', ST[S.status]], ['Load', S.load != null ? `${S.load.toFixed(1)} busy` : '—'], ['Connections', S.connections ?? '—'], ['Transactions', fmtUnit('rate', S.tps)], ['Response', fmtUnit('ms', S.response)], ['Where', S.place || '—']].map(([k, v]) => <div key={k}><span className="muted">{k}</span><strong>{v}</strong></div>)}</div>
              <Link className="btn small primary" to={`/hex/monDb/${S.targetId}`}>Open its monitor</Link></>}
            <strong style={{ fontSize: 13 }}>Connected</strong>
            <div className="mh-list">{linksOf(S.id).map((l, i) => { const other = L.at[l.from === S.id ? l.to : l.from]; return (
              <button key={i} type="button" className="mh-item" onClick={() => setSel(other.id)} style={{ all: 'unset', cursor: 'pointer', display: 'flex', gap: 8, padding: '6px 0', fontSize: 13.5 }}>
                <span style={{ flex: 1 }}>{other.name}</span><span className="muted">{l.kind === 'conn' ? `${l.connections} conn.${l.waiting ? `, ${l.waiting} waiting` : ''}` : l.kind === 'replication' ? (l.lag != null ? `${fmtUnit('s', l.lag)} behind` : 'replication') : l.status}</span></button>); })}</div>
          </aside>}
        </div>
      </Card>
    </>
  );
}
