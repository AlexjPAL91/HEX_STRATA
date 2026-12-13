// Running the estate: business services and their availability, status pages, scheduled jobs, synthetic checks,
// versions and support dates, dependencies, and auto-discovery.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, Field, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { when, ago, HBars } from './Search.jsx';

const pctTxt = (v, d = 2) => (v === null || v === undefined ? '—' : `${v.toFixed(v >= 99.995 ? 3 : d)}%`);
const mins = (m) => (m === null || m === undefined ? '—' : m >= 120 ? `${(m / 60).toFixed(1)} h` : `${Math.round(m)} min`);
const dur = (s) => (s === null || s === undefined ? '—' : s >= 3600 ? `${(s / 3600).toFixed(1)} h` : s >= 90 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`);
const STATE = { operational: ['Operational', 'good'], degraded: ['Degraded', 'warn'], outage: ['Outage', 'bad'], maintenance: ['Maintenance', 'info'], unknown: ['Unknown', 'neutral'] };
const dayTone = (d) => (d.future ? 'f' : d.down > 30 ? 'bad' : d.down > 0 ? 'warn' : d.planned ? 'plan' : 'ok');
const useMeta = () => useLoad(() => api.get('/api/monitor/meta'), [])[0];

// ======================================================================= services and availability
export function MonitorServices({ page }) {
  const [params, setParams] = useSearchParams();
  const meta = useMeta();
  const [r, reload, err] = useLoad(() => api.get('/api/services'), []);
  const [editing, setEditing] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const sel = r.items.find((s) => String(s.id) === params.get('id')) || r.items[0];
  const dba = meta.role === 'dba';
  return (
    <>
      <Hero eyebrow="Hex · Estate" title={page.title} sub={page.sub}>{dba && <button className="btn primary" onClick={() => setEditing({ name: '', about: '', targetIds: [], needs: 'all', statusPage: 'off' })}><Icon name="plus" size={16} />Add a service</button>}</Hero>
      {editing && <ServiceForm s={editing} groups={r.groups} close={() => setEditing(null)} saved={() => { setEditing(null); reload(); }} />}
      {!r.items.length ? <Card><p className="muted" style={{ margin: 0 }}>No services yet. A service names the databases behind something people use, so its availability can be reported.</p></Card> :
        <div className="ops-svc-grid">{r.items.map((s) => (
          <button type="button" key={s.id} className={`ops-svc ${sel?.id === s.id ? 'on' : ''}`} onClick={() => setParams({ id: s.id })} aria-pressed={sel?.id === s.id}>
            <span className="ops-svc-top"><strong>{s.name}</strong><span className={`pill ${STATE[s.now.state][1]}`}>{STATE[s.now.state][0]}</span></span>
            <span className={`ops-svc-pct ${s.month.met === false ? 't-bad' : 't-good'}`}>{pctTxt(s.month.pct)}</span>
            <span className="muted">this month{s.month.target ? ` · target ${s.month.target}%` : ''} · {mins(s.month.downMin)} down{s.month.outages ? ` in ${s.month.outages} ${s.month.outages === 1 ? 'outage' : 'outages'}` : ''}</span>
            <span className="ops-chips">{s.members.map((m) => <span key={m.id} className="ops-chip">{m.name}</span>)}{s.statusPage !== 'off' && <span className="ops-chip page"><Icon name="globe" size={12} />{s.statusPage === 'public' ? 'Public page' : 'Internal page'}</span>}</span>
          </button>))}</div>}
      {sel && <ServiceDetail id={sel.id} dba={dba} edit={() => setEditing(sel)} />}
    </>
  );
}

function ServiceDetail({ id, dba, edit }) {
  const [month, setMonth] = useState('');
  const [r, , err] = useLoad(() => api.get(`/api/services/${id}/availability${month ? `?month=${month}` : ''}`), [id, month]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const R = r.report, S = r.service;
  const first = new Date(`${R.month}-01T12:00:00Z`).getUTCDay();
  const maxTrend = 100, minTrend = Math.min(99, ...r.trend.map((t) => t.pct), ...(r.trend[0]?.target ? [r.trend[0].target - 0.2] : []));
  return (
    <section className="card ops-print">
      <div className="card-head"><h2>{S.name}: {new Date(`${R.month}-15`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</h2>
        <span className="end"><select aria-label="Month" value={R.month} onChange={(e) => setMonth(e.target.value)}>{[...r.trend].reverse().map((t) => <option key={t.month} value={t.month}>{new Date(`${t.month}-15`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</option>)}</select>
          <button className="btn small" onClick={() => window.print()}><Icon name="report" size={14} />Print</button>{dba && <button className="btn small" onClick={edit}>Change</button>}</span></div>
      {S.about && <p className="muted" style={{ margin: 0 }}>{S.about}</p>}
      <Stats items={[{ k: 'AVAILABILITY', v: pctTxt(R.pct), s: R.target ? `${R.met ? 'meets' : 'misses'} the ${R.target}% target` : 'no SLO tier' }, { k: 'UNPLANNED DOWNTIME', v: mins(R.downMin), s: `${R.outages} ${R.outages === 1 ? 'outage' : 'outages'}${R.longestMin ? `, longest ${mins(R.longestMin)}` : ''}` },
        { k: 'PLANNED', v: mins(R.plannedMin), s: 'left out of availability' }, { k: 'DATABASES', v: S.members.length, s: S.needs === 'all' ? 'down if any is down' : 'down only if all are down' }]} />
      <div className="grid2">
        <figure className="ops-cal" aria-label="Each day of the month">
          <figcaption className="muted">Each day: green no downtime · amber under 30 minutes · red more · blue planned work only</figcaption>
          <div className="ops-cal-grid">{['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => <span key={i} className="ops-cal-h">{d}</span>)}
            {Array.from({ length: first }, (_, i) => <span key={`x${i}`} />)}
            {R.days.map((d) => <span key={d.day} className={`ops-cal-d t-${dayTone(d)}`} title={d.future ? '' : `${d.day}: ${d.down ? `${mins(d.down)} down` : 'no downtime'}${d.planned ? `, ${mins(d.planned)} planned` : ''}`}>{d.day}</span>)}</div>
        </figure>
        <figure className="ops-trend" aria-label="Availability month by month">
          <figcaption className="muted">The last 12 months{R.target ? ` against the ${R.target}% target` : ''}</figcaption>
          <svg viewBox="0 0 360 150" role="img" aria-label="Monthly availability">
            {r.trend.map((t, i) => { const h = ((t.pct - minTrend) / (maxTrend - minTrend)) * 110; return <g key={t.month}><rect x={10 + i * 29} y={120 - h} width="22" height={Math.max(2, h)} rx="3" className={t.met === false ? 't-bad' : 't-good'}><title>{`${t.month}: ${pctTxt(t.pct)}`}</title></rect><text x={21 + i * 29} y="140" textAnchor="middle" className="ops-axis">{new Date(`${t.month}-15`).toLocaleDateString('en-US', { month: 'narrow' })}</text></g>; })}
            {R.target && <line x1="6" x2="354" y1={120 - ((R.target - minTrend) / (maxTrend - minTrend)) * 110} y2={120 - ((R.target - minTrend) / (maxTrend - minTrend)) * 110} className="ops-target" />}
          </svg>
        </figure>
      </div>
      <h3 className="ops-h3">Outages</h3>
      {!R.incidents.length ? <p className="muted" style={{ margin: 0 }}>None this month.</p> :
        <div className="table-wrap"><table className="data"><thead><tr><th>When</th><th>Database</th><th>What</th><th className="num">Lasted</th></tr></thead>
          <tbody>{R.incidents.map((i) => <tr key={i.id}><td>{when(i.openedAt)}</td><td>{i.db}</td><td><Link className="link" to={`/hex/incidents/${i.id}`}>{i.title}</Link></td><td className="num">{mins(i.minutes)}</td></tr>)}</tbody></table></div>}
    </section>
  );
}

function ServiceForm({ s, groups, close, saved }) {
  const [targets] = useLoad(() => api.get('/api/monitor/targets'), []);
  const [f, setF] = useState({ ...s });
  const [msg, setMsg] = useState(null);
  const save = async (e) => { e.preventDefault(); try { if (s.id) await api.put(`/api/services/${s.id}`, f); else await api.post('/api/services', f); saved(); } catch (x) { setMsg(x.message); } };
  const del = async () => { if (window.confirm(`Remove ${s.name}?`)) { await api.del(`/api/services/${s.id}`); saved(); } };
  return (
    <Card title={s.id ? `Change ${s.name}` : 'Add a service'}>
      <form className="ops-form" onSubmit={save}>
        <Field label="Name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="What it is" hint="Shown on its status page"><input value={f.about} onChange={(e) => setF({ ...f, about: e.target.value })} /></Field>
        <fieldset className="ops-checks"><legend>Its databases</legend>{(targets || []).map((t) => <label key={t.id}><input type="checkbox" checked={f.targetIds.includes(t.id)} onChange={(e) => setF({ ...f, targetIds: e.target.checked ? [...f.targetIds, t.id] : f.targetIds.filter((x) => x !== t.id) })} />{t.name}</label>)}</fieldset>
        <Field label="Down when"><select value={f.needs} onChange={(e) => setF({ ...f, needs: e.target.value })}><option value="all">Any of them is down</option><option value="any">All of them are down (they back each other up)</option></select></Field>
        <Field label="Owner team"><select value={f.ownerGroup || ''} onChange={(e) => setF({ ...f, ownerGroup: e.target.value || null })}><option value="">None</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
        <Field label="Status page" hint="Public pages show the service’s name, status, written updates and uptime only: no database names or incident detail."><select value={f.statusPage} onChange={(e) => setF({ ...f, statusPage: e.target.value })}><option value="off">None</option><option value="internal">Internal (people signed in to Hex)</option><option value="public">Public (anyone with the link)</option></select></Field>
        <Notice kind="error">{msg}</Notice>
        <div className="ops-actions"><button className="btn primary">Save</button><button type="button" className="btn" onClick={close}>Cancel</button>{s.id && <button type="button" className="btn danger" onClick={del}>Remove</button>}</div>
      </form>
    </Card>
  );
}

// ======================================================================= status pages
export function MonitorStatus({ page }) {
  const meta = useMeta();
  const [r, reload, err] = useLoad(() => api.get('/api/status'), []);
  const [svcs] = useLoad(() => api.get('/api/services'), []);
  const [post, setPost] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const canPost = ['analyst', 'dba'].includes(meta.role);
  const send = async (e) => { e.preventDefault(); await api.post(`/api/services/${post.id}/updates`, post); setPost(null); reload(); };
  return (
    <>
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub}><Link className="btn" to="/hex/services">Services</Link></Hero>
      <div className={`ops-overall s-${r.overall}`}>{r.overall === 'operational' ? 'All services operational' : `${STATE[r.overall][0]} on ${r.services.filter((s) => s.state === r.overall).map((s) => s.name).join(', ')}`}</div>
      {!r.services.length && <Card><p className="muted" style={{ margin: 0 }}>No service has a status page yet. Turn one on under Services and availability.</p></Card>}
      {r.services.map((s) => {
        const info = svcs?.items.find((x) => x.id === s.id);
        return (
          <Card key={s.id} title={s.name} sub={s.about} end={<span className="ops-actions"><span className={`pill ${STATE[s.state][1]}`}>{STATE[s.state][0]}</span>
            {info?.statusPage === 'public' && info.slug && <a className="btn small" href={`/status/${info.slug}`} target="_blank" rel="noreferrer"><Icon name="globe" size={14} />Public page</a>}
            {canPost && <button className="btn small" onClick={() => setPost({ id: s.id, state: 'investigating', impact: 'degraded', text: '' })}>Post an update</button>}</span>}>
            <div className="ops-uptime" role="img" aria-label={`${pctTxt(s.uptime)} uptime over 90 days`}>{s.days.map((d, i) => <i key={i} className={d.downMin > 30 ? 'bad' : d.downMin ? 'warn' : d.plannedMin ? 'plan' : 'ok'} title={`${new Date(d.day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}: ${d.downMin ? `${d.downMin} min down` : 'no downtime'}${d.plannedMin ? `, ${d.plannedMin} min planned` : ''}`} />)}</div>
            <div className="ops-uptime-axis muted"><span>90 days ago</span><span>{pctTxt(s.uptime)} uptime</span><span>Today</span></div>
            {post?.id === s.id && <form className="ops-inline-form" onSubmit={send}>
              <Field label="Stage"><select value={post.state} onChange={(e) => setPost({ ...post, state: e.target.value })}>{['investigating', 'identified', 'monitoring', 'resolved', 'maintenance'].map((x) => <option key={x} value={x}>{x[0].toUpperCase() + x.slice(1)}</option>)}</select></Field>
              <Field label="Impact"><select value={post.impact} onChange={(e) => setPost({ ...post, impact: e.target.value })}>{['none', 'degraded', 'outage', 'maintenance'].map((x) => <option key={x} value={x}>{x[0].toUpperCase() + x.slice(1)}</option>)}</select></Field>
              <Field label="What people should know" hint="Written for people outside the DBA team; it may be public."><textarea required minLength={3} rows={3} value={post.text} onChange={(e) => setPost({ ...post, text: e.target.value })} /></Field>
              <button className="btn primary small">Post</button><button type="button" className="btn small" onClick={() => setPost(null)}>Cancel</button></form>}
            {s.upcoming.length > 0 && <><h3 className="ops-h3">Planned</h3><ul className="ops-list">{s.upcoming.map((u, i) => <li key={i}><Icon name="calendar" size={14} />{u.title}: {when(u.start)} to {when(u.end)}</li>)}</ul></>}
            {s.updates.length > 0 && <><h3 className="ops-h3">Updates</h3><ol className="ops-updates">{s.updates.map((u, i) => <li key={i}><strong>{u.state[0].toUpperCase() + u.state.slice(1)}</strong> <span className="muted">{when(u.at)}</span><p>{u.text}</p></li>)}</ol></>}
          </Card>);
      })}
    </>
  );
}

// ======================================================================= scheduled jobs
const JOB_STATE = { failed: ['Failed', 'bad'], long: ['Running long', 'warn'], running: ['Running', 'info'], ok: ['OK', 'good'], never: ['Not run yet', 'neutral'], disabled: ['Off', 'neutral'] };
const SOURCE = { sqlagent: 'SQL Agent', pg_cron: 'pg_cron', oracle: 'Oracle Scheduler', push: 'Reported' };
export function MonitorJobs({ page }) {
  const [params, setParams] = useSearchParams();
  const [r, , err] = useLoad(() => api.get('/api/jobs'), []);
  const [filter, setFilter] = useState('all');
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const T = r.tally, open = params.get('job');
  const items = r.items.filter((j) => filter === 'all' || (filter === 'running' && ['running', 'long'].includes(j.state)) || (filter === 'problem' && ['failed', 'long'].includes(j.state)));
  return (
    <>
      <Hero eyebrow="Hex · Estate" title={page.title} sub={page.sub} />
      <Stats items={[{ k: 'FAILED', v: T.failed || 0, s: 'latest run failed' }, { k: 'RUNNING LONG', v: T.long || 0, s: 'over 3× their usual time' }, { k: 'RUNNING NOW', v: (T.running || 0) + (T.long || 0), s: 'in progress' }, { k: 'JOBS', v: r.items.length, s: `on ${new Set(r.items.map((j) => j.db)).size} databases` }]} />
      <Tabs label="Show" value={filter} onChange={setFilter} items={[{ id: 'all', name: 'All', count: r.items.length }, { id: 'problem', name: 'Need a look', count: (T.failed || 0) + (T.long || 0) }, { id: 'running', name: 'Running', count: (T.running || 0) + (T.long || 0) }]} />
      {!r.items.length ? <Card><p className="muted" style={{ margin: 0 }}>No jobs yet. Hex reads SQL Agent (msdb), pg_cron and Oracle Scheduler with the monitoring login; ETL tools can report runs to /api/hooks/job.</p></Card> :
        <div className="table-wrap"><table className="data ops-jobs"><thead><tr><th>Job</th><th>Database</th><th>Last run</th><th>Last 30 runs</th><th className="num">Usual</th><th className="num">Success</th><th>Next</th></tr></thead>
          <tbody>{items.map((j) => {
            const maxSec = Math.max(1, ...j.recent.map((x) => x.sec || 0));
            return (<tr key={j.id} className={open === String(j.id) ? 'on' : ''}>
              <td><button type="button" className="linkish" onClick={() => setParams({ job: j.id })}>{j.name}</button><div className="muted">{SOURCE[j.source] || j.source}{j.schedule ? ` · ${j.schedule}` : ''}</div></td>
              <td><Link className="link" to={`/hex/monDb/${j.targetId}`}>{j.db}</Link></td>
              <td><span className={`pill ${JOB_STATE[j.state][1]}`}>{JOB_STATE[j.state][0]}</span><div className="muted">{j.runningSec !== null ? `for ${dur(j.runningSec)}` : j.last ? `${ago(j.last.started_at)}, ${dur(j.last.duration_sec)}` : ''}</div></td>
              <td><span className="ops-runs" aria-label={`${j.recent.filter((x) => x.status === 'failed').length} failed of the last ${j.recent.length}`}>{j.recent.map((x, i) => <i key={i} className={`r-${x.status}`} style={{ height: `${x.sec ? 6 + 18 * (x.sec / maxSec) : 24}px` }} title={`${when(x.at)}: ${x.status}${x.sec ? `, ${dur(x.sec)}` : ''}`} />)}</span></td>
              <td className="num">{dur(j.avgSec)}</td><td className="num">{j.successPct === null ? '—' : `${Math.round(j.successPct)}%`}</td><td className="muted">{j.nextRun ? when(j.nextRun) : '—'}</td>
            </tr>);
          })}</tbody></table></div>}
      {open && <JobDetail id={open} close={() => setParams({})} />}
    </>
  );
}
function JobDetail({ id, close }) {
  const [r, , err] = useLoad(() => api.get(`/api/jobs/${id}`), [id]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const runs = [...r.runs].reverse().slice(-60), max = Math.max(1, ...runs.map((x) => x.sec || 0));
  return (
    <Card title={r.job.name} sub={`${r.job.db} · ${SOURCE[r.job.source] || r.job.source}${r.job.owner ? ` · runs as ${r.job.owner}` : ''}`} end={<button className="btn small" onClick={close}>Close</button>}>
      <svg className="ops-bars" viewBox="0 0 720 120" role="img" aria-label="How long each run took">
        {runs.map((x, i) => { const h = ((x.sec || max) / max) * 96; return <rect key={i} x={i * (720 / runs.length) + 1} y={104 - h} width={Math.max(2, 720 / runs.length - 3)} height={h} rx="2" className={`r-${x.status}`}><title>{`${when(x.startedAt)}: ${x.status}, ${dur(x.sec)}`}</title></rect>; })}
        <text x="0" y="118" className="ops-axis">{runs[0] && when(runs[0].startedAt)}</text><text x="720" y="118" textAnchor="end" className="ops-axis">{runs.length ? when(runs[runs.length - 1].startedAt) : ''}</text>
      </svg>
      <div className="table-wrap" style={{ maxHeight: 320 }}><table className="data"><thead><tr><th>Started</th><th>Outcome</th><th className="num">Took</th><th>Message</th></tr></thead>
        <tbody>{r.runs.slice(0, 50).map((x, i) => <tr key={i}><td>{when(x.startedAt)}</td><td><span className={`pill ${x.status === 'failed' ? 'bad' : x.status === 'running' ? 'info' : 'good'}`}>{x.status}</span></td><td className="num">{dur(x.sec)}</td><td className="ops-msg">{x.message}</td></tr>)}</tbody></table></div>
    </Card>
  );
}

// ======================================================================= synthetic checks
export function MonitorSynthetics({ page }) {
  const meta = useMeta();
  let [r, reload, err] = useLoad(() => api.get('/api/synthetics'), []);
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const dba = meta.role === 'dba';
  const data = r.items.filter((c) => c.kind && c.kind !== 'check').length;
  r = { ...r, items: r.items.filter((c) => !c.kind || c.kind === 'check') };
  const failing = r.items.filter((c) => c.last.some((l) => !l.ok));
  const runNow = async (c) => { try { const x = await api.post(`/api/synthetics/${c.id}/run`); setMsg(x.length ? x.map((y) => `${y.site === 'hex' ? 'Hex' : y.site}: ${y.ok ? `passed in ${Math.round(y.ms)} ms` : y.error}`).join(' · ') : 'Ran.'); reload(); } catch (e) { setMsg(e.message); } };
  return (
    <>
      <Hero eyebrow="Hex · Estate" title={page.title} sub={page.sub}>{dba && <button className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" size={16} />Add a check</button>}</Hero>
      <Stats items={[{ k: 'CHECKS', v: r.items.length, s: `from ${r.sites.length} ${r.sites.length === 1 ? 'site' : 'sites'}` }, { k: 'FAILING NOW', v: failing.length, s: 'from at least one site' }, { k: 'SITES', v: r.sites.map((s) => s.name).join(', ') || '—', s: 'Hex and agents' }]} />
      <Notice kind="ok">{msg}</Notice>
      {data > 0 && <p className="muted">{data} data {data === 1 ? 'check is' : 'checks are'} on <Link className="link" to="/hex/freshness">Data freshness</Link>.</p>}
      {adding && <SyntheticForm agents={r.agents} close={() => setAdding(false)} saved={() => { setAdding(false); reload(); }} />}
      <div className="ops-syn-grid">{r.items.map((c) => (
        <article key={c.id} className={`ops-syn ${c.last.some((l) => !l.ok) ? 'bad' : ''}`}>
          <header><strong>{c.name}</strong><Link className="link" to={`/hex/monDb/${c.targetId}`}>{c.target}</Link><span className="muted">every {dur(c.everySec)}</span></header>
          {c.sql && <code className="ops-q">{c.sql}</code>}
          {c.sites.map((site) => {
            const l = c.last.find((x) => x.site === site), hrs = c.hours.filter((h) => h.site === site);
            const name = r.sites.find((s) => s.id === site)?.name || site;
            return (<div key={site} className="ops-syn-site">
              <span className="ops-syn-name"><Icon name={site === 'hex' ? 'globe' : 'server'} size={14} />{name}</span>
              {l ? <span className={`pill ${l.ok ? 'good' : 'bad'}`}>{l.ok ? `${Math.round(l.ms)} ms` : `Failing${l.fails > 1 ? ` ×${l.fails}` : ''}`}</span> : <span className="pill neutral">Not run yet</span>}
              <span className="ops-syn-strip" aria-label={`${name}: the last 24 hours, hour by hour`}>{hrs.map((h, i) => <i key={i} className={h.good === h.n ? 'ok' : h.good === 0 ? 'bad' : 'warn'} title={`${when(h.at)}: ${h.good} of ${h.n} passed${h.ms ? `, ${Math.round(h.ms)} ms on average` : ''}`} />)}</span>
              {l && !l.ok && <span className="ops-syn-err">{l.error}</span>}
            </div>);
          })}
          {dba && <div className="ops-actions"><button className="btn small" onClick={() => runNow(c)}>Run now</button><button className="btn small danger" onClick={async () => { if (window.confirm(`Remove ${c.name}?`)) { await api.del(`/api/synthetics/${c.id}`); reload(); } }}>Remove</button></div>}
        </article>))}</div>
    </>
  );
}
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const KIND_TEXT = {
  check: ['Add a synthetic check', 'One read-only statement (SELECT or WITH … SELECT), run with the database’s monitoring login. For MongoDB, a command such as {"count": "payments"}.', 'SELECT 1', 'Latest payment run is readable'],
  freshness: ['Add a freshness check', 'A read-only query that returns the newest timestamp of the data you’re waiting for. Hex flags it when today’s data isn’t there by the due time, or the newest row is too old.', "SELECT MAX(loaded_at) FROM stmt.statement_file WHERE statement_type = 'PRIOR_DAY'", 'Prior-day statements loaded'],
  volume: ['Add a volume check', 'A read-only query that returns a count, usually rows in the last hour. Hex compares it with the same weekday and hour over the last four weeks.', 'SELECT COUNT(*) FROM paymap.cleansed_payment WHERE imported_at >= DATEADD(hour, -1, SYSUTCDATETIME())', 'Payments imported per hour'],
};
export function SyntheticForm({ agents, close, saved, kind = 'check' }) {
  const [targets] = useLoad(() => api.get('/api/monitor/targets'), []);
  const [f, setF] = useState({ name: '', targetId: '', sql: KIND_TEXT[kind][2], minRows: 1, equals: '', maxMs: kind === 'check' ? 1000 : '', everyMin: kind === 'check' ? 5 : kind === 'freshness' ? 15 : 60, sites: ['hex'],
    due: '06:00', days: [1, 2, 3, 4, 5], maxAgeMin: '', lowPct: 50, highPct: '' });
  const [msg, setMsg] = useState(null);
  const save = async (e) => {
    e.preventDefault();
    const options = kind === 'freshness' ? { due: f.due || null, days: f.days, maxAgeMin: f.maxAgeMin ? Number(f.maxAgeMin) : null } : kind === 'volume' ? { lowPct: Number(f.lowPct), highPct: f.highPct ? Number(f.highPct) : null } : {};
    try { await api.post('/api/synthetics', { kind, options, name: f.name, targetId: Number(f.targetId), sql: f.sql, expect: { minRows: f.minRows === '' ? null : Number(f.minRows), equals: kind === 'check' ? f.equals || null : null, maxMs: f.maxMs ? Number(f.maxMs) : null }, everySec: Number(f.everyMin) * 60, sites: f.sites }); saved(); }
    catch (x) { setMsg(x.message); }
  };
  const site = (id, on) => setF({ ...f, sites: on ? [...f.sites, id] : f.sites.filter((x) => x !== id) });
  return (
    <Card title={KIND_TEXT[kind][0]} sub={KIND_TEXT[kind][1]}>
      <form className="ops-form" onSubmit={save}>
        <Field label="Name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder={KIND_TEXT[kind][3]} /></Field>
        <Field label="Database"><select required value={f.targetId} onChange={(e) => setF({ ...f, targetId: e.target.value })}><option value="">Choose…</option>{(targets || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
        <Field label="Query"><textarea required rows={3} value={f.sql} onChange={(e) => setF({ ...f, sql: e.target.value })} /></Field>
        {kind === 'freshness' && <><div className="ops-row3"><Field label="Due by" hint="Hex’s time zone; leave empty to go by age only"><input type="time" value={f.due} onChange={(e) => setF({ ...f, due: e.target.value })} /></Field>
          <Field label="Or no older than (minutes)" hint="Optional"><input type="number" min="1" value={f.maxAgeMin} onChange={(e) => setF({ ...f, maxAgeMin: e.target.value })} /></Field></div>
          <fieldset className="ops-checks"><legend>Due on</legend>{WEEKDAYS.map((d, i) => <label key={d}><input type="checkbox" checked={f.days.includes(i)} onChange={(e) => setF({ ...f, days: e.target.checked ? [...f.days, i].sort() : f.days.filter((x) => x !== i) })} />{d}</label>)}</fieldset></>}
        {kind === 'volume' && <div className="ops-row3"><Field label="Flag below (% of usual)"><input type="number" min="1" max="100" value={f.lowPct} onChange={(e) => setF({ ...f, lowPct: e.target.value })} /></Field>
          <Field label="Flag above (% of usual)" hint="Optional, e.g. 300"><input type="number" min="100" value={f.highPct} onChange={(e) => setF({ ...f, highPct: e.target.value })} /></Field></div>}
        {kind === 'check' && <div className="ops-row3"><Field label="At least this many rows"><input type="number" min="0" value={f.minRows} onChange={(e) => setF({ ...f, minRows: e.target.value })} /></Field>
          <Field label="First value equals" hint="Optional"><input value={f.equals} onChange={(e) => setF({ ...f, equals: e.target.value })} /></Field>
          <Field label="Within (ms)"><input type="number" min="1" value={f.maxMs} onChange={(e) => setF({ ...f, maxMs: e.target.value })} /></Field></div>}
        <Field label="Every (minutes)"><input type="number" min="1" max="1440" value={f.everyMin} onChange={(e) => setF({ ...f, everyMin: e.target.value })} /></Field>
        <fieldset className="ops-checks"><legend>Run from</legend><label><input type="checkbox" checked={f.sites.includes('hex')} onChange={(e) => site('hex', e.target.checked)} />Hex itself</label>
          {agents.map((a) => <label key={a.id}><input type="checkbox" checked={f.sites.includes(`agent:${a.id}`)} onChange={(e) => site(`agent:${a.id}`, e.target.checked)} />Agent {a.name}</label>)}</fieldset>
        <p className="muted" style={{ margin: 0 }}>An agent runs a check only for databases in its own config file (add one with <code>"syntheticOnly": true</code> if that agent doesn’t check it otherwise).</p>
        <Notice kind="error">{msg}</Notice>
        <div className="ops-actions"><button className="btn primary">Add</button><button type="button" className="btn" onClick={close}>Cancel</button></div>
      </form>
    </Card>
  );
}

// ======================================================================= versions and support
const VSTATE = { supported: ['Supported', 'good'], ending: ['Support ending soon', 'warn'], extended: ['Security fixes only', 'warn'], unsupported: ['Out of support', 'bad'], evergreen: ['Always current', 'good'], not_listed: ['Not in the support list', 'neutral'], unknown: ['Unknown yet', 'neutral'] };
export function MonitorVersions({ page }) {
  const meta = useMeta();
  const [r, reload, err] = useLoad(() => api.get('/api/versions'), []);
  const [edit, setEdit] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const T = r.tally;
  const used = [...new Set(r.items.filter((x) => x.product).map((x) => `${x.engine}|${x.major}`))].map((k) => r.lifecycle.find((l) => `${l.engine}|${l.major}` === k)).filter((l) => l && (l.mainstreamEnd || l.extendedEnd));
  const now = Date.now(), lo = now - 365 * 86400e3, hi = Math.max(now + 4 * 365 * 86400e3, ...used.map((l) => new Date(l.extendedEnd || l.mainstreamEnd).getTime() + 180 * 86400e3));
  const X = (d) => 170 + ((new Date(d).getTime() - lo) / (hi - lo)) * 540;
  const years = []; for (let y = new Date(lo).getUTCFullYear() + 1; y <= new Date(hi).getUTCFullYear(); y++) years.push(y);
  const save = async (e) => { e.preventDefault(); await api.put('/api/versions/lifecycle', edit); setEdit(null); reload(); };
  return (
    <>
      <Hero eyebrow="Hex · Estate" title={page.title} sub={page.sub} />
      <Stats items={[{ k: 'SUPPORTED', v: (T.supported || 0) + (T.evergreen || 0), s: 'databases' }, { k: 'ENDING SOON', v: (T.ending || 0) + (T.extended || 0), s: 'within a year, or security fixes only' }, { k: 'OUT OF SUPPORT', v: T.unsupported || 0, s: 'no more security fixes' },
        { k: 'BEHIND ON PATCHES', v: r.items.filter((x) => x.behind).length, s: 'older than the newest build of that version here' }]} />
      {used.length > 0 && <Card title="Support timeline" sub="Solid: full support · lighter: security fixes only · the line is today">
        <svg className="ops-life" viewBox={`0 0 720 ${30 + used.length * 30}`} role="img" aria-label="Support dates of the versions in your estate">
          {years.map((y) => <g key={y}><line x1={X(`${y}-01-01`)} x2={X(`${y}-01-01`)} y1="18" y2={22 + used.length * 30} className="ops-grid" /><text x={X(`${y}-01-01`)} y="12" textAnchor="middle" className="ops-axis">{y}</text></g>)}
          {used.map((l, i) => { const y = 24 + i * 30, start = Math.max(lo, l.released ? new Date(l.released).getTime() : lo);
            const me = l.mainstreamEnd ? new Date(l.mainstreamEnd).getTime() : null, ee = l.extendedEnd ? new Date(l.extendedEnd).getTime() : me;
            return <g key={`${l.engine}${l.major}`}><text x="0" y={y + 14} className="ops-life-name">{l.name}</text>
              {me && <rect x={X(start)} y={y} width={Math.max(0, X(Math.min(me, hi)) - X(start))} height="18" rx="4" className="ops-life-main"><title>{`Full support until ${l.mainstreamEnd}`}</title></rect>}
              {ee && me && ee > me && <rect x={X(me)} y={y} width={Math.max(0, X(Math.min(ee, hi)) - X(me))} height="18" rx="4" className="ops-life-ext"><title>{`Security fixes until ${l.extendedEnd}`}</title></rect>}</g>; })}
          <line x1={X(now)} x2={X(now)} y1="16" y2={24 + used.length * 30} className="ops-today" />
        </svg>
      </Card>}
      <div className="table-wrap"><table className="data"><thead><tr><th>Database</th><th>Version</th><th>Build</th><th>Support</th><th>Full support until</th><th>Security fixes until</th></tr></thead>
        <tbody>{[...r.items].sort((a, b) => (a.daysToEnd ?? 1e9) - (b.daysToEnd ?? 1e9)).map((x) => <tr key={x.id}>
          <td><Link className="link" to={`/hex/monDb/${x.id}`}>{x.name}</Link></td><td>{x.product || x.version || '—'}</td>
          <td>{x.build || '—'}{x.cu ? <span className="muted"> {x.cu}</span> : null}{x.behind && <div><span className="pill warn">Behind {x.newestInEstate}</span></div>}</td>
          <td><span className={`pill ${VSTATE[x.status][1]}`}>{VSTATE[x.status][0]}</span>{x.note && <div className="muted">{x.note}</div>}</td>
          <td>{x.mainstreamEnd ? `${x.mainstreamEnd.slice(0, 10)}${x.daysToMainstream !== null && x.daysToMainstream > 0 ? ` (${Math.round(x.daysToMainstream / 30)} months)` : ''}` : '—'}</td>
          <td>{x.extendedEnd ? x.extendedEnd.slice(0, 10) : x.mainstreamEnd ? x.mainstreamEnd.slice(0, 10) : '—'}</td></tr>)}</tbody></table></div>
      <Card title="Support dates Hex uses" sub="The vendors’ published dates, checked December 2026. Admins can correct them or add a version." end={meta.keySource !== undefined && <button className="btn small" onClick={() => setEdit({ engine: 'sqlserver', major: '', name: '', released: '', mainstreamEnd: '', extendedEnd: '', note: '', source: '' })}>Add a version</button>}>
        {edit && <form className="ops-inline-form" onSubmit={save}>
          <Field label="Engine"><select value={edit.engine} onChange={(e) => setEdit({ ...edit, engine: e.target.value })}>{['postgres', 'sqlserver', 'oracle', 'mysql', 'mongodb', 'snowflake'].map((x) => <option key={x}>{x}</option>)}</select></Field>
          <Field label="Major"><input required value={edit.major} onChange={(e) => setEdit({ ...edit, major: e.target.value })} /></Field><Field label="Name"><input required value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
          <Field label="Full support until"><input type="date" value={edit.mainstreamEnd || ''} onChange={(e) => setEdit({ ...edit, mainstreamEnd: e.target.value || null })} /></Field>
          <Field label="Security fixes until"><input type="date" value={edit.extendedEnd || ''} onChange={(e) => setEdit({ ...edit, extendedEnd: e.target.value || null })} /></Field>
          <Field label="Source"><input value={edit.source} onChange={(e) => setEdit({ ...edit, source: e.target.value })} /></Field>
          <button className="btn primary small">Save</button><button type="button" className="btn small" onClick={() => setEdit(null)}>Cancel</button></form>}
        <div className="table-wrap" style={{ maxHeight: 300 }}><table className="data"><thead><tr><th>Version</th><th>Full support until</th><th>Security fixes until</th><th>Note</th><th /></tr></thead>
          <tbody>{r.lifecycle.map((l) => <tr key={`${l.engine}${l.major}`}><td>{l.name}</td><td>{l.mainstreamEnd?.slice(0, 10) || '—'}</td><td>{l.extendedEnd?.slice(0, 10) || '—'}</td><td className="muted">{l.note}{l.source && <> <a className="link" href={l.source} target="_blank" rel="noreferrer">source</a></>}</td>
            <td>{meta.keySource !== undefined && <button className="btn small" onClick={() => setEdit({ engine: l.engine, major: l.major, name: l.name, released: l.released?.slice(0, 10) || null, mainstreamEnd: l.mainstreamEnd?.slice(0, 10) || null, extendedEnd: l.extendedEnd?.slice(0, 10) || null, note: l.note, source: l.source })}>Change</button>}</td></tr>)}</tbody></table></div>
      </Card>
    </>
  );
}

// ======================================================================= dependencies
export function MonitorDependencies({ page }) {
  const meta = useMeta();
  const [r, reload, err] = useLoad(() => api.get('/api/monitor/dependencies'), []);
  const [edit, setEdit] = useState(null);
  const [msg, setMsg] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const T = r.targets, byId = Object.fromEntries(T.map((t) => [t.id, t]));
  // columns: things nothing depends on to the right; each database one step right of what it depends on
  const depth = {};
  const d = (t, seen = new Set()) => { if (depth[t.id] !== undefined) return depth[t.id]; if (seen.has(t.id)) return 0; seen.add(t.id); depth[t.id] = t.dependsOn.length ? 1 + Math.max(...t.dependsOn.map((x) => (byId[x] ? d(byId[x], seen) : 0))) : 0; return depth[t.id]; };
  T.forEach((t) => d(t));
  const linked = T.filter((t) => t.dependsOn.length || T.some((o) => o.dependsOn.includes(t.id)));
  const cols = {}; for (const t of linked) (cols[depth[t.id]] ||= []).push(t);
  const nCols = Object.keys(cols).length, W = 720, rowH = 54, H = Math.max(120, 30 + Math.max(0, ...Object.values(cols).map((c) => c.length)) * rowH);
  const pos = {}; Object.entries(cols).forEach(([c, list]) => list.forEach((t, i) => { pos[t.id] = { x: 20 + Number(c) * ((W - 200) / Math.max(1, nCols - 1 || 1)), y: 20 + i * rowH }; }));
  const save = async () => { try { await api.put(`/api/monitor/targets/${edit.id}/depends`, { dependsOn: edit.dependsOn }); setEdit(null); setMsg(null); reload(); } catch (e) { setMsg(e.message); } };
  return (
    <>
      <Hero eyebrow="Hex · Estate" title={page.title} sub={page.sub} />
      <Stats items={[{ k: 'WITH DEPENDENCIES', v: T.filter((t) => t.dependsOn.length).length, s: `of ${T.length} databases` }, { k: 'HELD NOW', v: r.held.length, s: 'alerts waiting on what they follow from' }, { k: 'HELD, 30 DAYS', v: r.heldLast30, s: 'alerts nobody needed to get' }]} />
      <Card title="What depends on what" sub="Arrows point from a database to what it depends on. Red: down now.">
        {!linked.length ? <p className="muted" style={{ margin: 0 }}>No dependencies yet. A replica depends on its primary; an application database may depend on a shared server.</p> :
          <svg className="ops-dep" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Dependencies between databases">
            <defs><marker id="dep-arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="ops-dep-head" /></marker></defs>
            {linked.flatMap((t) => t.dependsOn.filter((x) => pos[x]).map((x) => <path key={`${t.id}-${x}`} d={`M${pos[t.id].x},${pos[t.id].y + 17} C${pos[t.id].x - 60},${pos[t.id].y + 17} ${pos[x].x + 230},${pos[x].y + 17} ${pos[x].x + 170},${pos[x].y + 17}`} className="ops-dep-edge" markerEnd="url(#dep-arrow)" />))}
            {linked.map((t) => <g key={t.id} transform={`translate(${pos[t.id].x},${pos[t.id].y})`}><rect width="170" height="34" rx="9" className={`ops-dep-node ${t.state === 'down' ? 'down' : ''}`} /><text x="12" y="21" className="ops-dep-name">{t.name}</text></g>)}
          </svg>}
      </Card>
      {r.held.length > 0 && <Card title="Held now"><ul className="ops-list">{r.held.map((h) => <li key={h.id}><Link className="link" to={`/hex/incidents/${h.id}`}>{h.title}</Link> <span className="muted">· {h.held_reason} · since {ago(h.opened_at)}</span></li>)}</ul></Card>}
      <Card title="Each database" sub={meta.role === 'dba' ? 'Choose what each one depends on.' : ''}>
        <Notice kind="error">{msg}</Notice>
        <div className="table-wrap"><table className="data"><thead><tr><th>Database</th><th>Depends on</th><th>Depended on by</th><th /></tr></thead>
          <tbody>{T.map((t) => <tr key={t.id}><td>{t.name}</td>
            <td>{edit?.id === t.id ? <span className="ops-chips">{T.filter((o) => o.id !== t.id).map((o) => <label key={o.id} className="ops-chip pick"><input type="checkbox" checked={edit.dependsOn.includes(o.id)} onChange={(e) => setEdit({ ...edit, dependsOn: e.target.checked ? [...edit.dependsOn, o.id] : edit.dependsOn.filter((x) => x !== o.id) })} />{o.name}</label>)}</span>
              : t.dependsOn.map((x) => byId[x]?.name).filter(Boolean).join(', ') || <span className="muted">—</span>}</td>
            <td className="muted">{T.filter((o) => o.dependsOn.includes(t.id)).map((o) => o.name).join(', ') || '—'}</td>
            <td>{meta.role === 'dba' && (edit?.id === t.id ? <span className="ops-actions"><button className="btn small primary" onClick={save}>Save</button><button className="btn small" onClick={() => setEdit(null)}>Cancel</button></span> : <button className="btn small" onClick={() => setEdit({ id: t.id, dependsOn: [...t.dependsOn] })}>Change</button>)}</td></tr>)}</tbody></table></div>
      </Card>
    </>
  );
}

// ======================================================================= auto-discovery
const ENGINE_NAME = { postgres: 'PostgreSQL', sqlserver: 'SQL Server', oracle: 'Oracle', mysql: 'MySQL / MariaDB', mongodb: 'MongoDB', snowflake: 'Snowflake' };
export function MonitorDiscovery({ page }) {
  const [r, reload, err] = useLoad(() => api.get('/api/discovery'), []);
  const [form, setForm] = useState(null);
  const [msg, setMsg] = useState(null);
  const [show, setShow] = useState('new');
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const fresh = r.found.filter((f) => !f.targetId && !f.dismissed), known = r.found.filter((f) => f.targetId);
  const list = show === 'new' ? fresh : show === 'known' ? known : r.found.filter((f) => f.dismissed);
  const run = async (s) => { try { const x = await api.post(`/api/discovery/scans/${s.id}/run`); setMsg(x.queued ? `Queued: ${s.agent} runs it on its next round.` : x.status === 'running' ? 'Scanning… this page updates when you reload.' : x.error ? x.error : `Found ${x.found}.`); reload(); } catch (e) { setMsg(e.message); } };
  const monitor = async (f) => { const name = window.prompt('Name it in Hex', f.name || f.host.split('.')[0]); if (!name) return; try { const x = await api.post(`/api/discovery/found/${f.id}/monitor`, { name, mode: f.where.includes('agent') ? 'agent' : 'direct' }); setMsg(`Added ${name}, paused. Add its read-only login under Monitored databases, then switch it on.`); reload(); void x; } catch (e) { setMsg(e.message); } };
  const byEngine = Object.entries(r.found.reduce((m, f) => { m[f.engine] = (m[f.engine] || 0) + 1; return m; }, {})).map(([k, n]) => ({ k, n }));
  return (
    <>
      <Hero eyebrow="Hex · Monitoring setup" title={page.title} sub={page.sub}>
        <button className="btn primary" onClick={() => setForm({ kind: 'network', name: '', cidrs: '', ports: '', agentId: '' })}><Icon name="scan" size={16} />Scan a network</button>
        <button className="btn" onClick={() => setForm({ kind: 'cloud', provider: 'azure', name: '', tenant: '', scope: '', clientId: '', secret: '' })}><Icon name="globe" size={16} />Add a cloud account</button></Hero>
      <Stats items={[{ k: 'FOUND', v: r.found.length, s: 'database servers and databases' }, { k: 'NOT MONITORED', v: fresh.length, s: 'yet' }, { k: 'SCANS', v: r.scans.length, s: `${r.scans.filter((s) => s.kind === 'cloud').length} cloud` }]} />
      <Notice kind="ok">{msg}</Notice>
      {form?.kind === 'network' && <Card title="Scan a network" sub="Hex tries the usual database ports (PostgreSQL 5432, SQL Server 1433, Oracle 1521, MySQL 3306, MongoDB 27017) and asks whatever answers what it is. Nothing signs in. Run it from an agent to scan inside a network Hex can’t reach.">
        <form className="ops-form" onSubmit={async (e) => { e.preventDefault(); try { await api.post('/api/discovery/scans', { name: form.name, cidrs: form.cidrs.split(/[\s,]+/).filter(Boolean), ports: form.ports.split(/[\s,]+/).filter(Boolean).map(Number), agentId: form.agentId ? Number(form.agentId) : null }); setForm(null); reload(); } catch (x) { setMsg(x.message); } }}>
          <Field label="Name"><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="GTP data centre" /></Field>
          <Field label="Addresses" hint="Ranges like 10.40.2.0/24 (at most /20), 10.40.2.10-10.40.2.40, or single addresses"><input required value={form.cidrs} onChange={(e) => setForm({ ...form, cidrs: e.target.value })} /></Field>
          <Field label="Ports" hint="Leave empty for the usual ones"><input value={form.ports} onChange={(e) => setForm({ ...form, ports: e.target.value })} placeholder="1433, 14330" /></Field>
          <Field label="Run from"><select value={form.agentId} onChange={(e) => setForm({ ...form, agentId: e.target.value })}><option value="">Hex itself</option>{r.agents.map((a) => <option key={a.id} value={a.id}>Agent {a.name}</option>)}</select></Field>
          <div className="ops-actions"><button className="btn primary">Add</button><button type="button" className="btn" onClick={() => setForm(null)}>Cancel</button></div></form></Card>}
      {form?.kind === 'cloud' && <Card title="Add a cloud account" sub="Read-only: Azure needs an app registration with the Reader role on the subscription (and Cost Management Reader for cost); AWS needs an access key allowed rds:DescribeDBInstances. The secret is encrypted and never shown again.">
        <form className="ops-form" onSubmit={async (e) => { e.preventDefault(); try { await api.post('/api/discovery/accounts', form); setForm(null); reload(); } catch (x) { setMsg(x.message); } }}>
          <Field label="Cloud"><select value={form.provider} onChange={(e) => setForm({ ...form, provider: e.target.value })}><option value="azure">Microsoft Azure</option><option value="aws">Amazon Web Services</option></select></Field>
          <Field label="Name"><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label={form.provider === 'azure' ? 'Tenant id' : 'Region'}><input required value={form.tenant} onChange={(e) => setForm({ ...form, tenant: e.target.value })} placeholder={form.provider === 'azure' ? 'contoso.onmicrosoft.com' : 'us-east-1'} /></Field>
          {form.provider === 'azure' && <Field label="Subscription id"><input required value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value })} /></Field>}
          <Field label={form.provider === 'azure' ? 'App (client) id' : 'Access key id'}><input required value={form.clientId} onChange={(e) => setForm({ ...form, clientId: e.target.value })} /></Field>
          <Field label={form.provider === 'azure' ? 'Client secret' : 'Secret access key'}><input required type="password" autoComplete="new-password" value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} /></Field>
          <div className="ops-actions"><button className="btn primary">Add</button><button type="button" className="btn" onClick={() => setForm(null)}>Cancel</button></div></form></Card>}
      <div className="grid2">
        <Card title="Scans">
          <ul className="ops-scans">{r.scans.map((s) => <li key={s.id}>
            <div><strong>{s.name}</strong> <span className={`pill ${s.status === 'failed' ? 'bad' : s.status === 'done' ? 'good' : s.status === 'idle' ? 'neutral' : 'info'}`}>{{ idle: 'Not run', queued: 'Queued for its agent', running: 'Running', done: `Found ${s.found}`, failed: 'Failed' }[s.status]}</span></div>
            <div className="muted">{s.kind === 'cloud' ? `${s.provider === 'azure' ? 'Azure subscription' : 'AWS region'}${s.sample ? ' (sample)' : ''}` : `${s.cidrs.join(', ')}${s.ports.length ? ` · ports ${s.ports.join(', ')}` : ''} · from ${s.agent ? `agent ${s.agent}` : 'Hex'}`}{s.finishedAt ? ` · ${ago(s.finishedAt)}` : ''}</div>
            {s.error && <div className="ops-syn-err">{s.error}</div>}
            <div className="ops-actions"><button className="btn small" onClick={() => run(s)} disabled={s.sample}>Run</button>{!s.sample && <button className="btn small danger" onClick={async () => { await api.del(`/api/discovery/scans/${s.id}`); reload(); }}>Remove</button>}</div></li>)}</ul>
        </Card>
        <Card title="By engine"><HBars rows={byEngine} value={(x) => x.n} label={(x) => ENGINE_NAME[x.k] || x.k} sub={(x) => `${x.n} found`} colour="var(--c2)" empty="Run a scan." /></Card>
      </div>
      <Tabs label="Show" value={show} onChange={setShow} items={[{ id: 'new', name: 'Not monitored', count: fresh.length }, { id: 'known', name: 'Monitored', count: known.length }, { id: 'dismissed', name: 'Dismissed', count: r.found.filter((f) => f.dismissed).length }]} />
      <div className="table-wrap"><table className="data"><thead><tr><th>Found</th><th>Engine</th><th>Version</th><th>Where</th><th>Last seen</th><th /></tr></thead>
        <tbody>{list.map((f) => <tr key={f.id}><td>{f.name || f.host}{f.name && <div className="muted">{f.host}{f.port ? `:${f.port}` : ''}</div>}{!f.name && f.port && <span className="muted">:{f.port}</span>}{f.detail?.note && <div className="muted">{f.detail.note}</div>}</td>
          <td>{ENGINE_NAME[f.engine] || f.engine}</td><td>{f.version}{f.detail?.guess && <div className="muted">port open; not confirmed</div>}</td><td className="muted">{f.where}</td><td className="muted">{ago(f.lastSeen)}</td>
          <td>{f.targetId ? <Link className="link" to={`/hex/monDb/${f.targetId}`}>{f.target} →</Link> : <span className="ops-actions">{!f.dismissed && <button className="btn small primary" onClick={() => monitor(f)}>Monitor it</button>}<button className="btn small" onClick={async () => { await api.post(`/api/discovery/found/${f.id}/dismiss`, { dismissed: !f.dismissed }); reload(); }}>{f.dismissed ? 'Bring back' : 'Dismiss'}</button></span>}</td></tr>)}</tbody></table></div>
    </>
  );
}
