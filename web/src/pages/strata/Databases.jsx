// Estate › Databases, three ways: the table, cards with an icon for each kind of database, and a size map grouped by where each one runs.
import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Tabs, Loading, Notice, useLoad } from '../../components/ui.jsx';
import { tone } from '../../format.js';
import DatasetPage from '../DatasetPage.jsx';

const VIEW_KEY = 'hex.dbEstate.view';
const readView = () => { try { return localStorage.getItem(VIEW_KEY) || 'table'; } catch { return 'table'; } };
const saveView = (v) => { try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode: keep it for this visit only */ } };

/* ---------- a glyph for each kind of database: its own shape, colour and letters ---------- */
// Original marks, not the vendors' logos: a shape that hints at how each one stores data, and two letters.
export const DB_KINDS = [
  { id: 'postgres', test: /postgres/i, name: 'PostgreSQL', abbr: 'PG', hue: '#4f7fd9', glyph: 'hex' },
  { id: 'sqlserver', test: /sql server|azure sql|mssql/i, name: 'SQL Server', abbr: 'SQ', hue: '#c8475b', glyph: 'tower' },
  { id: 'oracle-cloud', test: /oracle cloud|fusion/i, name: 'Oracle Cloud', abbr: 'OC', hue: '#d9603b', glyph: 'cloud' },
  { id: 'oracle', test: /oracle/i, name: 'Oracle', abbr: 'OR', hue: '#e0573a', glyph: 'ring' },
  { id: 'hana', test: /hana|\bsap\b/i, name: 'SAP HANA', abbr: 'HA', hue: '#2f9bd6', glyph: 'diamond' },
  { id: 'snowflake', test: /snowflake/i, name: 'Snowflake', abbr: 'SF', hue: '#35b7e8', glyph: 'flake' },
  { id: 'mysql', test: /mysql|mariadb/i, name: 'MySQL', abbr: 'MY', hue: '#e3a33b', glyph: 'wave' },
  { id: 'mongodb', test: /mongo/i, name: 'MongoDB', abbr: 'MG', hue: '#3fae6a', glyph: 'docs' },
  { id: 'workspace', test: /workspace|browser|sqlite/i, name: 'Hex workspace', abbr: 'HX', hue: '#9b7be0', glyph: 'window' },
  { id: 'other', test: /./, name: 'Other', abbr: 'DB', hue: '#8a94a6', glyph: 'cylinder' },
];
export const kindOf = (platform) => DB_KINDS.find((k) => k.test.test(platform || '')) || DB_KINDS[DB_KINDS.length - 1];

const GLYPHS = {
  hex: <path d="M24 9l12.5 7.2v14.6L24 38 11.5 30.8V16.2z" fill="none" strokeWidth="2.4" />,
  tower: <g fill="none" strokeWidth="2.4"><rect x="14" y="9" width="20" height="30" rx="3" /><path d="M14 19h20M14 29h20" /><circle cx="29" cy="14" r="1.3" /><circle cx="29" cy="24" r="1.3" /><circle cx="29" cy="34" r="1.3" /></g>,
  ring: <ellipse cx="24" cy="24" rx="14" ry="9" fill="none" strokeWidth="4" />,
  cloud: <path d="M15 33h19a7 7 0 0 0 0-14 9 9 0 0 0-17-2 7.5 7.5 0 0 0-2 16z" fill="none" strokeWidth="2.4" />,
  diamond: <g fill="none" strokeWidth="2.4"><path d="M24 8l15 16-15 16L9 24z" /><path d="M24 15l8 9-8 9-8-9z" /></g>,
  flake: <g fill="none" strokeWidth="2.6" strokeLinecap="round"><path d="M24 9v30M11 16.5l26 15M11 31.5l26-15" /><path d="M20 11l4 3 4-3M20 37l4-3 4 3" /></g>,
  wave: <g fill="none" strokeWidth="2.4" strokeLinecap="round"><ellipse cx="24" cy="13" rx="12" ry="4" /><path d="M12 13v20c0 2.2 5.4 4 12 4s12-1.8 12-4V13" /><path d="M12 24c4 3 8-3 12 0s8 3 12 0" /></g>,
  docs: <g fill="none" strokeWidth="2.4"><path d="M17 12h12l6 6v19H17z" /><path d="M29 12v6h6" /><path d="M13 16v25h18" /></g>,
  window: <g fill="none" strokeWidth="2.4"><rect x="9" y="11" width="30" height="26" rx="3" /><path d="M9 18h30" /><circle cx="13.5" cy="14.5" r="1" /><path d="M15 26l4 3-4 3M23 32h8" /></g>,
  cylinder: <g fill="none" strokeWidth="2.4"><ellipse cx="24" cy="13" rx="12" ry="4" /><path d="M12 13v22c0 2.2 5.4 4 12 4s12-1.8 12-4V13M12 24c0 2.2 5.4 4 12 4s12-1.8 12-4" /></g>,
};

/** A tile with the database kind's own glyph and letters. */
export function DbTypeIcon({ platform, size = 48, title }) {
  const k = kindOf(platform);
  return (
    <svg className="db-icon" width={size} height={size} viewBox="0 0 48 48" role="img" aria-label={title || k.name}>
      <rect x="1" y="1" width="46" height="46" rx="12" fill={k.hue} fillOpacity="0.14" stroke={k.hue} strokeOpacity="0.55" />
      <g stroke={k.hue} fill={k.hue}>{GLYPHS[k.glyph]}</g>
      <text x="40" y="43" textAnchor="end" fontSize="9" fontWeight="700" fill={k.hue} style={{ letterSpacing: '0.04em' }}>{k.abbr}</text>
    </svg>
  );
}

/* ---------- size: "4.8 TB" → bytes ---------- */
const UNIT = { B: 1, KB: 2 ** 10, MB: 2 ** 20, GB: 2 ** 30, TB: 2 ** 40, PB: 2 ** 50 };
export const sizeBytes = (s) => { const m = /([\d.,]+)\s*(PB|TB|GB|MB|KB|B)\b/i.exec(String(s || '')); return m ? Number(m[1].replace(/,/g, '')) * UNIT[m[2].toUpperCase()] : null; };
const fmtBytes = (b) => { if (!b) return '—'; const u = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']; let i = 0; while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; } return `${b >= 100 ? Math.round(b) : b.toFixed(1)} ${u[i]}`; };

/* ---------- squarified treemap ---------- */
function squarify(items, x, y, w, h) {
  const out = [], total = items.reduce((a, b) => a + b.value, 0);
  if (!total || w <= 0 || h <= 0) return out;
  const scale = (w * h) / total;
  let rest = items.map((it) => ({ ...it, area: it.value * scale })), box = { x, y, w, h };
  const worst = (row, side) => { const s = row.reduce((a, b) => a + b.area, 0), mx = Math.max(...row.map((r) => r.area)), mn = Math.min(...row.map((r) => r.area)); return Math.max((side * side * mx) / (s * s), (s * s) / (side * side * mn)); };
  while (rest.length) {
    const side = Math.min(box.w, box.h);
    let row = [rest[0]], i = 1;
    while (i < rest.length && worst([...row, rest[i]], side) <= worst(row, side)) { row.push(rest[i]); i++; }
    const s = row.reduce((a, b) => a + b.area, 0);
    if (box.w >= box.h) { const cw = s / box.h; let cy = box.y; for (const r of row) { const ch = r.area / cw; out.push({ ...r, x: box.x, y: cy, w: cw, h: ch }); cy += ch; } box = { x: box.x + cw, y: box.y, w: box.w - cw, h: box.h }; }
    else { const ch = s / box.w; let cx = box.x; for (const r of row) { const cw = r.area / ch; out.push({ ...r, x: cx, y: box.y, w: cw, h: ch }); cx += cw; } box = { x: box.x, y: box.y + ch, w: box.w, h: box.h - ch }; }
    rest = rest.slice(i);
  }
  return out;
}

const TONE_WORD = { bad: 'Needs action', warn: 'Watch', good: 'Healthy', info: 'In progress', neutral: 'Other' };
const STATUS_ICON = { bad: '!', warn: '▲', good: '✓', info: '•', neutral: '–' };
const LIVE = { up: ['ok', 'Up'], degraded: ['warning', 'Degraded'], down: ['down', 'Down'], unknown: ['', 'Not checked yet'] };

export function StrataDatabases({ area, page, pageId }) {
  const [view, setView] = useState(readView);
  const pick = (v) => { setView(v); saveView(v); };
  const views = [{ id: 'table', name: 'Table' }, { id: 'cards', name: 'Cards' }, { id: 'map', name: 'Size map' }];
  const switcher = <Tabs label="Show databases as" value={view} onChange={pick} items={views} />;
  if (view === 'table') return <DatasetPage area={area} page={page} pageId={pageId} heroExtra={switcher} />;
  return <EstateVisual area={area} page={page} pageId={pageId} view={view} switcher={switcher} />;
}

function EstateVisual({ area, page, pageId, view, switcher }) {
  const [data, , err] = useLoad(() => api.get(`/api/datasets/${page.dataset}`), [page.dataset]);
  // live status from monitoring, for databases linked to a row here (viewers without access just don't see it)
  const [targets] = useLoad(() => api.get('/api/monitor/targets').catch(() => []), []);
  const [kindFilter, setKindFilter] = useState('');
  const rows = useMemo(() => (data?.rows || []).map((r) => ({ ...r, kind: kindOf(r.platform), bytes: sizeBytes(r.size), tone: tone(r[data.status] || r.status),
    live: (targets || []).find((t) => String(t.estateId) === String(r.id)) })), [data, targets]);
  const kinds = useMemo(() => [...new Map(rows.map((r) => [r.kind.id, r.kind])).values()], [rows]);
  const shown = kindFilter ? rows.filter((r) => r.kind.id === kindFilter) : rows;
  const eyebrow = [area.name, 'Estate'].join(' · ');
  return (
    <>
      <Hero eyebrow={eyebrow} title={page.title} sub={page.sub}>{switcher}</Hero>
      <Notice kind="error">{err?.message}</Notice>
      {!data ? <Loading /> : <>
        <div className="db-kinds" role="group" aria-label="Filter by kind of database">
          <button type="button" className="db-kind" aria-pressed={!kindFilter} onClick={() => setKindFilter('')}><strong>All</strong><span className="n">{rows.length}</span></button>
          {kinds.map((k) => <button key={k.id} type="button" className="db-kind" aria-pressed={kindFilter === k.id} onClick={() => setKindFilter(kindFilter === k.id ? '' : k.id)}>
            <DbTypeIcon platform={k.name === 'Other' ? '' : k.name} size={22} /><span>{k.name}</span><span className="n">{rows.filter((r) => r.kind.id === k.id).length}</span></button>)}
        </div>
        {view === 'cards' ? <Cards rows={shown} areaId={area.id} pageId={pageId} /> : <SizeMap rows={shown} areaId={area.id} pageId={pageId} />}
      </>}
    </>
  );
}

function Cards({ rows, areaId, pageId }) {
  if (!rows.length) return <Card><p className="muted" style={{ margin: 0 }}>No databases of that kind.</p></Card>;
  return (
    <div className="db-cards">
      {rows.map((r) => (
        <Link key={r.id} to={`/${areaId}/${pageId}/${r.id}`} className={`db-card t-${r.tone}`} style={{ '--kind': r.kind.hue }}>
          <div className="db-card-head">
            <DbTypeIcon platform={r.platform} size={46} />
            <div className="db-card-title"><strong>{r.database}</strong><span className="muted">{r.platform}</span></div>
          </div>
          <p className="db-card-runs">{r.runs}</p>
          <div className="db-card-facts">
            <span><span className="muted">Size</span><strong>{r.size || '—'}</strong></span>
            <span><span className="muted">Where</span><strong>{r.where_ || '—'}</strong></span>
          </div>
          <div className="db-card-foot">
            <span className={`pill ${r.tone === 'info' ? 'neutral' : r.tone}`}><span aria-hidden="true">{STATUS_ICON[r.tone]}</span>{'\u00a0'}{r.status}</span>
            {r.live && <span className="db-live" title="Live from Hex monitoring"><span className={`hx-led ${LIVE[r.live.state]?.[0] || ''}`} aria-hidden="true" />{LIVE[r.live.state]?.[1] || r.live.state}</span>}
          </div>
        </Link>
      ))}
    </div>
  );
}

/** Every database as a tile sized by how big it is, grouped by where it runs, coloured by its status. */
function SizeMap({ rows, areaId, pageId }) {
  const nav = useNavigate();
  const [hover, setHover] = useState(null);
  const W = 1000, H = 560, PAD = 4, HEAD = 22;
  // area follows the square root of size: a 12 TB warehouse still dwarfs a 200 GB database, but the small ones stay big enough to read.
  // A database with no size (SaaS, "8 tables") gets the smallest tile, so nothing disappears.
  const roots = rows.filter((r) => r.bytes).map((r) => Math.sqrt(r.bytes));
  const top = roots.length ? Math.max(...roots) : 1, floor = Math.max(top * 0.12, roots.length ? Math.min(...roots) : 1);
  const sized = rows.map((r) => ({ ...r, value: Math.max(r.bytes ? Math.sqrt(r.bytes) : 0, floor) }));
  const groups = [...sized.reduce((m, r) => { const k = r.where_ || 'Somewhere'; m.set(k, [...(m.get(k) || []), r]); return m; }, new Map())]
    .map(([name, items]) => ({ name, items: items.sort((a, b) => b.value - a.value), value: items.reduce((a, b) => a + b.value, 0) })).sort((a, b) => b.value - a.value);
  const outer = squarify(groups, 0, 0, W, H);
  const total = rows.reduce((a, r) => a + (r.bytes || 0), 0);
  if (!rows.length) return <Card><p className="muted" style={{ margin: 0 }}>No databases of that kind.</p></Card>;
  return (
    <Card title="Size map" sub={`Each tile is a database, grouped by where it runs and coloured by its status. Bigger tiles hold more (${fmtBytes(total)} in all); tile area follows the square root of size so small databases stay readable. Hover or focus a tile for its numbers.`}>
      <div className="db-map-wrap">
        <svg viewBox={`0 0 ${W} ${H}`} className="db-map" role="img" aria-label="Databases sized by how much they hold, grouped by where they run">
          {outer.map((g) => {
            const inner = squarify(g.items, g.x + PAD, g.y + HEAD, g.w - PAD * 2, g.h - HEAD - PAD);
            return (
              <g key={g.name}>
                <rect x={g.x + 1} y={g.y + 1} width={Math.max(0, g.w - 2)} height={Math.max(0, g.h - 2)} rx="8" className="db-map-group" />
                <text x={g.x + 9} y={g.y + 15} className="db-map-glabel">{g.name.length * 7 < g.w - 16 ? g.name : g.name.slice(0, Math.max(3, Math.floor((g.w - 20) / 7))) + '…'}</text>
                {inner.map((t) => {
                  const big = t.w > 110 && t.h > 54, mid = t.w > 44 && t.h > 26;
                  return (
                    <g key={t.id} className={`db-map-tile t-${t.tone}`} tabIndex={0} role="link" aria-label={`${t.database}, ${t.platform}, ${t.size}, ${t.status}`}
                      onClick={() => nav(`/${areaId}/${pageId}/${t.id}`)} onKeyDown={(e) => { if (e.key === 'Enter') nav(`/${areaId}/${pageId}/${t.id}`); }}
                      onMouseEnter={() => setHover({ ...t, cx: t.x + t.w / 2, cy: t.y })} onMouseLeave={() => setHover(null)} onFocus={() => setHover({ ...t, cx: t.x + t.w / 2, cy: t.y })} onBlur={() => setHover(null)}>
                      <rect x={t.x + 1} y={t.y + 1} width={Math.max(0, t.w - 2)} height={Math.max(0, t.h - 2)} rx="5" />
                      <rect x={t.x + 1} y={t.y + 1} width={Math.min(4, Math.max(0, t.w - 2))} height={Math.max(0, t.h - 2)} rx="2" fill={t.kind.hue} />
                      {big && <foreignObject x={t.x + 10} y={t.y + 8} width="28" height="28"><DbTypeIcon platform={t.platform} size={26} /></foreignObject>}
                      {mid && <text x={t.x + (big ? 42 : 10)} y={t.y + (big ? 21 : 18)} className="db-map-name">{t.database.length * 7.5 > t.w - (big ? 50 : 16) ? t.database.slice(0, Math.max(2, Math.floor((t.w - (big ? 50 : 16)) / 7.5))) + '…' : t.database}</text>}
                      {big && <text x={t.x + 42} y={t.y + 36} className="db-map-size">{t.size}</text>}
                      {big && t.h > 74 && <text x={t.x + 10} y={t.y + t.h - 10} className="db-map-status">{STATUS_ICON[t.tone]} {t.status}</text>}
                    </g>
                  );
                })}
              </g>
            );
          })}
        </svg>
        {hover && <div className="db-map-tip" style={{ left: `${(hover.cx / W) * 100}%`, top: `${(hover.cy / H) * 100}%` }}>
          <strong>{hover.database}</strong><span>{hover.platform}</span><span>{hover.size} · {hover.where_}</span><span className={`pill ${hover.tone === 'info' ? 'neutral' : hover.tone}`}>{STATUS_ICON[hover.tone]}{'\u00a0'}{hover.status}</span>
          {hover.live && <span className="muted">Live: {LIVE[hover.live.state]?.[1] || hover.live.state}</span>}</div>}
      </div>
      <div className="db-map-legend" aria-label="Status colours">{['bad', 'warn', 'good', 'neutral'].filter((t) => rows.some((r) => (r.tone === 'info' ? 'neutral' : r.tone) === t)).map((t) =>
        <span key={t}><span className={`db-sw t-${t}`} aria-hidden="true" />{STATUS_ICON[t]} {TONE_WORD[t]}</span>)}<span className="muted">The coloured edge on each tile is its kind of database.</span></div>
    </Card>
  );
}
