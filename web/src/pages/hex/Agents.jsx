// Hex agents: what each one does, whether it's healthy, the server it measures, and the logs it reads.
// Also the Logs tab of a database monitored through an agent.
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, Field, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { dateTime, when } from '../../format.js';
import { LineChart, LogBars, LogLegend, fmtUnit } from './charts.jsx';

const AST = { online: ['good', 'Online'], offline: ['bad', 'Not reporting'], never: ['neutral', 'Not started yet'], disabled: ['neutral', 'Switched off'] };
const LED = { online: 'ok', offline: 'down', never: 'unknown', disabled: 'paused' };
const ago = (v) => { if (!v) return 'never'; const s = (Date.now() - new Date(v).getTime()) / 1000; return s < 60 ? 'just now' : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`; };
const every = (s) => (s >= 60 ? `${s / 60 === 1 ? '' : s / 60 + ' '}min${s / 60 === 1 ? 'ute' : 's'}` : `${s} seconds`);
const FMT = { stderr: 'text log', csv: 'CSV log' };
const ACT = { created: 'plus', token: 'key', hello: 'pulse', error: 'alert', config: 'cog', report: 'check', logs: 'list' };
function useEvery(sec, fn) { useEffect(() => { const t = setInterval(fn, sec * 1000); return () => clearInterval(t); }, [sec, fn]); }

/** Plain-language list of what an agent does, from what it last reported and what Hex has assigned to it. */
export function WhatItDoes({ a, full = false, links = true }) {
  const r = a.reported || {}, dbs = r.databases || [], logs = r.logs || [];
  const known = new Set(a.targets.map((t) => t.name));
  if (!dbs.length && !a.lastSeen) return <p className="muted" style={{ margin: 0 }}>It hasn’t started yet, so Hex doesn’t know what it does. Once it connects, its config is listed here.</p>;
  return (
    <ul className="ag-does">
      {dbs.map((d) => {
        const t = a.targets.find((x) => x.name === d.target);
        return <li key={d.target} className={known.has(d.target) ? '' : 'warn'}><Icon name="database" size={15} />
          <span>Checks {t && links ? <Link className="link" to={`/hex/monDb/${t.id}`}>{d.target}</Link> : <strong>{d.target}</strong>} ({d.engine === 'postgres' ? 'PostgreSQL' : d.engine}) every {every(r.interval || 60)}
            {full && known.has(d.target) && ': health, sessions and locks, top queries, replication, WAL archiving and database load'}
            {!known.has(d.target) && <em> · not in Hex, so its readings are dropped. Add it under Monitored databases with this name, connected through a Hex agent.</em>}</span></li>;
      })}
      {r.host !== false && a.lastSeen && <li><Icon name="server" size={15} /><span>Measures its server{a.hostname ? <> <strong>{a.hostname}</strong></> : ''}: CPU, memory, disk and load{full ? ', against the host alert rules' : ''}</span></li>}
      {logs.map((l) => <li key={l.path}><Icon name="file" size={15} /><span>Reads the {FMT[l.format] || l.format} <code>{l.path}</code>{full && ' for errors, warnings and slow statements'}, for {l.target}{!known.has(l.target) && <em> (not in Hex)</em>}</span></li>)}
      {full && <li className="muted"><Icon name="lock" size={15} /><span>Sends readings to Hex over HTTPS with its token. Database passwords stay in its config file and never reach Hex.</span></li>}
    </ul>
  );
}

/* ---------- Hex agents page ---------- */
export function MonitorAgents({ page }) {
  const meta = useLoad(() => api.get('/api/monitor/meta'))[0];
  const [list, reload, err] = useLoad(() => api.get('/api/monitor/agents'));
  const nav = useNavigate();
  const id = new URLSearchParams(window.location.search).get('id');
  const [adding, setAdding] = useState(false), [made, setMade] = useState(null);
  useEvery(30, reload);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!list || !meta) return <Loading />;
  const dba = meta.role === 'dba';
  const A = list.items;
  if (id) return <AgentDetail id={id} dba={dba} onBack={() => { nav('/hex/monAgents'); reload(); }} />;
  const online = A.filter((a) => a.status === 'online').length, dbs = A.reduce((n, a) => n + a.targets.length, 0);
  const lines = A.reduce((n, a) => n + Number(a.stats?.logLines || 0), 0);
  return (
    <>
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub}>
        {dba && <a className="btn" href="/api/monitor/agents/download"><Icon name="download" size={16} />Download the agent</a>}
        {dba && !adding && !made && <button className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" size={16} />Add an agent</button>}
      </Hero>
      {adding && <AddAgent onCancel={() => setAdding(false)} onMade={(r) => { setAdding(false); setMade(r); reload(); }} />}
      {made && <TokenCard title={`${made.agent.name} is ready to start`} token={made.token} config={made.config} onDone={() => setMade(null)} />}
      <Stats items={[
        { k: 'AGENTS ONLINE', v: `${online} of ${A.length}`, s: A.length - online ? `${A.length - online} not reporting or not started` : 'all reporting' },
        { k: 'DATABASES', v: dbs, s: 'checked through agents' },
        { k: 'LOG LINES', v: fmtUnit('n', lines), s: 'errors, warnings and slow statements sent' },
        { k: 'AGENT VERSION', v: list.version, s: A.filter((a) => a.outdated).length ? `${A.filter((a) => a.outdated).length} running an older version` : 'all up to date' },
      ]} />
      {!A.length && <Card title="No agents yet"><p style={{ marginTop: 0 }}>A Hex agent runs inside a network Hex can’t reach. It checks the databases there with logins kept on that machine, measures the server, reads the database logs, and sends it all to Hex over HTTPS. Nothing has to be opened inward.</p>
        {dba ? <div className="tabs"><button className="btn primary" onClick={() => setAdding(true)}>Add an agent</button><a className="btn" href="/api/monitor/agents/download">Download the agent</a></div> : <span className="muted">A DBA can add one.</span>}</Card>}
      <div className="ag-grid">{A.map((a) => (
        <Link key={a.id} to={`/hex/monAgents?id=${a.id}`} className={`ag-card ${a.status}`}>
          <div className="ag-card-head"><span className={`hx-led ${LED[a.status]}`} aria-hidden="true" /><strong>{a.name}</strong><span className={`pill ${AST[a.status][0]}`}>{AST[a.status][1]}</span>
            {a.outdated && <span className="pill warn">Update to {list.version}</span>}{a.sample && <span className="pill neutral">Sample</span>}</div>
          <div className="muted ag-sub">{[a.hostname, a.os, a.version && `agent ${a.version}`].filter(Boolean).join(' · ') || 'Not started yet'}{a.lastSeen ? ` · heard from ${ago(a.lastSeen)}` : ''}</div>
          {a.status === 'online' && a.host?.cpuPct !== undefined && <div className="ag-meters">{[['CPU', a.host.cpuPct], ['Memory', a.host.memPct], ['Disk', a.host.diskPct]].map(([k, v]) => v == null ? null :
            <div key={k} className={v > 90 ? 'hot' : ''}><span>{k}</span><div className="ag-bar"><i style={{ width: `${Math.min(100, v)}%` }} /></div><b>{Math.round(v)}%</b></div>)}</div>}
          <div className="ag-label">What it does</div>
          <WhatItDoes a={a} links={false} />
          {a.note && <div className="muted ag-note">{a.note}</div>}
        </Link>))}</div>
    </>
  );
}

function AddAgent({ onCancel, onMade }) {
  const [f, setF] = useState({ name: '', note: '' }), [busy, setBusy] = useState(false), [msg, setMsg] = useState(null);
  const save = async () => { setBusy(true); setMsg(null); try { onMade(await api.post('/api/monitor/agents', f)); } catch (e) { setMsg(e.message); } setBusy(false); };
  return (
    <Card title="Add an agent" sub="One agent per network or server. It can check many databases.">
      <div className="hx-form">
        <Field label="Name" hint="After where it runs, for example dc1-agent"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus /></Field>
        <Field label="Note" hint="Optional: where it is, who looks after it"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>
      </div>
      {msg && <Notice kind="error">{msg}</Notice>}
      <div className="tabs"><button className="btn primary" onClick={save} disabled={busy || !f.name.trim()}>{busy ? 'Adding…' : 'Add and show its token'}</button><button className="btn" onClick={onCancel}>Cancel</button></div>
    </Card>
  );
}

function TokenCard({ title, token, config, onDone }) {
  const copy = (s) => navigator.clipboard?.writeText(s);
  return (
    <Card title={title} sub="Copy the token now: Hex shows it only once and keeps only a fingerprint of it.">
      <div className="ag-token"><code>{token}</code><button className="btn small" onClick={() => copy(token)}><Icon name="copy" size={14} />Copy</button></div>
      <ol className="ag-steps">
        <li><strong>Download the agent</strong> and put it on a machine that can reach the databases. It needs Node.js 20 or later, or Docker. <a className="link" href="/api/monitor/agents/download">hex-agent.zip</a></li>
        <li><strong>Save this as <code>hex-agent.json</code></strong> beside it. Fill in each database’s connection string and log file. The <code>target</code> must match the database’s name in Hex.
          <pre className="hx-code">{config}</pre><button className="btn small" onClick={() => copy(config)}><Icon name="copy" size={14} />Copy config</button></li>
        <li><strong>In Hex, add each database</strong> under Monitored databases, choosing <em>Connect › Through a Hex agent</em> and this agent.</li>
        <li><strong>Start it:</strong> <code>node src/index.js hex-agent.json</code>, or with Docker as in its README. It appears here as online within a minute.</li>
      </ol>
      <div className="tabs"><button className="btn primary" onClick={onDone}>I’ve copied the token</button></div>
    </Card>
  );
}

function AgentDetail({ id, dba, onBack }) {
  const [a, reload, err] = useLoad(() => api.get(`/api/monitor/agents/${id}`), [id]);
  const [tok, setTok] = useState(null), [edit, setEdit] = useState(null), [msg, setMsg] = useState(null);
  useEvery(30, reload);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!a) return <Loading />;
  const rotate = async () => { if (!window.confirm(`Issue a new token for ${a.name}? The old one stops working at once, so the agent stops reporting until its config has the new token.`)) return; setTok(await api.post(`/api/monitor/agents/${a.id}/token`)); reload(); };
  const toggle = async () => { await api.put(`/api/monitor/agents/${a.id}`, { name: a.name, note: a.note, enabled: !a.enabled }); reload(); };
  const remove = async () => { if (!window.confirm(`Remove ${a.name}? Its token stops working. Its databases stay in Hex but get no new readings until another agent takes them on.`)) return; await api.del(`/api/monitor/agents/${a.id}`); onBack(); };
  const saveEdit = async () => { try { await api.put(`/api/monitor/agents/${a.id}`, { ...edit, enabled: a.enabled }); setEdit(null); reload(); } catch (e) { setMsg(e.message); } };
  const H = a.host || {}, S = a.stats || {}, from = new Date(Date.now() - 86400e3), to = new Date();
  return (
    <>
      <Hero eyebrow="Hex · Hex agents" title={[a.name, '']} sub={a.note || [a.hostname, a.os].filter(Boolean).join(' · ')}>
        <button className="btn" onClick={onBack}><Icon name="back" size={16} />All agents</button>
        {dba && !a.sample && <><button className="btn" onClick={() => setEdit({ name: a.name, note: a.note })}>Rename</button><button className="btn" onClick={rotate}><Icon name="key" size={16} />New token</button>
          <button className="btn" onClick={toggle}>{a.enabled ? 'Switch off' : 'Switch on'}</button><button className="btn danger" onClick={remove}>Remove</button></>}
      </Hero>
      <div className="hx-statusbar">
        <span className={`hx-led big ${LED[a.status]}`} aria-hidden="true" /><span className={`pill ${AST[a.status][0]}`}>{AST[a.status][1]}</span>
        <span className="muted">{a.lastSeen ? `Heard from ${ago(a.lastSeen)}` : 'Hasn’t connected yet'}{a.startedAt ? ` · running since ${dateTime(a.startedAt)}` : ''}{a.ip ? ` · from ${a.ip}` : ''}</span>
        {a.outdated && <span className="pill warn" style={{ marginLeft: 'auto' }}>Version {a.version}: update available</span>}
      </div>
      {a.status === 'offline' && <Notice kind="error">{a.name} hasn’t reported for {ago(a.lastSeen).replace(' ago', '')}. Check that the machine is on, the agent is running, and it can reach Hex over HTTPS. Its databases show as unknown until it’s back.</Notice>}
      {a.sample && <Notice>This is a sample agent: its readings are simulated, so it can’t be changed.</Notice>}
      {edit && <Card title="Rename"><div className="hx-form"><Field label="Name"><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field><Field label="Note"><input value={edit.note} onChange={(e) => setEdit({ ...edit, note: e.target.value })} /></Field></div>
        {msg && <Notice kind="error">{msg}</Notice>}<div className="tabs"><button className="btn primary" onClick={saveEdit}>Save</button><button className="btn" onClick={() => setEdit(null)}>Cancel</button></div></Card>}
      {tok && <TokenCard title={`New token for ${a.name}`} token={tok.token} config={tok.config} onDone={() => setTok(null)} />}
      <div className="grid2" style={{ alignItems: 'start' }}>
        <Card title="What it does" sub="From what it reported when it last started, and what Hex has assigned to it"><WhatItDoes a={a} full /></Card>
        <Card title="The agent">
          <div className="strata-mini" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>{[['Version', a.version || '—'], ['Server', a.hostname || '—'], ['Operating system', a.os || '—'],
            ['CPUs and memory', H.cpus ? `${H.cpus} CPUs · ${fmtUnit('bytes', H.memBytes)}` : '—'], ['Reports sent', fmtUnit('n', S.reports || 0)], ['Log lines sent', fmtUnit('n', S.logLines || 0)],
            ['Failed checks', fmtUnit('n', S.errors || 0)], ['Token', a.tokenHint ? `…${a.tokenHint}` : '—'], ['Added', when(a.createdAt)]].map(([k, v]) => <div key={k}><span className="muted">{k}</span><strong style={{ wordBreak: 'break-word' }}>{v}</strong></div>)}</div>
        </Card>
      </div>
      <Card title="Its databases" sub={`${a.targets.length} assigned${a.logs24h ? ` · ${a.logs24h.errors} log errors in the last 24 hours` : ''}`}>
        <div className="table-wrap"><table className="data"><thead><tr><th>Database</th><th>Status</th><th>Last reading</th><th /></tr></thead>
          <tbody>{a.targets.map((t) => <tr key={t.id}><td><Link className="link" to={`/hex/monDb/${t.id}`}><strong>{t.name}</strong></Link></td><td><span style={{ display: "inline-block", verticalAlign: "middle", marginRight: 4 }} className={`hx-led ${t.state === 'up' ? 'ok' : t.state === 'down' ? 'down' : 'unknown'}`} /> {t.state === 'up' ? 'Up' : t.state === 'down' ? 'Down' : 'Waiting'}</td><td>{ago(t.lastPoll)}</td>
            <td style={{ textAlign: 'right' }}><Link className="btn small" to={`/hex/monDb/${t.id}?tab=logs`}>Logs</Link></td></tr>)}
            {!a.targets.length && <tr><td colSpan={4} className="muted">None yet. Add a database under Monitored databases, connected through this agent, with the same name as in the agent’s config.</td></tr>}</tbody></table></div>
      </Card>
      {a.hostSeries.cpu.length > 0 && <Card title={`Server${a.hostname ? `: ${a.hostname}` : ''}`} sub="The last 24 hours, in 5-minute averages. Dashed lines are the host alert rules.">
        <div className="hx-grid">{[['cpu', 'CPU', 90], ['mem', 'Memory', 95], ['disk', 'Disk used', 90]].map(([k, name, thr]) => (
          <div key={k} className="hx-panel"><div className="hx-panel-head"><strong>{name}</strong><span className="muted">{fmtUnit('pct', a.hostSeries[k].at(-1)?.[1])}</span></div>
            <LineChart points={a.hostSeries[k]} from={from} to={to} step={300} unit="pct" max={100} threshold={thr} label={name} height={130} /></div>))}</div>
      </Card>}
      <Card title="Activity" sub="Starts, problems it ran into, and changes made in Hex">
        <ul className="ag-act">{a.activity.map((x, i) => <li key={i} className={x.kind}><Icon name={ACT[x.kind] || 'pulse'} size={15} /><span>{x.message}</span><time className="muted" dateTime={x.at}>{dateTime(x.at)}</time></li>)}
          {!a.activity.length && <li className="muted">Nothing yet.</li>}</ul>
      </Card>
    </>
  );
}

/* ---------- Logs tab of a database ---------- */
const LV = { ERROR: 'bad', FATAL: 'bad', PANIC: 'bad', WARNING: 'warn', SLOW: 'info', LOG: 'neutral' };
export function LogsTab({ id }) {
  const [range, setRange] = useState('24h'), [level, setLevel] = useState('all'), [q, setQ] = useState(''), [typed, setTyped] = useState(''), [open, setOpen] = useState(null);
  const [L, reload, err] = useLoad(() => api.get(`/api/monitor/targets/${id}/logs?range=${range}&level=${level}&q=${encodeURIComponent(q)}`), [id, range, level, q]);
  useEvery(60, useCallback(reload, [reload]));
  useEffect(() => { const t = setTimeout(() => setQ(typed.trim()), 350); return () => clearTimeout(t); }, [typed]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!L) return <Loading />;
  if (!L.hasAgent) return <Card title="Logs"><p style={{ margin: 0 }}>Hex reads a database’s logs through a Hex agent on its server. This database is checked directly, so there are no logs here. To add them, run an agent on the database server with this database’s log file in its config, and set the database to connect through it.</p></Card>;
  const n = L.series.reduce((a, s) => ({ errors: a.errors + s.errors, warnings: a.warnings + s.warnings, slow: a.slow + s.slow }), { errors: 0, warnings: 0, slow: 0 });
  return (
    <>
      <Card title="Log lines over time" sub={`${n.errors.toLocaleString('en-US')} errors · ${n.warnings.toLocaleString('en-US')} warnings · ${n.slow.toLocaleString('en-US')} slow statements`} end={<Tabs label="Period" value={range} onChange={setRange} items={['1h', '6h', '24h', '7d'].map((r) => ({ id: r, name: r }))} />}>
        <LogBars data={L} />
        <LogLegend />
      </Card>
      <div className="tabs" style={{ alignItems: 'center', margin: '4px 0 12px' }}>
        <Tabs label="Kind" value={level} onChange={setLevel} items={[{ id: 'all', name: 'Everything' }, { id: 'errors', name: 'Errors' }, { id: 'WARNING', name: 'Warnings' }, { id: 'SLOW', name: 'Slow statements' }]} />
        <input className="input" type="search" placeholder="Search messages and details" value={typed} onChange={(e) => setTyped(e.target.value)} style={{ minWidth: 260, marginLeft: 'auto' }} aria-label="Search the log" />
      </div>
      <div className="grid2" style={{ alignItems: 'start', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.4fr)' }}>
        <Card title="Most frequent" sub="Lines that differ only in numbers and quoted values count as one">
          <div className="table-wrap"><table className="data"><thead><tr><th>Message</th><th style={{ textAlign: 'right' }}>Lines</th></tr></thead>
            <tbody>{L.top.map((g) => <tr key={g.level + g.pattern}><td><span className={`pill ${LV[g.level]}`} style={{ marginRight: 6 }}>{g.level === 'SLOW' ? 'Slow' : g.level}</span><span className="mono" style={{ fontSize: 12.5 }} title={g.example}>{g.pattern}</span></td><td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{g.n.toLocaleString('en-US')}</td></tr>)}
              {!L.top.length && <tr><td colSpan={2} className="muted">Nothing in this period.</td></tr>}</tbody></table></div>
        </Card>
        <Card title="Latest lines" sub={L.items.length === 300 ? 'The latest 300' : `${L.items.length} lines`}>
          <ul className="lg-list">{L.items.map((x, i) => (
            <li key={i} className={open === i ? 'open' : ''}>
              <button onClick={() => setOpen(open === i ? null : i)} aria-expanded={open === i}>
                <time className="muted">{new Date(x.at).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' })}</time>
                <span className={`pill ${LV[x.level]}`}>{x.level === 'SLOW' ? fmtUnit('ms', x.durationMs) : x.level}</span>
                <span className="mono lg-msg">{x.message}</span>
              </button>
              {open === i && <div className="lg-more">{(x.user || x.app) && <div className="muted">{[x.user && `User ${x.user}`, x.app && `application ${x.app}`].filter(Boolean).join(' · ')}</div>}{x.detail && <pre className="hx-code">{x.detail.trim()}</pre>}{!x.detail && !x.user && !x.app && <span className="muted">No more detail in the log.</span>}</div>}
            </li>))}
            {!L.items.length && <li className="muted" style={{ padding: 8 }}>No lines match.</li>}</ul>
        </Card>
      </div>
    </>
  );
}
