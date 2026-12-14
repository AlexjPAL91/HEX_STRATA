import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { Card, Notice, useLoad, Loading } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { useLook } from '../../look.js';
import { bytes } from './Strata.jsx';

/* ---------- The estate map: every database in Hex › Databases, in the style chosen in Admin › Appearance ---------- */

// isometric projection (style "iso"): floor units (gx, gy) and height z → pixels; "network" looks straight down
const U = 30, COS = 0.866, SIN = 0.5;
const ISO = (gx, gy, z = 0) => [(gx - gy) * COS * U, (gx + gy) * SIN * U - z * U];
const FLAT = (gx, gy) => [gx * U * 1.3, gy * U * 1.3];
const pts = (...ps) => ps.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
const CELL = 3.1, HALF = 0.8, PAD = 1.0;
const TONE_HEX = { ok: '#6F8FCF', done: '#6F8FCF', warn: '#E5A93A', bad: '#E0604A', ext: '#5B6378' };
const LINE = { ok: '#7FA3E6', done: '#7FA3E6', warn: '#F2B23E', bad: '#F06A52' };
const ZONE = ['#3D63DD', '#1E9E6A', '#C77700', '#8B5CF6', '#0EA5B7', '#D9467A', '#65A30D', '#E05D2E', '#64748B'];
const PLATFORM = [[/sql server/i, '#C2410C', 'SQL Server'], [/oracle/i, '#DC2626', 'Oracle'], [/hana|sap/i, '#2563EB', 'SAP HANA'], [/snowflake/i, '#0EA5E9', 'Snowflake'],
  [/postgres/i, '#4F46E5', 'PostgreSQL'], [/mongo/i, '#16A34A', 'MongoDB'], [/mysql|maria/i, '#0891B2', 'MySQL'], [/sqlite/i, '#64748B', 'SQLite']];
const TONE = { bad: ['bad', 'Needs action'], warn: ['warn', 'Needs a look'], ok: ['good', 'Healthy'], done: ['good', 'Healthy'] };
const SRC = { live: 'Read live from the database', loaded: 'Loaded catalog', sample: 'Sample catalog' };
const CANVAS = {
  dark: { slabTop: '#283259', slabL: '#1B2347', slabR: '#151C3B', extTop: '#252C47', label: '#E6EAF5', sub: '#9AA6C8', halo: '#121836', count: 'rgba(10,16,40,0.78)', shadow: 0.25, line: '#0B1029', ring: '#151C3B' },
  light: { slabTop: '#FFFFFF', slabL: '#CBD5E4', slabR: '#B8C4D8', extTop: '#F1F3F7', label: '#16205B', sub: '#5B6480', halo: '#F4F6FA', count: 'rgba(255,255,255,0.92)', shadow: 0.12, line: '#FFFFFF', ring: '#FFFFFF' },
};

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const shade = (h, t) => '#' + rgb(h).map((c) => Math.round(t > 0 ? c + (255 - c) * t : c * (1 + t)).toString(16).padStart(2, '0')).join('');
export const platformOf = (p = '') => PLATFORM.find(([re]) => re.test(p)) || [null, '#7C8499', 'Other'];

/** Zones on a grid of their own; databases in a grid on each zone. Grows as databases and zones are added. */
function layout(dbs, zones, externals, wide = 1) {
  const all = [...zones.map((z) => ({ ...z, items: dbs.filter((d) => d.zone === z.name) }))];
  if (externals.length) all.push({ name: 'Outside the estate', ext: true, items: externals.map((e) => ({ ...e, ext: true, id: 'ext:' + e.name })) });
  const perRow = Math.max(1, Math.min(all.length, Math.ceil(Math.sqrt(all.length * wide))));
  const out = [], pos = {};
  let gy = 0;
  for (let r = 0; r < all.length; r += perRow) {
    const row = all.slice(r, r + perRow);
    let gx = 0, depth = 0;
    for (const z of row) {
      const cols = Math.max(1, Math.ceil(Math.sqrt(z.items.length))), rows = Math.max(1, Math.ceil(z.items.length / cols));
      const w = cols * CELL + PAD, d = rows * CELL + PAD;
      out.push({ ...z, x: gx, y: gy, w, d, colour: z.ext ? '#7C8499' : ZONE[out.length % ZONE.length] });
      z.items.forEach((it, i) => { pos[it.id] = { gx: gx + PAD / 2 + (i % cols) * CELL + CELL / 2, gy: gy + PAD / 2 + Math.floor(i / cols) * CELL + CELL / 2, zone: z.name }; });
      gx += w + 1.7; depth = Math.max(depth, d);
    }
    gy += depth + 1.7;
  }
  return { zones: out, pos };
}

function sizeT(d, range) {
  if (d.ext || !d.sizeBytes) return null;
  const [lo, hi] = range;
  return hi > lo ? (Math.log10(d.sizeBytes) - lo) / (hi - lo) : 0.5;
}

/**
 * cfg: { style: iso | network | tiles | list, colourBy: status | platform | zone, pipelines, canvas: dark | light, labels: full | name | none }.
 * Admin › Appearance passes a draft cfg for its live preview (preview = smaller, no links out).
 */
export function EstateMap({ cfg: given, preview = false, height }) {
  const { look } = useLook();
  const cfg = given || look.estate;
  const [params] = useSearchParams();
  const [e, , err] = useLoad(() => api.get('/api/strata/estate'));
  const nav = useNavigate();
  const [tab, setTab] = useState(cfg.style === 'list' ? 'table' : 'map');
  const [sel, setSel] = useState(null), [filter, setFilter] = useState('all'), [q, setQ] = useState(preview ? '' : params.get('q') || ''), [pipes, setPipes] = useState(cfg.pipelines);
  const [view, setView] = useState({ z: 1, x: 0, y: 0 }), [sort, setSort] = useState({ k: 'name', d: 1 });
  useEffect(() => { setTab(cfg.style === 'list' ? 'table' : 'map'); setSel(null); }, [cfg.style]);
  useEffect(() => { setPipes(cfg.pipelines); }, [cfg.pipelines]);
  const style = cfg.style === 'list' ? 'iso' : cfg.style, flat = style === 'network', svgMap = style === 'iso' || style === 'network';
  const C = CANVAS[cfg.canvas] || CANVAS.dark;
  const P = flat ? (gx, gy) => FLAT(gx, gy) : ISO;
  const box = useRef(null), drag = useRef(null);
  const dbs = e?.databases || [];
  const L = useMemo(() => (e ? layout(e.databases, e.zones, e.externals, cfg.style === 'network' ? 2.2 : 1) : null), [e, cfg.style]);
  const range = useMemo(() => { const v = dbs.filter((d) => d.sizeBytes).map((d) => Math.log10(d.sizeBytes)); return v.length ? [Math.min(...v), Math.max(...v)] : [0, 1]; }, [dbs]);
  const zoneColour = useMemo(() => Object.fromEntries((L?.zones || []).map((z) => [z.name, z.colour])), [L]);
  const colourOf = (n) => (n.ext ? TONE_HEX.ext : cfg.colourBy === 'platform' ? platformOf(n.platform)[1] : cfg.colourBy === 'zone' ? zoneColour[n.zone] : TONE_HEX[n.tone] || TONE_HEX.ok);
  const nodes = useMemo(() => {
    if (!L) return [];
    const list = [...dbs, ...e.externals.map((x) => ({ ...x, ext: true, id: 'ext:' + x.name, tone: 'ext' }))];
    return list.map((d) => { const t = sizeT(d, range); return { ...d, ...L.pos[d.id], t, h: d.ext ? 0.18 : t === null ? 0.9 : 0.7 + t * 2.6, r: d.ext ? 9 : t === null ? 15 : 13 + t * 17 }; })
      .sort((a, b) => a.gx + a.gy - (b.gx + b.gy));
  }, [L, dbs, e, range]);
  const byKey = useMemo(() => Object.fromEntries(nodes.map((n) => [n.ext ? n.id : n.name, n])), [nodes]);
  const keyOf = (n) => (n.ext ? n.id : n.name);
  const endKey = (s) => s.db || 'ext:' + s.ext;
  const S = sel ? byKey[sel] : null;
  const related = useMemo(() => {
    if (!S || !e) return null;
    const k = keyOf(S), set = new Set([k]);
    e.pipelines.forEach((p) => { const a = endKey(p.from), b = endKey(p.to); if (a === k || b === k) { set.add(a); set.add(b); } });
    return set;
  }, [S, e]);
  const hit = q.trim().toLowerCase();
  const needs = (d) => ['bad', 'warn'].includes(d.tone) || d.backup?.tone === 'bad' || d.pipes?.bad > 0;
  const shown = (d) => (filter === 'all' || (filter === 'issues' ? needs(d) : d.zone === filter)) && (!hit || `${d.name} ${d.platform || ''} ${d.runs || ''} ${d.zone || ''}`.toLowerCase().includes(hit));
  // where a database sits on screen (before pan and zoom): the top of the block, or the circle's centre
  const anchor = (n) => (flat ? P(n.gx, n.gy) : P(n.gx, n.gy, n.h));

  const bounds = useMemo(() => {
    if (!L || !svgMap) return null;
    const xs = [], ys = [];
    L.zones.forEach((z) => [[z.x, z.y], [z.x + z.w, z.y], [z.x + z.w, z.y + z.d], [z.x, z.y + z.d]].forEach(([a, b]) => { const [x, y] = P(a, b); xs.push(x); ys.push(y); }));
    if (!flat) L.zones.forEach((z) => { const [x, y] = P(z.x, z.y + z.d); xs.push(x - 10 - (z.name.length * 7.4 + 44) * 1.3); ys.push(y + 30); });
    nodes.forEach((n) => { const [x, y] = flat ? P(n.gx, n.gy) : P(n.gx, n.gy, n.h + 1.4); xs.push(x); ys.push(y + (flat ? n.r + 34 : 0)); if (flat) ys.push(y - n.r - 30); });
    return { x0: Math.min(...xs) - 20, y0: Math.min(...ys) - (flat ? 70 : 40), x1: Math.max(...xs) + 30, y1: Math.max(...ys) + 40 };
  }, [L, nodes, svgMap, flat]); // eslint-disable-line
  const fit = () => { if (!box.current || !bounds) return; const W = box.current.clientWidth, H = box.current.clientHeight; const z = Math.min(1.6, Math.max(0.2, Math.min(W / (bounds.x1 - bounds.x0), H / (bounds.y1 - bounds.y0)))); setView({ z, x: (W - (bounds.x1 - bounds.x0) * z) / 2 - bounds.x0 * z, y: (H - (bounds.y1 - bounds.y0) * z) / 2 - bounds.y0 * z }); };
  useEffect(() => { if (tab === 'map') fit(); }, [bounds, tab]); // eslint-disable-line
  const zoom = (f, cx, cy) => setView((v) => { const z = Math.min(3, Math.max(0.2, v.z * f)); const W = box.current.clientWidth, H = box.current.clientHeight; const px = cx ?? W / 2, py = cy ?? H / 2; return { z, x: px - (px - v.x) * (z / v.z), y: py - (py - v.y) * (z / v.z) }; });
  useEffect(() => {
    const el = box.current; if (!el) return;
    const onWheel = (ev) => { if (!ev.ctrlKey && !ev.metaKey) return; ev.preventDefault(); const r = el.getBoundingClientRect(); zoom(ev.deltaY < 0 ? 1.12 : 1 / 1.12, ev.clientX - r.left, ev.clientY - r.top); };
    el.addEventListener('wheel', onWheel, { passive: false }); return () => el.removeEventListener('wheel', onWheel);
  });
  const focusZone = (name) => {
    setFilter(name); setSel(null);
    const z = L.zones.find((x) => x.name === name); if (!z || !box.current || !svgMap) return;
    const [cx, cy] = P(z.x + z.w / 2, z.y + z.d / 2); const W = box.current.clientWidth, H = box.current.clientHeight; const zz = Math.max(view.z, 1.1);
    setView({ z: zz, x: W / 2 - cx * zz, y: H / 2 - cy * zz });
  };
  const pickNode = (k) => {
    setSel(k);
    const n = k && byKey[k]; if (!n || !box.current || !svgMap) return;
    const W = box.current.clientWidth, H = box.current.clientHeight, free = W > 760 ? W - 372 : W;
    // bring the database and everything it exchanges data with into the part of the map the panel doesn't cover
    const keys = new Set([k]);
    e.pipelines.forEach((p) => { const a = endKey(p.from), b = endKey(p.to); if (a === k) keys.add(b); if (b === k) keys.add(a); });
    const ps = [...keys].map((x) => byKey[x]).filter(Boolean).map((m) => (flat ? P(m.gx, m.gy) : P(m.gx, m.gy, m.h / 2)));
    const xs = ps.map((p) => p[0]), ys = ps.map((p) => p[1]);
    const w = Math.max(...xs) - Math.min(...xs) + 160, h = Math.max(...ys) - Math.min(...ys) + 160;
    const z = Math.max(0.35, Math.min(view.z, (free - 20) / w, (H - 20) / h));
    setView({ z, x: free / 2 - ((Math.max(...xs) + Math.min(...xs)) / 2) * z, y: H / 2 - ((Math.max(...ys) + Math.min(...ys)) / 2) * z });
  };
  const openMap = (name) => !preview && nav(`/hex/dbSchema?db=${encodeURIComponent(name)}`);

  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!e) return <Card title="Database estate"><Loading /></Card>;
  const issues = dbs.filter(needs).length;
  const failing = e.pipelines.filter((p) => p.tone === 'bad').length;
  const totalSize = dbs.reduce((s, d) => s + (d.sizeBytes || 0), 0);
  const pipesOf = (k) => e.pipelines.filter((p) => endKey(p.from) === k || endKey(p.to) === k);
  const t = Math.min(1.35, Math.max(1, 1 / view.z));
  const showLabel = (n, on) => cfg.labels !== 'none' || on;
  const showSub = (n, on) => !n.ext && (on || (cfg.labels === 'full' && view.z >= 0.9));

  const rows = [...dbs.filter(shown)].sort((a, b) => {
    const v = (d) => ({ name: d.name, platform: d.platform, zone: d.zone, size: d.sizeBytes || 0, status: ['bad', 'warn', 'ok', 'done'].indexOf(d.tone), backup: d.backup?.status || '', tables: d.catalog?.tables || 0, pipes: d.pipes.in + d.pipes.out })[sort.k];
    const x = v(a), y = v(b); return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * sort.d;
  });
  const Th = ({ k, children }) => <th><button type="button" className="link" onClick={() => setSort((s) => ({ k, d: s.k === k ? -s.d : 1 }))}>{children}{sort.k === k ? (sort.d > 0 ? ' ↑' : ' ↓') : ''}</button></th>;
  const legend = cfg.colourBy === 'platform' ? [...new Map(dbs.map((d) => { const p = platformOf(d.platform); return [p[2], p[1]]; })).entries()]
    : cfg.colourBy === 'zone' ? L.zones.filter((z) => !z.ext).map((z) => [z.name, z.colour])
      : [['Healthy', TONE_HEX.ok], ['Needs a look', TONE_HEX.warn], ['Needs action', TONE_HEX.bad]];

  const pipelinePaths = pipes && svgMap && e.pipelines.map((p) => {
    const A = byKey[endKey(p.from)], B = byKey[endKey(p.to)]; if (!A || !B) return null;
    let [x1, y1] = anchor(A), [x2, y2] = anchor(B);
    let mx, my;
    if (flat) {
      // leave each circle at its edge, bowed to one side so two-way and crossing lines stay apart
      const dx = x2 - x1, dy = y2 - y1, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
      x1 += ux * (A.r + 3); y1 += uy * (A.r + 3); x2 -= ux * (B.r + 6); y2 -= uy * (B.r + 6);
      mx = (x1 + x2) / 2 - uy * d * 0.18; my = (y1 + y2) / 2 + ux * d * 0.18;
    } else { const lift = 30 + Math.hypot(x2 - x1, y2 - y1) * 0.12; mx = (x1 + x2) / 2; my = Math.min(y1, y2) - lift; }
    const hot = S && (A === S || B === S), dim = (S && !hot) || (!A.ext && !shown(A) && !B.ext && !shown(B));
    const c = LINE[p.tone] || LINE.ok, live = ['ok', 'warn'].includes(p.tone) && /running|lagging/i.test(p.status), mk = p.tone in LINE ? p.tone : 'ok';
    return <g key={p.id} opacity={dim ? 0.12 : hot ? 1 : 0.85}>
      <path d={`M${x1},${y1} Q${mx},${my} ${x2},${y2}`} fill="none" stroke={C.line} strokeWidth={hot ? 7 : 5} opacity={0.6} />
      <path d={`M${x1},${y1} Q${mx},${my} ${x2},${y2}`} fill="none" stroke={c} strokeWidth={hot ? 3.5 : 2.2} strokeDasharray={p.tone === 'bad' ? '7 6' : live ? '10 8' : undefined} className={live ? 'est-flow' : undefined}
        markerEnd={`url(#est-arrow-${mk})`} markerStart={p.both ? `url(#est-arrow-${mk})` : undefined}><title>{`${p.name} · ${p.how} · ${p.status}`}</title></path>
    </g>;
  });

  const zoneDim = (z) => (filter !== 'all' && filter !== 'issues' && filter !== z.name) || (related && !z.items.some((it) => related.has(it.ext ? it.id : it.name)));
  const nodeDim = (n) => (!n.ext && !shown(n)) || (related && !related.has(keyOf(n)));
  const keyDown = (k) => (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); pickNode(k); } };

  const isoScene = <>
    {L.zones.map((z) => { const a = P(z.x, z.y), b = P(z.x + z.w, z.y), c = P(z.x + z.w, z.y + z.d), d = P(z.x, z.y + z.d), T = 0.35;
      return <g key={z.name} opacity={zoneDim(z) ? 0.35 : 1}>
        <polygon points={pts(d, c, P(z.x + z.w, z.y + z.d, -T), P(z.x, z.y + z.d, -T))} fill={C.slabL} />
        <polygon points={pts(c, b, P(z.x + z.w, z.y, -T), P(z.x + z.w, z.y + z.d, -T))} fill={C.slabR} />
        <polygon points={pts(a, b, c, d)} fill={z.ext ? C.extTop : C.slabTop} stroke={z.colour} strokeWidth={1.6} strokeOpacity={0.8} strokeDasharray={z.ext ? '6 5' : undefined} />
      </g>; })}
    {nodes.map((n) => { const { gx, gy, h } = n, s = HALF, base = colourOf(n), k = keyOf(n), on = sel === k;
      const f = [shade(base, 0.28), base, shade(base, -0.22)];
      const top = [P(gx - s, gy - s, h), P(gx + s, gy - s, h), P(gx + s, gy + s, h), P(gx - s, gy + s, h)];
      return <g key={k} data-node={k} className="est-node" opacity={nodeDim(n) ? 0.22 : 1} tabIndex={0} role="button" aria-label={`${n.name}${n.status ? ', ' + n.status : ''}`} onKeyDown={keyDown(k)}>
        <ellipse cx={P(gx, gy)[0]} cy={P(gx, gy)[1] + 2} rx={s * 2 * COS * U * 0.9} ry={s * 2 * SIN * U * 0.9} fill="#000" opacity={C.shadow} />
        <polygon points={pts(P(gx - s, gy + s, 0), P(gx + s, gy + s, 0), P(gx + s, gy + s, h), P(gx - s, gy + s, h))} fill={f[1]} />
        <polygon points={pts(P(gx + s, gy + s, 0), P(gx + s, gy - s, 0), P(gx + s, gy - s, h), P(gx + s, gy + s, h))} fill={f[2]} />
        <polygon points={pts(...top)} fill={f[0]} stroke={on ? '#F2B705' : 'rgba(255,255,255,0.35)'} strokeWidth={on ? 3 : 1} />
        {on && <polygon points={pts(P(gx - s, gy + s, 0), P(gx + s, gy + s, 0), P(gx + s, gy - s, 0), P(gx + s, gy - s, h), P(gx - s, gy - s, h), P(gx - s, gy + s, h))} fill="none" stroke="#F2B705" strokeWidth={3} strokeLinejoin="round" />}
        {!n.ext && n.catalog && <text x={P(gx, gy, h)[0]} y={P(gx, gy, h)[1] + 4} textAnchor="middle" fontSize="12" fontWeight="800" fill="rgba(10,16,40,0.78)">{n.catalog.tables}</text>}
        {!n.ext && (n.tone === 'bad' || n.backup?.tone === 'bad') && <g transform={`translate(${P(gx - s, gy - s, h)[0]} ${P(gx - s, gy - s, h)[1] - 4})`}><circle r={8} fill="#F06A52" stroke={C.ring} strokeWidth={2} /><text y={4} textAnchor="middle" fontSize="11" fontWeight="800" fill="#fff">!</text></g>}
      </g>; })}
    {pipelinePaths}
    {nodes.map((n) => { const k = keyOf(n), on = sel === k; const [bx, by] = P(n.gx + HALF, n.gy + HALF, 0);
      return <g key={k} data-node={k} className="est-node" opacity={nodeDim(n) ? 0.22 : 1}>
        {showLabel(n, on) && <text x={bx} y={by + 17 * t} textAnchor="middle" fontSize={13 * t} fontWeight="700" fill={on ? '#F2B705' : C.label} stroke={C.halo} className="est-label">{n.name.length > 20 ? n.name.slice(0, 19) + '…' : n.name}</text>}
        {showSub(n, on) && <text x={bx} y={by + 32 * t} textAnchor="middle" fontSize={11 * t} fill={C.sub} stroke={C.halo} className="est-label">{(n.platform || '').length > 24 ? n.platform.slice(0, 23) + '…' : n.platform}</text>}
      </g>; })}
    {L.zones.map((z) => { const [lx, ly] = P(z.x, z.y + z.d), w = z.name.length * 7.4 + 44;
      return <g key={z.name} opacity={zoneDim(z) ? 0.45 : 1}>
        <g transform={`translate(${lx - 8} ${ly + 8}) scale(${Math.min(1.3, Math.max(1, 1 / view.z))})`} style={{ cursor: z.ext ? 'default' : 'pointer' }} data-zone={z.ext ? undefined : z.name}>
          <rect x={-w} y={-12} width={w} height={24} rx={5} fill={z.colour} />
          <text x={-w + 10} y={4.5} fill="#fff" fontSize="13" fontWeight="700">{z.name} · {z.items.length}</text>
        </g>
      </g>; })}
  </>;

  const networkScene = <>
    {L.zones.map((z) => { const [x0, y0] = P(z.x, z.y), [x1, y1] = P(z.x + z.w, z.y + z.d), w = z.name.length * 7.2 + 40;
      return <g key={z.name} opacity={zoneDim(z) ? 0.35 : 1}>
        <rect x={x0} y={y0} width={x1 - x0} height={y1 - y0} rx={18} fill={z.ext ? C.extTop : C.slabTop} stroke={z.colour} strokeWidth={1.8} strokeOpacity={0.85} strokeDasharray={z.ext ? '6 5' : undefined} />
        <g transform={`translate(${x0 + 12} ${y0 - 12})`} style={{ cursor: z.ext ? 'default' : 'pointer' }} data-zone={z.ext ? undefined : z.name}>
          <rect width={w} height={24} rx={12} fill={z.colour} /><text x={12} y={16.5} fill="#fff" fontSize="12.5" fontWeight="700">{z.name} · {z.items.length}</text>
        </g>
      </g>; })}
    {pipelinePaths}
    {nodes.map((n) => { const k = keyOf(n), on = sel === k, [cx, cy] = P(n.gx, n.gy), base = colourOf(n);
      return <g key={k} data-node={k} className="est-node" opacity={nodeDim(n) ? 0.22 : 1} tabIndex={0} role="button" aria-label={`${n.name}${n.status ? ', ' + n.status : ''}`} onKeyDown={keyDown(k)}>
        <circle cx={cx} cy={cy + 3} r={n.r} fill="#000" opacity={C.shadow} />
        <circle cx={cx} cy={cy} r={n.r} fill={base} stroke={on ? '#F2B705' : C.ring} strokeWidth={on ? 4 : 2.5} />
        {!n.ext && n.catalog && <text x={cx} y={cy + 4.5} textAnchor="middle" fontSize={n.r > 18 ? 13 : 11} fontWeight="800" fill="#fff">{n.catalog.tables}</text>}
        {!n.ext && (n.tone === 'bad' || n.backup?.tone === 'bad') && <g transform={`translate(${cx + n.r * 0.72} ${cy - n.r * 0.72})`}><circle r={8} fill="#F06A52" stroke={C.ring} strokeWidth={2} /><text y={4} textAnchor="middle" fontSize="11" fontWeight="800" fill="#fff">!</text></g>}
        {showLabel(n, on) && <text x={cx} y={cy + n.r + 16 * t} textAnchor="middle" fontSize={13 * t} fontWeight="700" fill={on ? '#B98900' : C.label} stroke={C.halo} className="est-label">{n.name.length > 20 ? n.name.slice(0, 19) + '…' : n.name}</text>}
        {showSub(n, on) && <text x={cx} y={cy + n.r + 30 * t} textAnchor="middle" fontSize={11 * t} fill={C.sub} stroke={C.halo} className="est-label">{(n.platform || '').length > 24 ? n.platform.slice(0, 23) + '…' : n.platform}</text>}
      </g>; })}
  </>;

  const tilesScene = <div className="est-tiles">
    {L.zones.filter((z) => !z.ext && z.items.some(shown)).map((z) => <section key={z.name} className="est-zone">
      <h3><button type="button" className="link" onClick={() => setFilter(filter === z.name ? 'all' : z.name)}><i style={{ background: z.colour }} />{z.name}<span className="muted"> · {z.items.filter(shown).length}</span></button></h3>
      <div className="est-tilegrid">{z.items.filter(shown).map((d) => { const on = sel === d.name, base = colourOf(d), st = sizeT(d, range);
        return <button key={d.id} type="button" className="est-tile" aria-pressed={on} onClick={() => setSel(on ? null : d.name)} style={{ '--tile': base }}>
          <span className="est-tile-top"><strong>{d.name}</strong>{(d.tone === 'bad' || d.backup?.tone === 'bad') && <span className="est-bang" aria-label="Needs action">!</span>}</span>
          <span className="muted">{d.platform}</span>
          <span className="est-size" title={d.size}><span style={{ width: `${st === null ? 0 : 12 + st * 88}%` }} /></span>
          <span className="est-tile-foot"><span className={`pill ${TONE[d.tone][0]}`}>{d.status}</span>{d.sizeBytes ? <span className="muted">{d.size}</span> : null}
            <span className="muted">{d.catalog ? `${d.catalog.tables} tables` : 'no catalog'}</span>{d.pipes.bad > 0 && <span className="pill bad">{d.pipes.bad} failing</span>}</span>
        </button>; })}</div>
    </section>)}
    {e.externals.length > 0 && filter === 'all' && <section className="est-zone"><h3><i style={{ background: '#7C8499' }} />Outside the estate<span className="muted"> · {e.externals.length}</span></h3>
      <div className="est-extchips">{e.externals.map((x) => <button key={x.name} type="button" aria-pressed={sel === 'ext:' + x.name} onClick={() => setSel('ext:' + x.name)}>{x.name}</button>)}</div></section>}
    {!dbs.some(shown) && <p className="muted">No databases match.</p>}
  </div>;

  const panel = S && <aside className={`est-panel ${style === 'tiles' ? 'static' : ''}`} aria-label={`Details of ${S.name}`}>
    {S.ext ? <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span className="muted">Outside the estate</span><span style={{ flex: 1 }} /><button type="button" className="link" onClick={() => setSel(null)}>Clear</button></div>
      <strong style={{ fontSize: 17 }}>{S.name}</strong>
      <span className="muted">A system that feeds or is fed by the estate, named in Pipelines. Add it under Databases to put it on the map with its details.</span>
      <PipeList list={pipesOf(S.id)} me={S.id} pick={pickNode} />
    </> : <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: zoneColour[S.zone] }} /><span className="muted">{S.zone}</span><span style={{ flex: 1 }} /><button type="button" className="link" onClick={() => setSel(null)}>Clear</button></div>
      <div><strong style={{ fontSize: 18 }}>{S.name}</strong><div className="muted">{S.runs}</div></div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}><span className={`pill ${TONE[S.tone][0]}`}>{S.status}</span>{S.live && S.live.label !== S.status && <span className={`pill ${{ down: 'bad', critical: 'bad', warning: 'warn', ok: 'good' }[S.live.status] || ''}`}>Live: {S.live.label}</span>}{S.pipes.bad > 0 && <span className="pill bad">{S.pipes.bad} pipeline{S.pipes.bad > 1 ? 's' : ''} failing</span>}</div>
      {!preview && <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <button type="button" className="btn primary small" onClick={() => openMap(S.name)}><Icon name="layers" size={14} />Open table map</button>
        {S.live && <Link className="btn small" to={S.live.link}><Icon name="pulse" size={14} />Live monitor</Link>}
        <Link className="btn small" to={S.link}>Open record</Link>
      </div>}
      <div className="strata-mini">{[['Platform', S.platform], ['Size', S.size], ['Where', S.where], ['Tables', S.catalog ? `${S.catalog.tables} · ${S.catalog.links} links` : 'No catalog yet']].map(([k, v]) => <div key={k}><span className="muted">{k}</span><strong style={{ wordBreak: 'break-word' }}>{v}</strong></div>)}</div>
      {S.catalog && <span className="muted" style={{ fontSize: 12 }}>{SRC[S.catalog.source]}{S.catalog.source === 'sample' ? ': load the real one from the table map.' : ''}</span>}
      <strong style={{ fontSize: 13 }}>Backups and recovery</strong>
      {S.backup ? <div className="est-kv">
        <span>Status</span><span><span className={`pill ${S.backup.tone === 'bad' ? 'bad' : S.backup.tone === 'warn' ? 'warn' : 'good'}`}>{S.backup.status}</span></span>
        <span>Method</span><span>{S.backup.method}</span><span>Last backup</span><span>{S.backup.last}</span>
        <span>RPO target / actual</span><span>{S.backup.rpo}</span><span>RTO target</span><span>{S.backup.rto}</span><span>Last restore test</span><span>{S.backup.test}</span>
      </div> : <span className="muted">Not recorded under Backups and recovery.</span>}
      <strong style={{ fontSize: 13 }}>Pipelines</strong>
      <PipeList list={pipesOf(S.name)} me={S.name} pick={pickNode} />
    </>}
  </aside>;

  return (
    <Card title="Database estate" sub={`${dbs.length} databases · ${L.zones.filter((z) => !z.ext).length} places · ${e.pipelines.length} pipelines`}
      end={<span className="tabs" style={{ flexWrap: 'wrap' }}>
        <span className="tabs" role="group" aria-label="View">{[['map', style === 'tiles' ? 'Tiles' : 'Map'], ['table', 'Comparison table']].map(([id, name]) => <button key={id} type="button" className="tab" aria-pressed={tab === id} onClick={() => setTab(id)}>{name}</button>)}</span>
        {!preview && <Link className="btn small" to="/hex/dbEstate"><Icon name="database" size={14} />Add a database</Link>}
      </span>}>
      <div className="est-bar">
        <span className="est-chips" role="group" aria-label="Show">
          <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>All databases <b>{dbs.length}</b></button>
          <button type="button" aria-pressed={filter === 'issues'} onClick={() => setFilter('issues')} className="bad">Needs attention <b>{issues}</b></button>
          {e.zones.map((z) => <button key={z.name} type="button" aria-pressed={filter === z.name} onClick={() => focusZone(z.name)}>{z.name} <b>{z.count}</b></button>)}
        </span>
        <span style={{ flex: 1 }} />
        <input className="input" placeholder="Find a database" aria-label="Find a database" value={q} onChange={(ev) => setQ(ev.target.value)} style={{ height: 34, width: 180 }} />
        {tab === 'map' && svgMap && <label className="check"><input type="checkbox" checked={pipes} onChange={(ev) => setPipes(ev.target.checked)} /> Pipelines</label>}
      </div>

      {tab === 'table' ? (
        <div className="table-wrap"><table className="data est-table"><thead><tr><Th k="name">Database</Th><Th k="platform">Platform</Th><Th k="zone">Where</Th><Th k="size">Size</Th><Th k="status">Status</Th><Th k="backup">Backups</Th><Th k="pipes">Pipelines</Th><Th k="tables">Tables</Th><th /></tr></thead>
          <tbody>{rows.map((d) => <tr key={d.id}>
            <td>{preview ? <strong>{d.name}</strong> : <Link to={d.link} style={{ fontWeight: 600 }}>{d.name}</Link>}<div className="muted" style={{ fontSize: 12 }}>{d.runs}</div></td>
            <td><span className="est-dot" style={{ background: platformOf(d.platform)[1] }} />{d.platform}</td><td>{d.zone}{d.where && d.where !== d.zone ? <div className="muted" style={{ fontSize: 12 }}>{d.where}</div> : null}</td>
            <td style={{ whiteSpace: 'nowrap' }}>{d.size}</td>
            <td><span className={`pill ${TONE[d.tone][0]}`}>{d.status}</span></td>
            <td>{d.backup ? <><span className={`pill ${d.backup.tone === 'bad' ? 'bad' : d.backup.tone === 'warn' ? 'warn' : 'good'}`}>{d.backup.status}</span><div className="muted" style={{ fontSize: 12 }}>RPO {d.backup.rpo}</div></> : <span className="muted">Not recorded</span>}</td>
            <td style={{ whiteSpace: 'nowrap' }}>{d.pipes.in} in · {d.pipes.out} out{d.pipes.bad ? <div style={{ color: 'var(--m-bad)', fontSize: 12, fontWeight: 600 }}>{d.pipes.bad} failing</div> : null}</td>
            <td>{d.catalog ? <>{d.catalog.tables}<div className="muted" style={{ fontSize: 12 }}>{SRC[d.catalog.source]}</div></> : <span className="muted">No catalog</span>}</td>
            <td>{!preview && <button type="button" className="btn small" onClick={() => openMap(d.name)}>Table map</button>}</td>
          </tr>)}{!rows.length && <tr><td colSpan={9} className="muted">No databases match.</td></tr>}</tbody></table></div>
      ) : (
        <>
          {!preview && <div className="est-stats">{[['Databases', dbs.length], ['Recorded size', bytes(totalSize)], ['Tables catalogued', dbs.reduce((s2, d) => s2 + (d.catalog?.tables || 0), 0)], ['Pipelines failing', `${failing} of ${e.pipelines.length}`], ['Need attention', issues]].map(([k, v]) => <div key={k}><span className="muted">{k}</span><strong>{v}</strong></div>)}</div>}
          {style === 'tiles' ? (
            <div className="est-tilewrap">{tilesScene}{panel}</div>
          ) : (
            <div className="est-wrap">
              <div ref={box} className={`est-map canvas-${cfg.canvas}`} style={height ? { height } : undefined}
                onPointerDown={(ev) => { if (ev.target.closest('button')) return; drag.current = { sx: ev.clientX, sy: ev.clientY, x: view.x, y: view.y, moved: false, node: ev.target.closest('[data-node]')?.getAttribute('data-node'), zone: ev.target.closest('[data-zone]')?.getAttribute('data-zone') }; ev.currentTarget.setPointerCapture(ev.pointerId); }}
                onPointerMove={(ev) => { const d = drag.current; if (!d) return; const dx = ev.clientX - d.sx, dy = ev.clientY - d.sy; if (!d.moved && Math.abs(dx) + Math.abs(dy) < 4) return; d.moved = true; setView((v) => ({ ...v, x: d.x + dx, y: d.y + dy })); }}
                onPointerUp={() => { const d = drag.current; drag.current = null; if (d && !d.moved) { if (d.zone) focusZone(d.zone); else pickNode(d.node || null); } }}>
                <svg width="100%" height="100%" role="img" aria-label={`Map of ${dbs.length} databases grouped by where they run`}>
                  <defs>{Object.entries(LINE).map(([k, c]) => <marker key={k} id={`est-arrow-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill={c} /></marker>)}</defs>
                  <g transform={`translate(${view.x} ${view.y}) scale(${view.z})`}>{flat ? networkScene : isoScene}</g>
                </svg>
                <div className="strata-zoom"><button type="button" aria-label="Zoom in" onClick={() => zoom(1.25)}>+</button><button type="button" aria-label="Zoom out" onClick={() => zoom(1 / 1.25)}>−</button><button type="button" aria-label="Fit the whole map" onClick={fit} style={{ fontSize: 11 }}>FIT</button></div>
                {!S && !preview && <div className="est-hint"><span className="wide">Select a database for its backups, pipelines and tables · drag to move · Ctrl + scroll to zoom</span><span className="narrow">Tap a database · drag to move · + and − to zoom</span></div>}
                <div className="est-legend">
                  {legend.map(([name, c]) => <span key={name}><i style={{ background: c }} />{name}</span>)}
                  <span>{flat ? 'Circle' : 'Height'}: size</span><span>Number: tables</span>{pipes && <><span><b style={{ color: LINE.ok }}>━</b> pipeline</span><span><b style={{ color: LINE.bad }}>┅</b> failing</span></>}
                </div>
              </div>
              {panel}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function PipeList({ list, me, pick }) {
  if (!list.length) return <span className="muted">No pipelines in or out.</span>;
  return <div className="strata-links">{list.map((p) => {
    const a = p.from.db || 'ext:' + p.from.ext, b = p.to.db || 'ext:' + p.to.ext, other = a === me ? b : a;
    const dir = p.both ? 'Both ways with' : a === me ? 'Feeds' : 'Fed by';
    return <button key={p.id} type="button" onClick={() => pick(other)}>
      <span style={{ display: 'flex', width: '100%', gap: 8, alignItems: 'center' }}><span className="muted">{dir}</span><span style={{ fontWeight: 600, flex: 1 }}>{other.replace(/^ext:/, '')}</span><span className={`pill ${p.tone === 'bad' ? 'bad' : p.tone === 'warn' ? 'warn' : 'good'}`} style={{ fontSize: 11 }}>{p.status}</span></span>
      <span className="muted" style={{ fontSize: 12 }}>{p.how} · {p.schedule}{p.lag && p.lag !== '—' ? ` · ${p.lag} behind` : ''}</span>
      {p.keys?.length > 0 && <span style={{ fontSize: 12 }}><span className="muted">Keys: {p.keys.length}</span>{(() => { const c = p.keys.filter((k) => k.state === 'critical').length, w = p.keys.filter((k) => k.state === 'warning').length; return c ? <span className="pill bad" style={{ fontSize: 11, marginLeft: 6 }}>{c} critical</span> : w ? <span className="pill warn" style={{ fontSize: 11, marginLeft: 6 }}>{w} need attention</span> : null; })()}</span>}
    </button>; })}</div>;
}
