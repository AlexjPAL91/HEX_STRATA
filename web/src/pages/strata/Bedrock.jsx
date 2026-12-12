import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, useLoad, Loading } from '../../components/ui.jsx';
import { Icon, iconFor, areaLook } from '../../components/icons.jsx';
import { when } from '../../format.js';
import { useLook } from '../../look.js';
import { EstateMap } from './Estate.jsx';

const n = (v) => Number(v || 0).toLocaleString('en-US');
const TONE = { bad: ['Needs action', 'var(--m-bad)'], warn: ['Needs a look', 'var(--m-warn)'], ok: ['In play', 'var(--m-ok)'], done: ['Finished', 'var(--m-done)'] };
const PILL = { bad: 'bad', warn: 'warn', ok: 'info', done: 'good' };
const HALF = new Set(['attention', 'status', 'places', 'recent']);

/** Strata's home: the sections chosen in Admin › Appearance, in that order. */
export function StrataBedrock({ area, page, dash: given, preview = false }) {
  const { look } = useLook();
  const cfg = given || look.dashboard;
  const [s] = useLoad(() => api.get(`/api/modules/${area.id}/summary`), [area.id]);
  const d = s?.dash;
  const on = cfg.sections.filter((x) => x.on).map((x) => x.id);
  const first = (tone) => d?.byPage.find((p) => p[tone] > 0)?.id;
  const go = (id) => (id ? `/${area.id}/${id}` : null);

  const section = (id) => {
    if (id === 'estate') return preview ? <div className="bd-ph" key={id}><Icon name="layers" size={18} />Estate map: {look.estate.style === 'iso' ? '3D' : look.estate.style}</div> : <EstateMap key={id} />;
    if (!d) return null;
    if (id === 'tiles') {
      const T = [['layers', '', 'Open', n(d.tally.bad + d.tally.warn + d.tally.ok), `across ${d.byPage.filter((p) => p.hasStatus).length} lists`, go(d.byPage[0]?.id)],
        ['alert', 'bad', 'Needs action', n(d.tally.bad), d.tally.bad ? 'critical or overdue' : 'nothing urgent', go(first('bad'))],
        ['clock', 'warn', 'Needs a look', n(d.tally.warn), 'waiting or in review', go(first('warn'))],
        ['approve', 'done', 'Finished', n(d.tally.done), `of ${n(d.tally.rows)} records`, null]];
      if (cfg.tiles === 'strip') return <div className="bd-strip" key={id}>{T.map(([icon, tone, label, value, , to]) => { const body = <><span className={`mh-tico ${tone}`}><Icon name={icon} size={16} /></span><span className="bd-sl">{label}</span><strong>{value}</strong></>;
        return to && !preview ? <Link key={label} to={to}>{body}</Link> : <div key={label}>{body}</div>; })}</div>;
      return <div className="mh-tiles" key={id}>{T.map(([icon, tone, label, value, sub, to]) => <Tile key={label} icon={icon} tone={tone} label={label} value={value} sub={sub} to={preview ? null : to} />)}</div>;
    }
    if (id === 'attention') return <Card key={id} title="Needs attention" sub={d.attentionTotal ? `${d.attentionTotal} ${d.attentionTotal === 1 ? 'item' : 'items'}${d.attentionTotal > d.attention.length ? `, first ${d.attention.length}` : ''}` : ''}>
      {!d.attention.length ? <p className="empty">Nothing needs attention right now.</p> : <div className="mh-list">{d.attention.slice(0, preview ? 4 : 99).map((r, i) => (
        <Link key={i} to={r.link} className="mh-item"><span className={`mh-dot ${r.tone}`} aria-hidden="true" />
          <span className="mh-main"><span className="mh-title">{r.title}</span><span className="mh-meta">{[r.page, r.owner, r.place].filter((x) => x && x !== '—').join(' · ')}</span></span>
          {r.due && r.due !== '—' && <span className="mh-due">{r.due}</span>}<span className={`pill ${PILL[r.tone]}`}>{r.status}</span></Link>))}</div>}
    </Card>;
    if (id === 'status') return <Card key={id} title="Where things stand" sub="Every list, by status">
      {cfg.chart === 'rings' ? <div className="bd-rings">{d.byPage.filter((p) => p.hasStatus && p.rows).map((p) => <Link key={p.id} to={`/${area.id}/${p.id}`} className="bd-ring"><Ring p={p} /><span className="bd-rname">{p.name}</span><span className="muted">{p.bad ? `${p.bad} need action` : p.warn ? `${p.warn} to look at` : 'All in hand'}</span></Link>)}</div>
        : <div className="mh-mix">{d.byPage.filter((p) => p.hasStatus && p.rows).map((p) => (
          <Link key={p.id} to={`/${area.id}/${p.id}`} className="mh-mixrow"><span className="mh-mixname"><Icon name={iconFor(p.name, p.id)} size={15} />{p.name}</span>
            <span className="mh-bar" role="img" aria-label={`${p.name}: ${p.bad} need action, ${p.warn} need a look, ${p.ok} in play, ${p.done} finished`}>{['bad', 'warn', 'ok', 'done'].map((t) => p[t] ? <span key={t} style={{ flex: p[t], background: TONE[t][1] }} /> : null)}</span>
            <span className="mh-mixn">{p.rows}</span></Link>))}</div>}
      <div className="mh-legend">{Object.entries(TONE).map(([k, [l, c]]) => <span key={k}><i style={{ background: c }} />{l}</span>)}</div>
    </Card>;
    if (id === 'places') return d.places ? <Card key={id} title={`Open work by ${d.places.label.toLowerCase()}`} sub="Not yet finished">
      {cfg.chart === 'rings' ? <div className="bd-rings">{d.places.items.slice(0, 8).map((p) => <div key={p.name} className="bd-ring"><Ring p={{ bad: p.bad, ok: p.open - p.bad, warn: 0, done: 0, rows: p.open }} label={p.open} /><span className="bd-rname">{p.name}</span><span className="muted">{p.bad ? `${p.bad} urgent` : 'none urgent'}</span></div>)}</div>
        : <div className="mh-bars">{d.places.items.map((p) => { const max = d.places.items[0].open; return (
          <div key={p.name} className="mh-barrow"><span className="mh-barname">{p.name}</span><span className="mh-track"><span style={{ width: `${(p.open / max) * 100}%` }} />{p.bad > 0 && <span className="bad" style={{ width: `${(p.bad / max) * 100}%` }} />}</span>
            <span className="mh-barn">{p.open}{p.bad > 0 && <em> · {p.bad} urgent</em>}</span></div>); })}</div>}
    </Card> : <Card key={id} title="Lists" sub="Records in each"><div className="mh-bars">{d.byPage.map((p) => { const max = Math.max(...d.byPage.map((x) => x.rows), 1); return (
      <div key={p.id} className="mh-barrow"><span className="mh-barname">{p.name}</span><span className="mh-track"><span style={{ width: `${(p.rows / max) * 100}%` }} /></span><span className="mh-barn">{p.rows}</span></div>); })}</div></Card>;
    if (id === 'recent') return <Card key={id} title="Latest added" sub="Newest records first"><div className="mh-list">{d.recent.slice(0, preview ? 4 : 99).map((r, i) => (
      <Link key={i} to={r.link} className="mh-item"><span className="mh-ico"><Icon name={iconFor(r.page)} size={16} /></span>
        <span className="mh-main"><span className="mh-title">{r.title}</span><span className="mh-meta">{r.page} · {when(r.at)}</span></span>{r.status && <span className={`pill ${PILL[r.tone]}`}>{r.status}</span>}</Link>))}</div></Card>;
    if (id === 'pages') return <div key={id}><h2 className="mh-h2">Everything in {area.name}</h2><div className="mh-pages">{s.pages.map((p) => { const b = d.byPage.find((x) => x.id === p.id) || {}; return (
      <Link key={p.id} className="mh-page" to={`/${area.id}/${p.id}`}><span className="mh-pico"><Icon name={iconFor(p.name, p.id)} size={20} /></span>
        <span className="mh-main"><strong>{p.name}</strong><span className="muted">{p.sub}</span></span>
        <span className="mh-pfoot"><span>{n(p.rows)} {p.rows === 1 ? 'record' : 'records'}</span>{b.bad > 0 && <span className="pill bad">{b.bad} urgent</span>}{b.warn > 0 && <span className="pill warn">{b.warn} to look at</span>}</span></Link>); })}</div></div>;
    return null;
  };

  // two half-width sections next to each other make a row; a lone half section takes the whole width
  const blocks = [];
  for (let i = 0; i < on.length; i++) {
    const id = on[i];
    if (cfg.columns === 2 && HALF.has(id) && HALF.has(on[i + 1])) { blocks.push(<div className="mh-row" key={id}>{section(id)}{section(on[i + 1])}</div>); i++; }
    else blocks.push(section(id));
  }
  return (
    <div className={`mh bd ${preview ? 'bd-preview' : ''}`} style={{ '--m': areaLook(area).bg }}>
      {!preview && <Hero eyebrow={area.name} title={page.title} sub={page.sub}><Link className="btn" to="/admin/rpt"><Icon name="report" size={16} />Reports</Link><Link className="btn" to="/admin/imp"><Icon name="upload" size={16} />Import</Link></Hero>}
      {!s && on.some((x) => x !== 'estate') ? <>{on[0] === 'estate' && section('estate')}<Loading /></> : blocks}
      {!on.length && <p className="muted">Every section is switched off in Admin › Appearance.</p>}
    </div>
  );
}

function Tile({ icon, label, value, sub, tone, to }) {
  const body = <><span className={`mh-tico ${tone || ''}`}><Icon name={icon} size={20} /></span><span className="mh-main"><span className="mh-tlabel">{label}</span><strong>{value}</strong><span className="muted">{sub}</span></span>{to && <Icon name="chevron" size={16} style={{ color: 'var(--ink3)' }} />}</>;
  return to ? <Link className="mh-tile" to={to}>{body}</Link> : <div className="mh-tile">{body}</div>;
}

/** A ring split by status, with the count in the middle. */
function Ring({ p, label }) {
  const total = Math.max(1, p.bad + p.warn + p.ok + p.done), R = 26, L = 2 * Math.PI * R;
  let at = 0;
  return <svg width="70" height="70" viewBox="0 0 70 70" role="img" aria-label={`${p.bad} need action, ${p.warn} need a look, ${p.ok} in play, ${p.done} finished`}>
    <circle cx="35" cy="35" r={R} fill="none" stroke="var(--line2)" strokeWidth="9" />
    {['bad', 'warn', 'ok', 'done'].map((t) => { if (!p[t]) return null; const len = (p[t] / total) * L; const c = <circle key={t} cx="35" cy="35" r={R} fill="none" stroke={TONE[t][1]} strokeWidth="9" strokeDasharray={`${len} ${L - len}`} strokeDashoffset={-at} transform="rotate(-90 35 35)" />; at += len; return c; })}
    <text x="35" y="40" textAnchor="middle" fontSize="15" fontWeight="800" fill="var(--ink)">{label ?? p.rows}</text>
  </svg>;
}
