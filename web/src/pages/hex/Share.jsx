// Govern and share: schema history, compliance reports, cloud cost, team spaces, and mobile push (under Configure).
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, Field, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { when, ago, StackBars } from './Search.jsx';

const useMeta = () => useLoad(() => api.get('/api/monitor/meta'), [])[0];
const CHANGE = { table_added: ['Table added', 'good', '+'], table_dropped: ['Table dropped', 'bad', '−'], column_added: ['Column added', 'good', '+'], column_dropped: ['Column dropped', 'bad', '−'],
  column_changed: ['Column changed', 'warn', '~'], index_added: ['Index added', 'info', '+'], index_dropped: ['Index dropped', 'warn', '−'], index_changed: ['Index changed', 'warn', '~'] };
const money = (v, c = 'USD') => (v === null || v === undefined ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: c, maximumFractionDigits: 0 }).format(v));

// ======================================================================= schema history
export function MonitorSchema({ page }) {
  const [params, setParams] = useSearchParams();
  const [r, , err] = useLoad(() => api.get('/api/schema'), []);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const db = params.get('db');
  const daily = r.daily.map((d) => ({ at: d.d, changes: d.n }));
  return (
    <>
      <Hero eyebrow="Hex · Governance" title={page.title} sub={page.sub} />
      <Stats items={[{ k: 'CHANGES, 30 DAYS', v: r.recent.length, s: `on ${new Set(r.recent.map((x) => x.db)).size} databases` }, { k: 'DATABASES READ', v: r.databases.filter((d) => d.snapshotAt).length, s: `of ${r.databases.length}` },
        { k: 'LATEST', v: r.recent[0] ? ago(r.recent[0].at) : '—', s: r.recent[0] ? `${r.recent[0].db}: ${r.recent[0].object}` : '' }]} />
      <div className="ops-split">
        <nav className="ops-side" aria-label="Databases">
          <button type="button" className={!db ? 'on' : ''} onClick={() => setParams({})}>All databases</button>
          {r.databases.map((d) => <button type="button" key={d.id} className={db === String(d.id) ? 'on' : ''} onClick={() => setParams({ db: d.id })}><span>{d.name}</span>{d.changes30 > 0 && <span className="n">{d.changes30}</span>}</button>)}
        </nav>
        <div className="ops-main">{db ? <SchemaOne id={db} /> : <>
          <Card title="Changes per day" sub="The last 90 days"><StackBars data={daily} keys={['changes']} colours={{ changes: 'var(--c5)' }} height={90} label="Structure changes per day" /></Card>
          <Card title="Recent changes"><ChangeList items={r.recent} showDb pick={(id) => setParams({ db: id })} /></Card>
        </>}</div>
      </div>
    </>
  );
}
function ChangeList({ items, showDb, pick }) {
  if (!items.length) return <p className="muted" style={{ margin: 0 }}>No changes yet. Hex reads each database’s structure once an hour.</p>;
  return <ol className="ops-changes">{items.map((c, i) => <li key={i}><span className={`ops-ch-ic t-${CHANGE[c.kind]?.[1] || 'neutral'}`} aria-hidden="true">{CHANGE[c.kind]?.[2] || '·'}</span>
    <div><div><strong>{CHANGE[c.kind]?.[0] || c.kind}</strong> <code>{c.object}</code>{showDb && <> on <button type="button" className="linkish" onClick={() => pick(c.targetId)}>{c.db}</button></>}</div>
      <div className="muted">{c.detail}{c.detail ? ' · ' : ''}{when(c.at)}</div></div></li>)}</ol>;
}
function SchemaOne({ id }) {
  const [r, , err] = useLoad(() => api.get(`/api/schema/${id}`), [id]);
  const [open, setOpen] = useState(null);
  const [f, setF] = useState('');
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const changed = new Set(r.changes.filter((c) => Date.now() - new Date(c.at) < 30 * 86400e3).map((c) => c.object.split(/[ ·]/)[0].split('.').slice(0, 2).join('.')));
  const tables = r.tables.filter((t) => !f || t.name.toLowerCase().includes(f.toLowerCase()) || t.columns.some((c) => c.name.toLowerCase().includes(f.toLowerCase())));
  return (
    <>
      <Card title={r.target.name} sub={r.at ? `${r.tables.length} tables, read ${ago(r.at)}${r.truncated ? ' (the first 20,000 columns)' : ''}` : 'Not read yet'}>
        <ChangeList items={r.changes.slice(0, 40)} />
      </Card>
      <Card title="Tables" end={<input aria-label="Find a table or column" placeholder="Find a table or column" value={f} onChange={(e) => setF(e.target.value)} />}>
        <ul className="ops-tables">{tables.slice(0, 300).map((t) => <li key={t.name} className={changed.has(t.name) ? 'changed' : ''}>
          <button type="button" className="ops-t-head" aria-expanded={open === t.name} onClick={() => setOpen(open === t.name ? null : t.name)}><code>{t.name}</code><span className="muted">{t.columns.length} columns · {t.indexes.length} indexes</span>{changed.has(t.name) && <span className="pill warn">Changed this month</span>}</button>
          {open === t.name && <div className="ops-t-body"><table className="data"><tbody>{t.columns.map((c) => <tr key={c.name}><td>{c.name}</td><td className="muted">{c.type}</td></tr>)}</tbody></table>
            {t.indexes.length > 0 && <ul className="ops-list">{t.indexes.map((x) => <li key={x.name}><code>{x.name}</code> <span className="muted">{x.def}</span></li>)}</ul>}</div>}
        </li>)}</ul>
      </Card>
    </>
  );
}

// ======================================================================= compliance
export function MonitorCompliance({ page }) {
  const meta = useMeta();
  const today = new Date().toISOString().slice(0, 10), monthAgo = new Date(Date.now() - 30 * 86400e3).toISOString().slice(0, 10);
  const [p, setP] = useState({ framework: 'SOX', from: monthAgo, to: today });
  const [r, reload, err] = useLoad(() => api.get(`/api/compliance?framework=${p.framework}&from=${p.from}&to=${p.to}`), [p.framework, p.from, p.to]);
  const [targets, reloadT] = useLoad(() => api.get('/api/monitor/targets'), []);
  const [tab, setTab] = useState('privileges');
  const [msg, setMsg] = useState(null);
  if (err) return <Notice kind="error">{err.status === 403 ? 'Compliance reports are for Hex analysts and DBAs.' : err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const R = r.report, dba = meta.role === 'dba';
  const csv = (part) => api.download(`/api/compliance/csv?framework=${p.framework}&from=${p.from}&to=${p.to}&part=${part}`, `hex-${p.framework}-${part}-${p.from}-to-${p.to}.csv`);
  const sign = async () => { const note = window.prompt('Sign off this review. A note for the record (optional):', ''); if (note === null) return; await api.post('/api/compliance/sign', { framework: p.framework, from: p.from, to: p.to, targetIds: R.databases.map((d) => d.id), note }); setMsg('Signed off. It’s kept with the report.'); reload(); };
  const tag = async (t, fw, on) => { await api.put(`/api/monitor/targets/${t.id}/tags`, { tags: on ? [...t.tags, fw] : t.tags.filter((x) => x !== fw) }); reloadT(); reload(); };
  return (
    <>
      <Hero eyebrow="Hex · Governance" title={page.title} sub={page.sub}>
        <select aria-label="Framework" value={p.framework} onChange={(e) => setP({ ...p, framework: e.target.value })}>{Object.entries(r.frameworks).map(([k, v]) => <option key={k} value={k}>{v.name}</option>)}</select>
        <input type="date" aria-label="From" value={p.from} onChange={(e) => setP({ ...p, from: e.target.value })} /><input type="date" aria-label="To" value={p.to} onChange={(e) => setP({ ...p, to: e.target.value })} />
        <button className="btn" onClick={() => window.print()}><Icon name="report" size={16} />Print</button>
      </Hero>
      <Notice kind="ok">{msg}</Notice>
      {!R ? <Card><p className="muted" style={{ margin: 0 }}>No database is tagged {p.framework} yet. Tag the databases in scope below.</p></Card> : <div className="ops-print">
        <Stats items={[{ k: 'IN SCOPE', v: R.databases.length, s: R.databases.map((d) => d.name).join(', ') }, { k: 'PRIVILEGE CHANGES', v: R.summary.privilegeChanges, s: `${R.summary.unreviewed} not reviewed` },
          { k: 'PRIVILEGED ACCOUNTS', v: R.summary.privileged, s: 'superusers and role admins now' }, { k: 'CHANGES APPROVED', v: R.summary.changesApproved, s: `${R.summary.schemaChanges} structure changes · ${R.summary.releases} releases` }]} />
        <Card title={R.findings.length ? `${R.findings.length} ${R.findings.length === 1 ? 'finding' : 'findings'}` : 'No findings'} sub={R.about}
          end={dba && <button className="btn small primary" onClick={sign}><Icon name="approve" size={14} />Sign off this review</button>}>
          {R.findings.length ? <ul className="ops-findings">{R.findings.map((f, i) => <li key={i} className={`f-${f.severity}`}><span className={`pill ${f.severity === 'high' ? 'bad' : 'warn'}`}>{f.severity === 'high' ? 'High' : 'Medium'}</span>{f.text}</li>)}</ul>
            : <p className="muted" style={{ margin: 0 }}>Every privilege change was reviewed, and every change was approved by someone other than the person who asked.</p>}
          {R.reviews.length > 0 && <p className="muted" style={{ margin: 0 }}>Signed off: {R.reviews.map((x) => `${x.from.slice(0, 10)} to ${x.to.slice(0, 10)} by ${x.signer} (${when(x.at)})`).join('; ')}</p>}
        </Card>
        <Tabs label="Section" value={tab} onChange={setTab} items={[{ id: 'privileges', name: 'Privilege changes', count: R.privilegeChanges.length }, { id: 'accounts', name: 'Privileged accounts', count: R.privileged.length },
          { id: 'changes', name: 'Approved changes', count: R.changes.length }, { id: 'schema', name: 'Structure changes', count: R.schema.length }, { id: 'signins', name: 'Sign-in failures', count: R.signIns.length }]} />
        <Card end={['privileges', 'accounts', 'changes', 'schema'].includes(tab) && <button className="btn small" onClick={() => csv(tab)}><Icon name="download" size={14} />CSV</button>}>
          <div className="table-wrap">{{
            privileges: <table className="data"><thead><tr><th>When</th><th>Database</th><th>What</th><th>Reviewed</th></tr></thead><tbody>{R.privilegeChanges.map((x, i) => <tr key={i}><td>{when(x.at)}</td><td>{x.db}</td><td>{x.title}<div className="muted">{x.detail}</div></td><td>{x.reviewedBy ? <span className="pill good">{x.reviewedBy}</span> : <span className="pill bad">Not reviewed</span>}</td></tr>)}</tbody></table>,
            accounts: <table className="data"><thead><tr><th>Database</th><th>Account</th><th>Superuser</th><th>Can create roles</th><th>Can sign in</th></tr></thead><tbody>{R.privileged.map((x, i) => <tr key={i}><td>{x.db}</td><td>{x.name}</td><td>{x.super ? 'Yes' : ''}</td><td>{x.createrole ? 'Yes' : ''}</td><td>{x.canSignIn ? 'Yes' : 'No'}</td></tr>)}</tbody></table>,
            changes: <table className="data"><thead><tr><th>Asked</th><th>Database</th><th>Change</th><th>Asked by</th><th>Approved by</th><th>Status</th></tr></thead><tbody>{R.changes.map((x) => <tr key={x.id}><td>{when(x.askedAt)}</td><td>{x.db}</td><td><code>{x.sql}</code></td><td>{x.askedBy}</td><td>{x.approvedBy ? <span className={`pill ${x.approvedBy === x.askedBy ? 'bad' : 'good'}`}>{x.approvedBy}</span> : '—'}</td><td>{x.status}</td></tr>)}</tbody></table>,
            schema: <table className="data"><thead><tr><th>When</th><th>Database</th><th>Change</th><th>Object</th><th>Detail</th></tr></thead><tbody>{R.schema.map((x, i) => <tr key={i}><td>{when(x.at)}</td><td>{x.db}</td><td>{CHANGE[x.kind]?.[0] || x.kind}</td><td><code>{x.object}</code></td><td className="muted">{x.detail}</td></tr>)}</tbody></table>,
            signins: <table className="data"><thead><tr><th>When</th><th>Database</th><th>What</th></tr></thead><tbody>{R.signIns.map((x, i) => <tr key={i}><td>{when(x.at)}</td><td>{x.db}</td><td>{x.title}<div className="muted">{x.detail}</div></td></tr>)}</tbody></table>,
          }[tab]}</div>
        </Card>
      </div>}
      <Card title="Databases in scope" sub="Tag the databases each framework covers.">
        <div className="table-wrap"><table className="data"><thead><tr><th>Database</th>{Object.keys(r.frameworks).map((k) => <th key={k}>{k}</th>)}</tr></thead>
          <tbody>{(targets || []).map((t) => <tr key={t.id}><td>{t.name}</td>{Object.keys(r.frameworks).map((k) => <td key={k}><input type="checkbox" aria-label={`${t.name}: ${k}`} disabled={!dba} checked={t.tags.includes(k)} onChange={(e) => tag(t, k, e.target.checked)} /></td>)}</tr>)}</tbody></table></div>
      </Card>
    </>
  );
}

// ======================================================================= cloud cost
const SRC = { azure: 'Azure', snowflake: 'Snowflake credits', manual: 'Entered' };
export function MonitorCosts({ page }) {
  const meta = useMeta();
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [r, reload, err] = useLoad(() => api.get(`/api/costs?month=${month}`), [month]);
  const [edit, setEdit] = useState(null);
  const [msg, setMsg] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const dba = meta.role === 'dba';
  const max = Math.max(1, ...r.trend.map((t) => t.amount));
  const months = Array.from({ length: 12 }, (_, i) => { const d = new Date(); d.setUTCDate(15); d.setUTCMonth(d.getUTCMonth() - i); return d.toISOString().slice(0, 7); });
  const items = [...r.items].sort((a, b) => b.total - a.total);
  const save = async (e) => { e.preventDefault(); await api.put(`/api/costs/${edit.id}`, { month, amount: Number(edit.amount), detail: edit.detail }); setEdit(null); reload(); };
  const sync = async () => { try { const x = await api.post('/api/costs/sync'); setMsg(`Updated ${x.updated} from Azure.`); reload(); } catch (e2) { setMsg(e2.message); } };
  return (
    <>
      <Hero eyebrow="Hex · Governance" title={page.title} sub={page.sub}>
        <select aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)}>{months.map((m) => <option key={m} value={m}>{new Date(`${m}-15`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</option>)}</select>
        {dba && r.azure > 0 && <button className="btn" onClick={sync}><Icon name="refresh" size={16} />Update from Azure</button>}
      </Hero>
      <Notice kind="ok">{msg}</Notice>
      <Stats items={[{ k: 'THIS MONTH', v: money(r.total, r.currency), s: month === new Date().toISOString().slice(0, 7) ? 'so far' : '' }, { k: 'POSSIBLE SAVINGS', v: money(r.savings, r.currency), s: 'a month, if the hints are taken' },
        { k: 'DATABASES', v: r.items.filter((i) => i.total).length, s: `with a cost, of ${r.items.length}` }, { k: 'HINTS', v: r.items.reduce((a, i) => a + i.hints.length, 0), s: 'to look at' }]} />
      <div className="grid2">
        <Card title="Month by month">
          <svg className="ops-bars" viewBox="0 0 360 150" role="img" aria-label="Spend per month">{r.trend.map((t, i) => { const h = (t.amount / max) * 110; return <g key={t.month}><rect x={10 + i * (340 / r.trend.length)} y={120 - h} width={340 / r.trend.length - 8} height={h} rx="3" fill={t.month === month ? 'var(--accent)' : 'var(--c1)'}><title>{`${t.month}: ${money(t.amount, r.currency)}`}</title></rect><text x={10 + i * (340 / r.trend.length) + (340 / r.trend.length - 8) / 2} y="140" textAnchor="middle" className="ops-axis">{new Date(`${t.month}-15`).toLocaleDateString('en-US', { month: 'short' })}</text></g>; })}</svg>
        </Card>
        <Card title="Where it goes"><ul className="ops-hbars">{items.filter((i) => i.total).map((i) => <li key={i.id}><span className="ops-hb-label">{i.name}</span><span className="ops-hb-track"><i style={{ width: `${(100 * i.total) / Math.max(1, items[0].total)}%`, background: 'var(--c2)' }} /></span><span className="ops-hb-sub">{money(i.total, r.currency)}</span></li>)}</ul></Card>
      </div>
      <div className="table-wrap"><table className="data"><thead><tr><th>Database</th><th className="num">Cost</th><th className="num">Month before</th><th>CPU, 30 days</th><th>Hints</th><th /></tr></thead>
        <tbody>{items.map((i) => { const cpu = i.usage.cpu_pct || i.usage.host_cpu_pct; return <tr key={i.id}>
          <td><Link className="link" to={`/hex/monDb/${i.id}`}>{i.name}</Link><div className="muted">{i.costs.map((c) => SRC[c.source] || c.source).join(' + ') || 'No cost yet'}</div></td>
          <td className="num">{i.total ? money(i.total, r.currency) : '—'}</td><td className="num">{i.previous !== null ? money(i.previous, r.currency) : '—'}</td>
          <td>{cpu ? <span className="ops-cpu" title={`average ${Math.round(cpu.avg)}%, 95th percentile ${Math.round(cpu.p95)}%`}><span className="ops-cpu-track"><i className="avg" style={{ width: `${cpu.avg}%` }} /><i className="p95" style={{ left: `${Math.min(99, cpu.p95)}%` }} /></span><span className="muted">{Math.round(cpu.avg)}% avg · {Math.round(cpu.p95)}% peak</span></span> : <span className="muted">—</span>}</td>
          <td>{i.hints.map((h, k) => <div key={k} className={`ops-hint h-${h.kind}`}>{h.text}{h.saving ? <strong> Perhaps {money(h.saving, r.currency)} a month.</strong> : null}</div>)}</td>
          <td>{dba && (edit?.id === i.id ? <form className="ops-inline-form" onSubmit={save}><input type="number" min="0" aria-label="Amount" value={edit.amount} onChange={(e) => setEdit({ ...edit, amount: e.target.value })} /><input aria-label="What it covers" placeholder="Licence and host" value={edit.detail} onChange={(e) => setEdit({ ...edit, detail: e.target.value })} /><button className="btn small primary">Save</button></form>
            : <button className="btn small" onClick={() => setEdit({ id: i.id, amount: i.costs.find((c) => c.source === 'manual')?.amount ?? '', detail: i.costs.find((c) => c.source === 'manual')?.detail ?? '' })}>Enter cost</button>)}</td></tr>; })}</tbody></table></div>
      <p className="muted">Azure spend comes from Cost Management for databases found through an Azure cloud account; Snowflake from its credits at {money(r.creditPrice, r.currency)} each; anything else, enter by hand (licences, hosts). Hints use the last 30 days of hourly readings.</p>
    </>
  );
}

// ======================================================================= team spaces
export function MonitorSpaces({ page }) {
  const meta = useMeta();
  const [r, reload, err] = useLoad(() => api.get('/api/spaces'), []);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const admin = meta.keySource !== undefined;
  const go = async (space) => { await api.put('/api/me/space', { space }); window.location.assign('/hex/monitor'); };
  const restrict = async (t) => { if (!t.restricted && !window.confirm(`Restrict ${t.name}? Its members (other than admins) will only see its own ${t.dbs} databases, its rules and its boards.`)) return; await api.put(`/api/spaces/${t.id}`, { restricted: !t.restricted, colour: t.colour, about: t.about }); reload(); };
  return (
    <>
      <Hero eyebrow="Hex · Monitoring setup" title={page.title} sub={page.sub}>{r.space && !r.restricted && <button className="btn" onClick={() => go(null)}>Back to everything</button>}</Hero>
      {r.restricted && <Notice>You’re in a restricted team, so Hex shows you only your team’s databases, rules and dashboards.</Notice>}
      <div className="ops-teams">{r.teams.map((t) => <article key={t.id} className={`ops-team ${r.space === t.id ? 'on' : ''}`} style={{ '--team': t.colour || 'var(--accent)' }}>
        <header><span className="ops-team-dot" /><strong>{t.name}</strong>{t.restricted && <span className="pill warn"><Icon name="lock" size={12} /> Restricted</span>}{r.myTeams.includes(t.id) && <span className="pill info">Yours</span>}</header>
        {t.about && <p className="muted">{t.about}</p>}
        <dl className="ops-team-n"><div><dt>Databases</dt><dd>{t.dbs}</dd></div><div><dt>Alerts</dt><dd className={t.open ? 't-bad' : ''}>{t.open}</dd></div><div><dt>Rules</dt><dd>{t.rules}</dd></div><div><dt>Boards</dt><dd>{t.dashboards}</dd></div><div><dt>People</dt><dd>{t.members}</dd></div></dl>
        <div className="ops-actions">{r.space === t.id ? <span className="pill good">You’re in this space</span> : <button className="btn small primary" onClick={() => go(t.id)}>Switch to this space</button>}
          {admin && <button className="btn small" onClick={() => restrict(t)}>{t.restricted ? 'Stop restricting' : 'Restrict to its own'}</button>}</div>
      </article>)}</div>
      <p className="muted">A team owns databases under Alert routing (owner group). Alert rules and dashboards can belong to a team too.</p>
    </>
  );
}

/** The space switcher in the top bar: shows which team's space you're in, and lets you change it. */
export function SpaceChip() {
  const [r, setR] = useState(null);
  useEffect(() => { api.get('/api/spaces').then(setR).catch(() => {}); }, []);
  if (!r || (!r.space && !r.restricted)) return null;
  const t = r.teams.find((x) => x.id === r.space);
  const name = t?.name || (r.restricted ? r.teams.map((x) => x.name).join(', ') : '');
  return (
    <Link to="/hex/spaces" className="hdr-space" style={{ '--team': t?.colour || 'var(--accent)' }} title={r.restricted ? 'You see only your team’s databases' : 'You’re in a team’s space; choose to see everything'}>
      <span className="ops-team-dot" />{name}{r.restricted && <Icon name="lock" size={12} />}
    </Link>
  );
}

// ======================================================================= mobile push (Configure › Alerts and digest)
const b64 = (s) => { const p = '='.repeat((4 - (s.length % 4)) % 4); const raw = atob((s + p).replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from([...raw].map((c) => c.charCodeAt(0))); };
export function PushDevices() {
  const [r, reload, err] = useLoad(() => api.get('/api/push/key'), []);
  const [msg, setMsg] = useState(null);
  const supported = typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window;
  if (err) return null;
  if (!r) return <Loading />;
  const enable = async () => {
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { setMsg('Notifications are blocked for Hex in this browser. Allow them in the browser’s site settings.'); return; }
      const reg = await navigator.serviceWorker.register('/hex-sw.js');
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64(r.publicKey) });
      const j = sub.toJSON();
      await api.post('/api/push/subscribe', { endpoint: j.endpoint, keys: j.keys, label: `${/iPhone|iPad/.test(navigator.userAgent) ? 'iPhone or iPad' : /Android/.test(navigator.userAgent) ? 'Android' : 'This browser'} · ${new Date().toLocaleDateString()}` });
      setMsg('This device now gets alerts. Send a test to check.'); reload();
    } catch (e) { setMsg(e.message); }
  };
  const test = async () => { try { await api.post('/api/push/test'); setMsg('Sent. It should arrive in a few seconds.'); } catch (e) { setMsg(e.message); } };
  return (
    <Card title="Push to your phone" sub="Critical alerts as notifications on your phone or computer, with an Acknowledge button (analysts and DBAs). On iPhone, first add Hex to your Home Screen from Safari’s Share menu.">
      <Notice kind="ok">{msg}</Notice>
      {!supported && <Notice>This browser can’t receive push notifications.</Notice>}
      <ul className="ops-list">{r.devices.map((d) => <li key={d.id}><Icon name="bell" size={14} />{d.label || 'A device'} <span className="muted">· added {ago(d.createdAt)}{d.lastOk ? ` · last alert ${ago(d.lastOk)}` : ''}{d.failures ? ` · ${d.failures} failed` : ''}</span> <button className="linkish" onClick={async () => { await api.del(`/api/push/devices/${d.id}`); reload(); }}>Remove</button></li>)}
        {!r.devices.length && <li className="muted">No devices yet.</li>}</ul>
      <Field label="Push">
        <select value={r.min} onChange={async (e) => { await api.put('/api/push/settings', { min: e.target.value }); reload(); }}><option value="critical">Critical alerts only</option><option value="warning">Warnings and critical alerts</option></select>
      </Field>
      <div className="ops-actions">{supported && <button className="btn primary" onClick={enable}><Icon name="bell" size={16} />Get alerts on this device</button>}{r.devices.length > 0 && <button className="btn" onClick={test}>Send a test</button>}</div>
    </Card>
  );
}
