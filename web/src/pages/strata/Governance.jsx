// Governance visuals: data quality as a scorecard, access as an exposure board with review ages,
// and data activity as a timeline. Each page keeps its table one click away.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Loading, Notice, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { tone } from '../../format.js';
import DatasetPage from '../DatasetPage.jsx';

/* ---------- a view switch remembered per person and page ---------- */
export function useView(key, first) {
  const k = `hex.view.${key}`;
  const [v, setV] = useState(() => { try { return localStorage.getItem(k) || first; } catch { return first; } });
  return [v, (x) => { setV(x); try { localStorage.setItem(k, x); } catch { /* private mode: this visit only */ } }];
}

/** The visual first, the table one click away. */
function Switched({ area, page, pageId, views, render }) {
  const [view, setView] = useView(pageId, views[0].id);
  const tabs = <Tabs label="Show as" value={view} onChange={setView} items={[...views, { id: 'table', name: 'Table' }]} />;
  if (view === 'table') return <DatasetPage area={area} page={page} pageId={pageId} heroExtra={tabs} />;
  return <Visual page={page} tabs={tabs} render={(data) => render(view, data)} />;
}
function Visual({ page, tabs, render }) {
  const [data, , err] = useLoad(() => api.get(`/api/datasets/${page.dataset}`), [page.dataset]);
  return (
    <>
      <Hero eyebrow="Hex · Governance" title={page.title} sub={page.sub}>{tabs}</Hero>
      <Notice kind="error">{err?.message}</Notice>
      {!data ? <Loading /> : render(data)}
    </>
  );
}

const T = { bad: ['bad', '!', 'Needs action'], warn: ['warn', '▲', 'Watch'], good: ['good', '✓', 'Fine'], info: ['neutral', '•', 'Other'], neutral: ['neutral', '–', 'Other'] };
const Status = ({ s }) => { const t = T[tone(s)] || T.neutral; return <span className={`pill ${t[0]}`}><span aria-hidden="true">{t[1]}</span>{' '}{String(s).trim()}</span>; };
const rank = { bad: 0, warn: 1, info: 2, neutral: 3, good: 4 };

/* ---------- dates written the way people write them: "Oct 1", "Granted Nov 14", "Today 1:12 PM", "Nov 14, 4:05 PM" ---------- */
export function looseDate(s, now = new Date()) {
  const v = String(s || '').trim();
  const time = /(\d{1,2}):(\d\d)\s*(AM|PM)/i.exec(v);
  const at = (d) => { if (time) { let h = Number(time[1]) % 12; if (/pm/i.test(time[3])) h += 12; d.setHours(h, Number(time[2]), 0, 0); } else d.setHours(12, 0, 0, 0); return d; };
  if (/^today/i.test(v)) return at(new Date(now));
  if (/^yesterday/i.test(v)) return at(new Date(now.getTime() - 86400e3));
  const m = /(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})(?:,?\s+(\d{4}))?/i.exec(v);
  if (!m) return null;
  const mon = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[1].toLowerCase()) / 3;
  const d = at(new Date(m[3] ? Number(m[3]) : now.getFullYear(), mon, Number(m[2])));
  if (!m[3] && d > now) d.setFullYear(d.getFullYear() - 1); // "Dec 20" read in January is last December
  return d;
}
const dayName = (d, now = new Date()) => { const a = new Date(d); a.setHours(0, 0, 0, 0); const b = new Date(now); b.setHours(0, 0, 0, 0); const n = Math.round((b - a) / 86400e3);
  return n === 0 ? 'Today' : n === 1 ? 'Yesterday' : a.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }); };

/* =====================================================================
   Data quality: a scorecard
   ===================================================================== */
export function StrataQuality({ area, page, pageId }) {
  return <Switched area={area} page={page} pageId={pageId} views={[{ id: 'score', name: 'Scorecard' }]} render={(_, data) => <QualityScore data={data} pageId={pageId} />} />;
}
const parseRate = (s) => { const m = /([\d.]+)\s*%/.exec(String(s || '')); return { rate: m ? Number(m[1]) : null, note: String(s || '').split('·').slice(1).join('·').trim() }; };

function QualityScore({ data, pageId }) {
  const rows = data.rows.map((r) => ({ ...r, ...parseRate(r.pass_rate), t: tone(String(r.status).trim()) })).sort((a, b) => rank[a.t] - rank[b.t] || (a.rate ?? 0) - (b.rate ?? 0));
  const n = (t) => rows.filter((r) => r.t === t).length;
  // the scale starts at 95%: every rule here is above it, and a 0–100 axis would squash them all onto one spot
  const LO = Math.min(95, Math.floor(Math.min(...rows.map((r) => r.rate ?? 100)))), HI = 100;
  const pos = (v) => `${((Math.max(LO, Math.min(HI, v)) - LO) / (HI - LO)) * 100}%`;
  const ticks = Array.from({ length: HI - LO + 1 }, (_, i) => LO + i);
  const byDb = [...rows.reduce((m, r) => { for (const db of String(r.where_).split(/\s*\+\s*/)) m.set(db, [...(m.get(db) || []), r]); return m; }, new Map())]
    .map(([db, rs]) => ({ db, rs, worst: rs.reduce((w, r) => (rank[r.t] < rank[w] ? r.t : w), 'good') })).sort((a, b) => rank[a.worst] - rank[b.worst] || b.rs.length - a.rs.length);
  return (
    <>
      <Stats items={[{ k: 'RULES', v: rows.length, s: 'checked every night' }, { k: 'FAILING', v: n('bad'), s: 'need someone to act' }, { k: 'WARNING', v: n('warn'), s: 'close to failing' }, { k: 'PASSING', v: n('good'), s: 'within their target' }]} />
      <Card title="Pass rate by rule" sub={`Each dot is a rule’s share of records that pass. The scale runs from ${LO}% to 100% so small gaps show; a dot at the left edge is ${LO}% or lower.`}>
        <div className="gq-chart" role="table" aria-label="Pass rate by rule">
          <div className="gq-row gq-axis" role="row" aria-hidden="true"><span /><div className="gq-track">{ticks.map((t) => <span key={t} className="gq-tick" style={{ left: pos(t) }}>{t}%</span>)}</div><span /></div>
          {rows.map((r) => (
            <Link key={r.id} to={`/hex/${pageId}/${r.id}`} className={`gq-row t-${r.t}`} role="row">
              <span className="gq-name" role="cell"><strong>{r.rule}</strong><span className="muted">{r.where_} · {r.checks}</span></span>
              <div className="gq-track" role="cell">
                {ticks.map((t) => <i key={t} className="gq-grid" style={{ left: pos(t) }} />)}
                {r.rate !== null && <><i className="gq-stem" style={{ width: pos(r.rate) }} /><i className="gq-dot" style={{ left: pos(r.rate) }} title={`${r.rate}%${r.note ? ` · ${r.note}` : ''}`} /></>}
              </div>
              <span className="gq-val" role="cell"><strong>{r.rate !== null ? `${r.rate}%` : '—'}</strong>{r.note && <span className="muted">{r.note}</span>}</span>
            </Link>))}
        </div>
        <div className="gv-legend"><span><i className="gv-sw t-bad" />! Failing</span><span><i className="gv-sw t-warn" />▲ Warning</span><span><i className="gv-sw t-good" />✓ Passing</span></div>
      </Card>
      <Card title="Quality by database" sub="The rules that check each database, worst first. A rule that spans two databases counts for both.">
        <div className="gq-dbs">{byDb.map(({ db, rs, worst }) => (
          <div key={db} className={`gq-db t-${worst}`}>
            <div className="gq-db-head"><strong>{db}</strong><Status s={worst === 'bad' ? 'Failing' : worst === 'warn' ? 'Warning' : 'Passing'} /></div>
            <div className="gq-db-bar" aria-label={`${rs.filter((r) => r.t === 'good').length} passing, ${rs.filter((r) => r.t === 'warn').length} warning, ${rs.filter((r) => r.t === 'bad').length} failing`}>
              {['bad', 'warn', 'good'].map((t) => { const k = rs.filter((r) => r.t === t).length; return k ? <i key={t} className={`t-${t}`} style={{ flex: k }} /> : null; })}</div>
            <ul>{rs.map((r) => <li key={r.id}><span aria-hidden="true" className={`gq-mark t-${r.t}`}>{T[r.t][1]}</span>{r.rule}</li>)}</ul>
          </div>))}</div>
      </Card>
    </>
  );
}

/* =====================================================================
   Access and masking: exposure board and review age
   ===================================================================== */
export function StrataAccess({ area, page, pageId }) {
  return <Switched area={area} page={page} pageId={pageId} views={[{ id: 'board', name: 'Exposure' }, { id: 'reviews', name: 'Review age' }]}
    render={(view, data) => (view === 'reviews' ? <AccessReviews data={data} pageId={pageId} /> : <AccessBoard data={data} pageId={pageId} />)} />;
}
// most exposed first
const LANES = [
  { id: 'open', test: /open/i, name: 'Open', sub: 'Anyone with access to the database can read it', icon: 'globe', t: 'warn' },
  { id: 'flagged', test: /flag/i, name: 'Flagged', sub: 'Needs a decision', icon: 'flag', t: 'bad' },
  { id: 'restricted', test: /restrict/i, name: 'Restricted', sub: 'Named people only', icon: 'key', t: 'good' },
  { id: 'masked', test: /mask/i, name: 'Masked', sub: 'Hidden unless you’re allowed to see it', icon: 'lock', t: 'good' },
];
const laneOf = (s) => LANES.find((l) => l.test.test(s)) || { id: 'other', name: String(s).trim(), sub: '', icon: 'shield', t: 'neutral' };
const isAdminRight = (r) => /\b(DBA|SYSADMIN|ACCOUNTADMIN|sysdba|superuser|admin)\b/i.test(r.what);
const REVIEW_DAYS = 90;
const reviewInfo = (r, now = new Date()) => { const d = looseDate(r.last_reviewed, now); const days = d ? Math.max(0, Math.round((now - d) / 86400e3)) : null;
  return { reviewed: d, days, due: days !== null && days > REVIEW_DAYS, granted: /grant/i.test(r.last_reviewed) }; };

function AccessBoard({ data, pageId }) {
  const rows = data.rows.map((r) => ({ ...r, lane: laneOf(r.status), admin: isAdminRight(r), ...reviewInfo(r) }));
  const lanes = [...LANES, ...[...new Set(rows.filter((r) => !LANES.some((l) => l.id === r.lane.id)).map((r) => r.lane.name))].map((n) => laneOf(n))];
  return (
    <>
      <Stats items={[{ k: 'SENSITIVE DATA', v: rows.filter((r) => !r.admin).length, s: `${rows.filter((r) => !r.admin && r.lane.id === 'open').length} open to everyone` },
        { k: 'ADMIN RIGHTS', v: rows.filter((r) => r.admin).length, s: 'database admin roles tracked' },
        { k: 'FLAGGED', v: rows.filter((r) => r.lane.id === 'flagged').length, s: 'waiting for a decision' },
        { k: 'REVIEW OVERDUE', v: rows.filter((r) => r.due).length, s: `not reviewed in ${REVIEW_DAYS} days` }]} />
      <div className="ga-lanes">{lanes.map((l) => { const items = rows.filter((r) => r.lane.id === l.id); if (!items.length && l.id === 'other') return null;
        return (
          <section key={l.id} className={`ga-lane t-${l.t}`} aria-label={l.name}>
            <header><Icon name={l.icon} size={16} /><strong>{l.name}</strong><span className="n">{items.length}</span><span className="muted">{l.sub}</span></header>
            {items.map((r) => (
              <Link key={r.id} to={`/hex/${pageId}/${r.id}`} className="ga-item">
                <span className="ga-kind"><Icon name={r.admin ? 'key' : 'database'} size={13} />{r.admin ? 'Admin right' : 'Sensitive data'}</span>
                <strong>{r.what}</strong>
                <span className="muted">{r.where_}</span>
                <span className="ga-who"><Icon name="users" size={13} />{r.who_can_see_it}</span>
                <span className={`ga-age ${r.due ? 'due' : ''}`}><Icon name="clock" size={13} />{r.days === null ? 'Never reviewed' : `${r.granted ? 'Granted' : 'Reviewed'} ${r.days === 0 ? 'today' : `${r.days} days ago`}`}{r.due ? ' · review due' : ''}</span>
              </Link>))}
            {!items.length && <p className="muted ga-empty">Nothing here.</p>}
          </section>); })}</div>
    </>
  );
}

function AccessReviews({ data, pageId }) {
  const rows = data.rows.map((r) => ({ ...r, lane: laneOf(r.status), admin: isAdminRight(r), ...reviewInfo(r) })).sort((a, b) => (b.days ?? 1e9) - (a.days ?? 1e9));
  const max = Math.max(REVIEW_DAYS * 1.2, ...rows.map((r) => r.days ?? 0));
  const pct = (d) => `${(Math.min(d, max) / max) * 100}%`;
  return (
    <Card title="Days since last review" sub={`Each bar is how long ago someone last confirmed who can see it. The dashed line is the ${REVIEW_DAYS}-day review cycle; a grant counts as its first review.`}>
      <div className="gr-chart">
        {rows.map((r) => (
          <Link key={r.id} to={`/hex/${pageId}/${r.id}`} className={`gr-row ${r.due ? 'due' : ''}`}>
            <span className="gr-name"><strong>{r.what}</strong><span className="muted"><Icon name={r.admin ? 'key' : 'database'} size={12} /> {r.who_can_see_it}</span></span>
            <div className="gr-track"><i className="gr-cycle" style={{ left: pct(REVIEW_DAYS) }} /><i className="gr-bar" style={{ width: pct(r.days ?? max) }} /></div>
            <span className="gr-val"><strong>{r.days === null ? 'Never' : `${r.days} d`}</strong><Status s={r.status} /></span>
          </Link>))}
      </div>
      <div className="gv-legend"><span><i className="gv-sw gr-ok" />Within the cycle</span><span><i className="gv-sw gr-due" />! Review due</span><span><i className="gv-line" />{REVIEW_DAYS}-day cycle</span></div>
    </Card>
  );
}

/* =====================================================================
   Data activity: a timeline
   ===================================================================== */
export function StrataActivity({ area, page, pageId }) {
  return <Switched area={area} page={page} pageId={pageId} views={[{ id: 'timeline', name: 'Timeline' }]} render={(_, data) => <ActivityTimeline data={data} pageId={pageId} />} />;
}
// what each kind of event is, and whether it deserves a second look
const KINDS = {
  export: { icon: 'download', name: 'Export', risky: true, why: 'Data left the database' },
  grant: { icon: 'key', name: 'Grant', risky: true, why: 'Someone gained rights' },
  revoke: { icon: 'lock', name: 'Revoke', risky: false },
  patch: { icon: 'wrench', name: 'Patch', risky: false },
  change: { icon: 'pen', name: 'Change', risky: false },
  delete: { icon: 'alert', name: 'Delete', risky: true, why: 'Data was removed' },
};
const kindOf = (k) => KINDS[String(k).trim().toLowerCase()] || { icon: 'flag', name: String(k).trim(), risky: false };

function ActivityTimeline({ data, pageId }) {
  const now = new Date();
  const [only, setOnly] = useState('');
  const all = useMemo(() => data.rows.map((r) => ({ ...r, at: looseDate(r.when_, now), k: kindOf(r.kind) })).sort((a, b) => (b.at || 0) - (a.at || 0)), [data]); // eslint-disable-line react-hooks/exhaustive-deps
  const rows = only ? all.filter((r) => r.k.name === only) : all;
  const kinds = [...new Map(all.map((r) => [r.k.name, r.k])).values()];
  const days = [...rows.reduce((m, r) => { const k = r.at ? dayName(r.at, now) : 'Undated'; m.set(k, [...(m.get(k) || []), r]); return m; }, new Map())];
  const dbs = [...new Set(all.map((r) => r.database))];
  return (
    <>
      <Stats items={[{ k: 'EVENTS', v: all.length, s: all.length ? `since ${all[all.length - 1].at?.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) || '—'}` : '' },
        { k: 'TO LOOK AT', v: all.filter((r) => r.k.risky).length, s: 'exports and grants' }, { k: 'DATABASES', v: dbs.length, s: 'with activity' }, { k: 'PEOPLE AND ACCOUNTS', v: new Set(all.map((r) => r.who)).size, s: 'who made changes' }]} />
      <div className="grid2" style={{ alignItems: 'start' }}>
        <Card title="What happened" sub="Newest first. Exports and grants are marked for a second look." end={<div className="db-kinds" style={{ margin: 0 }}>
          <button type="button" className="db-kind" aria-pressed={!only} onClick={() => setOnly('')}>All</button>
          {kinds.map((k) => <button key={k.name} type="button" className="db-kind" aria-pressed={only === k.name} onClick={() => setOnly(only === k.name ? '' : k.name)}><Icon name={k.icon} size={13} />{k.name}</button>)}</div>}>
          <ol className="gt-days">{days.map(([day, items]) => (
            <li key={day}><div className="gt-day">{day}</div>
              <ol className="gt-items">{items.map((r) => (
                <li key={r.id} className={r.k.risky ? 'risky' : ''}>
                  <span className="gt-icon" aria-hidden="true"><Icon name={r.k.icon} size={15} /></span>
                  <Link to={`/hex/${pageId}/${r.id}`} className="gt-body">
                    <span className="gt-top"><strong>{r.what_happened}</strong></span>
                    <span className="muted">{r.at ? r.at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : r.when_} · <strong>{r.database}</strong> · {r.who}</span>
                    {r.k.risky && <span className="pill warn gt-flag"><span aria-hidden="true">▲</span>{' '}{r.k.why}</span>}
                  </Link>
                </li>))}</ol></li>))}
            {!rows.length && <li className="muted">Nothing of that kind.</li>}</ol>
        </Card>
        <Card title="By database and kind" sub="How many events of each kind on each database. Darker cells have more; ▲ marks exports and grants.">
          <ActivityMatrix rows={all} kinds={kinds} dbs={dbs} />
        </Card>
      </div>
    </>
  );
}

function ActivityMatrix({ rows, kinds, dbs }) {
  const count = (db, k) => rows.filter((r) => r.database === db && r.k.name === k).length;
  const max = Math.max(1, ...dbs.flatMap((db) => kinds.map((k) => count(db, k.name))));
  return (
    <div className="table-wrap"><table className="data gm-table">
      <thead><tr><th>Database</th>{kinds.map((k) => <th key={k.name} className="num"><Icon name={k.icon} size={13} /> {k.name}</th>)}</tr></thead>
      <tbody>{dbs.map((db) => <tr key={db}><td>{db}</td>{kinds.map((k) => { const n = count(db, k.name);
        return <td key={k.name} className={`num gm-cell ${k.risky && n ? 'risky' : ''}`} style={{ '--a': n ? 0.18 + 0.62 * (n / max) : 0 }}>{n || ''}</td>; })}</tr>)}</tbody></table></div>
  );
}
