// Governance: config drift across databases, and security signals with each database's posture.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { dateTime } from '../../format.js';
import { askDex } from '../../dex.jsx';

const useMeta = () => useLoad(() => api.get('/api/monitor/meta'))[0];
const ENGINE = { postgres: 'PostgreSQL', sqlserver: 'SQL Server', oracle: 'Oracle', mysql: 'MySQL', mongodb: 'MongoDB', snowflake: 'Snowflake' };
const groupName = (d) => `${ENGINE[d.engine] || d.engine || ''} ${d.role}`.trim();

export function MonitorDrift({ page }) {
  const [r, , err] = useLoad(() => api.get('/api/monitor/drift'));
  const [only, setOnly] = useState('diff');
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const rows = only === 'diff' ? r.settings.filter((s) => s.odd.length) : r.settings;
  const groups = [...new Set(r.databases.map((d) => d.group))];
  return (
    <>
      <Hero eyebrow="Hex · Governance" title={page.title} sub={page.sub}><button className="btn" onClick={() => askDex('Show me config drift')}><Icon name="spark" size={16} />Ask Dex</button></Hero>
      <Stats items={[{ k: 'SETTINGS COMPARED', v: r.settings.length, s: `on ${r.databases.length} databases` }, { k: 'DIFFER', v: r.differing, s: 'from most databases of the same engine and role' },
        { k: 'IDENTICAL', v: r.settings.filter((s) => s.same).length, s: 'on every database that has them' }]} />
      {!r.databases.length && <Notice>Hex reads each database’s settings every 10 minutes. None have been read yet.</Notice>}
      {r.databases.length > 0 && <div className="grid2" style={{ alignItems: 'start' }}><DriftByDatabase r={r} /><DriftMap r={r} /></div>}
      <Card title="Settings side by side" sub="An amber cell differs from most databases of the same engine and role: PostgreSQL primaries with PostgreSQL primaries, replicas with replicas. A dash means that engine has no such setting." end={<Tabs label="Show" value={only} onChange={setOnly} items={[{ id: 'diff', name: 'Differences', count: r.differing || undefined }, { id: 'all', name: 'Everything' }]} />}>
        <div className="table-wrap"><table className="data dr-table">
          <thead><tr><th>Setting</th>{groups.map((ro) => r.databases.filter((d) => d.group === ro).map((d, i) => <th key={d.id} className={i === 0 ? 'dr-role' : ''}><Link className="link" to={`/hex/monDb/${d.id}`}>{d.name}</Link><div className="muted" style={{ fontSize: 11, fontWeight: 500, textTransform: 'none', letterSpacing: 0 }}>{groupName(d)}</div></th>))}</tr></thead>
          <tbody>{rows.map((s) => <tr key={s.name}><td><code>{s.name}</code></td>
            {groups.map((ro) => r.databases.filter((d) => d.group === ro).map((d, i) => { const odd = s.odd.includes(d.id);
              return <td key={d.id} className={`${odd ? 'dr-odd' : ''} ${i === 0 ? 'dr-role' : ''}`}>{odd && <span className="sr-only">Differs: </span>}{s.values[d.id] ?? <span className="muted">—</span>}</td>; }))}</tr>)}
            {!rows.length && <tr><td colSpan={r.databases.length + 1} className="muted">Every database agrees with its peers.</td></tr>}</tbody></table></div>
      </Card>
    </>
  );
}

/** How many settings each database has that differ from its peers. */
function DriftByDatabase({ r }) {
  const rows = r.databases.map((d) => ({ ...d, odd: r.settings.filter((s) => s.odd.includes(d.id)).map((s) => s.name) })).sort((a, b) => b.odd.length - a.odd.length);
  const max = Math.max(1, ...rows.map((x) => x.odd.length));
  return (
    <Card title="Drift by database" sub="Settings where each database differs from most of its peers">
      <div className="gd-bars">{rows.map((d) => (
        <Link key={d.id} to={`/hex/monDb/${d.id}`} className="gd-bar" title={d.odd.join(', ') || 'Agrees with its peers'}>
          <span className="gd-name"><strong>{d.name}</strong><span className="muted">{groupName(d)}</span></span>
          <span className="gd-track"><i style={{ width: `${(100 * d.odd.length) / max}%` }} className={d.odd.length ? '' : 'none'} /></span>
          <span className="gd-val"><strong>{d.odd.length}</strong><span className="muted">{d.odd.length ? d.odd.slice(0, 2).join(', ') + (d.odd.length > 2 ? ` +${d.odd.length - 2}` : '') : 'in line'}</span></span>
        </Link>))}</div>
    </Card>
  );
}

/** Every setting on every database as one square: filled where it differs. */
function DriftMap({ r }) {
  const [hover, setHover] = useState(null);
  const dbs = [...r.databases].sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
  const settings = [...r.settings].sort((a, b) => b.odd.length - a.odd.length || a.name.localeCompare(b.name));
  return (
    <Card title="Drift map" sub="Each square is one setting on one database. Amber squares differ from that database’s peers (same engine and role); blank squares are settings that engine doesn’t have. The most-drifted settings are on the left.">
      <div className="gd-map" style={{ gridTemplateColumns: `minmax(90px, 150px) repeat(${settings.length}, minmax(0, 1fr))` }} role="img"
        aria-label={`${r.differing} settings differ across ${dbs.length} databases`}>
        {dbs.map((d) => [<span key={d.id} className="gd-map-name">{d.name}</span>,
          ...settings.map((s) => { const odd = s.odd.includes(d.id);
            return <i key={d.id + s.name} className={odd ? 'odd' : s.values[d.id] == null ? 'none' : ''} onMouseEnter={() => setHover({ d, s, odd })} onMouseLeave={() => setHover(null)} />; })])}
      </div>
      <div className="gd-hover muted">{hover ? <><strong>{hover.d.name}</strong> · <code>{hover.s.name}</code> = {hover.s.values[hover.d.id] ?? '—'}{hover.odd ? ' · differs from its peers' : ''}</> : 'Point at a square for the setting and its value.'}</div>
      <div className="gv-legend"><span><i className="gv-sw gd-odd" />Differs</span><span><i className="gv-sw gd-same" />Same as peers</span><span><i className="gv-sw gd-none" />Not read</span></div>
    </Card>
  );
}

const SEVP = { critical: ['bad', 'Critical'], warning: ['warn', 'Warning'], info: ['info', 'Info'] };
const KIND = { superuser: 'New superuser', privilege: 'Privileges', role_added: 'New role', role_removed: 'Role removed', failed_logins: 'Failed sign-ins', new_client: 'New client', setting: 'Setting' };

/** Signals per day, stacked by severity. */
function SignalDays({ daily, days }) {
  const end = new Date(); end.setHours(0, 0, 0, 0);
  const keys = Array.from({ length: days }, (_, i) => new Date(end.getTime() - (days - 1 - i) * 86400e3));
  const by = {};
  for (const d of daily) { const k = new Date(d.d); k.setHours(0, 0, 0, 0); (by[k.getTime()] ||= {})[d.severity] = d.n; }
  const max = Math.max(1, ...keys.map((k) => Object.values(by[k.getTime()] || {}).reduce((a, b) => a + b, 0)));
  return (
    <div className="sg-days" role="img" aria-label={`Security signals per day over ${days} days`}>
      {keys.map((k) => { const v = by[k.getTime()] || {}, tot = (v.critical || 0) + (v.warning || 0) + (v.info || 0);
        return <div key={k.getTime()} className="sg-day" title={`${k.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}: ${tot} (${v.critical || 0} critical, ${v.warning || 0} warning, ${v.info || 0} info)`}>
          {['info', 'warning', 'critical'].map((s) => v[s] ? <i key={s} className={`sg-${s}`} style={{ height: `${(100 * v[s]) / max}%` }} /> : null)}</div>; })}
    </div>
  );
}

export function MonitorSecurity({ page }) {
  const meta = useMeta();
  const [days, setDays] = useState(30), [filter, setFilter] = useState('open');
  const [r, reload, err] = useLoad(() => api.get(`/api/monitor/security?days=${days}`), [days]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const canReview = meta.role !== 'viewer';
  const items = r.items.filter((x) => filter === 'all' || !x.reviewed);
  const review = async (x) => { await api.post(`/api/monitor/security/${x.id}/review`); reload(); };
  const checks = r.posture[0]?.checks.map((c) => [c.id, c.name]) || [];
  return (
    <>
      <Hero eyebrow="Hex · Governance" title={page.title} sub={page.sub}><button className="btn" onClick={() => askDex('Any security issues?')}><Icon name="spark" size={16} />Ask Dex</button></Hero>
      <Stats items={[{ k: 'TO REVIEW', v: r.counts.unreviewed, s: `${r.counts.critical} critical` }, { k: 'CHECKS FAILING', v: r.counts.failing, s: `across ${r.posture.length} databases` },
        { k: 'SUPERUSERS', v: r.posture.reduce((n, p) => n + p.superusers.length, 0), s: 'roles that can sign in with every privilege' }]} />
      <div className="grid2" style={{ alignItems: 'start' }}><PostureRings posture={r.posture} /><SignalGrid items={r.items} /></div>
      <Card title="Signals" sub={`Last ${days} days`} end={<span className="tabs"><Tabs label="Show" value={filter} onChange={setFilter} items={[{ id: 'open', name: 'To review', count: r.counts.unreviewed || undefined }, { id: 'all', name: 'All' }]} />
        <Tabs label="Period" value={String(days)} onChange={(v) => setDays(Number(v))} items={[{ id: '7', name: '7d' }, { id: '30', name: '30d' }, { id: '90', name: '90d' }]} /></span>}>
        <SignalDays daily={r.daily} days={Math.min(days, 45)} />
        <div className="hx-legend" style={{ margin: '6px 0 12px' }}><span><i className="sg-critical" />Critical</span><span><i className="sg-warning" />Warning</span><span><i className="sg-info" />Info</span></div>
        <ul className="sg-list">{items.slice(0, 80).map((x) => (
          <li key={x.id} className={`sev-${x.severity} ${x.reviewed ? 'reviewed' : ''}`}>
            <span className={`pill ${SEVP[x.severity][0]}`}>{SEVP[x.severity][1]}</span>
            <div><strong>{x.title}</strong>{x.detail && <div className="muted">{x.detail}</div>}
              <div className="muted sg-meta">{KIND[x.kind] || x.kind} · <Link className="link" to={`/hex/monDb/${x.target.id}`}>{x.target.name}</Link> · {dateTime(x.at)}{x.reviewed && ` · reviewed by ${x.reviewed.by}`}</div></div>
            {canReview && <button className="btn small" onClick={() => review(x)}>{x.reviewed ? 'Reopen' : 'Mark reviewed'}</button>}
          </li>))}
          {!items.length && <li className="muted">Nothing to review.</li>}</ul>
      </Card>
      <Card title="Security checks" sub="From each database’s settings and roles, read every 10 minutes">
        <div className="table-wrap"><table className="data sp-table"><thead><tr><th>Check</th>{r.posture.map((p) => <th key={p.id}>{p.name}</th>)}</tr></thead>
          <tbody>{checks.map(([id, name]) => <tr key={id}><td>{name}</td>{r.posture.map((p) => { const c = p.checks.find((x) => x.id === id);
            return <td key={p.id} className={c?.ok === false ? `sp-fail sp-${c.severity}` : ''} title={c?.ok === false ? `Fix: ${c.fix || ''}` : ''}>
              {c?.ok === true ? <><Icon name="check" size={15} /><span className="sr-only">passes</span></> : c?.ok === false ? <><Icon name="alert" size={15} /> {c.detail || 'Fails'}</> : <span className="muted">—</span>}</td>; })}</tr>)}</tbody></table></div>
        {r.counts.failing > 0 && <><div className="ag-label" style={{ marginTop: 14 }}>How to fix them</div>
          <ul className="ag-does">{r.posture.flatMap((p) => p.checks.filter((c) => c.ok === false && c.fix).map((c) => <li key={p.id + c.id}><Icon name="wrench" size={15} /><span><strong>{p.name}</strong> · {c.name}: <code>{c.fix}</code></span></li>))}</ul></>}
      </Card>
    </>
  );
}

/** Each database's security checks as a ring: the share that pass, with what fails. */
function PostureRings({ posture }) {
  const R = 26, C = 2 * Math.PI * R;
  return (
    <Card title="Security checks by database" sub="The ring fills with the share of checks that pass. Red is a failing critical check.">
      <div className="gs-rings">{posture.map((p) => {
        const known = p.checks.filter((c) => c.ok !== null && c.ok !== undefined), pass = known.filter((c) => c.ok).length, fails = known.filter((c) => !c.ok);
        const crit = fails.some((c) => c.severity === 'critical'), share = known.length ? pass / known.length : 0;
        return (
          <Link key={p.id} to={`/hex/monDb/${p.id}`} className={`gs-ring ${crit ? 'crit' : fails.length ? 'warn' : 'ok'}`}>
            <svg width="66" height="66" viewBox="0 0 66 66" role="img" aria-label={`${pass} of ${known.length} checks pass`}>
              <circle cx="33" cy="33" r={R} className="gs-ring-bg" />
              <circle cx="33" cy="33" r={R} className="gs-ring-fg" strokeDasharray={`${C * share} ${C}`} transform="rotate(-90 33 33)" />
              <text x="33" y="37" textAnchor="middle">{pass}/{known.length}</text>
            </svg>
            <span className="gs-ring-text"><strong>{p.name}</strong>
              {fails.length ? <span className="muted">{fails.slice(0, 2).map((c) => c.name).join(', ')}{fails.length > 2 ? ` +${fails.length - 2}` : ''}</span> : <span className="muted">Every check passes</span>}
              {p.superusers.length > 0 && <span className="muted">{p.superusers.length} superuser{p.superusers.length === 1 ? '' : 's'}</span>}</span>
          </Link>); })}
        {!posture.length && <p className="muted">No database has been read yet.</p>}</div>
    </Card>
  );
}

/** Signals by kind and database: where to look first. */
function SignalGrid({ items }) {
  const kinds = [...new Set(items.map((x) => x.kind))], dbs = [...new Map(items.map((x) => [x.target.id, x.target])).values()];
  const cell = (db, k) => items.filter((x) => x.target.id === db.id && x.kind === k);
  const max = Math.max(1, ...dbs.flatMap((db) => kinds.map((k) => cell(db, k).length)));
  return (
    <Card title="Where the signals are" sub="Signals in this period by kind and database. Darker cells have more; ▲ means one was critical.">
      {!items.length ? <p className="muted" style={{ margin: 0 }}>No signals in this period.</p> :
        <div className="table-wrap"><table className="data gm-table">
          <thead><tr><th>Database</th>{kinds.map((k) => <th key={k} className="num">{KIND[k] || k}</th>)}</tr></thead>
          <tbody>{dbs.map((db) => <tr key={db.id}><td><Link className="link" to={`/hex/monDb/${db.id}`}>{db.name}</Link></td>{kinds.map((k) => { const xs = cell(db, k);
            return <td key={k} className={`num gm-cell ${xs.some((x) => x.severity === 'critical') ? 'crit' : ''}`} style={{ '--a': xs.length ? 0.18 + 0.62 * (xs.length / max) : 0 }}
              title={xs.length ? `${xs.length} · ${xs.filter((x) => !x.reviewed).length} to review` : ''}>{xs.length || ''}</td>; })}</tr>)}</tbody></table></div>}
    </Card>
  );
}
