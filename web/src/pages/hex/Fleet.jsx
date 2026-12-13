// Fleet views for Live monitoring: every database as a hexagon in a honeycomb, or as a row of a heatmap
// whose cells darken the further a reading is from that database's normal.
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { Loading, useLoad } from '../../components/ui.jsx';
import { fmtUnit } from './charts.jsx';

const ST = { ok: 'Up', warning: 'Alert open', critical: 'Critical alert', down: 'Down', paused: 'Paused', unknown: 'Waiting' };
const hexPts = (r) => [0, 1, 2, 3, 4, 5].map((k) => { const a = (Math.PI / 3) * k - Math.PI / 2; return `${(r * Math.cos(a)).toFixed(1)},${(r * Math.sin(a)).toFixed(1)}`; }).join(' ');

function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(900);
  useEffect(() => { if (!ref.current) return; const ro = new ResizeObserver(([e]) => setW(Math.max(300, Math.round(e.contentRect.width)))); ro.observe(ref.current); return () => ro.disconnect(); }, []);
  return [ref, w];
}

/** A honeycomb: one hexagon per database, coloured by health, with its load inside and a ring as wide as its load. */
export function HexGrid({ targets, peek = null }) {
  const [ref, W] = useWidth();
  const nav = useNavigate();
  const R = 76, w = Math.sqrt(3) * R + 8, h = 1.5 * R + 7;
  const per = Math.max(1, Math.floor((W - w / 2 - 20) / w));
  const rows = Math.ceil(targets.length / per);
  const H = rows * h + R * 0.6 + 40;
  const order = [...targets].sort((a, b) => ['down', 'critical', 'warning', 'unknown', 'ok', 'paused'].indexOf(a.status) - ['down', 'critical', 'warning', 'unknown', 'ok', 'paused'].indexOf(b.status) || a.name.localeCompare(b.name));
  return (
    <div ref={ref} className="hx-honey">
      <svg width={W} height={H} role="img" aria-label={`${targets.length} monitored databases as hexagons, coloured by health`}>
        {order.map((t, i) => {
          const r = Math.floor(i / per), c = i % per;
          const x = 10 + w / 2 + c * w + (r % 2 ? w / 2 : 0), y = R + 10 + r * h;
          const load = t.latest.db_load, ring = Math.min(1, (load || 0) / 6);
          const go = () => nav(`/hex/monDb/${t.id}`);
          return (
            <g key={t.id} transform={`translate(${x},${y})`} className="hx-honey-cell" tabIndex={0} role="link" aria-label={`${t.name}: ${ST[t.status]}${load != null ? `, load ${load.toFixed(1)}` : ''}`}
              onClick={go} onKeyDown={(e) => e.key === 'Enter' && go()} {...(peek ? peek(t) : {})}>
              {(t.status === 'critical' || t.status === 'down') && <polygon points={hexPts(R - 2)} className="hx-topo-pulse" />}
              <polygon points={hexPts(R - 4)} className={`hx-topo-db st-${t.status}`} />
              <polygon points={hexPts(R - 13)} className="hx-honey-ring" style={{ strokeWidth: 2 + ring * 9 }} />
              <text y={-14} textAnchor="middle" className="hx-honey-name">{t.name.length > 17 ? t.name.slice(0, 16) + '…' : t.name}</text>
              <text y={14} textAnchor="middle" className="hx-honey-load">{t.status === 'down' ? 'Down' : load != null ? load.toFixed(1) : '–'}</text>
              <text y={32} textAnchor="middle" className="hx-honey-sub">{t.status === 'down' ? '' : t.open.critical + t.open.warning ? `${t.open.critical + t.open.warning} open` : 'sessions busy'}</text>
            </g>
          );
        })}
      </svg>
      <p className="muted" style={{ fontSize: 12, margin: 0 }}>Each hexagon is a database: colour is its health, the number is how many sessions are busy, and the inner ring thickens with load. Trouble sorts to the front.</p>
    </div>
  );
}

/** Databases × key readings; cells darken the further they are from that database's normal, in the direction that's bad. */
export function FleetHeatmap({ targets = null, peek = null }) {
  const [F, reload] = useLoad(() => api.get('/api/monitor/fleet'));
  useEffect(() => { const t = setInterval(reload, 30000); return () => clearInterval(t); }, [reload]);
  if (!F) return <Loading />;
  const shade = (c) => (c.z === null || c.z === undefined ? 0 : c.z < 1 ? 0 : c.z < 2 ? 1 : c.z < 3 ? 2 : 3);
  return (
    <>
      <div className="table-wrap"><table className="data hx-fleet">
        <thead><tr><th>Database</th>{F.columns.map((c) => <th key={c.metric} className="num">{c.name}<div className="muted" style={{ fontSize: 10.5, textTransform: 'none', letterSpacing: 0 }}>{c.bad === 'up' ? 'high is bad' : 'low is bad'}</div></th>)}</tr></thead>
        <tbody>{F.rows.map((r) => (
          <tr key={r.id}><td><Link className="link" to={`/hex/monDb/${r.id}`} {...((t) => (peek && t ? peek(t) : {}))(targets?.find((x) => x.id === r.id))}><strong>{r.name}</strong></Link>{r.down && <span className="pill bad" style={{ marginLeft: 6 }}>Down</span>}{r.paused && <span className="pill neutral" style={{ marginLeft: 6 }}>Paused</span>}</td>
            {r.cells.map((c) => <td key={c.metric} className={`num hx-fcell s${shade(c)} ${c.incident ? `inc-${c.incident}` : ''}`}
              title={c.v === null ? 'No reading' : `${c.text}${c.normal ? ` · normal now ${c.normal.text}` : ' · normal not learned yet'}${c.incident ? ` · ${c.incident} alert open` : ''}`}>
              {c.v === null ? <span className="muted">—</span> : c.text}{c.incident && <span className="hx-fcell-mark" aria-label={`${c.incident} alert open`}>!</span>}</td>)}</tr>))}</tbody>
      </table></div>
      <div className="hx-fleet-key"><span>How far from normal:</span>{['within normal', 'a little', 'clearly', 'far'].map((l, i) => <span key={l}><i className={`s${i}`} />{l}</span>)}<span><i className="inc" />alert open</span></div>
    </>
  );
}
