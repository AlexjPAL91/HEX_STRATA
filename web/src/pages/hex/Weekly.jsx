// Monitoring › Weekly report: one week at a glance, against the week before; printable, and sent on Mondays to whoever asks.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Notice, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';

const d = (x, tz) => new Date(x).toLocaleDateString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric' });
const t = (x, tz) => new Date(x).toLocaleString('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const mins = (m) => (m === null || m === undefined ? '—' : m >= 120 ? `${(m / 60).toFixed(1)} h` : `${Math.round(m)} min`);
const STATUS = { healthy: ['Meeting target', 'good'], at_risk: ['At risk', 'warn'], exhausted: ['Budget used up', 'bad'], no_data: ['No data', 'neutral'] };
const IMPACT = { downtime: 'cat-hard', read_only: 'cat-minor', slower: 'cat-minor', none: 'cat-minor' };

/** A number with how it moved since the week before; for things where fewer is better, a fall is good. */
function Delta({ now, before, fewerIsBetter = true, unit = '' }) {
  if (before === null || before === undefined || now === null || now === undefined) return null;
  const diff = now - before;
  if (Math.abs(diff) < 0.5) return <span className="wk-delta same">same as the week before</span>;
  const better = fewerIsBetter ? diff < 0 : diff > 0;
  return <span className={`wk-delta ${better ? 'good' : 'bad'}`}><span aria-hidden="true">{diff > 0 ? '▲' : '▼'}</span> {Math.abs(Math.round(diff))}{unit} {diff > 0 ? 'more' : 'fewer'} than the week before</span>;
}

export function MonitorWeekly({ page }) {
  const [params, setParams] = useSearchParams();
  const week = params.get('week') || '';
  const [r, , err] = useLoad(() => api.get(`/api/monitor/weekly${week ? `?week=${encodeURIComponent(week)}` : ''}`), [week]);
  const [sub, reloadSub] = useLoad(() => api.get('/api/me/weekly'), []);
  const [msg, setMsg] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const R = r.report, tz = R.week.tz, I = R.incidents;
  const subscribe = async () => { const x = await api.put('/api/me/weekly', { weekly: !sub?.weekly }); setMsg(x.weekly ? 'You’ll get it every Monday morning, by email and in the bell.' : 'You won’t get it any more.'); reloadSub(); };
  const lastDay = new Date(new Date(R.week.end).getTime() - 1);
  return (
    <div className="wk">
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={`${d(R.week.start, tz)} to ${d(lastDay, tz)}${R.week.complete ? '' : ` · so far, up to ${t(R.week.through, tz)}`}`}>
        <select className="wk-pick" aria-label="Week" value={new Date(R.week.start).toISOString()} onChange={(e) => setParams({ week: e.target.value })}>
          {r.weeks.map((w, i) => <option key={w} value={new Date(w).toISOString()}>{i === 0 ? 'This week so far' : i === 1 ? `Last week (${d(w, tz)})` : `Week of ${d(w, tz)}`}</option>)}</select>
        <button className="btn" onClick={() => window.print()}><Icon name="report" size={16} />Print</button>
        {sub && <button className={`btn ${sub.weekly ? '' : 'primary'}`} onClick={subscribe}><Icon name="bell" size={16} />{sub.weekly ? 'Stop sending it to me' : 'Send it to me every Monday'}</button>}
      </Hero>
      {msg && <Notice kind="ok">{msg}</Notice>}
      <div className="wk-headline"><Icon name="spark" size={18} /><p>{R.headline}</p></div>

      <div className="wk-tiles">
        <div className="wk-tile"><span className="wk-k">Incidents</span><strong>{I.total}</strong><span className="muted">{I.critical} critical · {I.warning} warning</span><Delta now={I.total} before={R.previous.incidents} /></div>
        <div className="wk-tile"><span className="wk-k">Time down</span><strong>{mins(I.downMin)}</strong><span className="muted">across {R.targets} databases</span><Delta now={I.downMin} before={R.previous.downMin} unit=" min" /></div>
        <div className="wk-tile"><span className="wk-k">Acknowledged in</span><strong>{mins(I.toAckMin)}</strong><span className="muted">on average</span></div>
        <div className="wk-tile"><span className="wk-k">Resolved in</span><strong>{mins(I.toResolveMin)}</strong><span className="muted">on average{I.stillOpen ? ` · ${I.stillOpen} still open` : ''}</span></div>
        <div className="wk-tile"><span className="wk-k">Releases</span><strong>{R.pushes.length}</strong><span className="muted">pushed</span><Delta now={R.pushes.length} before={R.previous.pushes} fewerIsBetter={false} /></div>
        <div className="wk-tile"><span className="wk-k">Security</span><strong>{R.security.n}</strong><span className="muted">{R.security.n === 1 ? 'signal' : 'signals'} · {R.security.open} not reviewed</span></div>
      </div>

      <div className="grid2" style={{ alignItems: 'start' }}>
        <Card title="SLOs" sub="This week’s own figures, and where each 30-day budget stands." end={<Link className="link" to="/hex/slo">All SLOs →</Link>}>
          {!R.slo.length ? <p className="muted" style={{ margin: 0 }}>No SLO data yet.</p> :
            <div className="table-wrap"><table className="data"><thead><tr><th>Database</th><th className="num">Up this week</th><th className="num">Fast enough</th><th>Budget</th></tr></thead>
              <tbody>{R.slo.map((s) => <tr key={s.id}><td><Link className="link" to={`/hex/monDb/${s.id}`}>{s.name}</Link> <span className="muted">tier {s.tier}</span></td>
                <td className={`num ${s.weekAvail !== null && s.weekAvail < s.availTarget ? 'wk-miss' : ''}`}>{s.weekAvail === null ? '—' : `${s.weekAvail.toFixed(3)}%`}</td>
                <td className={`num ${s.weekLatency !== null && s.weekLatency < s.latencyTarget ? 'wk-miss' : ''}`}>{s.weekLatency === null ? '—' : `${s.weekLatency.toFixed(1)}%`}</td>
                <td><span className={`pill ${STATUS[s.status][1]}`}>{STATUS[s.status][0]}</span></td></tr>)}</tbody></table></div>}
        </Card>
        <Card title="The longest incidents" sub="Critical incidents and outages, longest first." end={<Link className="link" to="/hex/incidents">Incidents →</Link>}>
          {!I.worst.length ? <p className="muted" style={{ margin: 0 }}>None this week.</p> :
            <ul className="wk-list">{I.worst.map((w) => <li key={w.id}><Link className="link" to={`/hex/incidents/${w.id}`}>{w.title}</Link><span className="muted">{t(w.opened, tz)} · {mins(w.minutes)}{w.open ? ' · still open' : ''}</span></li>)}</ul>}
          {I.duringMaintenance > 0 && <p className="muted" style={{ fontSize: 12.5, margin: '8px 0 0' }}>{I.duringMaintenance} more opened during planned maintenance and were held back by its workflow.</p>}
          {R.problems.length > 0 && <><div className="ag-label" style={{ marginTop: 12 }}>Problems and their causes</div>
            <ul className="wk-list">{R.problems.map((p) => <li key={p.id}><Link className="link" to={`/hex/problems/${p.id}`}>{p.title}</Link><span className="muted">{p.database}{p.cause ? ` · ${p.cause}` : ''}</span></li>)}</ul></>}
        </Card>
      </div>

      <div className="grid2" style={{ alignItems: 'start' }}>
        <Card title="Maintenance" sub="What ran this week, and what’s planned for the next." end={<Link className="link" to="/hex/maint">Maintenance →</Link>}>
          <div className="ag-label">This week</div>
          {!R.maintenance.done.length ? <p className="muted">None.</p> : <ul className="wk-list">{R.maintenance.done.map((m, i) => <li key={i} className={IMPACT[m.impact]}>
            <span><strong>{m.title}</strong> <span className="muted">{m.where} · {d(m.start, tz)}</span></span>
            {m.outcome && <span className={`wk-out ${m.ok === false ? 'bad' : 'good'}`}><Icon name={m.ok === false ? 'alert' : 'check'} size={13} /> {m.outcome}</span>}</li>)}</ul>}
          <div className="ag-label" style={{ marginTop: 10 }}>Next week</div>
          {R.maintenance.freezes.map((f) => <p key={f.name} className={`wk-frz ${f.mode}`}><Icon name="lock" size={13} /> {f.name}: {t(f.starts, tz)} to {t(f.ends, tz)} ({f.mode === 'block' ? 'no changes' : 'warning only'})</p>)}
          {!R.maintenance.next.length ? <p className="muted">Nothing planned.</p> : <ul className="wk-list">{R.maintenance.next.map((m, i) => <li key={i} className={m.kind === 'release' ? 'cat-release' : IMPACT[m.impact]}>
            <span><strong>{m.title}</strong> <span className="muted">{m.where} · {t(m.start, tz)}{m.approved ? '' : ' · waiting for approval'}</span></span></li>)}</ul>}
        </Card>
        <Card title="Releases, storage and security">
          <div className="ag-label">Pushed this week</div>
          {!R.pushes.length ? <p className="muted">Nothing pushed.</p> : <ul className="wk-list">{R.pushes.slice(0, 10).map((p, i) => <li key={i} className="cat-release"><span><strong>{p.title}</strong> <span className="muted">{p.database || 'every database'} · {t(p.at, tz)}</span></span></li>)}</ul>}
          <div className="ag-label" style={{ marginTop: 10 }}>Storage running out within 90 days</div>
          {!R.storage.length ? <p className="muted">None, at the last month’s pace.</p> : <ul className="wk-list">{R.storage.map((s) => <li key={s.id}><span><Link className="link" to={`/hex/monDb/${s.id}`}>{s.name}</Link> <span className="muted">{s.usedPct.toFixed(0)}% used · full in about {Math.round(s.daysToFull)} days</span></span></li>)}</ul>}
          <div className="ag-label" style={{ marginTop: 10 }}>Security</div>
          <p style={{ margin: 0 }}>{R.security.n} {R.security.n === 1 ? 'signal' : 'signals'}{R.security.critical ? `, ${R.security.critical} critical` : ''}; {R.security.open} not reviewed yet. <Link className="link" to="/hex/security">Security signals →</Link></p>
        </Card>
      </div>
      <p className="muted wk-foot">{r.saved ? `Saved ${t(r.builtAt, tz)}.` : 'Built from the latest figures.'} Times in {tz.replace('_', ' ')}.</p>
    </div>
  );
}
