// Monitoring › SLOs: each database against its tier's targets, its error budgets and how they've been used,
// and the tiers themselves.
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, Field, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { askDex } from '../../dex.jsx';

const STATUS = { healthy: ['Meeting target', 'good', '✓'], at_risk: ['At risk', 'warn', '▲'], exhausted: ['Budget used up', 'bad', '!'], no_data: ['Not enough checks yet', 'neutral', '–'] };
const pct = (v, d = 2) => (v === null || v === undefined ? '—' : `${v.toFixed(d)}%`);
const left = (v) => (v === null || v === undefined ? '—' : v <= 0 ? `${Math.abs(v).toFixed(0)}% over` : `${v.toFixed(0)}% left`);
const Status = ({ s }) => <span className={`pill ${STATUS[s][1]}`}><span aria-hidden="true">{STATUS[s][2]}</span>{' '}{STATUS[s][0]}</span>;
const sliTone = (b) => (b.leftPct === null ? 'neutral' : b.leftPct <= 0 ? 'bad' : b.leftPct < 25 ? 'warn' : 'good');

export function MonitorSlo({ page }) {
  const [r, reload, err] = useLoad(() => api.get('/api/slo'), []);
  const [meta] = useLoad(() => api.get('/api/monitor/meta'), []);
  const [pick, setPick] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const items = r.items.filter((x) => x.status !== 'no_data' || !x.sample);
  const n = (s) => items.filter((x) => x.status === s).length;
  const sel = items.find((x) => x.id === pick) || items.find((x) => x.status === 'exhausted') || items.find((x) => x.status === 'at_risk') || items[0];
  const dba = meta.role === 'dba';
  const order = { exhausted: 0, at_risk: 1, healthy: 2, no_data: 3 };
  return (
    <>
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub}><button className="btn" onClick={() => askDex('Which databases are at risk of missing their SLO?')}><Icon name="spark" size={16} />Ask Dex</button></Hero>
      <Stats items={[{ k: 'MEETING TARGET', v: n('healthy'), s: `of ${items.length} databases` }, { k: 'AT RISK', v: n('at_risk'), s: 'under a quarter of the budget left, or running out within a week' },
        { k: 'BUDGET USED UP', v: n('exhausted'), s: 'missing the target this window' }, { k: 'PLANNED MAINTENANCE', v: r.settings.maintenanceCounts ? 'Counts' : 'Left out', s: 'of the SLO' }]} />
      <div className="slo-grid">{[...items].sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name)).map((x) => (
        <button key={x.id} type="button" className={`slo-card s-${x.status} ${sel?.id === x.id ? 'on' : ''}`} onClick={() => setPick(x.id)} aria-pressed={sel?.id === x.id}>
          <div className="slo-head"><strong>{x.name}</strong><span className="pill neutral">Tier {x.tier}</span></div>
          <Status s={x.status} />
          {x.checks > 0 && <>
            <SliRow label="Up" b={x.avail} sub={`target ${x.avail.target}%`} />
            <SliRow label={`Under ${x.latencyMs >= 1000 ? `${x.latencyMs / 1000} s` : `${x.latencyMs} ms`}`} b={x.latency} sub={`target ${x.latency.target}% of checks`} />
          </>}
          <span className="muted slo-foot">{x.checks ? `${x.checks.toLocaleString('en-US')} checks over ${x.coveredDays < x.days ? `${x.coveredDays} of ` : ''}${x.days} days${x.excluded ? ` · ${x.excluded.toLocaleString('en-US')} during maintenance left out` : ''}` : 'Fills in as Hex checks it'}</span>
        </button>))}</div>
      {sel && sel.checks > 0 && <SloDetail x={sel} />}
      <Tiers r={r} items={r.items} dba={dba} reload={reload} />
    </>
  );
}

function SliRow({ label, b, sub }) {
  const tone = sliTone(b), w = b.leftPct === null ? 0 : Math.max(0, Math.min(100, b.leftPct));
  return (
    <div className="slo-row">
      <span className="slo-label">{label}<span className="muted">{sub}</span></span>
      <span className={`slo-sli t-${tone}`}>{pct(b.sli, b.sli >= 99.9 ? 3 : 2)}</span>
      <span className="slo-budget" title={`Error budget: ${b.allowed} bad checks allowed this window, ${b.bad} so far`}>
        <span className="slo-bar"><i className={`t-${tone}`} style={{ width: `${w}%` }} /></span><span className="muted">{left(b.leftPct)}</span></span>
    </div>
  );
}

/** How the budget went down over the window, day by day, with the pace of the last week carried forward. */
function BurnDown({ b, days, label }) {
  const W = 620, H = 190, L = 40, R = 12, T = 14, B = 26;
  const pts = b.days.filter((d) => d.leftPct !== null);
  if (!pts.length) return null;
  const first = new Date(pts[0].day).getTime(), end = first + days * 86400e3;
  const x = (t) => L + ((t - first) / (end - first)) * (W - L - R);
  const lo = Math.min(0, ...pts.map((p) => p.leftPct)), y = (v) => T + ((100 - v) / (100 - lo)) * (H - T - B);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${x(new Date(p.day).getTime() + 86400e3).toFixed(1)},${y(p.leftPct).toFixed(1)}`).join(' ');
  const lastP = pts[pts.length - 1], lastX = new Date(lastP.day).getTime() + 86400e3;
  const proj = b.runsOutInDays !== null && b.runsOutInDays > 0 ? { x2: Math.min(end, lastX + b.runsOutInDays * 86400e3) } : null;
  const ideal = `M${x(first)},${y(100)} L${x(end)},${y(0)}`;
  return (
    <figure className="slo-burn">
      <figcaption><strong>{label}</strong><span className="muted"> · error budget left</span></figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}: ${left(b.leftPct)} of the error budget`}>
        {[100, 50, 0].concat(lo < 0 ? [Math.round(lo)] : []).map((v) => <g key={v}><line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className={v === 0 ? 'slo-zero' : 'slo-grid-line'} /><text x={L - 6} y={y(v) + 4} textAnchor="end" className="slo-axis">{v}%</text></g>)}
        <path d={ideal} className="slo-ideal" />
        <path d={path} className={`slo-line t-${sliTone(b)}`} />
        {proj && <line x1={x(lastX)} y1={y(lastP.leftPct)} x2={x(proj.x2)} y2={y(lastP.leftPct - (lastP.leftPct * (proj.x2 - lastX)) / (b.runsOutInDays * 86400e3))} className="slo-proj" />}
        <circle cx={x(lastX)} cy={y(lastP.leftPct)} r="4" className={`slo-dot t-${sliTone(b)}`} />
        <text x={L} y={H - 6} className="slo-axis">{new Date(first).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</text>
        <text x={W - R} y={H - 6} textAnchor="end" className="slo-axis">{new Date(end).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</text>
      </svg>
    </figure>
  );
}

function SloDetail({ x }) {
  const say = (b, what) => b.leftPct <= 0 ? `${what} has used its whole error budget for this window: ${b.bad} bad checks against ${b.allowed} allowed.`
    : b.runsOutInDays !== null && b.runsOutInDays < x.days ? `At the last week’s pace, ${what.toLowerCase()} runs out of budget in about ${Math.max(1, Math.round(b.runsOutInDays))} ${Math.round(b.runsOutInDays) === 1 ? 'day' : 'days'}.`
      : `${what} is on track: ${left(b.leftPct)} of its error budget.`;
  return (
    <Card title={`${x.name}: how the budget went`} sub={`${x.tierName}. The dashed diagonal uses the budget exactly over ${x.days} days; above it is better. The dotted line carries the last week’s pace forward.`}
      end={<Link className="link" to={`/hex/monDb/${x.id}`}>Open the database →</Link>}>
      <div className="grid2">
        <div><BurnDown b={x.avail} days={x.days} label={`Up (target ${x.avail.target}%)`} /><p className="slo-say">{say(x.avail, 'Availability')}</p></div>
        <div><BurnDown b={x.latency} days={x.days} label={`Under ${x.latencyMs} ms (target ${x.latency.target}%)`} /><p className="slo-say">{say(x.latency, 'Response time')}</p></div>
      </div>
      <DayBars x={x} />
    </Card>
  );
}
/** Each day's bad checks, availability and response time side by side. */
function DayBars({ x }) {
  const days = x.avail.days.map((d, i) => ({ day: d.day, down: d.bad, slow: x.latency.days[i]?.bad || 0 }));
  const max = Math.max(1, ...days.map((d) => d.down + d.slow));
  return (
    <div className="slo-days">
      <div className="ag-label">Bad checks per day</div>
      <div className="slo-dbars" role="img" aria-label="Bad checks per day">{days.map((d) => (
        <div key={d.day} className="slo-dbar" title={`${new Date(d.day).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}: ${d.down} down, ${d.slow} too slow`}>
          {d.slow > 0 && <i className="slow" style={{ height: `${(100 * d.slow) / max}%` }} />}{d.down > 0 && <i className="down" style={{ height: `${(100 * d.down) / max}%` }} />}</div>))}</div>
      <div className="gv-legend"><span><i className="gv-sw slo-sw-down" />Didn’t answer</span><span><i className="gv-sw slo-sw-slow" />Answered too slowly</span></div>
    </div>
  );
}

function Tiers({ r, items, dba, reload }) {
  const [edit, setEdit] = useState(null), [msg, setMsg] = useState(null);
  const S = r.settings;
  const start = () => setEdit(JSON.parse(JSON.stringify({ tiers: S.tiers, defaultTier: S.defaultTier, maintenanceCounts: S.maintenanceCounts })));
  const save = async () => { try { await api.put('/api/slo/settings', edit); setEdit(null); setMsg(null); reload(); } catch (e) { setMsg(e.message); } };
  const setTier = async (id, tier) => { await api.put(`/api/monitor/targets/${id}/tier`, { tier }); reload(); };
  const setT = (k, f) => (e) => setEdit({ ...edit, tiers: { ...edit.tiers, [k]: { ...edit.tiers[k], [f]: e.target.value } } });
  return (
    <div className="grid2" style={{ alignItems: 'start' }}>
      <Card title="Tiers and targets" sub={`Measured over a rolling window. A database without a tier is in tier ${S.defaultTier}.`} end={dba && !edit && <button className="btn small" onClick={start}><Icon name="pen" size={14} />Change targets</button>}>
        {!edit ? <div className="table-wrap"><table className="data"><thead><tr><th>Tier</th><th className="num">Up</th><th className="num">Answers within</th><th className="num">Window</th></tr></thead>
          <tbody>{Object.entries(S.tiers).map(([k, t]) => <tr key={k}><td><strong>{t.name}</strong><div className="muted" style={{ fontSize: 12 }}>{t.examples}</div></td>
            <td className="num">{t.avail}%</td><td className="num">{t.latencyMs} ms for {t.latencyPct}%</td><td className="num">{t.days} days</td></tr>)}</tbody></table></div>
          : <div className="slo-edit">{Object.entries(edit.tiers).map(([k, t]) => (
            <fieldset key={k}><legend>Tier {k}</legend><div className="hx-form">
              <Field label="Name"><input value={t.name} onChange={setT(k, 'name')} /></Field>
              <Field label="Up, % of checks"><input type="number" step="0.01" value={t.avail} onChange={setT(k, 'avail')} /></Field>
              <Field label="Answers within (ms)"><input type="number" value={t.latencyMs} onChange={setT(k, 'latencyMs')} /></Field>
              <Field label="For % of checks"><input type="number" step="0.1" value={t.latencyPct} onChange={setT(k, 'latencyPct')} /></Field>
              <Field label="Window (days)"><input type="number" value={t.days} onChange={setT(k, 'days')} /></Field>
              <Field label="For example"><input value={t.examples} onChange={setT(k, 'examples')} /></Field></div></fieldset>))}
            <Field label="A database without a tier is in"><select value={edit.defaultTier} onChange={(e) => setEdit({ ...edit, defaultTier: Number(e.target.value) })}>{[1, 2, 3].map((n) => <option key={n} value={n}>Tier {n}</option>)}</select></Field>
            <label className="hx-check"><input type="checkbox" checked={edit.maintenanceCounts} onChange={(e) => setEdit({ ...edit, maintenanceCounts: e.target.checked })} /> Planned maintenance counts against the SLO</label>
            {msg && <Notice kind="error">{msg}</Notice>}
            <div className="tabs"><button className="btn primary" onClick={save}>Save targets</button><button className="btn" onClick={() => setEdit(null)}>Cancel</button></div></div>}
      </Card>
      <Card title="Each database’s tier" sub={dba ? 'Choose the tier that matches what the database supports.' : 'Set by the DBAs.'}>
        <ul className="slo-tiers">{items.map((x) => <li key={x.id}><Link className="link" to={`/hex/monDb/${x.id}`}>{x.name}</Link>
          {dba ? <Tabs label={`${x.name} tier`} value={String(x.tier)} onChange={(v) => setTier(x.id, Number(v))} items={[1, 2, 3].map((n) => ({ id: String(n), name: `Tier ${n}` }))} /> : <span className="pill neutral">Tier {x.tier}</span>}</li>)}</ul>
      </Card>
    </div>
  );
}

/** For a database's own page: its SLOs in one line. */
export function SloStrip({ targetId }) {
  const [r] = useLoad(() => api.get(`/api/slo/${targetId}`), [targetId]);
  if (!r || !r.item.checks) return null;
  const x = r.item;
  return (
    <Link to="/hex/slo" className={`slo-strip s-${x.status}`}>
      <span className="slo-strip-t">SLO · Tier {x.tier}</span>
      <span>Up <strong>{pct(x.avail.sli, 3)}</strong> <span className="muted">of {x.avail.target}% · {left(x.avail.leftPct)}</span></span>
      <span>Under {x.latencyMs} ms <strong>{pct(x.latency.sli, 1)}</strong> <span className="muted">of {x.latency.target}% · {left(x.latency.leftPct)}</span></span>
      <Status s={x.status} />
    </Link>
  );
}
