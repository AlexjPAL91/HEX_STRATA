// Small SVG charts for monitoring: one series per chart (small multiples, never two scales), 2px line,
// recessive grid, a dashed threshold where a rule applies, and a crosshair with the reading under the pointer.
import { useEffect, useRef, useState } from 'react';

export const UNITS = {
  ms: (v) => `${v >= 1000 ? (v / 1000).toFixed(1) + ' s' : Math.round(v) + ' ms'}`,
  s: (v) => (v >= 3600 ? `${(v / 3600).toFixed(1)} h` : v >= 120 ? `${Math.round(v / 60)} min` : `${Math.round(v)} s`),
  pct: (v) => `${v >= 10 || v === 0 ? Math.round(v) : v.toFixed(1)}%`,
  bytes: (v) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, x = Math.abs(v); while (x >= 1024 && i < 4) { x /= 1024; i++; } return `${x >= 100 || !i ? Math.round(x) : x.toFixed(1)} ${u[i]}`; },
  bytes_rate: (v) => `${UNITS.bytes(v)}/s`,
  rate: (v) => `${v < 10 ? v.toFixed(1) : Math.round(v).toLocaleString('en-US')}/s`,
  n: (v) => Math.round(v).toLocaleString('en-US'),
  bool: (v) => (v >= 1 ? 'Up' : 'Down'),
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

/** points: [[time, value]], from/to: the window, step: seconds between buckets (gaps longer than 2.5 steps break the line). */
export function LineChart({ points, from, to, step = 60, unit = 'n', threshold = null, height = 150, label, max: fixedMax = null }) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState(null);
  const pad = { l: 52, r: 12, t: 10, b: 22 }, H = height, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b;
  const t0 = new Date(from).getTime(), t1 = new Date(to).getTime(), span = Math.max(1, t1 - t0);
  const pts = (points || []).map(([t, v]) => [new Date(t).getTime(), v === null ? null : Number(v)]).filter(([t]) => t >= t0 - step * 1000);
  const vals = pts.map((p) => p[1]).filter((v) => v !== null);
  // a floor per unit so a flat line at zero still gets a readable axis
  const FLOOR = { n: 4, bool: 1, pct: 1, ms: 10, s: 60, rate: 1, bytes: 1024, bytes_rate: 1024 };
  const top = fixedMax ?? niceMax(Math.max(...vals, threshold !== null && threshold > 0 ? threshold * 1.1 : 0, FLOOR[unit] ?? 1) * 1.08);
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
        {threshold !== null && threshold <= top && <g><line x1={pad.l} x2={W - pad.r} y1={y(threshold)} y2={y(threshold)} className="hx-threshold" />
          <text x={W - pad.r} y={y(threshold) - 5} textAnchor="end" className="hx-axis hx-thr-label">Alert {fmtUnit(unit, threshold)}</text></g>}
        {segs.map((s, i) => s.length === 1
          ? <circle key={i} cx={s[0][0]} cy={s[0][1]} r={3} className="hx-dot" />
          : <polyline key={i} points={s.map((p) => p.join(',')).join(' ')} className="hx-line" />)}
        {hover && <g><line x1={x(hover[0])} x2={x(hover[0])} y1={pad.t} y2={pad.t + ih} className="hx-cross" /><circle cx={x(hover[0])} cy={y(hover[1])} r={4.5} className="hx-dot hx-dot-hover" /></g>}
        {!vals.length && <text x={pad.l + iw / 2} y={pad.t + ih / 2} textAnchor="middle" className="hx-axis">No readings in this period</text>}
      </svg>
      {hover && <div className="hx-tip" style={tip}><strong>{fmtUnit(unit, hover[1])}</strong><span>{new Date(hover[0]).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span></div>}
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
