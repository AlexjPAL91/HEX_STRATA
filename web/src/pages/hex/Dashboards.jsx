// Dashboards: boards of tiles on a 12-column grid, private or shared, with an editor and a wall (TV) mode.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Notice, Field, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { LineChart, Spark, fmtUnit, LoadChart, CapacityChart } from './charts.jsx';
import { HexGrid } from './Fleet.jsx';
import { DexText } from '../../dex.jsx';

const TYPES = {
  chart: { name: 'Chart', about: 'One metric over time', needs: ['targetId', 'metric', 'range'] },
  number: { name: 'Number', about: 'A metric’s latest value and its last hour', needs: ['targetId', 'metric'] },
  load: { name: 'Database load', about: 'What busy sessions wait on', needs: ['targetId', 'range'] },
  capacity: { name: 'Storage forecast', about: 'Size and when it fills', needs: ['targetId'] },
  fleet: { name: 'Fleet', about: 'Every database as a hexagon', needs: [] },
  incidents: { name: 'Open alerts', about: 'Incidents that are open now', needs: [] },
  problems: { name: 'Problems', about: 'Open problems and their likely causes', needs: [] },
  security: { name: 'Security', about: 'Signals to review', needs: [] },
  agents: { name: 'Agents', about: 'Hex agents and their status', needs: [] },
  text: { name: 'Note', about: 'Your own words', needs: ['text'] },
};
const RANGES = ['1h', '6h', '24h', '7d', '14d', '30d', '90d', '1y'];
const ROW = 150; // px per height unit
function useEvery(sec, fn) { useEffect(() => { const t = setInterval(fn, sec * 1000); return () => clearInterval(t); }, [sec, fn]); }

/* ---------- tiles ---------- */
function Tile({ tile, meta, targets, tick }) {
  const T = targets.find((t) => t.id === Number(tile.config.targetId));
  const body = (() => {
    switch (tile.type) {
      case 'chart': return <ChartTile t={T} c={tile.config} meta={meta} h={tile.h} tick={tick} />;
      case 'number': return <NumberTile t={T} c={tile.config} meta={meta} tick={tick} />;
      case 'load': return <LoadTile t={T} c={tile.config} h={tile.h} tick={tick} />;
      case 'capacity': return <CapacityTile t={T} tick={tick} />;
      case 'fleet': return <FleetTile tick={tick} />;
      case 'incidents': return <IncidentsTile tick={tick} />;
      case 'problems': return <ProblemsTile tick={tick} />;
      case 'security': return <SecurityTile tick={tick} />;
      case 'agents': return <AgentsTile tick={tick} />;
      case 'text': return <div className="db-text"><DexText text={tile.config.text || ''} /></div>;
      default: return null;
    }
  })();
  return body;
}
const need = (t) => (!t ? <p className="muted">Pick a database for this tile.</p> : null);
function ChartTile({ t, c, meta, h, tick }) {
  const [s] = useLoad(() => (t ? api.get(`/api/monitor/targets/${t.id}/series?metrics=${c.metric}&range=${c.range || '24h'}`) : Promise.resolve(null)), [t?.id, c.metric, c.range, tick]);
  if (!t) return need(t);
  if (!s) return <Loading />;
  const m = meta.metrics[c.metric];
  return <LineChart points={s.series[c.metric]} from={s.from} to={s.to} step={s.step} unit={m?.unit} band={s.bands?.[c.metric] || null} label={m?.name} max={c.metric.endsWith('_pct') ? 100 : null} height={h * ROW - 64} />;
}
function NumberTile({ t, c, meta, tick }) {
  const [s] = useLoad(() => (t ? api.get(`/api/monitor/targets/${t.id}/series?metrics=${c.metric}&range=1h`) : Promise.resolve(null)), [t?.id, c.metric, tick]);
  if (!t) return need(t);
  if (!s) return <Loading />;
  const pts = s.series[c.metric] || [], last = pts.at(-1)?.[1], m = meta.metrics[c.metric];
  return <div className="db-num"><strong>{fmtUnit(m?.unit, last)}</strong><span className="muted">{m?.name} · {t.name}</span><Spark values={pts.map((p) => p[1])} width={220} height={34} label={`${m?.name} over the last hour`} /></div>;
}
function LoadTile({ t, c, h, tick }) {
  const [L] = useLoad(() => (t ? api.get(`/api/monitor/targets/${t.id}/load?range=${c.range || '6h'}`) : Promise.resolve(null)), [t?.id, c.range, tick]);
  if (!t) return need(t);
  return L ? <LoadChart data={L} height={h * ROW - 64} /> : <Loading />;
}
function CapacityTile({ t, tick }) {
  const [c] = useLoad(() => (t ? api.get(`/api/monitor/targets/${t.id}/capacity`) : Promise.resolve(null)), [t?.id, tick]);
  if (!t) return need(t);
  if (!c) return <Loading />;
  return <><p className="db-sub">{c.daysToFull !== null ? `Full in about ${Math.round(c.daysToFull)} days` : c.perDay > 0 ? `Growing ${fmtUnit('bytes', c.perDay)} a day` : 'Not growing'}</p><CapacityChart data={c} height={150} /></>;
}
function FleetTile({ tick }) { const [o] = useLoad(() => api.get('/api/monitor/overview'), [tick]); return o ? <HexGrid targets={o.targets} /> : <Loading />; }
function IncidentsTile({ tick }) {
  const [o] = useLoad(() => api.get('/api/monitor/overview'), [tick]);
  if (!o) return <Loading />;
  return <ul className="db-list">{o.incidents.slice(0, 8).map((i) => <li key={i.id}><span className={`pill ${i.severity === 'critical' ? 'bad' : 'warn'}`}>{i.severity === 'critical' ? 'Critical' : 'Warning'}</span><Link className="link" to={`/hex/incidents/${i.id}`}>{i.title}</Link><span className="muted">{i.valueText}</span></li>)}
    {!o.incidents.length && <li className="muted"><Icon name="check" size={15} /> Nothing open.</li>}</ul>;
}
function ProblemsTile({ tick }) {
  const [r] = useLoad(() => api.get('/api/monitor/problems'), [tick]);
  if (!r) return <Loading />;
  return <ul className="db-list">{r.items.slice(0, 6).map((p) => <li key={p.id}><span className={`pill ${p.severity === 'critical' ? 'bad' : 'warn'}`}>{p.target.name}</span><span><Link className="link" to={`/hex/problems/${p.id}`}>{p.title}</Link>{p.cause && <div className="muted" style={{ fontSize: 12 }}>{p.cause}</div>}</span></li>)}
    {!r.items.length && <li className="muted"><Icon name="check" size={15} /> No open problems.</li>}</ul>;
}
function SecurityTile({ tick }) {
  const [r] = useLoad(() => api.get('/api/monitor/security?days=7'), [tick]);
  if (!r) return <Loading />;
  return <div className="db-num"><strong>{r.counts.unreviewed}</strong><span className="muted">signals to review this week{r.counts.critical ? `, ${r.counts.critical} critical` : ''}</span><Link className="link" to="/hex/security">Security signals</Link></div>;
}
function AgentsTile({ tick }) {
  const [r] = useLoad(() => api.get('/api/monitor/agents'), [tick]);
  if (!r) return <Loading />;
  const on = r.items.filter((a) => a.status === 'online').length;
  return <div className="db-num"><strong>{on} of {r.items.length}</strong><span className="muted">agents online{r.items.some((a) => a.status === 'offline') ? `; ${r.items.filter((a) => a.status === 'offline').map((a) => a.name).join(', ')} not reporting` : ''}</span><Link className="link" to="/hex/monAgents">Hex agents</Link></div>;
}

/* ---------- a dashboard ---------- */
export function Board({ d, meta, targets, edit, onChange, tick }) {
  const move = (i, by) => { const t = [...d.tiles]; const j = i + by; if (j < 0 || j >= t.length) return; [t[i], t[j]] = [t[j], t[i]]; onChange({ ...d, tiles: t }); };
  const set = (i, patch) => onChange({ ...d, tiles: d.tiles.map((t, j) => (j === i ? { ...t, ...patch } : t)) });
  return (
    <div className="db-grid" style={{ '--row': `${ROW}px` }}>
      {d.tiles.map((tile, i) => (
        <section key={tile.id} className={`db-tile db-${tile.type}`} style={{ gridColumn: `span ${tile.w}`, gridRow: `span ${tile.h}` }} aria-label={tile.title || TYPES[tile.type]?.name}>
          <header><h3>{tile.title || TYPES[tile.type]?.name}</h3>
            {edit && <span className="db-tools">
              <button className="btn small" onClick={() => move(i, -1)} aria-label="Move earlier" disabled={!i}><Icon name="back" size={13} /></button>
              <button className="btn small" onClick={() => move(i, 1)} aria-label="Move later" disabled={i === d.tiles.length - 1}><Icon name="chevron" size={13} /></button>
              <select value={tile.w} onChange={(e) => set(i, { w: Number(e.target.value) })} aria-label="Width">{[3, 4, 6, 8, 12].map((w) => <option key={w} value={w}>{w === 12 ? 'Full width' : `${w}/12 wide`}</option>)}</select>
              <select value={tile.h} onChange={(e) => set(i, { h: Number(e.target.value) })} aria-label="Height">{[1, 2, 3].map((h) => <option key={h} value={h}>{h} high</option>)}</select>
              <button className="btn small" onClick={() => onChange({ ...d, tiles: d.tiles.filter((_, j) => j !== i) })} aria-label="Remove tile"><Icon name="close" size={13} /></button></span>}
          </header>
          <div className="db-body"><Tile tile={tile} meta={meta} targets={targets} tick={tick} /></div>
        </section>))}
      {!d.tiles.length && <p className="muted" style={{ gridColumn: 'span 12' }}>No tiles yet. {edit ? 'Add one below.' : 'Choose Change to add some.'}</p>}
    </div>
  );
}

function AddTile({ meta, targets, onAdd }) {
  const [f, setF] = useState({ type: 'chart', title: '', targetId: targets[0]?.id || '', metric: 'db_load', range: '24h', text: '', w: 6, h: 2 });
  const needs = TYPES[f.type].needs;
  const add = () => { const config = Object.fromEntries(needs.map((k) => [k, k === 'targetId' ? Number(f[k]) : f[k]])); onAdd({ id: `t${Date.now().toString(36)}`, type: f.type, w: f.w, h: f.type === 'number' ? 1 : f.h, title: f.title, config }); };
  return (
    <Card title="Add a tile">
      <div className="hx-form">
        <Field label="Kind" hint={TYPES[f.type].about}><select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value, w: ['fleet'].includes(e.target.value) ? 12 : ['number', 'security', 'agents'].includes(e.target.value) ? 3 : 6 })}>{Object.entries(TYPES).map(([k, t]) => <option key={k} value={k}>{t.name}</option>)}</select></Field>
        <Field label="Title" hint="Leave empty to use the kind’s name"><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        {needs.includes('targetId') && <Field label="Database"><select value={f.targetId} onChange={(e) => setF({ ...f, targetId: e.target.value })}>{targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>}
        {needs.includes('metric') && <Field label="Metric"><select value={f.metric} onChange={(e) => setF({ ...f, metric: e.target.value })}>{Object.entries(meta.metrics).map(([k, m]) => <option key={k} value={k}>{m.group ? `${m.group}: ` : ''}{m.name}</option>)}</select></Field>}
        {needs.includes('range') && <Field label="Period" hint="30 days and longer use hourly roll-ups"><select value={f.range} onChange={(e) => setF({ ...f, range: e.target.value })}>{RANGES.map((r) => <option key={r} value={r}>{r}</option>)}</select></Field>}
        <Field label="Width"><select value={f.w} onChange={(e) => setF({ ...f, w: Number(e.target.value) })}>{[3, 4, 6, 8, 12].map((w) => <option key={w} value={w}>{w === 12 ? 'Full width' : `${w} of 12 columns`}</option>)}</select></Field>
      </div>
      {needs.includes('text') && <Field label="Text" hint="**bold**, - lists, and [links](/hex/…) work"><textarea rows={4} value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} /></Field>}
      <button className="btn primary" onClick={add}><Icon name="plus" size={15} />Add the tile</button>
    </Card>
  );
}

/* ---------- wall mode ---------- */
function Wall({ boards, startId, meta, targets, onExit }) {
  const [i, setI] = useState(Math.max(0, boards.findIndex((b) => b.id === startId)));
  const [secs, setSecs] = useState(60), [paused, setPaused] = useState(false), [tick, setTick] = useState(0), [now, setNow] = useState(new Date());
  const ref = useRef(null);
  useEffect(() => { ref.current?.requestFullscreen?.().catch(() => {}); const k = (e) => { if (e.key === 'Escape') onExit(); if (e.key === 'ArrowRight') setI((x) => (x + 1) % boards.length); if (e.key === 'ArrowLeft') setI((x) => (x - 1 + boards.length) % boards.length); if (e.key === ' ') { e.preventDefault(); setPaused((p) => !p); } };
    document.addEventListener('keydown', k); return () => { document.removeEventListener('keydown', k); if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {}); }; }, []);
  useEffect(() => { if (paused || boards.length < 2) return; const t = setInterval(() => setI((x) => (x + 1) % boards.length), secs * 1000); return () => clearInterval(t); }, [paused, secs, boards.length]);
  useEvery(30, useCallback(() => setTick((t) => t + 1), []));
  useEvery(1, useCallback(() => setNow(new Date()), []));
  const d = boards[i];
  return (
    <div className="wall" ref={ref} role="dialog" aria-label={`Wall mode: ${d.name}`}>
      <header className="wall-head">
        <strong>{d.name}</strong>
        {boards.length > 1 && <span className="wall-dots" aria-hidden="true">{boards.map((b, j) => <i key={b.id} className={j === i ? 'on' : ''} />)}</span>}
        <span className="wall-clock">{now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span>
        <span className="wall-tools">
          {boards.length > 1 && <><button className="btn small" onClick={() => setPaused(!paused)}>{paused ? 'Play' : 'Pause'}</button>
            <select value={secs} onChange={(e) => setSecs(Number(e.target.value))} aria-label="Seconds per dashboard">{[30, 60, 120, 300].map((s) => <option key={s} value={s}>{s < 60 ? `${s} s` : `${s / 60} min`} each</option>)}</select></>}
          <button className="btn small" onClick={onExit}>Exit</button></span>
      </header>
      <Board d={d} meta={meta} targets={targets} tick={tick} />
    </div>
  );
}

/* ---------- the page ---------- */
export function MonitorDashboards({ page }) {
  const nav = useNavigate();
  const qs = new URLSearchParams(window.location.search);
  const id = Number(qs.get('id')) || null;
  const [list, reload, err] = useLoad(() => api.get('/api/dashboards'));
  const meta = useLoad(() => api.get('/api/monitor/meta'))[0];
  const [targets] = useLoad(() => api.get('/api/monitor/targets'));
  const [draft, setDraft] = useState(null), [msg, setMsg] = useState(null), [wall, setWall] = useState(qs.get('wall') === '1'), [tick, setTick] = useState(0);
  useEvery(60, useCallback(() => setTick((t) => t + 1), []));
  const d = useMemo(() => list?.find((x) => x.id === id) || null, [list, id]);
  useEffect(() => { if (list && !id && list.length) nav(`/hex/dashboards?id=${list[0].id}`, { replace: true }); }, [list, id]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!list || !meta || !targets) return <Loading />;
  const shown = draft || d;
  const create = async () => { const name = window.prompt('Name the new dashboard'); if (!name) return; const n = await api.post('/api/dashboards', { name, tiles: [] }); await reload(); nav(`/hex/dashboards?id=${n.id}`); setDraft({ ...n }); };
  const save = async () => { setMsg(null); try { await api.put(`/api/dashboards/${draft.id}`, { name: draft.name, shared: draft.shared, tiles: draft.tiles }); setDraft(null); reload(); } catch (e) { setMsg(e.message); } };
  const copy = async () => { const n = await api.post(`/api/dashboards/${d.id}/copy`); await reload(); nav(`/hex/dashboards?id=${n.id}`); };
  const del = async () => { if (!window.confirm(`Delete “${d.name}”?`)) return; await api.del(`/api/dashboards/${d.id}`); setDraft(null); await reload(); nav('/hex/dashboards'); };
  const wallBoards = d ? [d, ...list.filter((x) => x.shared && x.id !== d.id)] : list;
  return (
    <>
      {wall && shown && <Wall boards={wallBoards} startId={shown.id} meta={meta} targets={targets} onExit={() => { setWall(false); nav(`/hex/dashboards?id=${shown.id}`, { replace: true }); }} />}
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub}>
        <button className="btn" onClick={create}><Icon name="plus" size={16} />New dashboard</button>
        {d && !draft && <button className="btn primary" onClick={() => setWall(true)}><Icon name="grid" size={16} />Wall mode</button>}
      </Hero>
      <nav className="db-tabs" aria-label="Dashboards">{list.map((x) => <Link key={x.id} to={`/hex/dashboards?id=${x.id}`} className={x.id === id ? 'on' : ''} aria-current={x.id === id ? 'page' : undefined} onClick={() => setDraft(null)}>
        {x.name}<span className="muted">{x.shared ? (x.mine ? 'shared by you' : `shared by ${x.owner?.name || '—'}`) : 'only you'}</span></Link>)}</nav>
      {!list.length && <Notice>No dashboards yet. Make one with New dashboard.</Notice>}
      {shown && <>
        <div className="db-bar">
          {draft ? <><input className="input" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} aria-label="Dashboard name" style={{ minWidth: 240 }} />
            <label className="hx-check"><input type="checkbox" checked={draft.shared} onChange={(e) => setDraft({ ...draft, shared: e.target.checked })} /> Shared with everyone in Hex</label>
            <span style={{ marginLeft: 'auto' }} className="tabs"><button className="btn primary" onClick={save}>Save</button><button className="btn" onClick={() => setDraft(null)}>Cancel</button><button className="btn danger" onClick={del}>Delete</button></span></>
            : <><span className="muted">{shown.tiles.length} tiles · refreshes every minute</span>
              <span style={{ marginLeft: 'auto' }} className="tabs">{shown.canEdit ? <button className="btn" onClick={() => setDraft(JSON.parse(JSON.stringify(shown)))}>Change</button> : <span className="muted" style={{ fontSize: 13 }}>Shared by {shown.owner?.name}; make a copy to change it.</span>}
                <button className="btn" onClick={copy}><Icon name="copy" size={15} />Make a copy</button></span></>}
        </div>
        {msg && <Notice kind="error">{msg}</Notice>}
        <Board d={shown} meta={meta} targets={targets} edit={!!draft} onChange={setDraft} tick={tick} />
        {draft && <AddTile meta={meta} targets={targets} onAdd={(t) => setDraft({ ...draft, tiles: [...draft.tiles, t] })} />}
      </>}
    </>
  );
}
