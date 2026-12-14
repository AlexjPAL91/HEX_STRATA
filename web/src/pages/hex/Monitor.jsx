// Hex monitoring pages: live overview, one database's monitor, incidents, alert rules and monitored databases.
import { Fragment, useEffect, useMemo, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, Field, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { dateTime, when } from '../../format.js';
import { LineChart, Spark, fmtUnit, LoadChart, WaitLegend, PlanTree, WAIT_COLOURS, Gauge, LatencyHeatmap, CapacityChart, IncidentCalendar, EventLegend, EVENT_KINDS } from './charts.jsx';
import { HexGrid, FleetHeatmap } from './Fleet.jsx';
import { LogsTab } from './Agents.jsx';
import { RunbookPanel, FixButton } from './Automate.jsx';
import { MaintenanceBanner } from './Maintenance.jsx';
import { SloStrip } from './Slo.jsx';
import { usePeek, PeekPanel } from './Peek.jsx';
import { askDex, DexText } from '../../dex.jsx';

export const STATUS = { ok: ['good', 'Up'], warning: ['warn', 'Alert open'], critical: ['bad', 'Critical alert'], down: ['bad', 'Down'], paused: ['neutral', 'Paused'], unknown: ['neutral', 'Waiting for first check'] };
const SEV = { critical: ['bad', 'Critical'], warning: ['warn', 'Warning'], info: ['info', 'Info'] };
const IST = { open: ['bad', 'Open'], acknowledged: ['warn', 'Acknowledged'], resolved: ['good', 'Resolved'] };
const Pill = ({ m, k }) => (m[k] ? <span className={`pill ${m[k][0]}`}>{m[k][1]}</span> : null);
const ago = (v) => { if (!v) return '—'; const s = (Date.now() - new Date(v).getTime()) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : when(v); };
const dur = (a, b) => { const s = ((b ? new Date(b) : new Date()) - new Date(a)) / 1000; return s < 60 ? `${Math.round(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${(s / 3600).toFixed(1)} h` : `${(s / 86400).toFixed(1)} days`; };
const ERR = (e) => <Notice kind="error">{e.message}</Notice>;

/** Monitoring meta (engines, metrics, the person's role), loaded once per page. */
function useMeta() { return useLoad(() => api.get('/api/monitor/meta'))[0]; }
const fmtM = (meta, metric, v) => fmtUnit(meta?.metrics[metric]?.unit, v);
/** Reload every `sec` seconds while the page is open. */
function useEvery(sec, fn) { useEffect(() => { const t = setInterval(fn, sec * 1000); return () => clearInterval(t); }, [sec, fn]); }

/* ---------- Live monitoring (overview) ---------- */
export function MonitorHome({ page }) {
  const meta = useMeta();
  const [o, reload, err] = useLoad(() => api.get('/api/monitor/overview'));
  const [view, setViewRaw] = useState(() => { try { return localStorage.getItem('hex.monitorView') || 'cards'; } catch { return 'cards'; } });
  const setView = (v) => { setViewRaw(v); try { localStorage.setItem('hex.monitorView', v); } catch { /* private mode */ } };
  const peek = usePeek();
  useEvery(30, reload);
  if (err) return ERR(err);
  if (!o || !meta) return <Loading />;
  const dba = meta.role === 'dba';
  const t = o.tally;
  return (
    <div className="mh" style={{ '--m': 'var(--link)' }}>
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub}>
        <button className="btn" onClick={reload}><Icon name="refresh" size={16} />Refresh</button>
        {dba && <Link className="btn primary" to="/hex/monTargets?add=1"><Icon name="plus" size={16} />Monitor a database</Link>}
      </Hero>
      {!o.targets.length ? <GetStarted dba={dba} /> : <>
        <div className="mh-tiles">
          <Tile icon="database" label="Monitored" value={t.monitored} sub={`${t.ok} up${t.paused ? ` · ${t.paused} paused` : ''}`} />
          <Tile icon="alert" tone="bad" label="Down" value={t.down} sub={t.down ? 'can’t be reached' : 'all reachable'} />
          <Tile icon="alert" tone="bad" label="Critical alerts" value={o.incidents.filter((i) => i.severity === 'critical').length} sub={((n) => `on ${n} ${n === 1 ? 'database' : 'databases'}`)(new Set(o.incidents.filter((i) => i.severity === 'critical').map((i) => i.target.id)).size)} to="/hex/incidents" />
          <Tile icon="clock" tone="warn" label="Warnings" value={o.incidents.filter((i) => i.severity === 'warning').length} sub={((n) => `on ${n} ${n === 1 ? 'database' : 'databases'}`)(new Set(o.incidents.filter((i) => i.severity === 'warning').map((i) => i.target.id)).size)} to="/hex/incidents" />
        </div>
        <Card title="Databases" end={<Tabs label="View" value={view} onChange={setView} items={[{ id: 'cards', name: 'Cards' }, { id: 'hex', name: 'Hexagons' }, { id: 'heat', name: 'Heatmap' }]} />}>
          {view === 'cards' ? <div className="hx-cards">{o.targets.map((d) => <TargetCard key={d.id} d={d} meta={meta} peek={peek.bind(d)} />)}</div>
            : view === 'hex' ? <HexGrid targets={o.targets} peek={peek.bind} /> : <FleetHeatmap targets={o.targets} peek={peek.bind} />}
          <p className="muted hx-peek-hint">Rest the pointer on a database for a closer look; click it for its Inteli-Board.</p>
          <PeekPanel state={peek.state} panel={peek.panel} meta={meta} />
        </Card>
        <ProblemsCard />
        <div className="grid2">
          <Card title="Open incidents" sub={o.incidents.length ? `${o.incidents.length} open or acknowledged` : ''} end={<Link className="link" to="/hex/incidents">All incidents →</Link>}>
            <IncidentList items={o.incidents} empty="Nothing open. Every monitored database is within its alert rules." />
          </Card>
          <Card title="Cleared in the last 7 days" end={<Link className="link" to="/hex/incidents?status=resolved">History →</Link>}>
            <IncidentList items={o.recent} empty="No incidents in the last 7 days." />
          </Card>
        </div>
      </>}
    </div>
  );
}

function ProblemsCard() {
  const [r] = useLoad(() => api.get('/api/monitor/problems?status=open'));
  if (!r) return null;
  return (
    <Card title="Open problems" sub={r.items.length ? 'Related incidents grouped, with their likely cause' : ''} end={<Link className="link" to="/hex/problems">All problems →</Link>}>
      {!r.items.length ? <p className="empty">No open problems.</p> : <div className="hx-plist">{r.items.slice(0, 4).map((p) => (
        <Link key={p.id} to={`/hex/problems/${p.id}`} className={`hx-prow sev-${p.severity}`}>
          <span className="hx-prow-sev"><Icon name={p.severity === 'critical' ? 'alert' : 'clock'} size={18} /></span>
          <span className="hx-prow-main"><strong>{p.title}</strong><span className="hx-prow-cause">{p.cause}</span></span>
          <span className="hx-prow-meta"><Pill m={SEV} k={p.severity} /><span className="muted">for {dur(p.openedAt)}</span></span></Link>))}</div>}
    </Card>
  );
}

function Tile({ icon, tone = '', label, value, sub, to }) {
  const body = <><span className={`mh-tico ${tone}`}><Icon name={icon} size={20} /></span><span><span className="muted">{label}</span><strong>{value}</strong><span className="muted">{sub}</span></span></>;
  return to ? <Link className="mh-tile" to={to}>{body}</Link> : <div className="mh-tile">{body}</div>;
}

function TargetCard({ d, meta, peek }) {
  const L = d.latest;
  const kv = [['Response', fmtM(meta, 'response_ms', L.response_ms)], ['Connections', L.connections_pct === null ? '—' : `${fmtM(meta, 'connections_pct', L.connections_pct)}`],
    ['Transactions', fmtM(meta, 'tps', L.tps)], ['Cache hits', fmtM(meta, 'cache_hit_pct', L.cache_hit_pct)]];
  return (
    <Link className={`hx-card st-${d.status}`} to={`/hex/monDb/${d.id}`} {...peek}>
      <span className="hx-card-top"><span className={`hx-led ${d.status}`} aria-hidden="true" /><strong>{d.name}</strong>{d.sample && <span className="pill neutral" title="Simulated sample data">Sample</span>}<Pill m={STATUS} k={d.status} /></span>
      <span className="muted hx-card-sub">{meta.engines.find((e) => e.id === d.engine)?.name}{d.estate?.where ? ` · ${d.estate.where}` : d.host ? ` · ${d.host}` : ''}</span>
      {d.status === 'down' ? <span className="hx-err">{d.lastError || 'Not reachable'}</span> : <span className="hx-kv">{kv.map(([k, v]) => <span key={k}><span className="muted">{k}</span><strong>{v}</strong></span>)}</span>}
      <span className="hx-card-foot">
        <Spark values={d.spark.response_ms} label={`Response time over the last hour for ${d.name}`} />
        <span className="muted">{d.open.critical + d.open.warning ? <span className="hx-open">{d.open.critical ? `${d.open.critical} critical` : ''}{d.open.critical && d.open.warning ? ' · ' : ''}{d.open.warning ? `${d.open.warning} warning` : ''}</span> : `Checked ${ago(d.lastPoll)}`}</span>
      </span>
    </Link>
  );
}

/** Load or remove the sample monitoring data (admins). */
function SampleCard({ meta, onChange }) {
  const [st, setSt] = useState(meta.sample?.state || 'none'), [msg, setMsg] = useState(null);
  useEffect(() => {
    if (st !== 'loading') return;
    const t = setInterval(async () => { const m = await api.get('/api/monitor/meta'); setSt(m.sample?.state || 'none'); if (m.sample?.state !== 'loading') { onChange(); if (m.sample?.state === 'failed') setMsg(m.sample.error); } }, 2000);
    return () => clearInterval(t);
  }, [st, onChange]);
  const load = async () => { setMsg(null); await api.post('/api/monitor/sample'); setSt('loading'); };
  const remove = async () => { if (!window.confirm('Remove the five sample databases, their history, problems, and the sample rows they added to Databases and Pipelines?')) return; await api.del('/api/monitor/sample'); setSt('none'); onChange(); };
  return (
    <Card id="sample" title="Sample monitoring data" sub="Five pretend PostgreSQL databases with a week of history, kept live by a simulator">
      <p style={{ margin: 0 }}>Useful for a demo or to see every screen working before your own databases are added. orders-prod has a lock storm every third hour and a replica that falls behind; billing-pg has a slow full-table read every fourth hour and one query that got slower yesterday. Three are checked through sample Hex agents, with server readings and logs; the warehouse server’s disk is nearly full. Samples send no notifications and are marked “Sample”.</p>
      {msg && <Notice kind="error">{msg}</Notice>}
      <div className="tabs" style={{ alignItems: 'center' }}>
        {st === 'ready' ? <button className="btn danger" onClick={remove}>Remove sample data</button>
          : st === 'loading' ? <span className="muted">Loading a week of history… this takes a minute or so.</span>
          : <button className="btn primary" onClick={load}>Load sample data</button>}
      </div>
    </Card>
  );
}

function GetStarted({ dba }) {
  return (
    <Card title="Nothing is monitored yet">
      <p style={{ margin: 0 }}>Hex connects to each database with a read-only login, checks it every minute, keeps the readings and opens an incident when something crosses an alert rule.</p>
      <ol className="hx-steps">
        <li><strong>Create a monitoring login</strong> on the database. Hex gives you the script: it only needs read access to the statistics views.</li>
        <li><strong>Add the database</strong> under Monitored databases, test the connection, and save.</li>
        <li><strong>Adjust the alert rules</strong> if the starter set doesn’t fit. They apply to every database unless a rule names one.</li>
      </ol>
      {dba ? <div className="tabs"><Link className="btn primary" to="/hex/monTargets?add=1"><Icon name="plus" size={16} />Monitor a database</Link><Link className="btn" to="/hex/monTargets#sample">Or load sample data</Link></div>
        : <p className="muted" style={{ margin: 0 }}>A Hex DBA adds databases to monitor.</p>}
      <p className="muted" style={{ margin: 0 }}>PostgreSQL is ready now. SQL Server, Oracle, MySQL, MongoDB and Snowflake follow, with an agent for databases Hex can’t reach directly.</p>
    </Card>
  );
}

function IncidentList({ items, empty }) {
  if (!items.length) return <p className="empty">{empty}</p>;
  return <div className="mh-list">{items.map((i) => (
    <Link key={i.id} to={`/hex/incidents/${i.id}`} className="mh-item"><span className={`mh-dot ${i.severity === 'critical' ? 'bad' : i.severity === 'warning' ? 'warn' : ''}`} aria-hidden="true" />
      <span className="mh-main"><span className="mh-title">{i.title}</span><span className="mh-meta">{i.status === 'resolved' ? `Lasted ${dur(i.openedAt, i.resolved.at)} · ${i.resolved.auto ? 'cleared by itself' : `resolved by ${i.resolved.by}`}` : `${i.metricName} ${i.valueText} · for ${dur(i.openedAt)}${i.ack ? ` · ${i.ack.by} has it` : ''}`}{i.maint && i.maint.action !== 'notify' && i.maint.action !== 'released' ? ' · during planned maintenance' : ''}</span></span>
      <Pill m={i.status === 'resolved' ? IST : SEV} k={i.status === 'resolved' ? 'resolved' : i.severity} /></Link>))}</div>;
}

/* ---------- One database ---------- */
const CHARTS = [
  ['db_load', 'Database load'], ['response_ms', 'Response time'], ['connections_pct', 'Connections used'], ['tps', 'Transactions per second'], ['cache_hit_pct', 'Cache hit ratio'],
  ['active_sessions', 'Active sessions'], ['blocked_sessions', 'Blocked sessions'], ['longest_query_sec', 'Longest running query'], ['rows_written_per_sec', 'Rows written per second'],
  ['db_size_bytes', 'Database size'], ['replication_lag_sec', 'Replication lag'], ['temp_bytes_per_sec', 'Temp files written'], ['xid_age_pct', 'Transaction ID age'],
  ['host_cpu_pct', 'Server CPU'], ['host_mem_pct', 'Server memory'], ['host_disk_pct', 'Server disk used'],
];
// other engines: drawn only when the database reports them
const ENGINE_CHARTS = [
  ['queries_per_sec', 'Queries per second'], ['cpu_pct', 'CPU used'], ['page_life_sec', 'Page life expectancy'], ['log_used_pct', 'Transaction log used'],
  ['tablespace_used_pct', 'Fullest tablespace'], ['cache_used_pct', 'Cache used'], ['slow_queries', 'Slow queries'], ['tmp_disk_tables_per_sec', 'Temp tables on disk'],
  ['queued_queries', 'Queued queries'], ['warehouses_running', 'Warehouses running'], ['credits_per_hour', 'Credits per hour'], ['failed_queries', 'Failed queries'],
];
const PG_ONLY = new Set(['xid_age_pct', 'temp_bytes_per_sec', 'rows_written_per_sec']);

export function MonitorDatabase() {
  const { rowId } = useParams();
  const meta = useMeta();
  const [d, reload, err] = useLoad(() => api.get(`/api/monitor/targets/${rowId}`), [rowId]);
  const [tab, setTab] = useState(() => new URLSearchParams(window.location.search).get('tab') || 'overview');
  const { search } = useLocation();
  useEffect(() => { const t = new URLSearchParams(search).get('tab'); if (t) setTab(t); }, [search, rowId]);
  const [busy, setBusy] = useState(false), [msg, setMsg] = useState(null);
  const [intel, reloadIntel] = useLoad(() => api.get(`/api/monitor/targets/${rowId}/intel`), [rowId]);
  const [sevFilter, setSevFilter] = useState(null);
  useEvery(Math.max(30, d?.target.interval || 60), reload);
  useEvery(60, reloadIntel);
  if (!rowId) return <Navigate to="/hex/monitor" replace />;
  if (err) return ERR(err);
  if (!d || !meta) return <Loading />;
  const T = d.target, dba = meta.role === 'dba', deep = meta.role !== 'viewer';
  const check = async () => { setBusy(true); setMsg(null); try { const r = await api.post(`/api/monitor/targets/${T.id}/poll`); setMsg(r.ok ? ['ok', `Checked in ${r.took} ms.`] : ['error', r.error]); reload(); } catch (e) { setMsg(['error', e.message]); } setBusy(false); };
  const live = d.incidents.filter((i) => i.status !== 'resolved');
  const tabs = [{ id: 'overview', name: 'Overview' }, ...(deep ? [{ id: 'queries', name: 'Queries' }, { id: 'sessions', name: 'Sessions and locks', count: d.latest.blocked_sessions || undefined }] : []),
    { id: 'backups', name: 'Backups and replication' }, ...(deep && T.agentId ? [{ id: 'logs', name: 'Logs' }] : []), { id: 'alerts', name: 'Alerts', count: live.length || undefined }];
  return (
    <>
      <Hero eyebrow={`Hex · Inteli-Board · ${meta.engines.find((e) => e.id === T.engine)?.name || T.engine}${d.estate ? ` · ${d.estate.where}` : ''}`} title={[T.name, '']} sub={d.estate?.runs || (T.host ? `${T.host}${T.port ? ':' + T.port : ''} / ${T.dbname}` : '')}>
        {dba && <button className="btn" onClick={check} disabled={busy}><Icon name="refresh" size={16} />{busy ? 'Checking…' : 'Check now'}</button>}
        {deep && <Link className="btn" to={`/hex/tuning?db=${T.id}`}><Icon name="wrench" size={16} />Tuning</Link>}
        {d.estate && <Link className="btn" to={`/hex/dbEstate/${d.estate.id}`}>Estate record</Link>}
        {dba && <Link className="btn" to={`/hex/monTargets?edit=${T.id}`}>Settings</Link>}
      </Hero>
      <div className="hx-statusbar">
        <span className={`hx-led big ${T.status}`} aria-hidden="true" /><Pill m={STATUS} k={T.status} />
        <span className="muted">{T.lastPoll ? `Checked ${ago(T.lastPoll)} · every ${T.interval >= 60 ? `${T.interval / 60} min` : `${T.interval} s`}` : 'Not checked yet'}{T.took ? ` · took ${T.took} ms` : ''}</span>
        {T.agentId && <Link className="link" to={`/hex/monAgents?id=${T.agentId}`} style={{ fontSize: 13 }}><Icon name="server" size={14} /> {T.agentName ? `Through ${T.agentName}` : 'Through its Hex agent'}</Link>}
        {T.status === 'down' && <span className="hx-err">{T.lastError}{T.lastOk ? ` · last reached ${ago(T.lastOk)}` : ''}</span>}
        {live.length > 0 && <span style={{ marginLeft: 'auto' }}>{live.slice(0, 3).map((i) => <Link key={i.id} to={`/hex/incidents/${i.id}`} className={`pill ${SEV[i.severity][0]}`} style={{ marginLeft: 6 }}>{i.title.replace(` on ${T.name}`, '')}</Link>)}</span>}
      </div>
      {intel && <IntelStrip intel={intel} pick={(k) => { setSevFilter(k); setTab('overview'); setTimeout(() => document.getElementById('items-to-check')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50); }} />}
      <MaintenanceBanner targetId={T.id} />
      <SloStrip targetId={T.id} />
      {msg && <Notice kind={msg[0]}>{msg[1]}</Notice>}
      <Tabs label="Sections" value={tab} onChange={setTab} items={tabs} />
      {tab === 'overview' && <>{intel && <ItemsToCheck intel={intel} sev={sevFilter} setSev={setSevFilter} />}<Overview d={d} meta={meta} /></>}
      {tab === 'queries' && <Queries id={T.id} />}
      {tab === 'sessions' && <Sessions id={T.id} />}
      {tab === 'backups' && <Backups id={T.id} d={d} meta={meta} />}
      {tab === 'logs' && <LogsTab id={T.id} />}
      {tab === 'alerts' && <Alerts d={d} dba={dba} />}
    </>
  );
}

/** Database load: what busy sessions are doing over time; drag across the chart to see what was running then. */
function LoadCard({ id, range, setRange, meta, events, onAddEvent }) {
  const [L, reload] = useLoad(() => api.get(`/api/monitor/targets/${id}/load?range=${range}`), [id, range]);
  const [pick, setPick] = useState(null);
  const [top, setTop] = useState(null);
  useEvery(60, reload);
  useEffect(() => { if (!pick) { setTop(null); return; } setTop('loading'); api.get(`/api/monitor/targets/${id}/load/top?from=${pick.from.toISOString()}&to=${pick.to.toISOString()}`).then(setTop).catch((e) => setTop({ error: e.message })); }, [id, pick]);
  const deep = meta.role !== 'viewer';
  const last = L?.points[L.points.length - 1];
  return (
    <Card title="Database load" sub="Average sessions busy at once, by what they’re waiting on. Drag across the chart to see what was running."
      end={<span className="tabs">{onAddEvent && <button className="btn small" onClick={onAddEvent}><Icon name="plus" size={14} />Add event</button>}<Tabs label="Period" value={range} onChange={(r) => { setPick(null); setRange(r); }} items={meta.ranges.map((r) => ({ id: r, name: r }))} /></span>}>
      {!L ? <Loading /> : <>
        <div className="hx-legrow"><WaitLegend waits={L.waits} totals={top && top.waits ? top.waits : last} /><EventLegend events={events} /></div>
        <LoadChart data={L} onPick={deep ? setPick : null} picked={pick} height={230} events={events} />
        {!deep && <span className="muted" style={{ fontSize: 12 }}>Analysts and DBAs can drag across the chart to see the queries behind the load.</span>}
        {pick && <div className="hx-pickbox">
          <div className="hx-pickhead"><strong>{pick.from.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })} – {pick.to.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</strong>
            {top && top.load !== undefined && <span className="muted">{Number(top.load || 0).toFixed(1)} sessions busy on average, over {top.checks} {top.checks === 1 ? 'check' : 'checks'}</span>}
            <button className="link" onClick={() => setPick(null)}>Clear</button></div>
          {top === 'loading' ? <Loading /> : top?.error ? <Notice kind="error">{top.error}</Notice> : !top?.items?.length ? <p className="empty">Nothing was busy then.</p> :
            <div className="table-wrap"><table className="data"><thead><tr><th>Share of load</th><th>Waiting on</th><th>Query</th><th>User · app</th></tr></thead>
              <tbody>{top.items.map((x, i) => <tr key={i}>
                <td style={{ width: 170 }}><span className="hx-share"><span style={{ width: `${Math.min(100, (100 * x.load) / (top.load || 1))}%`, background: WAIT_COLOURS[x.wait] }} /></span><span className="hx-sharen">{x.load.toFixed(2)}</span></td>
                <td><span className="hx-wait"><i style={{ background: WAIT_COLOURS[x.wait] }} />{x.wait}</span></td>
                <td style={{ maxWidth: 480 }}><code className="hx-sql">{x.query}</code></td><td>{x.user}{x.app ? ` · ${x.app}` : ''}</td></tr>)}</tbody></table></div>}
        </div>}
      </>}
    </Card>
  );
}

/** Gauges: connections, cache hits, storage used and load against normal. */
function AtAGlance({ d }) {
  const L = d.latest;
  const [cap] = useLoad(() => api.get(`/api/monitor/targets/${d.target.id}/capacity`), [d.target.id]);
  const conRule = d.rules.find((r) => r.metric === 'connections_pct' && r.kind !== 'baseline' && r.enabled)?.threshold ?? 85;
  const ok = 'var(--lv-ok)', warn = 'var(--lv-warn)', bad = 'var(--lv-bad)';
  return (
    <Card title="At a glance" sub="Where each reading sits against its limits">
      <div className="hx-gauges">
        <Gauge label="Connections used" value={L.connections_pct ?? null} zones={[[0, conRule * 0.8, ok, 'Plenty free', 'ok'], [conRule * 0.8, conRule, warn, 'Getting full', 'warn'], [conRule, 100, bad, 'Nearly full', 'bad']]} />
        <Gauge label="Cache hits" min={50} value={L.cache_hit_pct ?? null} zones={[[0, 90, bad, 'Reading disk a lot', 'bad'], [90, 97, warn, 'Some disk reads', 'warn'], [97, 100, ok, 'Mostly memory', 'ok']]} />
        <Gauge label="Storage used" value={cap?.usedPct ?? null} zones={[[0, 75, ok, 'Room to grow', 'ok'], [75, 90, warn, 'Plan ahead', 'warn'], [90, 100, bad, 'Nearly full', 'bad']]} sub={cap && !cap.limit ? 'Set a storage limit in Settings' : null} />
        {d.target.engine === 'postgres' && <Gauge label="Transaction ID age" value={L.xid_age_pct ?? null} zones={[[0, 40, ok, 'Healthy', 'ok'], [40, 60, warn, 'Watch vacuum', 'warn'], [60, 100, bad, 'Wraparound risk', 'bad']]} />}
        {L.log_used_pct !== undefined && L.log_used_pct !== null && <Gauge label="Transaction log used" value={L.log_used_pct} zones={[[0, 70, ok, 'Room to spare', 'ok'], [70, 90, warn, 'Check log backups', 'warn'], [90, 100, bad, 'Nearly full', 'bad']]} />}
        {L.tablespace_used_pct !== undefined && L.tablespace_used_pct !== null && <Gauge label="Fullest tablespace" value={L.tablespace_used_pct} zones={[[0, 80, ok, 'Room to grow', 'ok'], [80, 90, warn, 'Plan ahead', 'warn'], [90, 100, bad, 'Nearly full', 'bad']]} />}
        {L.cache_used_pct !== undefined && L.cache_used_pct !== null && <Gauge label="Cache used" value={L.cache_used_pct} zones={[[0, 80, ok, 'Normal', 'ok'], [80, 95, warn, 'Evicting', 'warn'], [95, 100, bad, 'Under pressure', 'bad']]} />}
      </div>
    </Card>
  );
}

function Capacity({ id }) {
  const [c] = useLoad(() => api.get(`/api/monitor/targets/${id}/capacity`), [id]);
  if (!c) return <Card title="Storage forecast"><Loading /></Card>;
  const gb = (b) => fmtUnit('bytes', b);
  const headline = c.daysToFull !== null ? `Full in about ${Math.round(c.daysToFull)} days (${new Date(c.fullOn).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })})`
    : c.perDay !== null ? (c.perDay > 0 ? `Growing ${gb(c.perDay)} a day` : 'Not growing') : 'Fills in from the second day';
  return (
    <Card title="Storage forecast" sub={headline}>
      <CapacityChart data={c} />
      <div className="strata-mini" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>{[['Now', gb(c.now)], ['In 30 days', c.in30 !== null ? gb(c.in30) : '—'], ['In 90 days', c.in90 !== null ? gb(c.in90) : '—']].map(([k, v]) => <div key={k}><span className="muted">{k}</span><strong>{v}</strong></div>)}</div>
      {!c.limit && <span className="muted" style={{ fontSize: 12 }}>Add the database’s storage limit under Settings to see when it fills up.</span>}
    </Card>
  );
}

function Latency({ id }) {
  const [range, setRange] = useState('24h');
  const [L] = useLoad(() => api.get(`/api/monitor/targets/${id}/latency?range=${range}`), [id, range]);
  return (
    <Card title="Time per call" sub="How long calls took, over time: each square is a band of call times, darker where there were more calls. A second band higher up means some calls got slow."
      end={<Tabs label="Period" value={range} onChange={setRange} items={['6h', '24h', '7d'].map((r) => ({ id: r, name: r }))} />}>
      {!L ? <Loading /> : <LatencyHeatmap data={L} height={210} />}
    </Card>
  );
}

function AddEvent({ targetId, onDone }) {
  const [e, setE] = useState({ kind: 'deploy', title: '', detail: '', everywhere: false, at: '' }), [msg, setMsg] = useState(null);
  const save = async () => { try { await api.post('/api/monitor/events', { targetId: e.everywhere ? null : targetId, kind: e.kind, title: e.title, detail: e.detail, at: e.at ? new Date(e.at).toISOString() : undefined }); onDone(); } catch (x) { setMsg(x.message); } };
  return (
    <Card title="Add an event" sub="It shows as a marker on every chart, so changes can be lined up with what happened next">
      <div className="hx-form">
        <Field label="What"><select value={e.kind} onChange={(x) => setE({ ...e, kind: x.target.value })}>{Object.entries(EVENT_KINDS).filter(([k]) => k !== 'restart').map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <Field label="Title"><input value={e.title} onChange={(x) => setE({ ...e, title: x.target.value })} placeholder="e.g. orders-api v4.13" /></Field>
        <Field label="When" hint="Leave empty for now"><input type="datetime-local" value={e.at} onChange={(x) => setE({ ...e, at: x.target.value })} /></Field>
        <Field label="Details"><input value={e.detail} onChange={(x) => setE({ ...e, detail: x.target.value })} /></Field>
      </div>
      <label className="hx-check"><input type="checkbox" checked={e.everywhere} onChange={(x) => setE({ ...e, everywhere: x.target.checked })} /> Affects every database</label>
      {msg && <Notice kind="error">{msg}</Notice>}
      <div className="tabs"><button className="btn primary" disabled={!e.title.trim()} onClick={save}>Add event</button><button className="btn" onClick={onDone}>Cancel</button></div>
    </Card>
  );
}

function Overview({ d, meta }) {
  const T = d.target, L = d.latest, I = d.info;
  const [range, setRange] = useState('1h');
  const [events, reloadEvents] = useLoad(() => api.get(`/api/monitor/events?target=${T.id}&from=${new Date(Date.now() - 15 * 86400e3).toISOString()}`), [T.id]);
  const [adding, setAdding] = useState(false);
  const pg = T.engine === 'postgres';
  // PostgreSQL keeps its full set; other engines show what they actually report
  const shown = pg ? CHARTS.filter(([m]) => (m !== 'replication_lag_sec' || L.replication_lag_sec !== undefined) && (!m.startsWith('host_') || L[m] !== undefined))
    : [...CHARTS, ...ENGINE_CHARTS].filter(([m]) => !PG_ONLY.has(m) && L[m] !== undefined && L[m] !== null && meta.metrics[m]);
  const [s, reload] = useLoad(() => api.get(`/api/monitor/targets/${T.id}/series?range=${range}&metrics=${shown.map((c) => c[0]).join(',')}`), [T.id, range, shown.length]);
  useEvery(60, reload);
  // the strictest live rule for each metric, drawn as the alert line
  const thr = useMemo(() => { const o = {}; for (const r of d.rules) if (r.enabled && r.kind !== 'baseline' && r.op.startsWith('>') && (o[r.metric] === undefined || r.threshold < o[r.metric])) o[r.metric] = r.threshold; return o; }, [d.rules]);
  return (
    <>
      {adding && <AddEvent targetId={T.id} onDone={() => { setAdding(false); reloadEvents(); }} />}
      <LoadCard id={T.id} range={range} setRange={setRange} meta={meta} events={events} onAddEvent={meta.role !== 'viewer' ? () => setAdding(true) : null} />
      <Stats items={[
        { k: 'RESPONSE', v: fmtM(meta, 'response_ms', L.response_ms), s: 'to connect and run the checks' },
        { k: 'CONNECTIONS', v: L.connections === undefined ? '—' : `${L.server_connections ?? L.connections} of ${I?.maxConnections ?? '?'}`, s: `${L.connections ?? 0} to this database · ${fmtM(meta, 'active_sessions', L.active_sessions)} running a query` },
        pg || L.queries_per_sec === undefined ? { k: 'TRANSACTIONS', v: fmtM(meta, 'tps', L.tps), s: pg ? `${fmtM(meta, 'rows_written_per_sec', L.rows_written_per_sec)} rows written` : 'committed per second' }
          : { k: 'THROUGHPUT', v: fmtM(meta, 'queries_per_sec', L.queries_per_sec), s: L.tps !== undefined && L.tps !== null ? `${fmtM(meta, 'tps', L.tps)} transactions` : T.engine === 'snowflake' ? `${L.queued_queries ?? 0} queued now` : 'queries per second' },
        T.engine === 'snowflake' ? { k: 'CREDITS', v: fmtM(meta, 'credits_per_hour', L.credits_per_hour), s: `in the last full hour · ${L.warehouses_running ?? 0} warehouses running` }
          : { k: 'CACHE HITS', v: fmtM(meta, 'cache_hit_pct', L.cache_hit_pct), s: 'reads served from memory' },
        { k: 'SIZE', v: fmtM(meta, 'db_size_bytes', L.db_size_bytes), s: I ? `${I.role === 'replica' ? 'Replica' : 'Primary'} · ${I.version}` : '' },
      ]} />
      <div className="grid2">
        <AtAGlance d={d} />
        <Capacity id={T.id} />
      </div>
      <Latency id={T.id} />
      <Card title="Over time" sub={<>The shaded band is what’s normal for this database at that hour; red dots fall outside it. A dashed line is a fixed alert rule. <EventLegend events={events} /></>} end={<Tabs label="Period" value={range} onChange={setRange} items={meta.ranges.map((r) => ({ id: r, name: r }))} />}>
        {!s ? <Loading /> : <div className="hx-grid">{shown.map(([m, name]) => (
          <div key={m} className="hx-panel"><div className="hx-panel-head"><strong>{name}</strong><span className="muted">{fmtM(meta, m, L[m])}</span></div>
            <LineChart points={s.series[m]} from={s.from} to={s.to} step={s.step} unit={meta.metrics[m].unit} threshold={thr[m] ?? null} band={s.bands?.[m] || null} events={events} label={name} max={m.endsWith('_pct') && m !== 'xid_age_pct' ? 100 : null} height={140} /></div>))}</div>}
      </Card>
      {!pg && <EnginePanels id={T.id} />}
      {I && <Card title="Server">
        <div className="strata-mini" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>{[['Version', I.versionFull || I.version], ['Role', I.role === 'replica' ? 'Replica (read-only)' : 'Primary'], ['Running since', I.started ? dateTime(I.started) : '—'],
          ...(pg ? [['Max connections', I.maxConnections], ['Shared buffers', I.sharedBuffers], ['WAL archiving', I.archiveMode], ['Top queries', I.pgStatStatements ? 'On (pg_stat_statements)' : 'Off']]
            : [...(I.maxConnections ? [['Max connections', I.maxConnections]] : []), ...(I.edition ? [['Edition', I.edition]] : []), ['Top queries', I.pgStatStatements ? 'On' : 'Off: see the setup script']]),
          ['Waiting on', Object.keys(I.waits || {}).length ? Object.entries(I.waits).map(([k, v]) => `${k} ${v}`).join(', ') : 'Nothing']].map(([k, v]) => <div key={k}><span className="muted">{k}</span><strong style={{ wordBreak: 'break-word' }}>{v}</strong></div>)}</div>
      </Card>}
    </>
  );
}

/** Tables only this engine has: SQL Server files, Oracle tablespaces, Snowflake warehouses… */
function EnginePanels({ id }) {
  const [e] = useDetail(id, 'engine');
  const panels = e?.data?.panels || [];
  if (!panels.length) return null;
  const cell = (u, v) => v === null || v === undefined || v === '' ? '—' : u === 'n' ? Number(v).toLocaleString('en-US', { maximumFractionDigits: 2 }) : u === 'pct' ? `${Number(v).toFixed(1)}%` : u ? fmtUnit(u, Number(v)) : String(v);
  return panels.map((p) => (
    <Card key={p.title} title={p.title} sub={p.sub} end={<Taken at={e.at} />}>
      {p.rows.length ? <div className="table-wrap"><table className="data"><thead><tr>{p.columns.map((c, i) => <th key={c} className={p.units?.[i] ? 'num' : ''}>{c}</th>)}</tr></thead>
        <tbody>{p.rows.map((r, j) => <tr key={j}>{r.map((v, i) => <td key={i} className={p.units?.[i] ? 'num' : ''}>{p.units?.[i] === 'pct' && Number(v) >= 90 ? <span className={`pill ${Number(v) >= 97 ? 'bad' : 'warn'}`}>{cell('pct', v)}</span> : cell(p.units?.[i], v)}</td>)}</tr>)}</tbody></table></div>
        : <p className="muted" style={{ margin: 0 }}>Nothing to show.</p>}
    </Card>));
}

function useDetail(id, kind) {
  const [r, reload, err] = useLoad(() => api.get(`/api/monitor/targets/${id}/detail/${kind}`), [id, kind]);
  useEvery(60, reload);
  return [r, err];
}
const Taken = ({ at }) => <span className="muted">{at ? `As of ${ago(at)}` : ''}</span>;

function Queries({ id }) {
  const [snap] = useDetail(id, 'queries');
  const [r, reload, err] = useLoad(() => api.get(`/api/monitor/targets/${id}/queries`), [id]);
  const [open, setOpen] = useState(null), [by, setBy] = useState('time');
  useEvery(120, reload);
  if (err) return ERR(err);
  if (!r || !snap) return <Loading />;
  const q = snap.data;
  if (q && !q.available) return <Card title="Top queries are off for this database">
    <p style={{ margin: 0 }}>{q.reason === 'preload' ? 'The pg_stat_statements library isn’t loaded on this server. Add it to shared_preload_libraries (most cloud providers have it on already), restart, then create the extension:' : 'The pg_stat_statements library is loaded but the extension isn’t created in this database. Run, as an admin:'}</p>
    <pre className="hx-code">CREATE EXTENSION IF NOT EXISTS pg_stat_statements;</pre></Card>;
  const items = [...r.items].sort((a, b) => by === 'slower' ? (b.slower || 0) - (a.slower || 0) || b.totalMs - a.totalMs : by === 'mean' ? b.meanMs - a.meanMs : by === 'calls' ? b.calls - a.calls : b.totalMs - a.totalMs);
  const ms = (v) => fmtUnit('ms', v);
  return (
    <>
      {r.regressions > 0 && <Notice kind="error"><strong>{r.regressions} {r.regressions === 1 ? 'query is' : 'queries are'} at least twice as slow</strong> as in the week before. They’re flagged below; open one to see when it changed and its plan.</Notice>}
      <Card title="Queries, last 24 hours" sub="Time spent by each query, its trend per call, and how it compares with the week before"
        end={<Tabs label="Sort by" value={by} onChange={setBy} items={[{ id: 'time', name: 'Total time' }, { id: 'slower', name: 'Got slower', count: r.regressions || undefined }, { id: 'mean', name: 'Slowest each' }, { id: 'calls', name: 'Most calls' }]} />}>
        {!items.length ? <p className="empty">Hex builds each query’s history from the second check on. Come back in a few minutes.</p> :
        <div className="table-wrap" style={{ maxHeight: 720 }}><table className="data hx-qtable">
          <thead><tr><th>Query</th><th>Share of time</th><th className="num">Time</th><th className="num">Calls</th><th className="num">Each</th><th>Trend, each call</th><th>Change</th></tr></thead>
          <tbody>{items.map((x) => [
            <tr key={x.id} className={open === x.id ? 'open' : ''} onClick={() => setOpen(open === x.id ? null : x.id)} style={{ cursor: 'pointer' }}>
              <td style={{ maxWidth: 380 }}><code className="hx-sql">{x.query}</code></td>
              <td style={{ width: 130 }}><span className="hx-share"><span style={{ width: `${Math.max(2, x.share * 100)}%` }} /></span><span className="hx-sharen">{Math.round(x.share * 100)}%</span></td>
              <td className="num">{ms(x.totalMs)}</td><td className="num">{x.calls.toLocaleString('en-US')}</td><td className="num">{ms(x.meanMs)}</td>
              <td><Spark values={x.spark} width={110} height={26} label="Time per call, hourly, last 24 hours" /></td>
              <td>{x.slower ? <span className="pill bad" title={`${ms(x.before)} each in the week before`}>{x.slower.toFixed(1)}× slower</span> : x.isNew ? <span className="pill info">New</span> : x.before ? <span className="muted">{ms(x.before)} before</span> : <span className="muted">—</span>}</td>
            </tr>,
            open === x.id && <tr key={x.id + ':d'} className="hx-qdetail"><td colSpan={7}><QueryDetail id={id} q={x} /></td></tr>,
          ])}</tbody></table></div>}
        <span className="muted" style={{ fontSize: 12 }}>Select a query for its history and plan. PostgreSQL replaces values with $1, $2…, so no data shows here. “Got slower” means at least twice the time per call of the week before, over 20 calls or more.</span>
      </Card>
    </>
  );
}

function QueryDetail({ id, q }) {
  const [range, setRange] = useState('24h');
  const [d, reload] = useLoad(() => api.get(`/api/monitor/targets/${id}/queries/${encodeURIComponent(q.id)}?range=${range}`), [id, q.id, range]);
  const [plan, setPlan] = useState(null), [busy, setBusy] = useState(false);
  const getPlan = async () => { setBusy(true); try { const r = await api.post(`/api/monitor/targets/${id}/queries/${encodeURIComponent(q.id)}/plan`); setPlan(r); if (r.ok) reload(); } catch (e) { setPlan({ ok: false, error: e.message }); } setBusy(false); };
  if (!d) return <Loading />;
  const shownPlan = plan?.ok ? plan.plan : d.plan;
  const [adv] = useLoad(() => (shownPlan ? api.get(`/api/monitor/targets/${id}/queries/${encodeURIComponent(q.id)}/advice`) : Promise.resolve(null)), [id, q.id, !!shownPlan, plan?.planAt]);
  return (
    <div className="hx-qd" onClick={(e) => e.stopPropagation()}>
      <div className="hx-qd-head"><Tabs label="Period" value={range} onChange={setRange} items={['24h', '7d', '14d'].map((r) => ({ id: r, name: r }))} />
        <span className="muted">First seen {when(d.firstSeen)} · last ran {dateTime(d.lastSeen)}</span></div>
      <div className="hx-grid">
        {[['meanMs', 'Time per call', 'ms'], ['callsPerMin', 'Calls per minute', 'n'], ['rowsPerCall', 'Rows per call', 'n']].map(([k, name, unit]) => (
          <div className="hx-panel" key={k}><div className="hx-panel-head"><strong>{name}</strong></div>
            <LineChart points={d.series[k]} from={d.from} to={d.to} step={d.step} unit={unit} threshold={k === 'meanMs' && q.before ? q.before : null} label={name} height={130} /></div>))}
      </div>
      {q.before && <span className="muted" style={{ fontSize: 12 }}>The dashed line is this query’s time per call in the week before.</span>}
      <pre className="hx-code" style={{ maxHeight: 220, overflow: 'auto' }}>{d.query}</pre>
      <div className="hx-qd-head"><strong>Execution plan</strong>{d.planAt && <span className="muted">captured {dateTime(plan?.planAt || d.planAt)}</span>}
        <button className="btn small" onClick={getPlan} disabled={busy}>{busy ? 'Asking the database…' : shownPlan ? 'Capture again' : 'Show the plan'}</button></div>
      {plan && !plan.ok && <Notice kind="error">{plan.error}</Notice>}
      {adv?.advice?.length > 0 && <div className="tn-advice"><div className="ag-label">Dex’s reading of the plan</div><DexText text={adv.advice.map((a) => `- ${a}`).join('\n')} />
        {adv.indexes.map((ix) => <div key={ix.sql} className="tabs" style={{ marginTop: 6 }}><code>{ix.sql}</code><FixButton targetId={id} preset={{ kind: 'create_index', params: { table: ix.table, columns: ix.columns }, reason: `Index advisor, for: ${d.query.slice(0, 160)}` }} label="Ask to create it" /></div>)}</div>}
      {shownPlan ? <PlanTree plan={shownPlan} /> : <span className="muted" style={{ fontSize: 12 }}>Hex asks PostgreSQL how it would run this query, without running it. Bars show where the estimated cost is; a big table read in full is flagged.</span>}
    </div>
  );
}

function Sessions({ id }) {
  const [r, err] = useDetail(id, 'sessions');
  const [l] = useDetail(id, 'locks');
  const [f, setF] = useState('active'), [q, setQ] = useState('');
  if (err) return ERR(err);
  if (!r) return <Loading />;
  const items = (r.data?.items || []).filter((s) => (f === 'all' || (f === 'active' ? s.state === 'active' : f === 'idle_tx' ? /transaction/.test(s.state || '') : s.blockedBy.length)) && (!q || JSON.stringify(s).toLowerCase().includes(q.toLowerCase())));
  const L = l?.data;
  const sec = (v) => (v === null || v === undefined ? '—' : fmtUnit('s', v));
  return (
    <>
      {L && (L.blocked.length > 0 ? <Card title="Blocking" sub={`${L.blocked.length} ${L.blocked.length === 1 ? 'session is' : 'sessions are'} waiting on locks`} end={<Taken at={l.at} />}>
        <div className="table-wrap"><table className="data"><thead><tr><th>Holding the lock</th><th>User · app</th><th>State</th><th className="num">Transaction open</th><th className="num">Blocking</th><th>Its last query</th><th><span className="sr-only">Fix</span></th></tr></thead>
          <tbody>{L.blockers.map((b) => <tr key={b.pid}><td><strong className="mono">{b.pid}</strong>{b.root && <span className="pill bad" style={{ marginLeft: 6 }}>Head of the chain</span>}</td><td>{b.user}{b.app ? ` · ${b.app}` : ''}</td><td>{b.state}</td>
            <td className="num">{sec(b.xactSec)}</td><td className="num">{b.blocking}</td><td style={{ maxWidth: 420 }}><code className="hx-sql">{b.query}</code></td>
            <td style={{ whiteSpace: 'nowrap' }}>{b.root && <FixButton targetId={id} preset={{ kind: b.state === 'active' ? 'cancel_query' : 'end_session', params: { pid: b.pid, ...(b.serial ? { serial: b.serial } : {}) }, reason: `Session ${b.pid} (${b.user}${b.app ? ` · ${b.app}` : ''}) is blocking ${b.blocking} sessions.` }} label={b.state === 'active' ? 'Ask to cancel' : 'Ask to end'} />}</td></tr>)}</tbody></table></div>
        <span className="muted" style={{ fontSize: 12 }}>The session at the head of the chain is the one to look at: ending it (pg_terminate_backend) frees everyone behind it. Hex’s monitoring login can’t do that: ask for the fix, and a DBA approves it.</span>
      </Card> : <Notice kind="ok">No session is waiting on another session’s locks.</Notice>)}
      <Card title="Sessions" sub={`${r.data?.total ?? 0} client connections`} end={<span className="tabs"><Taken at={r.at} />
        <Tabs label="Show" value={f} onChange={setF} items={[{ id: 'active', name: 'Running' }, { id: 'idle_tx', name: 'Idle in transaction' }, { id: 'blocked', name: 'Waiting on locks' }, { id: 'all', name: 'All' }]} />
        <input className="input" placeholder="Find" aria-label="Find a session" value={q} onChange={(e) => setQ(e.target.value)} style={{ height: 34, width: 150 }} /></span>}>
        <div className="table-wrap" style={{ maxHeight: 560 }}><table className="data"><thead><tr><th>PID</th><th>User</th><th>App · client</th><th>State</th><th className="num">Query running</th><th className="num">Transaction open</th><th>Waiting on</th><th>Query</th></tr></thead>
          <tbody>{items.map((s) => <tr key={s.pid}><td className="mono">{s.pid}</td><td>{s.user}</td><td>{s.app || '—'}{s.client ? <div className="muted" style={{ fontSize: 12 }}>{s.client}</div> : null}</td>
            <td><span className={`pill ${s.state === 'active' ? 'info' : /transaction/.test(s.state || '') ? 'warn' : 'neutral'}`}>{s.state || '—'}</span></td>
            <td className="num">{s.state === 'active' ? sec(s.querySec) : '—'}</td><td className="num">{sec(s.xactSec)}</td>
            <td>{s.blockedBy.length ? <span className="pill bad">PID {s.blockedBy.join(', ')}</span> : s.wait || '—'}</td><td style={{ maxWidth: 420 }}><code className="hx-sql">{s.query}</code></td></tr>)}
            {!items.length && <tr><td colSpan={8} className="muted">No sessions match.</td></tr>}</tbody></table></div>
      </Card>
    </>
  );
}

function Backups({ id, d, meta }) {
  const [r] = useDetail(id, 'replication');
  const [b] = useDetail(id, 'backups');
  const L = d.latest, rep = r?.data, bk = b?.data, a = bk?.archiver;
  const rec = d.backupRecord;
  const generic = bk?.facts;
  return (
    <>
      <div className="grid2">
        {generic ? <Card title={bk.title || 'Backups'} sub="As the database itself records them" end={<Taken at={b?.at} />}>
          <div className="est-kv">{bk.facts.map((f) => <Fragment key={f.label}><span>{f.label}</span><span>{f.status ? <span className={`pill ${f.status}`}>{f.value}</span> : f.value}</span></Fragment>)}</div>
          {bk.items?.length > 0 && <div className="table-wrap" style={{ marginTop: 10 }}><table className="data"><thead><tr>{bk.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>{bk.items.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{v === null || v === undefined ? '—' : typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? dateTime(v) : String(v)}</td>)}</tr>)}</tbody></table></div>}
        </Card>
        : <Card title="WAL archiving" sub="What point-in-time recovery depends on" end={<Taken at={b?.at} />}>
          {!bk ? <Loading /> : bk.archiveMode === 'off' ? <p style={{ margin: 0 }}>Archiving is <strong>off</strong> on this server. That’s normal on managed services that back up for you (Neon, RDS, Azure, Cloud SQL); check their console for backup status. On your own servers, it means you can only restore to the last full backup.</p>
            : <div className="est-kv">
              <span>Archiving</span><span><span className={`pill ${L.archive_failures > 0 ? 'bad' : 'good'}`}>{L.archive_failures > 0 ? 'Failing' : 'On'}</span></span>
              <span>Last archived</span><span>{a.last_archived_time ? `${ago(a.last_archived_time)} · ${a.last_archived_wal}` : 'Nothing yet'}</span>
              <span>Files archived</span><span>{(a.archived ?? 0).toLocaleString('en-US')}</span>
              <span>Failures</span><span>{a.failed ? `${a.failed} · last ${ago(a.last_failed_time)} (${a.last_failed_wal})` : 'None'}</span>
            </div>}
        </Card>}
        <Card title="Backups and recovery record" sub="From Hex › Backups and recovery">
          {rec ? <div className="est-kv"><span>Status</span><span><span className="pill neutral">{rec.status}</span></span><span>Method</span><span>{rec.backup_method}</span><span>Last backup</span><span>{rec.last_backup}</span>
            <span>RPO target / actual</span><span>{rec.rpo_target_actual}</span><span>RTO target</span><span>{rec.rto_target}</span><span>Last restore test</span><span>{rec.last_restore_test}</span></div>
            : <p className="muted" style={{ margin: 0 }}>{d.estate ? `${d.estate.name} has no row under Backups and recovery yet.` : 'Link this monitored database to a row in Hex › Databases to see its backup record here.'}</p>}
          {rec && <Link className="link" to={`/hex/dbBackups/${rec.id}`}>Open the record →</Link>}
        </Card>
      </div>
      <Card title="Replication" sub={rep ? (rep.role === 'replica' ? 'This server is a replica' : `${rep.standbys.length} ${rep.standbys.length === 1 ? 'replica' : 'replicas'} connected`) : ''} end={<Taken at={r?.at} />}>
        {!rep ? <Loading /> : rep.role === 'replica' ? <div className="est-kv"><span>Behind the primary</span><span><strong>{fmtM(meta, 'replication_lag_sec', L.replication_lag_sec)}</strong></span>
          <span>Receiving from</span><span>{rep.replica?.upstream || '—'} ({rep.replica?.receiver || 'not streaming'})</span><span>Received / replayed</span><span className="mono">{rep.replica?.received} / {rep.replica?.replayed}</span></div>
          : rep.standbys.length ? <div className="table-wrap"><table className="data"><thead><tr><th>Replica</th><th>Address</th><th>State</th><th>Sync</th><th className="num">Write lag</th><th className="num">Replay lag</th><th className="num">Behind</th></tr></thead>
            <tbody>{rep.standbys.map((s, i) => <tr key={i}><td>{s.name || '—'}</td><td>{s.client || '—'}</td><td>{s.state}</td><td>{s.sync_state}</td><td className="num">{fmtUnit('s', s.write_lag ?? 0)}</td><td className="num">{fmtUnit('s', s.replay_lag ?? 0)}</td><td className="num">{fmtUnit('bytes', s.behind_bytes ?? 0)}</td></tr>)}</tbody></table></div>
            : <p className="muted" style={{ margin: 0 }}>No replicas are streaming from this server.</p>}
        {rep?.note && <p className="muted" style={{ margin: '8px 0 0', fontSize: 12 }}>{rep.note}</p>}
        {rep?.slots?.length > 0 && <><strong style={{ fontSize: 13 }}>Replication slots</strong>
          <div className="table-wrap"><table className="data"><thead><tr><th>Slot</th><th>Type</th><th>In use</th><th className="num">WAL held back</th></tr></thead>
            <tbody>{rep.slots.map((s) => <tr key={s.name}><td className="mono">{s.name}</td><td>{s.type}</td><td>{s.active ? <span className="pill good">Yes</span> : <span className="pill warn">No</span>}</td><td className="num">{s.retained_bytes === null ? '—' : fmtUnit('bytes', s.retained_bytes)}</td></tr>)}</tbody></table></div>
          <span className="muted" style={{ fontSize: 12 }}>A slot not in use keeps every WAL file since it stopped; left alone it can fill the disk.</span></>}
      </Card>
    </>
  );
}

function Alerts({ d, dba }) {
  return (
    <div className="grid2">
      <Card title="Incidents" sub="Most recent 30"><IncidentList items={d.incidents} empty="No incidents on this database." /></Card>
      <Card title="Rules that apply" end={<Link className="link" to="/hex/alertRules">{dba ? 'Change rules →' : 'All rules →'}</Link>}>
        <div className="mh-list">{d.rules.map((r) => <div key={r.id} className="mh-item" style={{ opacity: r.enabled ? 1 : 0.55 }}>
          <span className={`mh-dot ${r.severity === 'critical' ? 'bad' : r.severity === 'warning' ? 'warn' : ''}`} aria-hidden="true" />
          <span className="mh-main"><span className="mh-title">{r.name}</span><span className="mh-meta">{r.metricName} {r.op} {r.thresholdText}{r.forSec ? ` for ${fmtUnit('s', r.forSec)}` : ''}{r.targetId ? ' · this database only' : ''}{!r.enabled ? ' · off' : ''}</span></span>
          {r.live > 0 && <span className="pill bad">Firing</span>}</div>)}</div>
      </Card>
    </div>
  );
}

/* ---------- Incidents ---------- */
export function MonitorIncidents({ page }) {
  const { rowId } = useParams();
  return rowId ? <IncidentDetail id={rowId} /> : <IncidentTable page={page} />;
}
function IncidentTable({ page }) {
  const start = new URLSearchParams(window.location.search).get('status') || 'live';
  const [st, setSt] = useState(start);
  const [day, setDay] = useState(null);
  const [r, reload, err] = useLoad(() => api.get(`/api/monitor/incidents?status=${day ? 'all' : st}${day ? `&day=${day}` : ''}`), [st, day]);
  const [cal] = useLoad(() => api.get('/api/monitor/incidents/calendar?days=182'));
  useEvery(30, reload);
  if (err) return ERR(err);
  return (
    <>
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub}><Link className="btn" to="/hex/alertRules">Alert rules</Link></Hero>
      <Card title="Incidents by day" sub="The last 26 weeks. Select a day to list its incidents.">
        {!cal ? <Loading /> : <IncidentCalendar data={cal} picked={day} onPick={setDay} />}
      </Card>
      <Card title={day ? `Incidents on ${new Date(day + 'T12:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}` : 'Incidents'} end={day ? <button className="link" onClick={() => setDay(null)}>Show all</button> : r && <Tabs label="Show" value={st} onChange={setSt} items={[{ id: 'live', name: 'Not resolved', count: r.counts.live }, { id: 'open', name: 'Open', count: r.counts.open },
        { id: 'acknowledged', name: 'Acknowledged', count: r.counts.acknowledged }, { id: 'resolved', name: 'Resolved', count: r.counts.resolved }, { id: 'all', name: 'All' }]} />}>
        {!r ? <Loading /> : <div className="table-wrap" style={{ maxHeight: 680 }}><table className="data">
          <thead><tr><th>Severity</th><th>Incident</th><th>Database</th><th>Status</th><th>Opened</th><th className="num">How long</th><th className="num">Now · worst</th><th>Who</th></tr></thead>
          <tbody>{r.items.map((i) => <tr key={i.id}>
            <td><Pill m={SEV} k={i.severity} /></td><td><Link className="link" to={`/hex/incidents/${i.id}`}>{i.title}</Link></td><td><Link className="link" to={`/hex/monDb/${i.target.id}`}>{i.target.name}</Link></td>
            <td><Pill m={IST} k={i.status} />{i.resolved?.auto && <div className="muted" style={{ fontSize: 12 }}>cleared by itself</div>}</td><td>{dateTime(i.openedAt)}</td>
            <td className="num">{dur(i.openedAt, i.resolved?.at)}</td><td className="num">{i.valueText} · {i.peakText}</td><td>{i.assigned?.name || i.ack?.by || '—'}</td></tr>)}
            {!r.items.length && <tr><td colSpan={8} className="muted">{st === 'live' ? 'Nothing open. Every monitored database is within its alert rules.' : 'None.'}</td></tr>}</tbody></table></div>}
      </Card>
    </>
  );
}

const EV = { opened: 'Opened', acknowledged: 'Acknowledged', assigned: 'Assigned', note: 'Note', resolved: 'Resolved', cleared: 'Cleared by itself', reopened: 'Reopened' };
function IncidentDetail({ id }) {
  const meta = useMeta();
  const [r, reload, err] = useLoad(() => api.get(`/api/monitor/incidents/${id}`), [id]);
  const [note, setNote] = useState(''), [msg, setMsg] = useState(null);
  // from the buttons in Teams, Slack and email: ?ack=1 offers to acknowledge (a click, never by just opening a link), ?dex=1 asks Dex
  const q0 = new URLSearchParams(window.location.search);
  const [fromAlert, setFromAlert] = useState(q0.get('ack') === '1');
  useEffect(() => { if (q0.get('dex') === '1' && r) askDex(`Explain incident ${r.incident.id} (${r.incident.title}) and what to do first`); }, [!!r]); // eslint-disable-line react-hooks/exhaustive-deps
  useEvery(30, reload);
  if (err) return ERR(err);
  if (!r || !meta) return <Loading />;
  const i = r.incident, role = meta.role, canAct = role !== 'viewer', dba = role === 'dba';
  const act = async (path, body) => { setMsg(null); try { await api.post(`/api/monitor/incidents/${i.id}/${path}`, body); setNote(''); reload(); } catch (e) { setMsg(e.message); } };
  const unit = meta.metrics[i.metric]?.unit;
  return (
    <>
      {fromAlert && canAct && i.status === 'open' && <div className="mt-banner on"><Icon name="bell" size={16} /><span>You came from an alert. Acknowledge it so others know you have it?</span>
        <button className="btn primary small" onClick={() => { setFromAlert(false); act('ack', { note: 'Acknowledged from an alert message' }); }}>Acknowledge</button><button className="btn small" onClick={() => setFromAlert(false)}>Not now</button></div>}
      {fromAlert && i.status !== 'open' && <Notice>{i.status === 'resolved' ? 'This incident is already resolved.' : `${i.ack?.by || 'Someone'} already acknowledged it.`}</Notice>}
      <Hero eyebrow={`Hex · Incident ${i.id}`} title={[i.title, '']} sub={i.rule?.note || ''}>
        <Link className="btn" to={`/hex/monDb/${i.target.id}`}><Icon name="pulse" size={16} />{i.target.name}</Link>
        <button className="btn" onClick={() => askDex(`What's wrong on ${i.target.name}?`)}><Icon name="spark" size={16} />Ask Dex</button>
        {canAct && i.status === 'open' && <button className="btn primary" onClick={() => act('ack', { note })}>Acknowledge</button>}
        {dba && i.status !== 'resolved' && <button className="btn" onClick={() => act('resolve', { note })}>Resolve</button>}
      </Hero>
      {msg && <Notice kind="error">{msg}</Notice>}
      <div className="hx-statusbar"><Pill m={SEV} k={i.severity} /><Pill m={IST} k={i.status} />
        <span className="muted">Opened {dateTime(i.openedAt)} · {i.status === 'resolved' ? `lasted ${dur(i.openedAt, i.resolved.at)}, ${i.resolved.auto ? 'cleared by itself' : `resolved by ${i.resolved.by}`}` : `going for ${dur(i.openedAt)}`}</span></div>
      {i.held && <Notice>Held back from notifications: {i.held.reason}, and {i.target.name} depends on it.{i.held.by ? <> See <Link className="link" to={`/hex/incidents/${i.held.by}`}>incident {i.held.by}</Link>.</> : null} If it’s still open once that recovers, Hex sends it as usual.</Notice>}
      {i.problemId && <Notice>Part of <Link className="link" to={`/hex/problems/${i.problemId}`}>problem {i.problemId}</Link>, with the incidents that opened around it and their likely root cause.</Notice>}
      {i.evidence?.text && <section className={`hx-rootcard sev-${i.severity}`}><div className="hx-rootcard-k">WHAT HEX SAW WHEN IT OPENED</div><p>{i.evidence.text}</p>{i.evidence.query && <pre className="hx-code">{i.evidence.query}</pre>}</section>}
      {i.status !== 'resolved' && <RunbookPanel incident={i} canAct={canAct} />}
      <Stats items={[{ k: 'METRIC', v: i.metricName, s: i.rule ? `Rule: ${i.rule.text}` : 'Rule since removed' }, { k: i.status === 'resolved' ? 'LAST READING' : 'NOW', v: i.valueText, s: `Last breaching ${ago(i.lastSeen)}` },
        { k: 'WORST', v: i.peakText, s: i.normalText ? `normal then: ${i.normalText}` : 'while it was open' }, { k: 'WHO HAS IT', v: i.assigned?.name || i.ack?.by || 'No one yet', s: i.ack ? `Acknowledged ${ago(i.ack.at)}` : 'Not acknowledged' }]} />
      <Card title={i.metricName} sub="From an hour before it opened to an hour after it closed">
        <LineChart points={r.points} from={r.from} to={r.to} step={60} unit={unit} threshold={i.kind !== 'baseline' && i.rule && i.rule.op.startsWith('>') ? i.threshold : null} band={i.normal ? [[r.from, i.normal.lo, i.normal.hi], [r.to, i.normal.lo, i.normal.hi]] : null} label={i.metricName} height={200} max={i.metric.endsWith('_pct') && i.metric !== 'xid_age_pct' ? 100 : null} />
      </Card>
      <div className="grid2">
        <Card title="Timeline">
          <ol className="hx-timeline">{r.events.map((e, k) => <li key={k} className={`ev-${e.kind}`}><span className="hx-tl-dot" aria-hidden="true" />
            <span><strong>{EV[e.kind] || e.kind}</strong>{e.who ? ` · ${e.who}` : ' · Hex'}<span className="muted"> · {dateTime(e.at)}</span>{e.text && <div>{e.text}</div>}</span></li>)}</ol>
        </Card>
        {canAct && <Card title="Add to it">
          <Field label="Note"><textarea rows={4} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What you found, what you did, what’s next" /></Field>
          <div className="tabs"><button className="btn small" disabled={!note.trim()} onClick={() => act('note', { text: note })}>Add note</button>
            {dba && <select className="input" aria-label="Assign to" value={i.assigned?.id || ''} onChange={(e) => act('assign', { userId: e.target.value || null })} style={{ height: 32, fontSize: 13 }}>
              <option value="">Not assigned</option>{r.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</div>
          <span className="muted" style={{ fontSize: 12 }}>Acknowledging tells the others someone has it. Resolving closes it now; if the problem is still there, a new incident opens once the rule’s time has passed again.</span>
        </Card>}
      </div>
    </>
  );
}

/* ---------- Alert rules ---------- */
const OPS = { '>': 'above', '>=': 'at or above', '<': 'below', '<=': 'at or below' };
const RULE_SORTS = { severity: 'Severity', name: 'Name', metric: 'Metric', status: 'Status', applies: 'Applies to', wait: 'How long it waits' };
const SEV_RANK = { critical: 0, warning: 1, info: 2 };
const RULE_FILTERS = { q: '', sev: 'all', status: 'all', kind: 'all', group: 'all', scope: 'all', team: 'all', sort: 'severity', dir: 'asc' };
export function MonitorRules({ page }) {
  const meta = useMeta();
  const [rules, reload, err] = useLoad(() => api.get('/api/monitor/rules'));
  const [targets] = useLoad(() => api.get('/api/monitor/targets'));
  const [spaces] = useLoad(() => api.get('/api/spaces'), []);
  const [edit, setEdit] = useState(null), [msg, setMsg] = useState(null);
  // filters and sort are remembered in the address, so a filtered list can be bookmarked or shared
  const [f, setFState] = useState(() => { const u = new URLSearchParams(window.location.search); return Object.fromEntries(Object.entries(RULE_FILTERS).map(([k, v]) => [k, u.get(k) ?? v])); });
  const setF = (p) => setFState((x) => { const n = { ...x, ...p }; const u = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(n)) { if (v === RULE_FILTERS[k]) u.delete(k); else u.set(k, v); } window.history.replaceState(null, '', `${window.location.pathname}${u.toString() ? `?${u}` : ''}`); return n; });
  if (err) return ERR(err);
  if (!rules || !meta) return <Loading />;
  const dba = meta.role === 'dba';
  const save = async (r) => { setMsg(null); try { if (r.id) await api.put(`/api/monitor/rules/${r.id}`, r); else await api.post('/api/monitor/rules', r); setEdit(null); reload(); } catch (e) { setMsg(e.message); } };
  const del = async (r) => { if (!window.confirm(`Remove the rule “${r.name}”? Its incidents stay in the history.`)) return; await api.del(`/api/monitor/rules/${r.id}`); reload(); };
  const teams = spaces?.teams || [];
  const groupOf = (r) => (r.kind === 'logs' ? 'Logs' : meta.metrics[r.metric]?.group || 'Other');
  const appliesTxt = (r) => r.target || (r.engine ? `Every ${meta.engines.find((e) => e.id === r.engine)?.name} database` : 'Every database');
  const statusOf = (r) => (!r.enabled ? 'off' : r.live ? 'firing' : 'quiet');
  const groups = [...new Set(rules.map(groupOf))].sort();
  const engines = [...new Set(rules.filter((r) => r.engine && !r.targetId).map((r) => r.engine))];
  const q = f.q.trim().toLowerCase();
  const shown = rules.filter((r) => (f.sev === 'all' || r.severity === f.sev) && (f.status === 'all' || statusOf(r) === f.status) && (f.kind === 'all' || (r.kind || 'threshold') === f.kind)
    && (f.group === 'all' || groupOf(r) === f.group)
    && (f.scope === 'all' || (f.scope === 'every' ? !r.targetId && !r.engine : f.scope === 'one' ? !!r.targetId : f.scope.startsWith('e:') ? r.engine === f.scope.slice(2) && !r.targetId : String(r.targetId) === f.scope))
    && (f.team === 'all' || (f.team === 'none' ? !r.teamId : r.teamId === f.team))
    && (!q || [r.name, r.note, r.metricName, r.thresholdText, appliesTxt(r), r.options?.q].join(' ').toLowerCase().includes(q)));
  const ST = { firing: 0, quiet: 1, off: 2 };
  const key = { severity: (r) => SEV_RANK[r.severity] ?? 9, name: (r) => r.name.toLowerCase(), metric: (r) => `${groupOf(r)} ${r.metricName || ''}`.toLowerCase(), status: (r) => ST[statusOf(r)], applies: (r) => appliesTxt(r).toLowerCase(), wait: (r) => Number(r.forSec) || 0 }[f.sort] || ((r) => r.name);
  shown.sort((a, b) => { const x = key(a), y = key(b); const c = x < y ? -1 : x > y ? 1 : a.name.localeCompare(b.name); return f.dir === 'desc' ? -c : c; });
  const filtered = Object.entries(RULE_FILTERS).some(([k, v]) => !['sort', 'dir'].includes(k) && f[k] !== v);
  const Th = ({ k, children }) => <th aria-sort={f.sort === k ? (f.dir === 'asc' ? 'ascending' : 'descending') : 'none'}><button className={`rl-sort ${f.sort === k ? 'on' : ''}`} onClick={() => setF(f.sort === k ? { dir: f.dir === 'asc' ? 'desc' : 'asc' } : { sort: k, dir: 'asc' })}>{children}<span aria-hidden="true">{f.sort === k ? (f.dir === 'asc' ? '▲' : '▼') : '↕'}</span></button></th>;
  const count = (fn) => rules.filter(fn).length;
  return (
    <>
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub}>{dba && <button className="btn primary" onClick={() => setEdit({ name: '', metric: 'connections_pct', op: '>', threshold: 80, forSec: 300, severity: 'warning', targetId: null, engine: null, enabled: true, note: '' })}><Icon name="plus" size={16} />Add a rule</button>}</Hero>
      {msg && <Notice kind="error">{msg}</Notice>}
      {edit && <RuleForm r={edit} meta={meta} targets={targets || []} onSave={save} onCancel={() => setEdit(null)} />}
      <Card title="Rules" sub={`${rules.filter((r) => r.enabled).length} on · ${rules.filter((r) => !r.enabled).length} off${rules.some((r) => r.live) ? ` · ${count((r) => r.enabled && r.live)} firing` : ''}`}>
        <div className="rl-bar">
          <div className="rl-search"><Icon name="search" size={15} /><input value={f.q} onChange={(e) => setF({ q: e.target.value })} placeholder="Search rules, notes, metrics, log searches" aria-label="Search rules" />{f.q && <button className="rl-x" onClick={() => setF({ q: '' })} aria-label="Clear the search">×</button>}</div>
          <div className="rl-chips" role="group" aria-label="Severity">{[['all', 'All'], ['critical', 'Critical'], ['warning', 'Warning'], ['info', 'Info']].map(([k, n]) => <button key={k} className={`kr-chip ${f.sev === k ? 'on' : ''}`} onClick={() => setF({ sev: k })}>{n} <span>{k === 'all' ? rules.length : count((r) => r.severity === k)}</span></button>)}</div>
          <div className="rl-chips" role="group" aria-label="Status">{[['all', 'Any status'], ['firing', 'Firing'], ['quiet', 'Quiet'], ['off', 'Off']].map(([k, n]) => <button key={k} className={`kr-chip ${f.status === k ? 'on' : ''}`} onClick={() => setF({ status: k })}>{n}{k !== 'all' && <span>{count((r) => statusOf(r) === k)}</span>}</button>)}</div>
        </div>
        <div className="rl-bar rl-selects">
          <label>Metric area<select value={f.group} onChange={(e) => setF({ group: e.target.value })}><option value="all">All areas</option>{groups.map((g) => <option key={g} value={g}>{g} ({count((r) => groupOf(r) === g)})</option>)}</select></label>
          <label>Compares with<select value={f.kind} onChange={(e) => setF({ kind: e.target.value })}><option value="all">Anything</option><option value="threshold">A fixed value</option><option value="baseline">What’s normal (learned)</option><option value="logs">Log searches</option></select></label>
          <label>Applies to<select value={f.scope} onChange={(e) => setF({ scope: e.target.value })}><option value="all">Any</option><option value="every">Every database</option>{engines.map((e) => <option key={e} value={`e:${e}`}>Every {meta.engines.find((x) => x.id === e)?.name} database</option>)}<option value="one">One database</option>
            {(targets || []).filter((t) => rules.some((r) => r.targetId === t.id)).map((t) => <option key={t.id} value={String(t.id)}>Only {t.name}</option>)}</select></label>
          {teams.length > 0 && <label>Team<select value={f.team} onChange={(e) => setF({ team: e.target.value })}><option value="all">Any</option><option value="none">Everyone’s</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>}
          <label>Sort by<select value={f.sort} onChange={(e) => setF({ sort: e.target.value })}>{Object.entries(RULE_SORTS).map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></label>
          <button className="btn small" onClick={() => setF({ dir: f.dir === 'asc' ? 'desc' : 'asc' })} aria-label="Reverse the order">{f.dir === 'asc' ? '▲ Ascending' : '▼ Descending'}</button>
          <span className="rl-count muted">Showing {shown.length} of {rules.length}</span>
          {filtered && <button className="btn small" onClick={() => setF({ ...RULE_FILTERS, sort: f.sort, dir: f.dir })}>Clear filters</button>}
        </div>
        <div className="table-wrap"><table className="data"><thead><tr><Th k="severity">Severity</Th><Th k="name">Rule</Th><Th k="metric">When</Th><Th k="applies">Applies to</Th><Th k="status">Now</Th>{dba && <th />}</tr></thead>
          <tbody>{shown.map((r) => <tr key={r.id} style={{ opacity: r.enabled ? 1 : 0.55 }}>
            <td><Pill m={SEV} k={r.severity} /></td><td><strong>{r.name}</strong>{r.note && <div className="muted" style={{ fontSize: 12, maxWidth: 360 }}>{r.note}</div>}<div className="rl-area">{groupOf(r)}</div></td>
            <td>{r.kind === 'logs' ? <>More than <strong>{r.thresholdText}</strong> log lines matching <code>{r.options?.q}</code> in {Math.round((r.options?.windowSec || 300) / 60)} min</> : r.kind === 'baseline' ? <>{r.metricName} <strong>{r.op.startsWith('>') ? 'above' : 'below'} normal</strong> <span className="pill info" title="Compared with what Hex has learned is normal for each database at that hour of the week">learned</span>{r.op.startsWith('>') && r.threshold > 0 ? ` and over ${r.thresholdText}` : ''}</> : <>{r.metricName} {OPS[r.op]} <strong>{r.thresholdText}</strong></>}{r.forSec ? ` for ${fmtUnit('s', r.forSec)}` : ', straight away'}</td>
            <td>{appliesTxt(r)}</td>
            <td>{!r.enabled ? <span className="pill neutral">Off</span> : r.live ? <Link to="/hex/incidents" className="pill bad">Firing on {r.live}</Link> : <span className="pill good">Quiet</span>}</td>
            {dba && <td style={{ whiteSpace: 'nowrap' }}><button className="btn small" onClick={() => setEdit(r)}>Change</button> <button className="btn small" onClick={() => save({ ...r, enabled: !r.enabled })}>{r.enabled ? 'Turn off' : 'Turn on'}</button> <button className="btn small danger" onClick={() => del(r)}>Remove</button></td>}</tr>)}
            {!shown.length && <tr><td colSpan={dba ? 6 : 5} className="muted" style={{ padding: 18 }}>No rules match. <button className="link" onClick={() => setF({ ...RULE_FILTERS, sort: f.sort, dir: f.dir })}>Clear the filters</button></td></tr>}</tbody></table></div>
      </Card>
    </>
  );
}

function RuleForm({ r: start, meta, targets, onSave, onCancel }) {
  const [r, setR] = useState(start);
  const set = (k) => (e) => setR({ ...r, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const m = meta.metrics[r.metric];
  const groups = [...new Set(Object.values(meta.metrics).map((x) => x.group))];
  const [spaces] = useLoad(() => api.get('/api/spaces'), []);
  const logs = r.kind === 'logs';
  return (
    <Card title={r.id ? `Change “${start.name}”` : 'New alert rule'}>
      <div className="hx-form">
        <Field label="Name"><input value={r.name} onChange={set('name')} placeholder="e.g. Connections nearly full" /></Field>
        {!logs && <Field label="Metric" hint={m?.about}><select value={r.metric} onChange={set('metric')}>{groups.map((g) => <optgroup key={g} label={g}>{Object.entries(meta.metrics).filter(([, x]) => x.group === g).map(([k, x]) => <option key={k} value={k}>{x.name}</option>)}</optgroup>)}</select></Field>}
        <Field label="Compare with" hint={r.kind === 'baseline' ? 'What Hex has learned is normal for each database at that hour of the week' : logs ? 'How many log lines match a search, over a window' : 'A number you choose'}>
          <select value={r.kind || 'threshold'} onChange={(e) => setR({ ...r, kind: e.target.value, ...(e.target.value === 'logs' ? { metric: 'log_matches', op: '>', options: { q: r.options?.q || '', windowSec: r.options?.windowSec || 300 } } : r.metric === 'log_matches' ? { metric: 'up' } : {}) })}><option value="threshold">A fixed value</option><option value="baseline">What’s normal (learned)</option><option value="logs">Matching log lines (a search)</option></select></Field>
        {logs ? <>
          <Field label="Search" hint={'Like the search box: words, "phrases", -word, level:ERROR, user:, app:'}><input value={r.options?.q || ''} onChange={(e) => setR({ ...r, options: { ...r.options, q: e.target.value } })} placeholder={'level:FATAL "authentication failed"'} /></Field>
          <Field label="More than (lines)"><input type="number" min="0" value={r.threshold} onChange={set('threshold')} /></Field>
          <Field label="Within (minutes)"><input type="number" min="1" max="1440" value={Math.round((r.options?.windowSec || 300) / 60)} onChange={(e) => setR({ ...r, options: { ...r.options, windowSec: Number(e.target.value) * 60 } })} /></Field>
        </> : r.kind === 'baseline' ? <>
          <Field label="Alert when it’s unusually"><select value={r.op.startsWith('<') ? '<' : '>'} onChange={set('op')}><option value=">">high</option><option value="<">low</option></select></Field>
          <Field label="Sensitivity" hint="How far from normal, in standard deviations"><select value={r.sensitivity ?? 3} onChange={set('sensitivity')}><option value={2}>High: small changes</option><option value={3}>Normal</option><option value={4}>Low: only big changes</option></select></Field>
          <Field label="Ignore readings under" hint="So tiny values never alert"><input type="number" step="any" value={r.threshold} onChange={set('threshold')} /></Field>
        </> : <>
        <Field label="Is"><select value={r.op} onChange={set('op')}>{Object.entries(OPS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        <Field label={`Threshold${m?.unit && !['n', 'bool'].includes(m.unit) ? ` (${{ ms: 'milliseconds', s: 'seconds', pct: '%', bytes: 'bytes', bytes_rate: 'bytes a second', rate: 'per second' }[m.unit]})` : ''}`} hint={`= ${fmtUnit(m?.unit, Number(r.threshold))}`}><input type="number" step="any" value={r.threshold} onChange={set('threshold')} /></Field>
        </>}
        <Field label="For at least (seconds)" hint={Number(r.forSec) ? `= ${fmtUnit('s', Number(r.forSec))}` : '0 opens an incident on the first reading'}><input type="number" min="0" value={r.forSec} onChange={set('forSec')} /></Field>
        <Field label="Severity"><select value={r.severity} onChange={set('severity')}><option value="critical">Critical</option><option value="warning">Warning</option><option value="info">Info</option></select></Field>
        <Field label="Applies to"><select value={r.targetId || (r.engine ? 'e:' + r.engine : '')} onChange={(e) => { const v = e.target.value; setR({ ...r, targetId: /^\d+$/.test(v) ? Number(v) : null, engine: v.startsWith('e:') ? v.slice(2) : null }); }}>
          <option value="">Every monitored database</option>{meta.engines.filter((e) => e.ready).map((e) => <option key={e.id} value={'e:' + e.id}>Every {e.name} database</option>)}
          {targets.map((t) => <option key={t.id} value={t.id}>Only {t.name}</option>)}</select></Field>
        <Field label="Note for whoever picks it up"><input value={r.note} onChange={set('note')} placeholder="What it means and what to check first" /></Field>
        <Field label="Team" hint="A team’s rules show in its space"><select value={r.teamId || ''} onChange={(e) => setR({ ...r, teamId: e.target.value || null })}><option value="">Everyone’s</option>{(spaces?.teams || []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
      </div>
      <label className="hx-check"><input type="checkbox" checked={r.enabled} onChange={set('enabled')} /> On</label>
      <div className="tabs"><button className="btn primary" disabled={!r.name.trim()} onClick={() => onSave({ ...r, threshold: Number(r.threshold), forSec: Number(r.forSec) || 0, sensitivity: Number(r.sensitivity ?? 3), kind: r.kind || 'threshold', options: r.options || {} })}>Save rule</button><button className="btn" onClick={onCancel}>Cancel</button></div>
    </Card>
  );
}

/* ---------- Monitored databases ---------- */
const blank = { name: '', estateId: null, engine: 'postgres', mode: 'direct', host: '', port: 5432, dbname: '', username: 'hex_monitor', password: '', ssl: 'prefer', interval: 60, enabled: true };
export function MonitorTargets({ page }) {
  const meta = useMeta();
  const nav = useNavigate();
  const [list, reload, err] = useLoad(() => api.get('/api/monitor/overview'));
  const [agents] = useLoad(() => api.get('/api/monitor/agents'));
  const agentName = (id) => agents?.items.find((a) => a.id === id)?.name;
  const qs = new URLSearchParams(window.location.search);
  const [edit, setEdit] = useState(qs.get('add') ? { ...blank } : null);
  const editId = qs.get('edit');
  useEffect(() => { if (editId && list) { const t = list.targets.find((x) => String(x.id) === editId); if (t) setEdit({ ...t, password: '', estateId: t.estateId }); } }, [editId, list]);
  const [ret, setRet] = useState(null);
  if (err) return ERR(err);
  if (!list || !meta) return <Loading />;
  const dba = meta.role === 'dba';
  const saved = (t) => { setEdit(null); reload(); if (t) nav(`/hex/monDb/${t.id}`); };
  return (
    <>
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub}>{dba && !edit && <button className="btn primary" onClick={() => setEdit({ ...blank })}><Icon name="plus" size={16} />Monitor a database</button>}</Hero>
      {meta.keySource === 'database' && <Notice>Database passwords are encrypted with a key Hex keeps in its own database. For proper protection, set <code>MONITOR_KEY</code> on the server to 32 random bytes (for example <code>openssl rand -hex 32</code>) <em>before</em> adding databases; passwords saved under the old key need entering again.</Notice>}
      {edit && dba && <TargetForm start={edit} meta={meta} onDone={saved} onCancel={() => { setEdit(null); nav('/hex/monTargets', { replace: true }); }} />}
      <Card title="Databases Hex watches" sub={`${list.targets.length} in all`}>
        <div className="table-wrap"><table className="data"><thead><tr><th>Database</th><th>Engine</th><th>Connects to</th><th>Every</th><th>Status</th><th>Last check</th>{dba && <th />}</tr></thead>
          <tbody>{list.targets.map((t) => <tr key={t.id}>
            <td><Link className="link" to={`/hex/monDb/${t.id}`}><strong>{t.name}</strong></Link>{t.estate && <div className="muted" style={{ fontSize: 12 }}>Estate: {t.estate.name}</div>}</td>
            <td>{meta.engines.find((e) => e.id === t.engine)?.name}</td><td className="mono" style={{ fontSize: 12.5 }}>{t.agentId ? <Link className="link" to={`/hex/monAgents?id=${t.agentId}`}>Through {agentName(t.agentId) || 'a Hex agent'}{t.sample ? ' (sample)' : ''}</Link> : t.sample ? 'Simulated sample data' : t.mode === 'agent' ? 'Through a Hex agent (none chosen)' : `${t.username}@${t.host}:${t.port || ''}/${t.dbname}`}</td>
            <td>{t.interval >= 60 ? `${t.interval / 60} min` : `${t.interval} s`}</td><td><Pill m={STATUS} k={t.status} />{t.status === 'down' && <div className="hx-err" style={{ fontSize: 12, maxWidth: 280 }}>{t.lastError}</div>}</td>
            <td>{ago(t.lastPoll)}</td>
            {dba && <td style={{ whiteSpace: 'nowrap' }}>{t.sample ? <span className="pill neutral">Sample</span> : <button className="btn small" onClick={() => { setEdit({ ...t, password: '' }); window.scrollTo(0, 0); }}>Change</button>}</td>}</tr>)}
            {!list.targets.length && <tr><td colSpan={7} className="muted">Nothing monitored yet.</td></tr>}</tbody></table></div>
      </Card>
      {meta.keySource && <SampleCard meta={meta} onChange={reload} />}
      {meta.keySource && <Card title="Keeping readings">
        <div className="tabs" style={{ alignItems: 'center' }}><span>Keep every reading for</span>
          <input className="input" type="number" min="1" max="400" style={{ width: 90 }} value={ret ?? meta.settings.retentionDays} onChange={(e) => setRet(e.target.value)} /><span>days</span>
          <button className="btn small" onClick={async () => { await api.put('/api/monitor/settings', { retentionDays: Number(ret ?? meta.settings.retentionDays) }); setRet(null); }}>Save</button></div>
        <span className="muted" style={{ fontSize: 12 }}>A database checked every minute adds about 30,000 readings a day. Resolved incidents are kept for a year.</span>
      </Card>}
    </>
  );
}

/** A second login, allowed to make approved fixes; the monitoring login stays read-only. */
function FixLogin({ t }) {
  const [f, setF] = useState({ username: t.fixUsername || '', password: '' }), [msg, setMsg] = useState(null);
  const save = async () => { try { await api.put(`/api/monitor/targets/${t.id}/fix-login`, { username: f.username, password: f.password || undefined }); setMsg(['ok', f.username ? 'Saved. Approved fixes now run with this login.' : 'Removed. Approved fixes are left to run by hand.']); setF({ ...f, password: '' }); } catch (e) { setMsg(['error', e.message]); } };
  return (
    <details className="fx-login"><summary>Fix login (optional){t.fixUsername ? `: ${t.fixUsername}` : ''}</summary>
      <p className="muted" style={{ fontSize: 13 }}>Used only to run fixes a DBA has approved (cancel a query, vacuum, create an index…). Without one, approved fixes are left for someone to run by hand. Give it only the rights those fixes need.</p>
      <div className="hx-form"><Field label="Login"><input value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoComplete="off" /></Field>
        <Field label="Password" hint={t.fixUsername ? 'Leave empty to keep the saved one' : 'Encrypted when saved'}><input type="password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" /></Field></div>
      {msg && <Notice kind={msg[0]}>{msg[1]}</Notice>}
      <button className="btn small" onClick={save}>Save the fix login</button>
    </details>
  );
}

function TargetForm({ start, meta, onDone, onCancel }) {
  const [t, setT] = useState(start);
  const [test, setTest] = useState(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState(null);
  const [agents] = useLoad(() => api.get('/api/monitor/agents'));
  const viaAgent = t.mode === 'agent';
  const [sql] = useLoad(() => api.get(`/api/monitor/setup-sql?engine=${meta.engines.find((e) => e.id === t.engine)?.ready ? t.engine : 'postgres'}&db=${encodeURIComponent(t.dbname || '')}`), [t.engine, t.dbname]);
  const set = (k) => (e) => setT({ ...t, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const eng = meta.engines.find((e) => e.id === t.engine);
  const L = (k, d) => eng?.labels?.[k] || d;
  const setExtra = (k) => (e) => setT({ ...t, extra: { ...(t.extra || {}), [k]: e.target.value } });
  const body = () => ({ ...t, extra: Object.fromEntries(Object.entries(t.extra || {}).filter(([, v]) => v !== '' && v != null)), port: t.port ? Number(t.port) : null, interval: Number(t.interval), estateId: t.estateId ? Number(t.estateId) : null, password: t.password || undefined, region: t.region || null, storageLimitGb: t.storageLimitGb ? Number(t.storageLimitGb) : null, agentId: viaAgent && t.agentId ? Number(t.agentId) : null });
  const run = async () => { setBusy(true); setTest(null); try { setTest(await api.post('/api/monitor/test', { ...body(), id: t.id })); } catch (e) { setTest({ ok: false, error: e.message }); } setBusy(false); };
  const save = async () => { setBusy(true); setMsg(null); try { const r = t.id ? await api.put(`/api/monitor/targets/${t.id}`, body()) : await api.post('/api/monitor/targets', body()); onDone(r); } catch (e) { setMsg(e.message); } setBusy(false); };
  const del = async () => { if (!window.confirm(`Stop monitoring ${t.name}? Its readings and incidents are removed.`)) return; await api.del(`/api/monitor/targets/${t.id}`); onDone(null); };
  const pickEstate = (e) => { const id = e.target.value, row = meta.estate.find((x) => String(x.id) === id); setT({ ...t, estateId: id || null, name: t.name || row?.database || '', dbname: t.dbname || '' }); };
  return (
    <div className="grid2" style={{ alignItems: 'start' }}>
      <Card title={t.id ? `Change ${start.name}` : 'Monitor a database'}>
        <div className="hx-form">
          <Field label="In the estate as" hint="Links its live status to the estate map and its backup record"><select value={t.estateId || ''} onChange={pickEstate}><option value="">Not linked</option>{meta.estate.map((e) => <option key={e.id} value={e.id}>{e.database} · {e.platform}</option>)}</select></Field>
          <Field label="Name in Hex"><input value={t.name} onChange={set('name')} /></Field>
          <Field label="Engine"><select value={t.engine} onChange={(e) => { const x = meta.engines.find((y) => y.id === e.target.value); setT({ ...t, engine: x.id, port: x.port }); }}>
            {meta.engines.map((e) => <option key={e.id} value={e.id}>{e.name}{e.ready ? '' : ' (coming)'}</option>)}</select></Field>
          {t.engine === 'snowflake' && <Notice>Hex reads warehouse queues every check without waking a warehouse. Query history, credits and storage need one, so it reads them every 15 minutes on the warehouse you name, about 4 minutes of an X-Small warehouse an hour.</Notice>}
          <Field label="Connect" hint={viaAgent ? 'An agent inside the database’s network checks it and sends the readings' : 'Hex connects to the database itself'}><select value={t.mode} onChange={set('mode')}><option value="direct">Directly from Hex</option><option value="agent">Through a Hex agent</option></select></Field>
          {viaAgent && <Field label="Agent" hint={agents?.items.length ? 'Or leave unchosen: the first agent whose config names this database takes it on' : 'Add one under Hex agents first'}><select value={t.agentId || ''} onChange={set('agentId')}><option value="">Whichever agent names it</option>{agents?.items.filter((a) => !a.sample).map((a) => <option key={a.id} value={a.id}>{a.name}{a.hostname ? ` · ${a.hostname}` : ''}</option>)}</select></Field>}
          {!viaAgent && <>
          <Field label={L('host', 'Host')} hint={eng?.keyAuth ? 'As in its URL: myorg-myaccount, or a locator like xy12345.east-us-2.azure' : 'Must be reachable from where Hex runs'}><input value={t.host} onChange={set('host')} placeholder={eng?.keyAuth ? 'myorg-myaccount' : t.engine === 'mongodb' ? 'db1.example.com, db2.example.com' : 'db.example.com'} /></Field>
          {!eng?.noPort && <Field label="Port"><input type="number" value={t.port || ''} onChange={set('port')} /></Field>}
          <Field label={L('dbname', 'Database')}><input value={t.dbname} onChange={set('dbname')} /></Field>
          <Field label={L('username', 'Login')}><input value={t.username} onChange={set('username')} autoComplete="off" /></Field>
          {eng?.keyAuth
            ? <Field label={L('password', 'Password')} hint={t.id && t.hasPassword ? 'Leave empty to keep the saved key' : 'Paste the whole .p8 file. Encrypted when saved; never shown again'}><textarea rows={4} value={t.password} onChange={set('password')} placeholder="-----BEGIN PRIVATE KEY-----" spellCheck={false} style={{ fontFamily: 'var(--mono, monospace)', fontSize: 12 }} /></Field>
            : <Field label="Password" hint={t.id && t.hasPassword ? 'Leave empty to keep the saved one' : 'Encrypted when saved; never shown again'}><input type="password" value={t.password} onChange={set('password')} autoComplete="new-password" /></Field>}
          {(eng?.extra || []).map((x) => <Field key={x.key} label={x.label}><input value={t.extra?.[x.key] || ''} onChange={setExtra(x.key)} placeholder={x.placeholder} /></Field>)}
          {!eng?.keyAuth && <Field label="Encryption (TLS)"><select value={t.ssl} onChange={set('ssl')}><option value="prefer">Use if the server offers it</option><option value="require">Require</option><option value="verify">Require and verify the certificate</option><option value="disable">Off</option></select></Field>}
          </>}
          <Field label="Region" hint="Where it runs, for regional holiday freezes"><select value={t.region || ''} onChange={set('region')}><option value="">Not set (every regional freeze applies)</option>
            {[['US', 'United States'], ['CA', 'Canada'], ['MX', 'Mexico'], ['GB', 'United Kingdom'], ['DE', 'Germany'], ['FR', 'France'], ['IN', 'India']].map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></Field>
          <Field label="Storage limit (GB)" hint="Its disk or plan size, for the storage forecast"><input type="number" min="0" step="any" value={t.storageLimitGb ?? ''} onChange={set('storageLimitGb')} /></Field>
          <Field label="Check every"><select value={t.interval} onChange={set('interval')}>{[15, 30, 60, 120, 300, 600, 900].map((s) => <option key={s} value={s}>{s >= 60 ? `${s / 60} min` : `${s} s`}</option>)}</select></Field>
        </div>
        <label className="hx-check"><input type="checkbox" checked={t.enabled} onChange={set('enabled')} /> Checking is on</label>
        {t.id && !viaAgent && !['mongodb', 'snowflake'].includes(t.engine) && <FixLogin t={t} />}
        {!eng?.ready && <Notice>{eng?.name} monitoring is coming in a later release. You can add it now; Hex will start checking once it’s built.</Notice>}
        {test && <Notice kind={test.ok ? 'ok' : 'error'}>{test.ok ? `Connected in ${test.took} ms · ${test.version} · ${test.role}${test.topQueries ? ' · top queries on' : ' · top queries off (see the setup script)'}` : `Couldn’t connect: ${test.error}`}</Notice>}
        {msg && <Notice kind="error">{msg}</Notice>}
        <div className="tabs">{!viaAgent && <button className="btn" onClick={run} disabled={busy || !eng?.ready || !t.host}>{busy ? 'Working…' : 'Test connection'}</button>}
          <button className="btn primary" onClick={save} disabled={busy || !t.name.trim()}>{t.id ? 'Save changes' : 'Save and start checking'}</button><button className="btn" onClick={onCancel}>Cancel</button>
          {t.id && <button className="btn danger" onClick={del} style={{ marginLeft: 'auto' }}>Stop monitoring</button>}</div>
      </Card>
      <Card title="First, create the monitoring login" sub="Run once on the database, as an admin">
        {viaAgent && <Notice>With an agent, the login and its password go in the agent’s <code>hex-agent.json</code> on its own machine, never in Hex. Use <strong>{t.name || 'this database’s name in Hex'}</strong> as its <code>target</code> there.</Notice>}
        {sql ? <><pre className="hx-code">{sql.sql}</pre><div><button className="btn small" onClick={() => navigator.clipboard?.writeText(sql.sql)}><Icon name="copy" size={14} />Copy</button></div></> : <Loading />}
        <span className="muted" style={{ fontSize: 12 }}>The login can read statistics only: it can’t see table data, change anything or end sessions. {viaAgent ? 'Allow the agent’s machine through the database firewall.' : 'Allow Hex’s address through the database firewall.'}</span>
      </Card>
    </div>
  );
}

/* ---------- Inteli-Board: what there is to check on this database, from everywhere Hex looks ---------- */
const SEVS = [['critical', 'Critical', 'alert'], ['warning', 'Warning', 'clock'], ['info', 'Information', 'spark']];
function IntelStrip({ intel, pick }) {
  return (
    <div className="ib-strip">
      {SEVS.map(([k, n, icon]) => <button key={k} type="button" className={`ib-count ${k} ${intel.counts[k] ? '' : 'zero'}`} onClick={() => pick(k)} aria-label={`${intel.counts[k]} ${n.toLowerCase()} items: show them`}>
        <Icon name={icon} size={18} /><span>{n}</span><b>{intel.counts[k]}</b></button>)}
      <div className="ib-who">
        {intel.team && <span><Icon name="users" size={14} />Owned by <b>{intel.team}</b></span>}
        {intel.onCall && <span><Icon name="user" size={14} />On call: <b>{intel.onCall.name}</b> <span className="muted">({intel.onCall.schedule})</span></span>}
        {intel.slo && <span><Icon name="target" size={14} />SLO <b>{{ healthy: 'healthy', at_risk: 'at risk', exhausted: 'missed', no_data: 'no data yet' }[intel.slo.status]}</b> <span className="muted">({intel.slo.tier})</span></span>}
      </div>
    </div>
  );
}
function ItemsToCheck({ intel, sev, setSev }) {
  const [all, setAll] = useState(false);
  const list = intel.items.filter((x) => !sev || x.sev === sev);
  const shown = all ? list : list.slice(0, 8);
  const areas = [...new Set(list.map((x) => x.area))];
  return (
    <Card id="items-to-check" title="Items to check" sub={intel.items.length ? `${intel.items.length} in all, most serious first: ${areas.slice(0, 6).join(', ').toLowerCase()}${areas.length > 6 ? '…' : ''}` : 'Nothing needs attention: no open alerts, nothing expiring, data on time, jobs and checks passing.'}
      end={<Tabs label="Severity" value={sev || 'all'} onChange={(v) => setSev(v === 'all' ? null : v)} items={[{ id: 'all', name: 'All', count: intel.items.length }, ...SEVS.map(([k, n]) => ({ id: k, name: n, count: intel.counts[k] }))]} />}>
      {list.length > 0 && <ul className="ib-list">{shown.map((x, i) => (
        <li key={i} className={x.sev}>
          <span className="ib-sev" aria-label={x.sev}><Icon name={SEVS.find((s) => s[0] === x.sev)[2]} size={15} /></span>
          <span className="ib-area">{x.area}</span>
          <span className="ib-main">{x.link ? <Link className="link" to={x.link}>{x.title}</Link> : x.title}{x.detail && <span className="muted">{/^Open since |^Starts /.test(x.detail) ? x.detail.replace(/(\d{4}-\d\d-\d\dT[\d:.]+Z)/, (m) => dateTime(m)) : x.detail}</span>}</span>
        </li>))}</ul>}
      {list.length > 8 && <button className="btn small" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${list.length}`}</button>}
    </Card>
  );
}
