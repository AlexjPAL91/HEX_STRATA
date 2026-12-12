import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { Hero, Card, useLoad, Loading } from '../components/ui.jsx';
import { Icon, iconFor, areaLook } from '../components/icons.jsx';
import { when } from '../format.js';

const n = (v) => Number(v || 0).toLocaleString('en-US');
const TONE = { bad: ['Needs action', 'var(--m-bad)'], warn: ['Needs a look', 'var(--m-warn)'], ok: ['In play', 'var(--m-ok)'], done: ['Finished', 'var(--m-done)'] };
const PILL = { bad: 'bad', warn: 'warn', ok: 'info', done: 'good' };

/** Landing page of a generated area or module: headline figures, where things stand, what needs attention, by place, and what's new. */
export default function ModuleHome({ area, page, top }) {
  const [s] = useLoad(() => api.get(`/api/modules/${area.id}/summary`), [area.id]);
  const look = areaLook(area);
  const d = s?.dash;
  const first = (tone) => d?.byPage.find((p) => p[tone] > 0)?.id;
  return (
    <div className="mh" style={{ '--m': look.bg }}>
      <Hero eyebrow={area.name} title={page.title} sub={page.sub}><Link className="btn" to="/admin/rpt"><Icon name="report" size={16} />Reports</Link><Link className="btn" to="/core/import"><Icon name="upload" size={16} />Import</Link></Hero>
      {top}
      {!s ? <Loading /> : !d ? <Basic area={area} s={s} /> : <>
        <div className="mh-tiles">
          <Tile icon="layers" label="Open" value={n(d.tally.bad + d.tally.warn + d.tally.ok)} sub={`across ${d.byPage.filter((p) => p.hasStatus).length} lists`} to={`/${area.id}/${d.byPage[0]?.id}`} />
          <Tile icon="alert" tone="bad" label="Needs action" value={n(d.tally.bad)} sub={d.tally.bad ? 'critical or overdue' : 'nothing urgent'} to={first('bad') && `/${area.id}/${first('bad')}`} />
          <Tile icon="clock" tone="warn" label="Needs a look" value={n(d.tally.warn)} sub="waiting or in review" to={first('warn') && `/${area.id}/${first('warn')}`} />
          <Tile icon="approve" tone="done" label="Finished" value={n(d.tally.done)} sub={`of ${n(d.tally.rows)} records`} />
        </div>

        <div className="mh-row">
          <Card title="Needs attention" sub={d.attentionTotal ? `${d.attentionTotal} ${d.attentionTotal === 1 ? 'item' : 'items'}${d.attentionTotal > d.attention.length ? `, first ${d.attention.length}` : ''}` : ''}>
            {!d.attention.length ? <p className="empty">Nothing needs attention right now.</p> : <div className="mh-list">{d.attention.map((r, i) => (
              <Link key={i} to={r.link} className="mh-item">
                <span className={`mh-dot ${r.tone}`} aria-hidden="true" />
                <span className="mh-main"><span className="mh-title">{r.title}</span>
                  <span className="mh-meta">{[r.page, r.owner, r.place].filter((x) => x && x !== '—').join(' · ')}</span></span>
                {r.due && r.due !== '—' && <span className="mh-due">{r.due}</span>}
                <span className={`pill ${PILL[r.tone]}`}>{r.status}</span>
              </Link>))}</div>}
          </Card>
          <Card title="Where things stand" sub="Every list, by status">
            <div className="mh-mix">{d.byPage.filter((p) => p.hasStatus && p.rows).map((p) => (
              <Link key={p.id} to={`/${area.id}/${p.id}`} className="mh-mixrow">
                <span className="mh-mixname"><Icon name={iconFor(p.name, p.id)} size={15} />{p.name}</span>
                <span className="mh-bar" role="img" aria-label={`${p.name}: ${p.bad} need action, ${p.warn} need a look, ${p.ok} in play, ${p.done} finished`}>
                  {['bad', 'warn', 'ok', 'done'].map((t) => p[t] ? <span key={t} style={{ flex: p[t], background: TONE[t][1] }} /> : null)}</span>
                <span className="mh-mixn">{p.rows}</span>
              </Link>))}</div>
            <div className="mh-legend">{Object.entries(TONE).map(([k, [l, c]]) => <span key={k}><i style={{ background: c }} />{l}</span>)}</div>
          </Card>
        </div>

        <div className="mh-row">
          {d.places ? <Card title={`Open work by ${d.places.label.toLowerCase()}`} sub="Not yet finished">
            <div className="mh-bars">{d.places.items.map((p) => { const max = d.places.items[0].open; return (
              <div key={p.name} className="mh-barrow"><span className="mh-barname">{p.name}</span>
                <span className="mh-track"><span style={{ width: `${(p.open / max) * 100}%` }} />{p.bad > 0 && <span className="bad" style={{ width: `${(p.bad / max) * 100}%` }} />}</span>
                <span className="mh-barn">{p.open}{p.bad > 0 && <em> · {p.bad} urgent</em>}</span></div>); })}</div>
          </Card> : <Card title="Lists" sub="Records in each"><div className="mh-bars">{d.byPage.map((p) => { const max = Math.max(...d.byPage.map((x) => x.rows), 1); return (
              <div key={p.id} className="mh-barrow"><span className="mh-barname">{p.name}</span><span className="mh-track"><span style={{ width: `${(p.rows / max) * 100}%` }} /></span><span className="mh-barn">{p.rows}</span></div>); })}</div></Card>}
          <Card title="Latest added" sub="Newest records first">
            <div className="mh-list">{d.recent.map((r, i) => (
              <Link key={i} to={r.link} className="mh-item">
                <span className="mh-ico"><Icon name={iconFor(r.page)} size={16} /></span>
                <span className="mh-main"><span className="mh-title">{r.title}</span><span className="mh-meta">{r.page} · {when(r.at)}</span></span>
                {r.status && <span className={`pill ${PILL[r.tone]}`}>{r.status}</span>}
              </Link>))}</div>
          </Card>
        </div>

        <h2 className="mh-h2">Everything in {area.name}</h2>
        <div className="mh-pages">{s.pages.map((p) => { const b = d.byPage.find((x) => x.id === p.id) || {}; return (
          <Link key={p.id} className="mh-page" to={`/${area.id}/${p.id}`}>
            <span className="mh-pico"><Icon name={iconFor(p.name, p.id)} size={20} /></span>
            <span className="mh-main"><strong>{p.name}</strong><span className="muted">{p.sub}</span></span>
            <span className="mh-pfoot"><span>{n(p.rows)} {p.rows === 1 ? 'record' : 'records'}</span>
              {b.bad > 0 && <span className="pill bad">{b.bad} urgent</span>}{b.warn > 0 && <span className="pill warn">{b.warn} to look at</span>}</span>
          </Link>); })}</div>
      </>}
    </div>
  );
}

function Tile({ icon, label, value, sub, tone, to }) {
  const body = <><span className={`mh-tico ${tone || ''}`}><Icon name={icon} size={20} /></span><span className="mh-main"><span className="mh-tlabel">{label}</span><strong>{value}</strong><span className="muted">{sub}</span></span>{to && <Icon name="chevron" size={16} style={{ color: 'var(--ink3)' }} />}</>;
  return to ? <Link className="mh-tile" to={to}>{body}</Link> : <div className="mh-tile">{body}</div>;
}

// Areas without a dashboard: the lists and their sizes.
function Basic({ area, s }) {
  return <div className="mh-pages">{s.pages.map((p) => (
    <Link key={p.id} className="mh-page" to={`/${area.id}/${p.id}`}><span className="mh-pico"><Icon name={iconFor(p.name, p.id)} size={20} /></span>
      <span className="mh-main"><strong>{p.name}</strong><span className="muted">{p.sub}</span></span><span className="mh-pfoot"><span>{n(p.rows)} records</span></span></Link>))}</div>;
}
