import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, useLoad, Loading } from '../../components/ui.jsx';
import { dateTime, when } from '../../format.js';
import { useSession } from '../../App.jsx';
import { useLook } from '../../look.js';

const n = (v) => (v === null || v === undefined ? '—' : Number(v).toLocaleString('en-US'));
export const bytes = (b) => { if (b === null || b === undefined) return '—'; const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0, x = Number(b); while (x >= 1024 && i < u.length - 1) { x /= 1024; i++; } return `${x >= 100 || i === 0 ? Math.round(x) : x.toFixed(1)} ${u[i]}`; };
// one colour per area, cycled; distinct in lightness as well as hue
const PALETTE = ['#16205B', '#1E6B37', '#8A5A00', '#6B3FA0', '#0E6E80', '#A1361B', '#3D63DD', '#5B6480', '#7A1F57', '#31752F', '#B45309', '#1D4ED8', '#0F766E', '#9F1239', '#4B5563', '#854D0E', '#3730A3', '#065F46'];
const ERR = (e) => <Notice kind="error">{e?.message}</Notice>;

/* ---------- Table map: the database table visualizer ---------- */
const CW = 236, GAP = 26, HEAD = 34, ROW = 21;
function keyCols(t, max = 5) {
  const ordered = [...t.columns.filter((c) => c.pk), ...t.columns.filter((c) => !c.pk && (c.fk || c.lookup)), ...t.columns.filter((c) => !c.pk && !c.fk && !c.lookup)];
  return { shown: ordered.slice(0, max), more: Math.max(0, ordered.length - max) };
}
const radiusOf = (t) => Math.round(16 + Math.min(26, Math.log10((t.rows || 0) + 1) * 3.4));
/** Sizes for each table-map style (Admin › Appearance): cards with columns, compact boxes, or a relationship diagram of circles. */
function dimsFor(cfg) {
  if (cfg.style === 'compact') return { kind: 'compact', cw: 178, h: () => 52 };
  if (cfg.style === 'diagram') return { kind: 'diagram', cw: 132, h: (t) => radiusOf(t) * 2 + 30 };
  const max = cfg.columns ?? 5;
  return { kind: 'cards', cw: CW, max, h: (t) => { const k = keyCols(t, max); return HEAD + k.shown.length * ROW + (k.more ? 20 : 0) + 6; } };
}

function layout(tables, areas, linkCount, aspect = 1.2, dims) {
  let best = null;
  for (const MAXW of [1400, 1800, 2200, 2700, 3200, 3800, 4500, 5400]) { const r = place(tables, areas, linkCount, MAXW, dims); const score = Math.abs(Math.log((r.width / r.height) / aspect)); if (!best || score < best.score) best = { ...r, score }; }
  return best;
}
function place(tables, areas, linkCount, MAXW, dims) {
  const CWd = dims.cw, cardH = dims.h;
  const zones = [], pos = {};
  let x = 0, y = 0, shelfH = 0;
  for (const a of areas) {
    const ts = tables.filter((t) => t.area === a.id).sort((p, q) => (linkCount[q.name] || 0) - (linkCount[p.name] || 0) || p.name.localeCompare(q.name));
    if (!ts.length) continue;
    const cols = Math.max(1, Math.min(6, Math.ceil(Math.sqrt(ts.length / 1.4))));
    const rows = [];
    for (let i = 0; i < ts.length; i += cols) rows.push(ts.slice(i, i + cols));
    const w = cols * (CWd + GAP) + GAP, rowH = rows.map((r) => Math.max(...r.map(cardH)));
    const h = 44 + rowH.reduce((s, v) => s + v + GAP, 0);
    if (x > 0 && x + w > MAXW) { x = 0; y += shelfH + 40; shelfH = 0; }
    zones.push({ ...a, x, y, w, h, count: ts.length });
    let cy = y + 44;
    rows.forEach((r, ri) => { r.forEach((t, ci) => { const px = x + GAP + ci * (CWd + GAP), h = cardH(t), rad = dims.kind === 'diagram' ? radiusOf(t) : 0;
      pos[t.name] = { x: px, y: cy, w: CWd, h, r: rad, cx: px + CWd / 2, cy: dims.kind === 'diagram' ? cy + rad : cy + h / 2 }; }); cy += rowH[ri] + GAP; });
    x += w + 40; shelfH = Math.max(shelfH, h);
  }
  return { zones, pos, width: Math.max(...zones.map((z) => z.x + z.w), 400), height: Math.max(...zones.map((z) => z.y + z.h), 300) };
}

/** A first-100-rows query in the database's own dialect. */
function selectFor(name, platform = '') {
  if (/sql server/i.test(platform)) return `SELECT TOP 100 * FROM ${name};`;
  if (/oracle/i.test(platform)) return `SELECT * FROM ${name} FETCH FIRST 100 ROWS ONLY;`;
  if (/mongo/i.test(platform)) return `db.getCollection('${name.split('.').pop()}').find().limit(100)`;
  return `SELECT * FROM ${name} LIMIT 100;`;
}

const PLATFORMS = [['postgres', 'PostgreSQL'], ['sqlserver', 'SQL Server'], ['oracle', 'Oracle'], ['snowflake', 'Snowflake'], ['hana', 'SAP HANA'], ['mongodb', 'MongoDB']];
const platformKey = (p = '') => (/sql server/i.test(p) ? 'sqlserver' : /oracle/i.test(p) ? 'oracle' : /snowflake/i.test(p) ? 'snowflake' : /hana/i.test(p) ? 'hana' : /mongo/i.test(p) ? 'mongodb' : 'postgres');

/** Load a database's catalog: run the query for its platform, save the result, upload it here. */
function LoadCatalog({ db, platform, done, cancel, hasLoaded }) {
  const [qs] = useLoad(() => api.get('/api/strata/catalog-queries'));
  const [pf, setPf] = useState(platformKey(platform)), [busy, setBusy] = useState(false), [msg, setMsg] = useState(null), [copied, setCopied] = useState(false);
  const send = async (file) => {
    if (!file) return;
    setBusy(true); setMsg(null);
    try { const r = await api.post('/api/strata/estate/catalog', { database: db, text: await file.text() }); setMsg({ ok: true, text: `Loaded ${r.tables} tables, ${r.columns} columns and ${r.links} links.` }); setTimeout(done, 900); }
    catch (e) { setMsg({ ok: false, text: e.message }); }
    setBusy(false);
  };
  return (
    <Card title={`Load the table catalog for ${db}`} sub="Run this query on the database, save the result as CSV (or JSON), and upload the file. Only names, types, keys and row counts are read: no data." end={cancel && <button type="button" className="btn small" onClick={cancel}>Close</button>}>
      <div className="strata-load">
        <span className="tabs" role="group" aria-label="Platform">{PLATFORMS.map(([k, name]) => <button key={k} type="button" className="tab" aria-pressed={pf === k} onClick={() => setPf(k)}>{name}</button>)}</span>
        {qs ? <pre className="mono">{qs[pf]}</pre> : <Loading />}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <button type="button" className="btn small" onClick={() => { navigator.clipboard?.writeText(qs?.[pf] || ''); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? 'Copied' : 'Copy the query'}</button>
          <label className="btn primary small" style={{ cursor: busy ? 'wait' : 'pointer' }}>{busy ? 'Loading…' : 'Upload the result'}<input type="file" accept=".csv,.json,.txt" hidden disabled={busy} onChange={(e) => send(e.target.files[0])} /></label>
          {hasLoaded && <button type="button" className="btn small" onClick={async () => { await api.del(`/api/strata/estate/catalog?db=${encodeURIComponent(db)}`); done(); }}>Remove the loaded catalog</button>}
        </div>
        {msg && <Notice kind={msg.ok ? 'ok' : 'error'}>{msg.text}</Notice>}
        <span className="muted" style={{ fontSize: 12 }}>Columns read: table_schema, table_name, column_name, data_type, and where they apply is_pk, ref_schema, ref_table, ref_column, link_kind (fk or lookup), row_count, size_bytes and table_note. Loading again replaces the catalog.</span>
      </div>
    </Card>
  );
}

export function StrataMap({ page, cfg: given, preview = false, previewDb = '' }) {
  const { look } = useLook();
  const cfg = given || look.tables;
  const dims = useMemo(() => dimsFor(cfg), [cfg]);
  const [params, setParams] = useSearchParams();
  const db = preview ? previewDb : params.get('db') || '';
  const me = useSession();
  const [m, reload, err] = useLoad(() => api.get(`/api/strata/map${db ? `?db=${encodeURIComponent(db)}` : ''}`), [db]);
  const [est] = useLoad(() => api.get('/api/strata/estate').catch(() => null));
  const [loading, setLoading] = useState(false);
  const canLoad = me.user.is_admin || me.access.paldb === 'dba';
  const [area, setArea] = useState('all'), [showAll, setShowAll] = useState(false), [q, setQ] = useState('');
  const [sel, setSel] = useState(params.get('t') || null), [view, setView] = useState({ z: 0.3, x: 10, y: 10 }), [peek, setPeek] = useState(null), [copied, setCopied] = useState(false);
  const box = useRef(null), drag = useRef(null);
  const colour = useMemo(() => Object.fromEntries((m?.areas || []).map((a, i) => [a.id, PALETTE[i % PALETTE.length]])), [m]);
  const linkCount = useMemo(() => { const c = {}; (m?.links || []).forEach((l) => { c[l.from] = (c[l.from] || 0) + 1; c[l.to] = (c[l.to] || 0) + 1; }); return c; }, [m]);
  const tables = useMemo(() => (m ? m.tables.filter((t) => area === 'all' || t.area === area) : []), [m, area]);
  const [aspect, setAspect] = useState(1.2);
  useEffect(() => { if (box.current) setAspect(box.current.clientWidth / box.current.clientHeight); }, [m]);
  const L = useMemo(() => (m ? layout(tables, m.areas, linkCount, aspect, dims) : null), [tables, m, linkCount, aspect, dims]);
  const byName = useMemo(() => Object.fromEntries((m?.tables || []).map((t) => [t.name, t])), [m]);
  const links = useMemo(() => (m ? m.links.filter((l) => L.pos[l.from] && L.pos[l.to] && l.from !== l.to && (showAll || !m.hiddenTargets.includes(l.to) || l.from === sel || l.to === sel)) : []), [m, L, showAll, sel]);
  const near = useMemo(() => new Set(sel && m ? [sel, ...m.links.filter((l) => l.from === sel || l.to === sel).flatMap((l) => [l.from, l.to])] : []), [sel, m]);
  const hit = q.trim().toLowerCase();
  const fit = () => { if (!box.current || !L) return; const W = box.current.clientWidth, H = box.current.clientHeight, z = Math.min(1.2, Math.max(0.08, Math.min((W - 20) / L.width, (H - 20) / L.height))); setView({ z, x: (W - L.width * z) / 2, y: 10 }); };
  const focus = (name) => {
    let p = L?.pos[name];
    if (!p) { setArea('all'); return setSel(name); }
    const W = box.current.clientWidth, H = box.current.clientHeight, z = Math.max(view.z, 0.8);
    setView({ z, x: W / 2 - p.cx * z, y: H / 2 - p.cy * z }); setSel(name); setPeek(null);
    if (!preview) setParams((pp) => { const x = new URLSearchParams(pp); x.set('t', name); return x; }, { replace: true });
  };
  useEffect(() => { if (L) { if (sel && L.pos[sel]) focus(sel); else fit(); } }, [L]); // eslint-disable-line
  useEffect(() => { setArea('all'); setPeek(null); setLoading(false); setSel(params.get('t') || null); }, [db]); // eslint-disable-line
  const zoom = (f, cx, cy) => setView((v) => { const z = Math.min(1.6, Math.max(0.08, v.z * f)); const W = box.current.clientWidth, H = box.current.clientHeight; const px = cx ?? W / 2, py = cy ?? H / 2; return { z, x: px - (px - v.x) * (z / v.z), y: py - (py - v.y) * (z / v.z) }; });
  useEffect(() => {
    const el = box.current; if (!el) return;
    const onWheel = (e) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); const r = el.getBoundingClientRect(); zoom(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX - r.left, e.clientY - r.top); };
    el.addEventListener('wheel', onWheel, { passive: false }); return () => el.removeEventListener('wheel', onWheel);
  });
  if (err) return <>{db && <p><Link to="/paldb/db">← Estate map</Link></p>}{ERR(err)}</>;
  if (!m) return <Loading />;
  const live = m.source === 'live';
  const lookups = m.links.filter((l) => l.kind === 'lookup').length;
  const pick = (name) => setParams(() => { const x = new URLSearchParams(); if (name) x.set('db', name); return x; });
  const dbBar = (
    <div className="strata-dbbar">
      <Link className="btn small" to="/paldb/db">← Estate map</Link>
      <select className="input" aria-label="Database" value={db || est?.databases.find((d) => /^strata\b/i.test(d.name))?.name || ''} onChange={(ev) => pick(/^strata\b/i.test(ev.target.value) ? '' : ev.target.value)} style={{ height: 34, maxWidth: 340 }}>
        {!est && <option value="">Strata’s own database</option>}
        {est?.databases.map((d) => <option key={d.id} value={d.name}>{d.name} · {d.platform}</option>)}
      </select>
      <span className={`pill ${live ? 'good' : m.source === 'loaded' ? 'info' : m.source === 'sample' ? 'warn' : 'neutral'}`}>{live ? 'Read live' : m.source === 'loaded' ? `Loaded ${m.at ? when(m.at) : ''}${m.loadedBy ? ' by ' + m.loadedBy : ''}` : m.source === 'sample' ? 'Sample catalog' : 'No catalog yet'}</span>
      {m.estate && <span className="muted" style={{ fontSize: 13 }}>{m.estate.platform} · {m.estate.where}</span>}
      <span style={{ flex: 1 }} />
      {!live && canLoad && <button type="button" className="btn small" onClick={() => setLoading((v) => !v)}>{m.source === 'loaded' ? 'Load again' : 'Load the real catalog'}</button>}
    </div>);
  const loader = loading || (!live && !m.tables.length && canLoad) ? <LoadCatalog db={db} platform={m.estate?.platform} done={() => { setLoading(false); reload(); }} cancel={m.tables.length ? () => setLoading(false) : null} hasLoaded={m.source === 'loaded'} /> : null;
  if (!m.tables.length) return (
    <>
      <Hero eyebrow={`Strata · ${db}`} title={['Table map:', db]} sub="Every table in this database, grouped by schema, with its keys and links." />
      {dbBar}
      {loader || <Notice>There’s no table catalog for {db} yet. Ask a Strata DBA to load one.</Notice>}
    </>);
  const S = sel ? byName[sel] : null;
  const out = S ? m.links.filter((l) => l.from === S.name) : [], inn = S ? m.links.filter((l) => l.to === S.name) : [];
  const shownLinks = links.length, hiddenN = m.links.filter((l) => m.hiddenTargets.includes(l.to)).length;
  return (
    <>
      {!preview && <>
      <Hero eyebrow={live ? 'Strata · Its own database' : `Strata · ${db}`} title={live ? page.title : ['Table map:', db]} sub={live ? page.sub : `Every table in ${db}, grouped by schema, with its keys and the tables it links to. Drag to move around; select a table for its columns and links.`}>{live && <Link className="btn" to="/paldb/dbHealth">Database health</Link>}</Hero>
      {dbBar}
      {loader}</>}
      <Card title="Table map" sub={`${tables.length} tables · ${shownLinks} links shown · ${m.areas.length} ${live ? 'areas' : m.areas.length === 1 ? 'schema' : 'schemas'}${m.at ? ` · ${live ? 'read' : 'catalog of'} ${dateTime(m.at)}` : ''}`}
        end={<span className="tabs" style={{ flexWrap: 'wrap' }}>
          <select className="input" aria-label="Area" value={area} onChange={(e) => { setArea(e.target.value); setSel(null); }} style={{ height: 36 }}><option value="all">{live ? 'All areas' : 'All schemas'}</option>{m.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
          <input className="input" list="strata-tables" placeholder="Find a table" aria-label="Find a table" value={q} onChange={(e) => { setQ(e.target.value); if (byName[e.target.value]) focus(e.target.value); }} style={{ height: 36, width: 190 }} />
          <datalist id="strata-tables">{m.tables.map((t) => <option key={t.name} value={t.name} />)}</datalist>
          {live && <label className="check"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Links to people, imports and files ({hiddenN})</label>}
        </span>}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'stretch' }}>
          <div ref={box} className="strata-map" style={{ cursor: drag.current?.moved ? 'grabbing' : 'grab', ...(preview ? { height: 440 } : {}) }}
            onPointerDown={(e) => { if (e.target.closest('button')) return; drag.current = { sx: e.clientX, sy: e.clientY, x: view.x, y: view.y, moved: false }; e.currentTarget.setPointerCapture(e.pointerId); }}
            onPointerMove={(e) => { const d = drag.current; if (!d) return; const dx = e.clientX - d.sx, dy = e.clientY - d.sy; if (!d.moved && Math.abs(dx) + Math.abs(dy) < 4) return; d.moved = true; setView((v) => ({ ...v, x: d.x + dx, y: d.y + dy })); }}
            onPointerUp={() => { const d = drag.current; drag.current = null; if (d && !d.moved) { setSel(null); setPeek(null); } }}>
            <div style={{ position: 'absolute', left: 0, top: 0, width: L.width, height: L.height, transformOrigin: '0 0', transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}>
              {L.zones.map((z) => <div key={z.id} style={{ position: 'absolute', left: z.x, top: z.y, width: z.w, height: z.h, border: `2px dashed ${colour[z.id]}`, borderRadius: 16, opacity: sel && ![...near].some((t) => byName[t]?.area === z.id) ? 0.3 : 1 }}>
                <span style={{ position: 'absolute', left: 16, bottom: 'calc(100% - 34px)', fontSize: Math.min(64, Math.max(14, 13 / view.z)), lineHeight: 1, whiteSpace: 'nowrap', fontWeight: 800, letterSpacing: 1.2, color: colour[z.id], textTransform: 'uppercase' }}>{z.name} · {z.count}</span></div>)}
              <svg width={L.width} height={L.height} style={{ position: 'absolute', left: 0, top: 0, pointerEvents: 'none', overflow: 'visible' }} aria-hidden="true">
                {links.map((l, i) => { const a = L.pos[l.from], b = L.pos[l.to]; const x1 = a.cx, y1 = a.cy, x2 = b.cx, y2 = b.cy; const hot = sel && (l.from === sel || l.to === sel); const faint = m.hiddenTargets.includes(l.to), lk = l.kind === 'lookup';
                  const d = Math.hypot(x2 - x1, y2 - y1) || 1, bend = cfg.links === 'curved' ? 0.2 : 0, mx = (x1 + x2) / 2 - ((y2 - y1) / d) * d * bend, my = (y1 + y2) / 2 + ((x2 - x1) / d) * d * bend;
                  return <path key={i} d={`M${x1},${y1} Q${mx},${my} ${x2},${y2}`} fill="none" stroke={hot ? '#F2B705' : lk ? '#8B5CF6' : faint ? '#B8BCC8' : '#5B6480'} strokeWidth={hot ? 5 : 2.5} strokeDasharray={lk && !hot ? '3 6' : faint && !hot ? '8 6' : undefined} opacity={sel && !hot ? 0.08 : hot ? 1 : 0.55} />; })}
              </svg>
              {tables.map((t) => { const p = L.pos[t.name], k = keyCols(t, dims.max), on = t.name === sel, dim = (sel && !near.has(t.name)) || (hit && !t.name.toLowerCase().includes(hit));
                if (dims.kind === 'diagram') return (
                  <button key={t.name} type="button" className="strata-node" onClick={() => focus(t.name)} aria-pressed={on} aria-label={`${t.name}, ${n(t.rows)} rows`}
                    style={{ left: p.x, top: p.y, width: p.w, height: p.h, opacity: dim ? 0.2 : 1 }}>
                    <span className="strata-node-c" style={{ width: p.r * 2, height: p.r * 2, background: colour[t.area], boxShadow: on ? '0 0 0 4px #F2B705' : undefined }}>{t.columns.length}</span>
                    <span className="strata-node-n">{t.name}</span>
                  </button>);
                if (dims.kind === 'compact') { const fks = t.columns.filter((c) => c.fk || c.lookup).length; return (
                  <button key={t.name} type="button" className="strata-card compact" onClick={() => focus(t.name)} aria-pressed={on}
                    style={{ left: p.x, top: p.y, width: p.w, height: p.h, borderColor: on ? '#F2B705' : colour[t.area], borderWidth: on ? 3 : 1.5, opacity: dim ? 0.2 : 1 }}>
                    <span className="strata-card-h" style={{ background: colour[t.area] }}><span>{t.name}</span></span>
                    <span className="strata-col"><span className="muted">{n(t.rows)} rows · {t.pk.length ? 'PK' : 'no PK'}{fks ? ` · ${fks} FK` : ''} · {t.columns.length} cols</span></span>
                  </button>); }
                return (
                <button key={t.name} type="button" className="strata-card" onClick={() => focus(t.name)} aria-pressed={on}
                  style={{ left: p.x, top: p.y, width: p.w, borderColor: on ? '#F2B705' : colour[t.area], borderWidth: on ? 3 : 1.5, opacity: dim ? 0.2 : 1, boxShadow: on ? '0 8px 24px rgba(22,32,91,0.28)' : undefined }}>
                  <span className="strata-card-h" style={{ background: colour[t.area] }}><span>{t.name}</span><span className="strata-rows">{n(t.rows)}</span></span>
                  {k.shown.map((c) => <span key={c.name} className="strata-col"><b style={{ color: c.pk ? '#B07D00' : c.fk ? '#3D63DD' : c.lookup ? '#8B5CF6' : 'transparent' }}>{c.pk ? 'PK' : c.fk ? 'FK' : c.lookup ? 'LK' : '·'}</b><span>{c.name}</span></span>)}
                  {k.more > 0 && <span className="strata-col more">+ {k.more} more {k.more === 1 ? 'column' : 'columns'}</span>}
                </button>); })}
            </div>
            <div className="strata-zoom"><button type="button" aria-label="Zoom in" onClick={() => zoom(1.25)}>+</button><button type="button" aria-label="Zoom out" onClick={() => zoom(1 / 1.25)}>−</button><button type="button" aria-label="Fit the whole map" onClick={fit} style={{ fontSize: 11 }}>FIT</button></div>
            <div className="strata-legend">{dims.kind === 'diagram' ? <span>Circle: rows · number: columns</span> : <><span><b style={{ color: '#B07D00' }}>PK</b> primary key</span><span><b style={{ color: '#3D63DD' }}>FK</b> foreign key</span></>}<span>━ {live ? 'link' : 'foreign key'}</span>{live ? <span>┅ to people, imports or files</span> : lookups ? <span style={{ color: '#8B5CF6' }}>┈ lookup (not enforced)</span> : null}<span>{Math.round(view.z * 100)}% · Ctrl + scroll to zoom</span></div>
          </div>
          <aside className="strata-side">
            {!S ? <>
              <strong>Select a table</strong>
              <span className="muted">Click a table on the map, or find it by name, to see its columns, its keys{live ? ', every table it links to and a peek at its rows.' : ' and every table it links to.'}</span>
              <div className="strata-mini">{[['Tables', m.tables.length], ['Foreign keys', m.links.length - lookups], ...(live ? [] : [['Lookups', lookups], ['Columns', n(m.tables.reduce((s, t) => s + t.columns.length, 0))]]), ['Rows', n(m.tables.reduce((s, t) => s + t.rows, 0))], ['Size', bytes(m.tables.reduce((s, t) => s + t.size, 0))]].map(([k, v]) => <div key={k}><span className="muted">{k}</span><strong>{v}</strong></div>)}</div>
              <div className="strata-areas">{m.areas.map((a) => <button key={a.id} type="button" onClick={() => { setArea(a.id); setSel(null); }} aria-pressed={area === a.id}>
                <span style={{ width: 10, height: 10, borderRadius: 3, background: colour[a.id], flex: 'none' }} /><span style={{ flex: 1 }}>{a.name}</span><span className="muted">{m.tables.filter((t) => t.area === a.id).length}</span></button>)}</div>
            </> : <>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><span style={{ width: 10, height: 10, borderRadius: 3, background: colour[S.area] }} /><span className="muted">{m.areas.find((a) => a.id === S.area)?.name}</span><span style={{ flex: 1 }} /><button type="button" className="link" onClick={() => { setSel(null); setPeek(null); }}>Clear</button></div>
              <strong className="mono" style={{ fontSize: 16, wordBreak: 'break-all' }}>{S.name}</strong>
              {(S.page?.dataset || S.note) && <span className="muted">{S.page?.dataset ? `Holds ${S.page.dataset}. ` : ''}{S.note}</span>}
              <div className="strata-mini">{[['Rows', n(S.rows)], ['Size', bytes(S.size)], ['Primary key', S.pk.join(', ') || 'None'], S.writes ? ['Writes since start', n(S.writes.ins + S.writes.upd + S.writes.del)] : ['Columns', S.columns.length]].map(([k, v]) => <div key={k}><span className="muted">{k}</span><strong style={{ wordBreak: 'break-word' }}>{v}</strong></div>)}</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {S.page && <Link className="btn small" to={S.page.link}>Open its page</Link>}
                {live && <button type="button" className="btn small" onClick={async () => setPeek(await api.get(`/api/strata/tables/${S.name}/sample`).catch((e) => ({ error: e.message })))}>Peek at rows</button>}
                <button type="button" className="btn small" onClick={() => { navigator.clipboard?.writeText(selectFor(live ? S.name : S.name.includes('.') ? S.name : `${S.area}.${S.name}`, live ? 'postgres' : m.estate?.platform)); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>{copied ? 'Copied' : 'Copy SELECT'}</button>
              </div>
              <strong style={{ fontSize: 13 }}>Links</strong>
              {!out.length && !inn.length && <span className="muted">No foreign keys to or from this table.</span>}
              <div className="strata-links">{[...out.map((l) => [l.kind === 'lookup' ? 'Looks up' : 'References', l.to, `${l.cols.join(', ')} → ${l.refCols.join(', ')}`]), ...inn.map((l) => [l.kind === 'lookup' ? 'Looked up by' : 'Referenced by', l.from, `${l.cols.join(', ')} → ${l.refCols.join(', ')}`])].map(([dir, t, how], i) => (
                <button key={i} type="button" onClick={() => focus(t)}>
                  <span className="muted">{dir}</span><span className="mono" style={{ fontWeight: 600 }}>{t}</span><span className="muted mono">{how}</span></button>))}</div>
              <strong style={{ fontSize: 13 }}>Columns ({S.columns.length})</strong>
              <div className="strata-cols">{S.columns.map((c) => <div key={c.name}><b style={{ color: c.pk ? '#B07D00' : c.fk ? '#3D63DD' : c.lookup ? '#8B5CF6' : 'var(--ink3)' }}>{c.pk ? 'PK' : c.fk ? 'FK' : c.lookup ? 'LK' : ''}</b><span className="mono">{c.name}</span><span className="muted">{c.type}{c.notnull ? '' : ' · optional'}</span></div>)}</div>
            </>}
          </aside>
        </div>
        {peek && <Card title={`First rows of ${sel}`} sub={peek.masked?.length ? `Masked: ${peek.masked.join(', ')}` : ''} end={<button className="btn small" onClick={() => setPeek(null)}>Close</button>}>
          {peek.error ? <Notice kind="error">{peek.error}</Notice> : <div className="table-wrap" style={{ maxHeight: 360 }}><table className="data"><thead><tr>{peek.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>{peek.rows.map((r, i) => <tr key={i}>{peek.columns.map((c) => <td key={c} className="mono" style={{ fontSize: 12, maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={typeof r[c] === 'object' ? JSON.stringify(r[c]) : String(r[c] ?? '')}>{r[c] === null ? <span className="muted">null</span> : typeof r[c] === 'object' ? JSON.stringify(r[c]) : String(r[c])}</td>)}</tr>)}
              {!peek.rows.length && <tr><td colSpan={peek.columns.length} className="muted">No rows.</td></tr>}</tbody></table></div>}
        </Card>}
      </Card>
    </>
  );
}

/* ---------- Database health ---------- */
const STATUS = { ok: ['good', 'Healthy'], empty: ['neutral', 'Empty'], vacuum: ['warn', 'Needs clean-up'], no_key: ['bad', 'No primary key'] };
export function StrataHealth({ page }) {
  const [h, reload, err] = useLoad(() => api.get('/api/strata/health'));
  const [q, setQ] = useState(''), [area, setArea] = useState('all'), [sort, setSort] = useState(['size', -1]), [all, setAll] = useState(false);
  if (err) return ERR(err);
  if (!h) return <Loading />;
  const s = h.server, aName = Object.fromEntries(h.areas.map((a) => [a.id, a.name]));
  let rows = h.tables.filter((t) => (area === 'all' || t.area === area) && (!q || (t.name + ' ' + (t.holds || '')).toLowerCase().includes(q.toLowerCase())));
  const [sk, sd] = sort;
  rows = [...rows].sort((a, b) => { const x = a[sk], y = b[sk]; return (x === y ? 0 : x === null || x === undefined ? 1 : y === null || y === undefined ? -1 : x > y ? 1 : -1) * (sk === 'name' ? -sd : sd); });
  const shown = all ? rows : rows.slice(0, 25);
  const th = (k, l, num) => <th style={{ textAlign: num ? 'right' : 'left', cursor: 'pointer' }} onClick={() => setSort([k, sk === k ? -sd : -1])} aria-sort={sk === k ? (sd < 0 ? 'descending' : 'ascending') : 'none'}>{l}{sk === k ? (sd < 0 ? ' ↓' : ' ↑') : ''}</th>;
  const hist = h.growth.history, mx = Math.max(1, ...hist.map((x) => x.size)), mn = Math.min(...hist.map((x) => x.size), mx);
  const flagged = h.tables.filter((t) => t.status === 'vacuum' || t.status === 'no_key').length;
  return (
    <>
      <Hero eyebrow="Strata · Its own database" title={page.title} sub={page.sub}><button className="btn" onClick={reload}>Refresh</button><Link className="btn" to="/paldb/dbSchema">Table map</Link></Hero>
      <Stats items={[{ k: 'TABLES', v: n(h.totals.tables), s: `${n(h.totals.links)} foreign keys` }, { k: 'ROWS', v: n(h.totals.rows), s: `${n(h.totals.writes)} writes since the server started` },
        { k: 'DATABASE SIZE', v: bytes(s.size), s: h.growth.perWeek !== null ? `${h.growth.perWeek >= 0 ? '+' : ''}${bytes(Math.abs(h.growth.perWeek))} a week` : 'Growth shows after a second daily snapshot' },
        { k: 'CONNECTIONS', v: `${s.conns} of ${s.maxConns}`, s: s.slow ? `${s.slow} queries running over 5 s` : 'No slow queries running' }]} />
      <div className="grid2">
        <Card title="Server">
          <div className="strata-mini" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>{[['Version', s.version], ['Running since', dateTime(s.started)], ['Cache hit rate', s.cacheHit === null ? '—' : `${s.cacheHit}%`], ['Longest query now', s.longest ? `${s.longest} s` : 'None'],
            ['Last change to the structure', h.lastMigration ? `${h.lastMigration.id} · ${when(h.lastMigration.applied_at)}` : '—'], ['Tables to look at', flagged ? `${flagged} (see below)` : 'None']].map(([k, v]) => <div key={k}><span className="muted">{k}</span><strong style={{ wordBreak: 'break-word' }}>{v}</strong></div>)}</div>
          <p className="muted" style={{ margin: 0 }}>Backups and fail-over are handled by your database host (Neon on the Render setup). Cache hit rate below 99% means the database is reading from disk often.</p>
        </Card>
        <Card title="Storage" sub={hist.length > 1 ? `${hist.length} daily snapshots` : 'Snapshots start today'}>
          {hist.length > 1 ? <svg viewBox="0 0 100 40" preserveAspectRatio="none" width="100%" height="120" role="img" aria-label="Database size by day">
            <polyline fill="none" stroke="var(--accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" points={hist.map((x, i) => `${(i / (hist.length - 1)) * 100},${38 - ((x.size - mn) / Math.max(1, mx - mn)) * 34}`).join(' ')} /></svg>
            : <p className="muted" style={{ margin: 0 }}>Strata records the size of every table once a day. The growth line and “added in 7 days” fill in from the second day.</p>}
          <div className="muted">Now {bytes(s.size)}{h.growth.perWeek !== null ? ` · ${bytes(Math.abs(h.growth.perWeek))} a week` : ''}</div>
        </Card>
      </div>
      <Card title="Tables" sub={`${rows.length} shown · click a column to sort`} end={<span className="tabs"><select className="input" aria-label="Area" value={area} onChange={(e) => setArea(e.target.value)} style={{ height: 36 }}><option value="all">All areas</option>{h.areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select>
        <input className="input" placeholder="Find a table" aria-label="Find a table" value={q} onChange={(e) => setQ(e.target.value)} style={{ height: 36, width: 180 }} /></span>}>
        <div className="table-wrap"><table className="data"><thead><tr>{th('name', 'Table')}<th>Area</th><th>Holds</th>{th('rows', 'Rows', 1)}{th('added', 'Added, 7 days', 1)}{th('size', 'Size', 1)}{th('lastWrite', 'Last write')}{th('deadPct', 'Dead rows', 1)}<th>Status</th></tr></thead>
          <tbody>{shown.map((t) => <tr key={t.name}>
            <td><Link className="link mono" to={`/paldb/dbSchema?t=${t.name}`}>{t.name}</Link></td><td>{aName[t.area] || t.area}</td>
            <td style={{ maxWidth: 320 }}>{t.link ? <Link className="link" to={t.link}>{t.holds || 'Open'}</Link> : <span className="muted">{t.holds}</span>}</td>
            <td className="num" style={{ whiteSpace: 'nowrap' }}>{n(t.rows)}</td><td className="num" title={t.addedSince ? `Since ${when(t.addedSince)}` : 'Shown after the first daily snapshot'}>{t.added === null ? '—' : n(t.added)}</td>
            <td className="num" style={{ whiteSpace: 'nowrap' }}>{bytes(t.size)}</td><td>{t.lastWrite ? when(t.lastWrite) : '—'}</td><td className="num" style={{ whiteSpace: 'nowrap' }}>{t.deadPct}%</td>
            <td><span className={`pill ${STATUS[t.status][0]}`}>{STATUS[t.status][1]}</span></td></tr>)}</tbody></table></div>
        {rows.length > 25 && <div><button className="btn small" onClick={() => setAll(!all)}>{all ? 'Show the first 25' : `Show all ${rows.length}`}</button></div>}
      </Card>
    </>
  );
}

/* ---------- Data checks ---------- */
const SEV = { high: ['bad', 'High'], medium: ['warn', 'Medium'], low: ['neutral', 'Low'] };
export function StrataChecks({ page }) {
  const [c, reload, err] = useLoad(() => api.get('/api/strata/checks'));
  const [open, setOpen] = useState({});
  if (err) return ERR(err);
  if (!c) return <Loading />;
  const found = c.filter((x) => x.count), order = { high: 0, medium: 1, low: 2 };
  return (
    <>
      <Hero eyebrow="Strata · Its own database" title={page.title} sub={page.sub}><button className="btn" onClick={reload}>Run the checks again</button></Hero>
      <Stats items={[{ k: 'CHECKS', v: c.length, s: `${c.length - found.length} clean` }, { k: 'WITH FINDINGS', v: found.length, s: 'Need a look' }, { k: 'HIGH', v: found.filter((x) => x.severity === 'high').length, s: 'Fix first' }, { k: 'ITEMS', v: n(found.reduce((s, x) => s + x.count, 0)), s: 'Rows behind the findings' }]} />
      {[...c].sort((a, b) => (b.count ? 1 : 0) - (a.count ? 1 : 0) || order[a.severity] - order[b.severity]).map((x) => (
        <Card key={x.id} title={x.title} sub={x.area} end={<span className="tabs">{x.count ? <span className={`pill ${SEV[x.severity][0]}`}>{SEV[x.severity][1]} · {n(x.count)}</span> : <span className="pill good">Clean</span>}</span>}>
          {x.count > 0 && <>
            <p className="muted" style={{ margin: 0 }}>{x.fix}</p>
            <div className="rows">{(open[x.id] ? x.items : x.items.slice(0, 5)).map((i, k) => <div className="row" key={k}><span className="main"><span className="title">{i.label}</span><span className="sub">{i.detail}</span></span>{i.link && <Link className="link" to={i.link}>Open</Link>}</div>)}</div>
            {x.items.length > 5 && <div><button className="btn small" onClick={() => setOpen({ ...open, [x.id]: !open[x.id] })}>{open[x.id] ? 'Show fewer' : `Show ${x.items.length - 5} more${x.count > x.items.length ? ` (of ${n(x.count)})` : ''}`}</button></div>}
          </>}
        </Card>))}
    </>
  );
}

/* ---------- Jobs and change log ---------- */
export function StrataJobs({ page }) {
  const [kind, setKind] = useState('all');
  const [d, reload, err] = useLoad(() => api.get(`/api/strata/jobs?kind=${kind}`), [kind]);
  const [open, setOpen] = useState(null);
  if (err) return ERR(err);
  if (!d) return <Loading />;
  const KIND = { structure: 'Structure', rules: 'Rules', access: 'Access', data: 'Data load' };
  return (
    <>
      <Hero eyebrow="Strata · Its own database" title={page.title} sub={page.sub}><button className="btn" onClick={reload}>Refresh</button></Hero>
      {d.jobs.some((j) => j.ok === false) && <Notice kind="error">{d.jobs.filter((j) => j.ok === false).map((j) => `${j.name} failed: ${j.result}`).join(' · ')}</Notice>}
      <Card title="Background jobs" sub="Recorded every time they run">
        <div className="table-wrap"><table className="data"><thead><tr><th>Job</th><th>Schedule</th><th>Last run</th><th className="num">Took</th><th>Result</th><th className="num">Runs</th><th>Next</th></tr></thead>
          <tbody>{d.jobs.map((j) => [<tr key={j.name} onClick={() => setOpen(open === j.name ? null : j.name)} style={{ cursor: 'pointer' }}>
            <td><strong>{j.name}</strong><div className="muted" style={{ fontSize: 12 }}>{j.description}</div></td><td>{j.schedule}</td><td>{j.last_start ? when(j.last_start) : 'Not yet'}</td>
            <td className="num" style={{ whiteSpace: 'nowrap' }}>{j.took_ms === null ? '—' : j.took_ms < 1000 ? `${j.took_ms} ms` : `${(j.took_ms / 1000).toFixed(1)} s`}</td>
            <td>{j.ok === null ? '—' : <span className={`pill ${j.ok ? 'good' : 'bad'}`}>{j.result}</span>}</td><td className="num" style={{ whiteSpace: 'nowrap' }}>{n(j.runs)}{j.failures ? <span className="muted"> · {n(j.failures)} failed</span> : ''}</td><td>{j.next ? when(j.next) : '—'}</td></tr>,
            open === j.name && <tr key={j.name + '-r'}><td colSpan={7} style={{ background: 'var(--surface2)' }}>{j.recent.length ? <div className="rows">{j.recent.map((r) => <div className="row" key={r.id}><span className="main"><span className="sub" style={{ color: r.ok ? undefined : 'var(--danger)' }}>{r.result}</span></span><span className="muted">{dateTime(r.started)} · {r.took_ms} ms</span></div>)}</div> : <span className="muted">No runs that did anything yet. Quiet runs (“Nothing due”) aren’t kept.</span>}</td></tr>])}</tbody></table></div>
      </Card>
      <Card title="Change log" end={<Tabs label="Kind" value={kind} onChange={setKind} items={[{ id: 'all', name: 'All' }, { id: 'structure', name: 'Structure' }, { id: 'rules', name: 'Rules' }, { id: 'access', name: 'Access' }, { id: 'data', name: 'Data loads' }]} />}>
        <div className="table-wrap"><table className="data"><thead><tr><th>When</th><th>Who</th><th>Kind</th><th>What</th><th>Record</th></tr></thead>
          <tbody>{d.log.map((x, i) => <tr key={i}><td>{dateTime(x.at)}</td><td>{x.who}</td><td><span className="pill neutral">{KIND[x.kind]}</span></td><td>{x.what}</td><td className="muted">{x.record}</td></tr>)}
            {!d.log.length && <tr><td colSpan={5} className="muted">Nothing yet.</td></tr>}</tbody></table></div>
      </Card>
    </>
  );
}
