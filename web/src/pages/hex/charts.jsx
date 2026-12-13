// Small SVG charts for monitoring: one series per chart (small multiples, never two scales), 2px line,
// recessive grid, a dashed threshold where a rule applies, and a crosshair with the reading under the pointer.
import { useEffect, useRef, useState } from 'react';

export const UNITS = {
  ms: (v) => `${v >= 1000 ? (v / 1000).toFixed(1) + ' s' : v > 0 && v < 10 ? v.toFixed(v < 1 ? 2 : 1) + ' ms' : Math.round(v) + ' ms'}`,
  s: (v) => (v >= 3600 ? `${(v / 3600).toFixed(1)} h` : v >= 120 ? `${Math.round(v / 60)} min` : `${Math.round(v)} s`),
  pct: (v) => `${v >= 10 || v === 0 ? Math.round(v) : v.toFixed(1)}%`,
  bytes: (v) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, x = Math.abs(v); while (x >= 1024 && i < 4) { x /= 1024; i++; } return `${x >= 100 || !i ? Math.round(x) : x.toFixed(1)} ${u[i]}`; },
  bytes_rate: (v) => `${UNITS.bytes(v)}/s`,
  rate: (v) => `${v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString('en-US')}/s`,
  n: (v) => Math.round(v).toLocaleString('en-US'),
  bool: (v) => (v >= 1 ? 'Up' : 'Down'),
  aas: (v) => (v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString('en-US')),
};
export const fmtUnit = (unit, v) => (v === null || v === undefined || Number.isNaN(v) ? '—' : (UNITS[unit] || UNITS.n)(Number(v)));

function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

const niceMax = (v) => { if (v <= 0) return 1; const p = 10 ** Math.floor(Math.log10(v)); const f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; };
const tLabel = (d, span) => (span > 2 * 86400e3 ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }));

/** points: [[time, value]], from/to: the window, step: seconds between buckets (gaps longer than 2.5 steps break the line).
 * band: [[time, lo, hi]] shaded, with points well outside it marked, unless marks (a list of times) says which to mark. */
export function LineChart({ points, from, to, step = 60, unit = 'n', threshold = null, height = 150, label, max: fixedMax = null, band = null, events = null, marks = null }) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState(null);
  const pad = { l: 52, r: 12, t: 10, b: 22 }, H = height, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const t0 = new Date(from).getTime(), t1 = new Date(to).getTime(), span = Math.max(1, t1 - t0);
  const pts = (points || []).map(([t, v]) => [new Date(t).getTime(), v === null ? null : Number(v)]).filter(([t]) => t >= t0 - step * 1000);
  const vals = pts.map((p) => p[1]).filter((v) => v !== null);
  // a floor per unit so a flat line at zero still gets a readable axis
  const FLOOR = { n: 4, bool: 1, pct: 1, ms: 10, s: 60, rate: 1, bytes: 1024, bytes_rate: 1024, aas: 1 };
  const bandTop = band?.length ? Math.max(...band.map((b) => b[2])) : 0;
  const top = fixedMax ?? niceMax(Math.max(...vals, bandTop, threshold !== null && threshold > 0 ? threshold * 1.1 : 0, FLOOR[unit] ?? 1) * 1.08);
  const x = (t) => pad.l + ((t - t0) / span) * iw, y = (v) => pad.t + ih - (Math.max(0, Math.min(v, top)) / top) * ih;
  const segs = [];
  let cur = [];
  pts.forEach(([t, v], i) => {
    if (v === null || (i && t - pts[i - 1][0] > step * 2500)) { if (cur.length) segs.push(cur); cur = []; }
    if (v !== null) cur.push([x(t), y(v)]);
  });
  if (cur.length) segs.push(cur);
  const ticks = [0, top / 2, top];
  const xt = [0, 0.25, 0.5, 0.75, 1].map((f) => t0 + f * span);
  const move = (e) => {
    const r = e.currentTarget.getBoundingClientRect(), mx = e.clientX - r.left;
    if (!pts.length || mx < pad.l) return setHover(null);
    const t = t0 + ((mx - pad.l) / iw) * span;
    let best = null;
    for (const p of pts) if (p[1] !== null && (!best || Math.abs(p[0] - t) < Math.abs(best[0] - t))) best = p;
    setHover(best);
  };
  const tip = hover && { left: Math.min(x(hover[0]) + 10, W - 150), top: Math.max(0, y(hover[1]) - 46) };
  return (
    <div ref={ref} className="hx-chart" style={{ height: H }}>
      <svg width={W} height={H} role="img" aria-label={`${label || 'Chart'}: ${vals.length ? `latest ${fmtUnit(unit, vals[vals.length - 1])}, highest ${fmtUnit(unit, Math.max(...vals))}` : 'no readings yet'}`}
        onMouseMove={move} onMouseLeave={() => setHover(null)}>
        {ticks.map((v) => <g key={v}><line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="hx-grid" /><text x={pad.l - 8} y={y(v) + 4} textAnchor="end" className="hx-axis">{fmtUnit(unit, v)}</text></g>)}
        {xt.map((t, i) => <text key={t} x={x(t)} y={H - 5} textAnchor={i === 0 ? 'start' : i === 4 ? 'end' : 'middle'} className="hx-axis">{tLabel(new Date(t), span)}</text>)}
        {band?.length > 1 && <path className="hx-band" d={`M${band.map((b) => `${x(new Date(b[0]).getTime())},${y(b[2])}`).join('L')}L${band.slice().reverse().map((b) => `${x(new Date(b[0]).getTime())},${y(b[1])}`).join('L')}Z`} />}
        {threshold !== null && threshold <= top && <g><line x1={pad.l} x2={W - pad.r} y1={y(threshold)} y2={y(threshold)} className="hx-threshold" />
          <text x={W - pad.r} y={y(threshold) - 5} textAnchor="end" className="hx-axis hx-thr-label">Alert {fmtUnit(unit, threshold)}</text></g>}
        {segs.map((s, i) => s.length === 1
          ? <circle key={i} cx={s[0][0]} cy={s[0][1]} r={3} className="hx-dot" />
          : <polyline key={i} points={s.map((p) => p.join(',')).join(' ')} className="hx-line" />)}
        {marks && pts.filter(([t, v]) => v !== null && marks.includes(t)).map(([t, v]) => <circle key={t} cx={x(t)} cy={y(v)} r={3.5} className="hx-anom" />)}
        {!marks && band?.length > 1 && pts.filter(([t, v]) => { if (v === null) return false; const b = band.reduce((best, c) => (Math.abs(new Date(c[0]) - t) < Math.abs(new Date(best[0]) - t) ? c : best), band[0]); const pad4 = (b[2] - b[1]) / 4; return v > b[2] + pad4 || v < b[1] - pad4; })
          .map(([t, v]) => <circle key={t} cx={x(t)} cy={y(v)} r={3.5} className="hx-anom" />)}
        <EventMarks events={events} x={x} t0={t0} t1={t1} top={pad.t} bottom={pad.t + ih} />
        {hover && <g><line x1={x(hover[0])} x2={x(hover[0])} y1={pad.t} y2={pad.t + ih} className="hx-cross" /><circle cx={x(hover[0])} cy={y(hover[1])} r={4.5} className="hx-dot hx-dot-hover" /></g>}
        {!vals.length && <text x={pad.l + iw / 2} y={pad.t + ih / 2} textAnchor="middle" className="hx-axis">No readings in this period</text>}
      </svg>
      {hover && <div className="hx-tip" style={tip}><strong>{fmtUnit(unit, hover[1])}</strong>{band?.length > 0 && ((b) => b && <span>Normal {fmtUnit(unit, b[1])}–{fmtUnit(unit, b[2])}</span>)(band.reduce((best, c) => (Math.abs(new Date(c[0]) - hover[0]) < Math.abs(new Date(best[0]) - hover[0]) ? c : best), band[0]))}<span>{new Date(hover[0]).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span></div>}
    </div>
  );
}

/** A tiny trend line for cards. */
export function Spark({ values, width = 120, height = 28, label }) {
  const v = (values || []).filter((x) => x !== null).map(Number);
  if (v.length < 2) return <svg width={width} height={height} aria-hidden="true" />;
  const mx = Math.max(...v), mn = Math.min(...v), r = mx - mn || 1;
  const pts = v.map((x, i) => `${(i / (v.length - 1)) * (width - 4) + 2},${height - 3 - ((x - mn) / r) * (height - 6)}`).join(' ');
  return <svg width={width} height={height} role="img" aria-label={label}><polyline points={pts} className="hx-line hx-spark" /></svg>;
}

/* ---------- Database load: stacked areas by wait, drag across to pick a window ---------- */
export const WAIT_COLOURS = { CPU: 'var(--c1)', IO: 'var(--c2)', Lock: 'var(--c3)', LWLock: 'var(--c4)', IPC: 'var(--c5)', Client: 'var(--c6)', Other: 'var(--c7)' };
export const WAIT_ABOUT = { CPU: 'Running on CPU', IO: 'Reading or writing disk', Lock: 'Waiting for another session’s lock', LWLock: 'Waiting on internal memory locks',
  IPC: 'Waiting on other server processes', Client: 'Waiting for the application', Other: 'Timeouts, buffer pins and the rest' };

export function LoadChart({ data, height = 220, onPick, picked, events = null }) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState(null), [drag, setDrag] = useState(null);
  const pad = { l: 44, r: 12, t: 10, b: 22 }, H = height, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const t0 = new Date(data.from).getTime(), t1 = new Date(data.to).getTime(), span = t1 - t0;
  const pts = data.points.map((p) => ({ ...p, t: new Date(p.t).getTime() }));
  const tot = (p) => data.waits.reduce((n, w) => n + (p[w] || 0), 0);
  const top = niceMax(Math.max(1, ...pts.map(tot), ...(data.band || []).map((b) => b[2])) * 1.08);
  const x = (t) => pad.l + ((t - t0) / span) * iw, y = (v) => pad.t + ih - (Math.min(v, top) / top) * ih;
  const tx = (px) => t0 + ((px - pad.l) / iw) * span;
  // one stacked layer per wait, bottom to top in the fixed order
  const layers = [];
  const base = pts.map(() => 0);
  for (const w of data.waits) {
    const lo = base.slice(), hi = pts.map((p, i) => (base[i] += p[w] || 0));
    if (!pts.some((p) => p[w] > 0)) continue;
    const d = `M${pts.map((p, i) => `${x(p.t)},${y(hi[i])}`).join('L')}L${pts.slice().reverse().map((p, j) => `${x(p.t)},${y(lo[pts.length - 1 - j])}`).join('L')}Z`;
    layers.push(<path key={w} d={d} fill={WAIT_COLOURS[w]} className="hx-layer"><title>{w}</title></path>);
  }
  const posX = (e) => e.clientX - e.currentTarget.getBoundingClientRect().left;
  const move = (e) => {
    const px = posX(e);
    if (drag) setDrag({ ...drag, b: px });
    if (!pts.length || px < pad.l) return setHover(null);
    const t = tx(px);
    setHover(pts.reduce((b, p) => (Math.abs(p.t - t) < Math.abs(b.t - t) ? p : b), pts[0]));
  };
  const up = () => {
    if (!drag) return;
    const a = Math.min(drag.a, drag.b), b = Math.max(drag.a, drag.b);
    setDrag(null);
    // a click picks one bucket; a drag picks the window
    const from = b - a < 6 ? (hover ? hover.t - (data.step * 1000) / 2 : tx(a)) : tx(a), to = b - a < 6 ? (hover ? hover.t + (data.step * 1000) / 2 : tx(b)) : tx(b);
    onPick?.({ from: new Date(Math.max(t0, from)), to: new Date(Math.min(t1, to)) });
  };
  const sel = drag ? [Math.min(drag.a, drag.b), Math.max(drag.a, drag.b)] : picked ? [x(new Date(picked.from).getTime()), x(new Date(picked.to).getTime())] : null;
  const ticks = [0, top / 2, top], xt = [0, 0.25, 0.5, 0.75, 1].map((f) => t0 + f * span);
  return (
    <div ref={ref} className="hx-chart" style={{ height: H }}>
      <svg width={W} height={H} role="img" aria-label={`Database load by wait: ${pts.length ? `latest ${tot(pts[pts.length - 1]).toFixed(1)} sessions busy` : 'no readings yet'}`}
        onMouseMove={move} onMouseLeave={() => { setHover(null); setDrag(null); }} onMouseDown={(e) => { const px = posX(e); if (px >= pad.l) setDrag({ a: px, b: px }); }} onMouseUp={up} style={{ cursor: 'crosshair' }}>
        {ticks.map((v) => <g key={v}><line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="hx-grid" /><text x={pad.l - 8} y={y(v) + 4} textAnchor="end" className="hx-axis">{fmtUnit('aas', v)}</text></g>)}
        {xt.map((t, i) => <text key={t} x={x(t)} y={H - 5} textAnchor={i === 0 ? 'start' : i === 4 ? 'end' : 'middle'} className="hx-axis">{tLabel(new Date(t), span)}</text>)}
        {data.band?.length > 1 && <path className="hx-band" d={`M${data.band.map((b) => `${x(new Date(b[0]).getTime())},${y(b[2])}`).join('L')}L${data.band.slice().reverse().map((b) => `${x(new Date(b[0]).getTime())},${y(b[1])}`).join('L')}Z`} />}
        {layers}
        <EventMarks events={events} x={x} t0={t0} t1={t1} top={pad.t} bottom={pad.t + ih} />
        {sel && <rect x={sel[0]} y={pad.t} width={Math.max(2, sel[1] - sel[0])} height={ih} className="hx-pick" />}
        {hover && <line x1={x(hover.t)} x2={x(hover.t)} y1={pad.t} y2={pad.t + ih} className="hx-cross" />}
        {!pts.length && <text x={pad.l + iw / 2} y={pad.t + ih / 2} textAnchor="middle" className="hx-axis">No load samples in this period yet</text>}
      </svg>
      {hover && !drag && <div className="hx-tip" style={{ left: Math.min(x(hover.t) + 12, W - 210), top: 8 }}>
        <strong>{tot(hover).toFixed(1)} sessions busy</strong><span>{new Date(hover.t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
        {data.waits.slice().reverse().filter((w) => hover[w] > 0.005).map((w) => <span key={w} className="hx-tip-row"><i style={{ background: WAIT_COLOURS[w] }} />{w}<b>{hover[w].toFixed(2)}</b></span>)}
      </div>}
    </div>
  );
}
export function WaitLegend({ waits, totals }) {
  return <div className="hx-legend">{waits.map((w) => <span key={w} title={WAIT_ABOUT[w]}><i style={{ background: WAIT_COLOURS[w] }} />{w}{totals && totals[w] !== undefined ? <b>{Number(totals[w]).toFixed(2)}</b> : null}</span>)}</div>;
}

/* ---------- Execution plan as a tree, each step's share of the cost as a bar ---------- */
export function PlanTree({ plan }) {
  const root = plan?.Plan;
  if (!root) return null;
  const total = root['Total Cost'] || 1;
  const Node = ({ n, depth }) => {
    const own = Math.max(0, (n['Total Cost'] || 0) - (n.Plans || []).reduce((s, c) => s + (c['Total Cost'] || 0), 0));
    const pctOwn = Math.round((100 * own) / total);
    const what = [n['Relation Name'] && `on ${n['Schema'] ? n['Schema'] + '.' : ''}${n['Relation Name']}`, n['Index Name'] && `using ${n['Index Name']}`, n['Join Type'] && `${n['Join Type']} join`, n['Strategy'] && n['Strategy'] !== 'Plain' && n['Strategy']].filter(Boolean).join(' ');
    const cond = n['Index Cond'] || n['Filter'] || n['Hash Cond'] || n['Merge Cond'] || n['Join Filter'] || n['Recheck Cond'];
    return (
      <li>
        <div className={`hx-pnode ${/Seq Scan/.test(n['Node Type']) && (n['Plan Rows'] || 0) > 10000 ? 'warn' : ''}`}>
          <span className="hx-pname"><strong>{n['Node Type']}</strong> {what && <span className="muted">{what}</span>}</span>
          <span className="hx-pbar" title={`${pctOwn}% of the estimated cost is in this step`}><span style={{ width: `${Math.max(2, pctOwn)}%` }} /></span>
          <span className="hx-pnum">{pctOwn}%</span>
          <span className="hx-pnum muted">{Number(n['Plan Rows'] || 0).toLocaleString('en-US')} rows</span>
          {cond && <code className="hx-pcond">{cond}</code>}
        </div>
        {n.Plans?.length > 0 && <ul>{n.Plans.map((c, i) => <Node key={i} n={c} depth={depth + 1} />)}</ul>}
      </li>
    );
  };
  return <ul className="hx-plan"><Node n={root} depth={0} /></ul>;
}

/* ---------- Event markers: deploys, config changes, maintenance, restarts and notes on the time axis ---------- */
export const EVENT_KINDS = { deploy: ['Deploy', 'var(--c1)'], config: ['Config change', 'var(--c7)'], maintenance: ['Maintenance', 'var(--ink3)'], restart: ['Restart', 'var(--c2)'], note: ['Note', 'var(--c3)'], schema: ['Structure change', 'var(--c5)'] };
function EventMarks({ events, x, t0, t1, top, bottom }) {
  if (!events?.length) return null;
  return <g className="hx-events">{events.filter((e) => { const t = new Date(e.at).getTime(); return t >= t0 && t <= t1; }).map((e) => {
    const ex = x(new Date(e.at).getTime()), c = EVENT_KINDS[e.kind]?.[1] || 'var(--ink3)';
    return <g key={e.id}><line x1={ex} x2={ex} y1={top} y2={bottom} stroke={c} strokeWidth="1.2" strokeDasharray="3 3" opacity="0.8" />
      <rect x={ex - 4.5} y={top - 4.5} width="9" height="9" transform={`rotate(45 ${ex} ${top})`} fill={c} stroke="var(--surface)" strokeWidth="1.5"><title>{`${EVENT_KINDS[e.kind]?.[0] || e.kind}: ${e.title}${e.target ? ` · ${e.target}` : ''} · ${new Date(e.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`}</title></rect></g>;
  })}</g>;
}
export const EventLegend = ({ events }) => {
  const kinds = [...new Set((events || []).map((e) => e.kind))];
  return kinds.length ? <span className="hx-legend hx-evlegend">{kinds.map((k) => <span key={k}><i style={{ background: EVENT_KINDS[k]?.[1], transform: 'rotate(45deg) scale(0.8)' }} />{EVENT_KINDS[k]?.[0]}</span>)}</span> : null;
};

/* ---------- Gauge: a half dial with its zones, the reading as a needle ---------- */
export function Gauge({ value, min = 0, max = 100, unit = 'pct', label, zones = [], sub }) {
  const W = 180, H = 112, cx = 90, cy = 96, r = 72;
  const clamp = (v) => Math.max(min, Math.min(max, v));
  const ang = (v) => Math.PI * (1 - (clamp(v) - min) / (max - min));
  const arc = (a, b) => { const p = (v) => [cx + r * Math.cos(ang(v)), cy - r * Math.sin(ang(v))]; const [x1, y1] = p(a), [x2, y2] = p(b); return `M${x1},${y1} A${r},${r} 0 0 1 ${x2},${y2}`; };
  const v = value ?? null, zone = v === null ? null : zones.find((z) => clamp(v) >= z[0] && clamp(v) <= z[1]);
  const nx = v === null ? cx : cx + (r - 14) * Math.cos(ang(v)), ny = v === null ? cy : cy - (r - 14) * Math.sin(ang(v));
  return (
    <div className="hx-gauge">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}: ${v === null ? 'no reading' : fmtUnit(unit, v)}${zone ? `, ${zone[3]}` : ''}`}>
        <path d={arc(min, max)} className="hx-gauge-track" />
        {zones.map(([a, b, c], i) => <path key={i} d={arc(Math.max(min, a), Math.min(max, b))} stroke={c} className="hx-gauge-zone" />)}
        {v !== null && clamp(v) > min && <path d={arc(min, v)} stroke={zone?.[2] || 'var(--link)'} className="hx-gauge-fill" />}
        {v !== null && <><line x1={cx} y1={cy} x2={nx} y2={ny} className="hx-gauge-needle" /><circle cx={cx} cy={cy} r={5} className="hx-gauge-hub" /></>}
        <text x={cx} y={cy - 26} textAnchor="middle" className="hx-gauge-val">{v === null ? '—' : fmtUnit(unit, v)}</text>
        <text x={cx - r} y={cy + 14} textAnchor="middle" className="hx-axis">{fmtUnit(unit, min)}</text><text x={cx + r} y={cy + 14} textAnchor="middle" className="hx-axis">{fmtUnit(unit, max)}</text>
      </svg>
      <strong>{label}</strong>{zone ? <span className={`hx-gauge-word z-${zone[4] || 'ok'}`}>{zone[3]}</span> : null}{sub && <span className="muted">{sub}</span>}
    </div>
  );
}

/* ---------- Response-time heatmap: time across, time per call up, calls as colour ---------- */
export function LatencyHeatmap({ data, height = 200 }) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState(null);
  const pad = { l: 64, r: 12, t: 6, b: 22 }, nb = data.edges.length + 1, ih = height - pad.t - pad.b, iw = W - pad.l - pad.r;
  const t0 = new Date(data.from).getTime(), t1 = new Date(data.to).getTime(), span = t1 - t0, cw = Math.max(2, (data.step * 1000 / span) * iw), ch = ih / nb;
  const bandName = (i) => (i === 0 ? `under ${fmtUnit('ms', data.edges[0])}` : i === nb - 1 ? `over ${fmtUnit('ms', data.edges[nb - 2])}` : `${fmtUnit('ms', data.edges[i - 1])}–${fmtUnit('ms', data.edges[i])}`);
  const lmax = Math.log10(1 + data.max);
  return (
    <div ref={ref} className="hx-chart" style={{ height }}>
      <svg width={W} height={height} role="img" aria-label="How long each call took over time, as a heatmap" onMouseLeave={() => setHover(null)}>
        {Array.from({ length: nb }).map((_, i) => i % 2 === 0 && <text key={i} x={pad.l - 8} y={pad.t + ih - (i + 0.5) * ch + 4} textAnchor="end" className="hx-axis">{i === 0 ? `<${fmtUnit('ms', data.edges[0])}` : fmtUnit('ms', data.edges[i - 1])}</text>)}
        {data.cols.map((c) => { const cx = pad.l + ((new Date(c.t).getTime() - t0) / span) * iw; return c.counts.map((n, i) => n > 0 && (
          <rect key={`${c.t}-${i}`} x={cx} y={pad.t + ih - (i + 1) * ch + 1} width={Math.max(1, cw - 1)} height={ch - 2} rx={2} className="hx-heat" style={{ opacity: 0.12 + 0.88 * (Math.log10(1 + n) / lmax) }}
            onMouseEnter={() => setHover({ x: cx, y: pad.t + ih - (i + 1) * ch, n, i, t: c.t, total: c.calls })} />)); })}
        {[0, 0.5, 1].map((f, k) => <text key={k} x={pad.l + f * iw} y={height - 5} textAnchor={k === 0 ? 'start' : k === 2 ? 'end' : 'middle'} className="hx-axis">{new Date(t0 + f * span).toLocaleString('en-US', span > 2 * 86400e3 ? { month: 'short', day: 'numeric' } : { hour: 'numeric', minute: '2-digit' })}</text>)}
        {!data.cols.length && <text x={pad.l + iw / 2} y={height / 2} textAnchor="middle" className="hx-axis">No query history in this period yet</text>}
      </svg>
      {hover && <div className="hx-tip" style={{ left: Math.min(hover.x + 14, W - 200), top: Math.max(0, hover.y - 10) }}><strong>{hover.n.toLocaleString('en-US')} calls</strong><span>took {bandName(hover.i)} each</span>
        <span>{Math.round((100 * hover.n) / hover.total)}% of calls · {new Date(hover.t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span></div>}
    </div>
  );
}

/* ---------- Capacity: daily size, the trend carried forward, and the limit ---------- */
export function CapacityChart({ data, height = 170 }) {
  const [ref, W] = useWidth();
  const pad = { l: 58, r: 12, t: 12, b: 22 }, ih = height - pad.t - pad.b, iw = W - pad.l - pad.r;
  const hist = data.history.map(([t, v]) => [new Date(t).getTime(), v]), proj = data.projection.map(([t, v]) => [new Date(t).getTime(), v]);
  if (!hist.length) return <p className="empty">Size history fills in from the second day.</p>;
  const t0 = hist[0][0], t1 = proj.length ? proj[1][0] : hist[hist.length - 1][0];
  const vals = [...hist, ...proj].map((p) => p[1]).concat(data.limit ? [data.limit] : []);
  const top = Math.max(...vals) * 1.08;
  const x = (t) => pad.l + ((t - t0) / Math.max(1, t1 - t0)) * iw, y = (v) => pad.t + ih - (v / top) * ih;
  const fullX = data.fullOn ? x(new Date(data.fullOn).getTime()) : null;
  return (
    <div ref={ref} className="hx-chart" style={{ height }}>
      <svg width={W} height={height} role="img" aria-label={`Database size ${fmtUnit('bytes', data.now)}${data.daysToFull !== null ? `, full in about ${Math.round(data.daysToFull)} days` : ''}`}>
        {[0, top / 2, top].map((v) => <g key={v}><line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="hx-grid" /><text x={pad.l - 8} y={y(v) + 4} textAnchor="end" className="hx-axis">{fmtUnit('bytes', v)}</text></g>)}
        {data.limit && <g><line x1={pad.l} x2={W - pad.r} y1={y(data.limit)} y2={y(data.limit)} className="hx-threshold" /><text x={pad.l + 4} y={y(data.limit) - 5} className="hx-axis hx-thr-label">Limit {fmtUnit('bytes', data.limit)}</text></g>}
        <polyline points={hist.map(([t, v]) => `${x(t)},${y(v)}`).join(' ')} className="hx-line" />
        {proj.length === 2 && <line x1={x(proj[0][0])} y1={y(proj[0][1])} x2={x(proj[1][0])} y2={y(Math.min(top, proj[1][1]))} className="hx-line hx-proj" />}
        {fullX && fullX <= W - pad.r && <g><circle cx={fullX} cy={y(data.limit)} r={5} className="hx-anom" /><text x={fullX - 6} y={y(data.limit) + 18} textAnchor="end" className="hx-axis hx-thr-label">Full {new Date(data.fullOn).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</text></g>}
        {[t0, t1].map((t, k) => <text key={k} x={x(t)} y={height - 5} textAnchor={k ? 'end' : 'start'} className="hx-axis">{new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</text>)}
      </svg>
    </div>
  );
}

/* ---------- Incident calendar: a square per day, darker with more incidents, ringed red on a day with a critical one ---------- */
export function IncidentCalendar({ data, onPick, picked }) {
  const by = Object.fromEntries(data.items.map((d) => [d.d, d]));
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const start = new Date(today); start.setDate(start.getDate() - data.days + 1); start.setDate(start.getDate() - start.getDay());
  const weeks = [];
  for (let d = new Date(start); d <= today; d.setDate(d.getDate() + 7)) weeks.push(new Date(d));
  const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const max = Math.max(1, ...data.items.map((d) => d.critical + d.warning + d.info));
  const S = 14, G = 3;
  return (
    <div className="hx-cal-wrap">
      <svg width={36 + weeks.length * (S + G)} height={22 + 7 * (S + G)} role="img" aria-label={`Incidents per day over the last ${data.days} days`}>
        {['Mon', 'Wed', 'Fri'].map((l, i) => <text key={l} x={0} y={22 + (1 + i * 2) * (S + G) + 11} className="hx-axis">{l}</text>)}
        {weeks.map((w, wi) => { const m = w.getDate() <= 7; return <g key={wi}>
          {m && <text x={36 + wi * (S + G)} y={12} className="hx-axis">{w.toLocaleDateString('en-US', { month: 'short' })}</text>}
          {Array.from({ length: 7 }).map((_, di) => {
            const d = new Date(w); d.setDate(d.getDate() + di);
            if (d > today) return null;
            const k = key(d), v = by[k], n = v ? v.critical + v.warning + v.info : 0;
            return <rect key={di} x={36 + wi * (S + G)} y={22 + di * (S + G)} width={S} height={S} rx={3}
              className={`hx-cal ${n ? '' : 'none'} ${v?.critical ? 'crit' : ''} ${picked === k ? 'picked' : ''}`} style={n ? { opacity: 0.25 + 0.75 * (n / max) } : null}
              onClick={() => onPick?.(picked === k ? null : k)}><title>{`${d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}: ${n ? `${n} ${n === 1 ? 'incident' : 'incidents'}${v.critical ? `, ${v.critical} critical` : ''}` : 'no incidents'}`}</title></rect>;
          })}</g>; })}
      </svg>
      <div className="hx-cal-key"><span>Fewer</span>{[0.25, 0.5, 0.75, 1].map((o) => <i key={o} style={{ opacity: o }} />)}<span>More</span><i className="crit-key" /><span>a critical one that day</span></div>
    </div>
  );
}

/* ---------- Log lines over time: stacked bars by kind, 2px gaps, a tooltip per bar ---------- */
export const LOG_KINDS = [['errors', 'Errors', 'var(--lv-bad)'], ['warnings', 'Warnings', 'var(--lv-warn)'], ['slow', 'Slow statements', 'var(--c1)'], ['other', 'Other', 'var(--lv-none)']];
export function LogBars({ data, height = 170 }) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState(null);
  const pad = { l: 44, r: 12, t: 10, b: 22 }, H = height, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const t0 = new Date(data.from).getTime(), t1 = new Date(data.to).getTime(), span = t1 - t0, stepMs = data.step * 1000;
  const n = Math.max(1, Math.ceil(span / stepMs)), bw = iw / n;
  const byT = new Map(data.series.map((s) => [Math.floor(new Date(s.t).getTime() / stepMs), s]));
  const first = Math.floor(t0 / stepMs);
  const bars = Array.from({ length: n }, (_, i) => byT.get(first + i) || { t: new Date((first + i) * stepMs), errors: 0, warnings: 0, slow: 0, other: 0 });
  const tot = (b) => b.errors + b.warnings + b.slow + b.other;
  const top = niceMax(Math.max(1, ...bars.map(tot)) * 1.08);
  const y = (v) => pad.t + ih - (v / top) * ih;
  const xt = [0, 0.25, 0.5, 0.75, 1].map((f) => t0 + f * span);
  const x = (t) => pad.l + ((t - t0) / span) * iw;
  return (
    <div ref={ref} className="hx-chart" style={{ height: H }}>
      <svg width={W} height={H} role="img" aria-label={`Log lines over time: ${bars.reduce((a, b) => a + b.errors, 0)} errors in this period`} onMouseLeave={() => setHover(null)}>
        {[0, top / 2, top].map((v) => <g key={v}><line x1={pad.l} x2={W - pad.r} y1={y(v)} y2={y(v)} className="hx-grid" /><text x={pad.l - 8} y={y(v) + 4} textAnchor="end" className="hx-axis">{fmtUnit('n', v)}</text></g>)}
        {xt.map((t, i) => <text key={t} x={x(t)} y={H - 5} textAnchor={i === 0 ? 'start' : i === 4 ? 'end' : 'middle'} className="hx-axis">{tLabel(new Date(t), span)}</text>)}
        {bars.map((b, i) => {
          let base = 0;
          const bx = pad.l + i * bw + (bw > 6 ? 1 : 0), w = Math.max(1, bw - (bw > 6 ? 2 : 0.5));
          return <g key={i} onMouseEnter={() => setHover({ b, i })}>
            <rect x={pad.l + i * bw} y={pad.t} width={bw} height={ih} fill="transparent" />
            {LOG_KINDS.map(([k, , c]) => { if (!b[k]) return null; const y1 = y(base + b[k]), y0 = y(base); base += b[k]; return <rect key={k} x={bx} y={y1 + (base > b[k] ? 0 : 0)} width={w} height={Math.max(1, y0 - y1 - (base > b[k] ? 2 : 0))} rx={base === tot(b) ? Math.min(3, w / 2) : 0} fill={c} />; })}
          </g>;
        })}
        {hover && <rect x={pad.l + hover.i * bw} y={pad.t} width={bw} height={ih} className="hx-pick" pointerEvents="none" />}
      </svg>
      {hover && <div className="hx-tip" style={{ left: Math.min(pad.l + hover.i * bw + bw + 8, W - 200), top: 8 }}>
        <strong>{tot(hover.b).toLocaleString('en-US')} lines</strong><span>{new Date(hover.b.t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
        {LOG_KINDS.filter(([k]) => hover.b[k]).map(([k, name, c]) => <span key={k} className="hx-tip-row"><i style={{ background: c }} />{name}<b>{hover.b[k].toLocaleString('en-US')}</b></span>)}
      </div>}
    </div>
  );
}
export const LogLegend = () => <div className="hx-legend">{LOG_KINDS.map(([k, name, c]) => <span key={k}><i style={{ background: c }} />{name}</span>)}</div>;
