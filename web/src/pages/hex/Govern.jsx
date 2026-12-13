// Governance: config drift across databases, and security signals with each database's posture.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { dateTime } from '../../format.js';
import { askDex } from '../../dex.jsx';

const useMeta = () => useLoad(() => api.get('/api/monitor/meta'))[0];

export function MonitorDrift({ page }) {
  const [r, , err] = useLoad(() => api.get('/api/monitor/drift'));
  const [only, setOnly] = useState('diff');
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const rows = only === 'diff' ? r.settings.filter((s) => s.odd.length) : r.settings;
  const roles = [...new Set(r.databases.map((d) => d.role))];
  return (
    <>
      <Hero eyebrow="Hex · Governance" title={page.title} sub={page.sub}><button className="btn" onClick={() => askDex('Show me config drift')}><Icon name="spark" size={16} />Ask Dex</button></Hero>
      <Stats items={[{ k: 'SETTINGS COMPARED', v: r.settings.length, s: `on ${r.databases.length} databases` }, { k: 'DIFFER', v: r.differing, s: 'from most databases of the same role' },
        { k: 'IDENTICAL', v: r.settings.filter((s) => s.same).length, s: 'on every database' }]} />
      {!r.databases.length && <Notice>Hex reads each database’s settings every 10 minutes. None have been read yet.</Notice>}
      <Card title="Settings side by side" sub="An amber cell differs from most databases of the same role. Replicas are compared with replicas." end={<Tabs label="Show" value={only} onChange={setOnly} items={[{ id: 'diff', name: 'Differences', count: r.differing || undefined }, { id: 'all', name: 'Everything' }]} />}>
        <div className="table-wrap"><table className="data dr-table">
          <thead><tr><th>Setting</th>{roles.map((ro) => r.databases.filter((d) => d.role === ro).map((d, i) => <th key={d.id} className={i === 0 ? 'dr-role' : ''}><Link className="link" to={`/hex/monDb/${d.id}`}>{d.name}</Link><div className="muted" style={{ fontSize: 11, fontWeight: 500, textTransform: 'none', letterSpacing: 0 }}>{d.role}</div></th>))}</tr></thead>
          <tbody>{rows.map((s) => <tr key={s.name}><td><code>{s.name}</code></td>
            {roles.map((ro) => r.databases.filter((d) => d.role === ro).map((d, i) => { const odd = s.odd.includes(d.id);
              return <td key={d.id} className={`${odd ? 'dr-odd' : ''} ${i === 0 ? 'dr-role' : ''}`}>{odd && <span className="sr-only">Differs: </span>}{s.values[d.id] ?? <span className="muted">—</span>}</td>; }))}</tr>)}
            {!rows.length && <tr><td colSpan={r.databases.length + 1} className="muted">Every database agrees with its peers.</td></tr>}</tbody></table></div>
      </Card>
    </>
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
