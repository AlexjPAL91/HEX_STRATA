// Reliability: data freshness and volume, who's on call and how alerts escalate, expiry dates, and Hex's own health.
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, Field, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { LineChart } from './charts.jsx';
import { when, ago } from './Search.jsx';
import { SyntheticForm } from './Estate.jsx';

const useMeta = () => useLoad(() => api.get('/api/monitor/meta'), [])[0];
const DAY = 86400e3;
const dateTxt = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const daysTxt = (n) => (n < 0 ? `${-n} ${n === -1 ? 'day' : 'days'} ago` : n === 0 ? 'today' : `in ${n} ${n === 1 ? 'day' : 'days'}`);
const bytes = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const dur = (s) => (s === null || s === undefined ? '—' : s >= 86400 ? `${(s / 86400).toFixed(1)} days` : s >= 3600 ? `${(s / 3600).toFixed(1)} h` : s >= 90 ? `${Math.round(s / 60)} min` : `${Math.round(s)} s`);

// ======================================================================= data freshness and volume
export function MonitorFreshness({ page }) {
  const meta = useMeta();
  const [r, reload, err] = useLoad(() => api.get('/api/synthetics'), []);
  const [adding, setAdding] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const dba = meta.role === 'dba';
  const items = r.items.filter((c) => c.kind === 'freshness' || c.kind === 'volume');
  const stateOf = (c) => c.last.map((l) => l.state || (l.ok ? 'ok' : 'fail'));
  const late = items.filter((c) => c.kind === 'freshness' && stateOf(c).includes('late')), off = items.filter((c) => c.kind === 'volume' && stateOf(c).includes('off'));
  return (
    <>
      <Hero eyebrow="Hex · Estate" title={page.title} sub={page.sub}>{dba && <><button className="btn primary" onClick={() => setAdding('freshness')}><Icon name="plus" size={16} />Freshness check</button>
        <button className="btn" onClick={() => setAdding('volume')}><Icon name="plus" size={16} />Volume check</button></>}</Hero>
      <Stats items={[{ k: 'DATA CHECKS', v: items.length, s: `${items.filter((c) => c.kind === 'freshness').length} freshness · ${items.filter((c) => c.kind === 'volume').length} volume` },
        { k: 'LATE NOW', v: late.length, s: late.map((c) => c.name).join(', ') || 'everything arrived on time' }, { k: 'UNUSUAL VOLUME', v: off.length, s: off.map((c) => c.name).join(', ') || 'counts look usual' }]} />
      {adding && <SyntheticForm kind={adding} agents={r.agents} close={() => setAdding(null)} saved={() => { setAdding(null); reload(); }} />}
      {!items.length && <Notice>No data checks yet. A freshness check says when data should have arrived; a volume check notices when far fewer rows come in than usual.</Notice>}
      <div className="rel-grid">{items.map((c) => {
        const st = stateOf(c), bad = st.includes('late') || st.includes('off') || st.includes('fail'), l = c.last[0];
        return (
          <Card key={c.id} title={<span className="rel-title"><span className={`pill ${bad ? (st.includes('fail') ? 'bad' : 'warn') : 'good'}`}>{st.includes('late') ? 'Late' : st.includes('off') ? 'Unusual' : st.includes('fail') ? 'Check failing' : 'On time'}</span>{c.name}</span>}
            sub={<><Link className="link" to={`/hex/monDb/${c.targetId}`}>{c.target}</Link> · {c.kind === 'freshness' ? describeDue(c.options) : `flags under ${c.options?.lowPct ?? 50}%${c.options?.highPct ? ` or over ${c.options.highPct}%` : ''} of usual`} · every {dur(c.everySec)}</>}
            end={dba && <button className="btn small danger" onClick={async () => { if (window.confirm(`Remove ${c.name}?`)) { await api.del(`/api/synthetics/${c.id}`); reload(); } }}>Remove</button>}>
            {l && !l.ok && <p className="rel-err"><Icon name="alert" size={14} />{l.error}</p>}
            {c.kind === 'freshness' ? <ArrivalChart data={c.data} options={c.options} /> : <VolumeChart data={c.data} name={c.name} />}
            {c.sql && <code className="ops-q">{c.sql}</code>}
          </Card>);
      })}</div>
    </>
  );
}
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
function describeDue(o = {}) {
  const days = o.days?.length === 5 && [1, 2, 3, 4, 5].every((d) => o.days.includes(d)) ? 'weekdays' : o.days?.length && o.days.length < 7 ? o.days.map((d) => WD[d]).join(', ') : 'every day';
  return [o.due && `due by ${o.due} ${days}`, o.maxAgeMin && `no older than ${dur(o.maxAgeMin * 60)}`].filter(Boolean).join(', ') || 'no due time';
}
/** When each day's data arrived, against the due time. Late days in the warning colour; a day with nothing shows a gap marker. */
function ArrivalChart({ data, options }) {
  const days = data?.days || [];
  const [hover, setHover] = useState(null);
  if (!days.length) return <p className="muted">No runs yet.</p>;
  const [dh, dm] = (options?.due || '06:00').split(':').map(Number), due = dh * 60 + dm;
  const tod = (d) => { const p = new Date(d).toLocaleTimeString('en-US', { timeZone: data.tz, hour12: false, hour: '2-digit', minute: '2-digit' }).split(':').map(Number); return (p[0] % 24) * 60 + p[1]; };
  const top = Math.max(due + 120, ...days.filter((d) => d.arrivedAt).map((d) => tod(d.arrivedAt) + 30)), bottom = Math.max(0, Math.min(due - 180, ...days.filter((d) => d.arrivedAt).map((d) => tod(d.arrivedAt) - 30)));
  const W = 640, H = 170, pad = { l: 52, r: 10, t: 10, b: 24 }, iw = W - pad.l - pad.r, ih = H - pad.t - pad.b, step = iw / days.length;
  const y = (m) => pad.t + ih - ((m - bottom) / (top - bottom)) * ih; // later is higher
  const hh = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const ticks = []; for (let m = Math.ceil(bottom / 60) * 60; m <= top; m += 60) ticks.push(m);
  const expected = (d) => !options?.days?.length || options.days.includes(d.weekday);
  return (
    <div className="rel-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Arrival time per day over ${days.length} days; due by ${options?.due}. ${days.filter((d) => d.late).length} late.`}>
        {ticks.map((m) => <g key={m}><line x1={pad.l} x2={W - pad.r} y1={y(m)} y2={y(m)} className="hx-grid" /><text x={pad.l - 6} y={y(m) + 4} textAnchor="end" className="hx-axis">{hh(m)}</text></g>)}
        <line x1={pad.l} x2={W - pad.r} y1={y(due)} y2={y(due)} className="hx-threshold" /><text x={W - pad.r} y={y(due) - 5} textAnchor="end" className="hx-axis hx-thr-label">Due {options?.due}</text>
        {days.map((d, i) => { const cx = pad.l + step * (i + 0.5);
          return <g key={d.day} onMouseEnter={() => setHover(d)} onMouseLeave={() => setHover(null)}>
            <rect x={cx - step / 2} y={pad.t} width={step} height={ih} fill="transparent" />
            {d.arrivedAt ? <circle cx={cx} cy={y(tod(d.arrivedAt))} r={5} className={d.late ? 'rel-dot late' : 'rel-dot'} />
              : expected(d) ? <text x={cx} y={y(top) + 14} textAnchor="middle" className="rel-miss">×</text> : null}
            {(i % 2 === 0 || days.length < 9) && <text x={cx} y={H - 6} textAnchor="middle" className="hx-axis">{WD[d.weekday].slice(0, 2)} {Number(d.day.slice(8))}</text>}
          </g>; })}
      </svg>
      {hover && <div className="rel-tip">{dateTxt(hover.day + 'T12:00:00')}: {hover.arrivedAt ? `arrived ${hh(tod(hover.arrivedAt))}${hover.late ? ', late' : ''}` : expected(hover) ? 'nothing arrived' : 'not due'}</div>}
      <div className="hx-legend"><span><i className="rel-key" />On time</span><span><i className="rel-key late" />Late</span><span><i className="rel-key due" />Due time</span></div>
    </div>
  );
}
function VolumeChart({ data, name }) {
  const pts = data?.points || [];
  if (!pts.length) return <p className="muted">No runs yet.</p>;
  // the shading runs from the usual count (top edge) down to the flag line at lowPct of it
  const band = pts.filter((p) => p.usual !== null).map((p) => [p.at, (p.usual * data.lowPct) / 100, p.usual]);
  return (<>
    <LineChart points={pts.map((p) => [p.at, p.value])} band={band.length > 1 ? band : null} marks={pts.filter((p) => p.off).map((p) => new Date(p.at).getTime())} from={new Date(Date.now() - 7 * DAY)} to={new Date()} step={3600} height={170} label={`${name}, hourly, last 7 days`} />
    <div className="hx-legend"><span><i style={{ background: 'var(--link)' }} />Count</span><span><i className="rel-key band" />From the usual count for that weekday and hour down to the flag line ({data.lowPct}% of it)</span>{pts.some((p) => p.off) && <span><i className="rel-key late" />Flagged</span>}</div>
  </>);
}

// ======================================================================= on call and escalation
export function MonitorOnCall({ page }) {
  const meta = useMeta();
  const [r, reload, err] = useLoad(() => api.get('/api/oncall'), []);
  const [tab, setTab] = useState('now');
  const [edit, setEdit] = useState(null);
  const [cover, setCover] = useState(null);
  const [pol, setPol] = useState(null);
  const [msg, setMsg] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const dba = meta.role === 'dba';
  const name = Object.fromEntries(r.users.map((u) => [u.id, u.name]));
  // one colour per person, the same in every schedule
  const people = [...new Set(r.schedules.flatMap((s) => s.members))];
  const colour = Object.fromEntries(people.map((u, i) => [u, `var(--c${(i % 7) + 1})`]));
  const mine = r.schedules.flatMap((s) => s.shifts.filter((x) => x.userId === r.me && new Date(x.end) > Date.now()).map((x) => ({ ...x, schedule: s.name }))).sort((a, b) => new Date(a.start) - new Date(b.start));
  const act = (fn) => async (...a) => { try { setMsg(null); await fn(...a); reload(); } catch (e) { setMsg(e.message); } };
  return (
    <>
      <Hero eyebrow="Hex · Monitoring" title={page.title} sub={page.sub}>{dba && <button className="btn primary" onClick={() => setEdit({ name: '', groupId: '', tz: 'America/New_York', rotation: 'weekly', handoffDow: 1, handoffTime: '09:00', startsOn: new Date().toISOString().slice(0, 10), members: [] })}><Icon name="plus" size={16} />Add a schedule</button>}</Hero>
      <div className="rel-now">{r.schedules.map((s) => (
        <div key={s.id} className={`rel-now-card ${s.now.userId === r.me ? 'me' : ''}`}>
          <span className="muted">{s.name}</span>
          <strong>{s.now.name || 'Nobody'}{s.now.userId === r.me && <span className="pill info">You</span>}</strong>
          <span className="muted">{s.now.override ? `Covering: ${s.now.override.note || 'cover'}` : `until ${when(s.now.until)}`} · next {s.now.nextName || '—'}</span>
        </div>))}
        {!r.schedules.length && <Notice>No on-call schedules yet. Add one, then an escalation policy that pages whoever is on call.</Notice>}
      </div>
      <Notice kind="error">{msg}</Notice>
      <Tabs label="On-call views" value={tab} onChange={setTab} items={[{ id: 'now', name: 'Next four weeks' }, { id: 'policies', name: 'Escalation', count: r.policies.length }, { id: 'mine', name: 'Your shifts', count: mine.length }, { id: 'log', name: 'Recent escalations', count: r.recent.length }]} />
      {edit && <ScheduleForm s={edit} users={r.users} groups={r.groups} close={() => setEdit(null)} saved={() => { setEdit(null); reload(); }} />}
      {cover && <CoverForm s={cover} users={dba ? r.users : r.users.filter((u) => u.id === r.me)} close={() => setCover(null)} saved={() => { setCover(null); reload(); }} />}
      {tab === 'now' && r.schedules.map((s) => <Card key={s.id} title={s.name} sub={`${s.rotation === 'weekly' ? `Weekly, handing over ${WD[s.handoffDow]}days` : 'Daily, handing over'} at ${s.handoffTime} (${s.tz.replace('_', ' ')}) · ${s.members.map((m) => name[m]).join(' → ')}${s.group ? ` · ${s.group}` : ''}`}
        end={<span className="ops-actions"><button className="btn small" onClick={() => setCover(s)}>Add cover</button>{dba && <><button className="btn small" onClick={() => setEdit({ ...s, groupId: s.groupId || '', startsOn: String(s.startsOn).slice(0, 10) })}>Change</button>
          <button className="btn small danger" onClick={act(async () => { if (window.confirm(`Remove ${s.name}?`)) await api.del(`/api/oncall/${s.id}`); })}>Remove</button></>}</span>}>
        <Calendar s={s} me={r.me} colour={colour} />
        {s.overrides.length > 0 && <ul className="rel-list">{s.overrides.map((o) => <li key={o.id}><Icon name="user" size={14} /><span><b>{o.name}</b> covers {when(o.startsAt)} to {when(o.endsAt)}{o.note && <span className="muted"> · {o.note}</span>}</span>
          <button className="btn small" onClick={act(() => api.del(`/api/oncall/overrides/${o.id}`))}>Remove</button></li>)}</ul>}
      </Card>)}
      {tab === 'policies' && <>
        {pol && <PolicyForm p={pol} r={r} close={() => setPol(null)} saved={() => { setPol(null); reload(); }} />}
        <Notice>When an incident at or above the policy’s severity isn’t acknowledged, Hex works down the steps: each one sends a bell notification and the person’s own channels (email, text, call, push). Acknowledging stops it. Held, expected and sample incidents never escalate.</Notice>
        {r.policies.map((p) => <Card key={p.id} title={p.name} sub={`${p.group ? `For ${p.group}’s databases` : 'Default: databases whose owner group has no policy'} · ${p.minSeverity === 'critical' ? 'critical incidents' : 'warnings and critical'}${p.enabled ? '' : ' · turned off'}`}
          end={dba && <span className="ops-actions"><button className="btn small" onClick={() => setPol({ ...p, groupId: p.groupId || '', scheduleId: p.scheduleId || '' })}>Change</button><button className="btn small danger" onClick={act(async () => { if (window.confirm(`Remove ${p.name}?`)) await api.del(`/api/escalation/${p.id}`); })}>Remove</button></span>}>
          <ol className="rel-steps">{p.steps.map((st, i) => <li key={i}><span className="rel-step-at">{st.afterMin ? `after ${st.afterMin} min` : 'at once'}</span><Icon name={st.to.startsWith('group:') ? 'users' : 'user'} size={14} />{st.label}</li>)}</ol>
        </Card>)}
        {dba && <button className="btn" onClick={() => setPol({ name: '', groupId: '', scheduleId: r.schedules[0]?.id || '', minSeverity: 'critical', enabled: true, steps: [{ afterMin: 0, to: 'oncall' }, { afterMin: 10, to: 'next' }] })}><Icon name="plus" size={16} />Add a policy</button>}
      </>}
      {tab === 'mine' && <Card title="Your shifts" sub="The next four weeks, across every schedule.">{mine.length ? <ul className="rel-list">{mine.map((x, i) => <li key={i}><Icon name="clock" size={14} /><span><b>{x.schedule}</b>: {when(x.start)} to {when(x.end)}</span></li>)}</ul> : <p className="muted">You aren’t on call in the next four weeks.</p>}</Card>}
      {tab === 'log' && <Card title="Recent escalations" sub="The last 30 days.">{r.recent.length ? <div className="table-wrap"><table className="data"><thead><tr><th>When</th><th>Incident</th><th>Step</th><th>Told</th><th>Acknowledged</th></tr></thead>
        <tbody>{r.recent.map((x, i) => <tr key={i}><td>{when(x.at)}</td><td><Link className="link" to={`/hex/incidents/${x.incidentId}`}>{x.title}</Link></td><td>{x.step + 1}</td><td>{x.people.join(', ') || 'nobody'}</td><td>{x.ackAt ? `${Math.max(0, Math.round((new Date(x.ackAt) - new Date(x.at)) / 60e3))} min later` : '—'}</td></tr>)}</tbody></table></div> : <p className="muted">Nothing escalated.</p>}</Card>}
    </>
  );
}
/** Four weeks from this week's Monday: who is on call at noon each day, with cover marked. */
function Calendar({ s, me, colour }) {
  const start = new Date(); start.setHours(12, 0, 0, 0); start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const days = Array.from({ length: 28 }, (_, i) => new Date(start.getTime() + i * DAY));
  const today = new Date().toDateString();
  const who = (d) => { const sh = s.shifts.find((x) => new Date(x.start) <= d && new Date(x.end) > d); const ov = s.overrides.find((o) => new Date(o.startsAt) <= d && new Date(o.endsAt) > d); return { name: ov ? ov.name : sh?.name || '—', id: ov ? ov.userId : sh?.userId, cover: !!ov }; };
  return (
    <div className="rel-cal" role="table" aria-label={`${s.name}: the next four weeks`}>
      {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="rel-cal-h" role="columnheader">{d}</div>)}
      {days.map((d) => { const w = who(d); return (
        <div key={d.toISOString()} role="cell" className={`rel-cal-d ${d.toDateString() === today ? 'today' : ''} ${w.id === me ? 'me' : ''}`}>
          <span className="rel-cal-n">{d.getDate() === 1 || d === days[0] ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : d.getDate()}</span>
          <span className="rel-cal-who"><i style={{ background: colour[w.id] || 'var(--ink3)' }} />{w.name.split(' ')[0]}{w.cover && <em> cover</em>}</span>
        </div>); })}
    </div>
  );
}
function ScheduleForm({ s, users, groups, close, saved }) {
  const [f, setF] = useState(s);
  const [msg, setMsg] = useState(null);
  const save = async (e) => { e.preventDefault(); try { const b = { name: f.name, groupId: f.groupId || null, tz: f.tz, rotation: f.rotation, handoffDow: Number(f.handoffDow), handoffTime: f.handoffTime, startsOn: f.startsOn, members: f.members };
    if (f.id) await api.put(`/api/oncall/${f.id}`, b); else await api.post('/api/oncall', b); saved(); } catch (x) { setMsg(x.message); } };
  const move = (i, d) => { const m = [...f.members]; [m[i], m[i + d]] = [m[i + d], m[i]]; setF({ ...f, members: m }); };
  return (
    <Card title={f.id ? `Change ${s.name}` : 'Add an on-call schedule'} sub="People take turns in the order listed. The rotation counts from the start date.">
      <form className="ops-form" onSubmit={save}>
        <div className="ops-row3"><Field label="Name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="DBA on call" /></Field>
          <Field label="Team" hint="Optional"><select value={f.groupId} onChange={(e) => setF({ ...f, groupId: e.target.value })}><option value="">None</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
          <Field label="Time zone"><input value={f.tz} onChange={(e) => setF({ ...f, tz: e.target.value })} /></Field></div>
        <div className="ops-row3"><Field label="Rotation"><select value={f.rotation} onChange={(e) => setF({ ...f, rotation: e.target.value })}><option value="weekly">Weekly</option><option value="daily">Daily</option></select></Field>
          {f.rotation === 'weekly' && <Field label="Hand over on"><select value={f.handoffDow} onChange={(e) => setF({ ...f, handoffDow: e.target.value })}>{WD.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></Field>}
          <Field label="At"><input type="time" value={f.handoffTime} onChange={(e) => setF({ ...f, handoffTime: e.target.value })} /></Field>
          <Field label="Starting"><input type="date" value={f.startsOn} onChange={(e) => setF({ ...f, startsOn: e.target.value })} /></Field></div>
        <Field label="People, in turn"><select value="" onChange={(e) => e.target.value && setF({ ...f, members: [...f.members, e.target.value] })}><option value="">Add someone…</option>{users.filter((u) => !f.members.includes(u.id)).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
        <ol className="rel-steps">{f.members.map((m, i) => <li key={m}>{users.find((u) => u.id === m)?.name}<span className="ops-actions">{i > 0 && <button type="button" className="btn small" aria-label="Earlier" onClick={() => move(i, -1)}>↑</button>}{i < f.members.length - 1 && <button type="button" className="btn small" aria-label="Later" onClick={() => move(i, 1)}>↓</button>}
          <button type="button" className="btn small" onClick={() => setF({ ...f, members: f.members.filter((x) => x !== m) })}>Remove</button></span></li>)}</ol>
        <Notice kind="error">{msg}</Notice>
        <div className="ops-actions"><button className="btn primary">Save</button><button type="button" className="btn" onClick={close}>Cancel</button></div>
      </form>
    </Card>
  );
}
function CoverForm({ s, users, close, saved }) {
  const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 16);
  const [f, setF] = useState({ userId: users[0]?.id || '', startsAt: local(new Date(Date.now() + DAY)), endsAt: local(new Date(Date.now() + 2 * DAY)), note: '' });
  const [msg, setMsg] = useState(null);
  const save = async (e) => { e.preventDefault(); try { await api.post(`/api/oncall/${s.id}/overrides`, { ...f, startsAt: new Date(f.startsAt), endsAt: new Date(f.endsAt) }); saved(); } catch (x) { setMsg(x.message); } };
  return (
    <Card title={`Cover on ${s.name}`} sub="Someone takes the shift for a while: a holiday, a swap, an appointment. Escalations go to them instead.">
      <form className="ops-form" onSubmit={save}>
        <div className="ops-row3"><Field label="Who"><select value={f.userId} onChange={(e) => setF({ ...f, userId: e.target.value })}>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
          <Field label="From"><input type="datetime-local" value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></Field>
          <Field label="To"><input type="datetime-local" value={f.endsAt} onChange={(e) => setF({ ...f, endsAt: e.target.value })} /></Field></div>
        <Field label="Note" hint="Optional"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Covering for Ravi: dentist" /></Field>
        <Notice kind="error">{msg}</Notice>
        <div className="ops-actions"><button className="btn primary">Add cover</button><button type="button" className="btn" onClick={close}>Cancel</button></div>
      </form>
    </Card>
  );
}
function PolicyForm({ p, r, close, saved }) {
  const [f, setF] = useState(p);
  const [msg, setMsg] = useState(null);
  const save = async (e) => { e.preventDefault(); try { const b = { name: f.name, groupId: f.groupId || null, scheduleId: f.scheduleId ? Number(f.scheduleId) : null, minSeverity: f.minSeverity, enabled: f.enabled, steps: f.steps.map((s) => ({ afterMin: Number(s.afterMin), to: s.to })) };
    if (f.id) await api.put(`/api/escalation/${f.id}`, b); else await api.post('/api/escalation', b); saved(); } catch (x) { setMsg(x.message); } };
  const step = (i, k, v) => setF({ ...f, steps: f.steps.map((s, j) => (j === i ? { ...s, [k]: v } : s)) });
  return (
    <Card title={f.id ? `Change ${p.name}` : 'Add an escalation policy'} sub="Who hears about an unacknowledged incident, and after how long. A team’s policy covers the databases it owns; the default covers the rest.">
      <form className="ops-form" onSubmit={save}>
        <div className="ops-row3"><Field label="Name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
          <Field label="For"><select value={f.groupId} onChange={(e) => setF({ ...f, groupId: e.target.value })}><option value="">Default (every other database)</option>{r.groups.map((g) => <option key={g.id} value={g.id}>{g.name}’s databases</option>)}</select></Field>
          <Field label="On-call schedule"><select value={f.scheduleId} onChange={(e) => setF({ ...f, scheduleId: e.target.value })}><option value="">None</option>{r.schedules.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field></div>
        <div className="ops-row3"><Field label="Escalate"><select value={f.minSeverity} onChange={(e) => setF({ ...f, minSeverity: e.target.value })}><option value="critical">Critical incidents</option><option value="warning">Warnings and critical</option></select></Field>
          <label className="ops-inline-check"><input type="checkbox" checked={f.enabled} onChange={(e) => setF({ ...f, enabled: e.target.checked })} />Turned on</label></div>
        <fieldset className="ops-checks rel-step-edit"><legend>Steps</legend>{f.steps.map((s, i) => <div key={i} className="rel-step-row">
          <Field label="After (min)"><input type="number" min="0" max="1440" value={s.afterMin} onChange={(e) => step(i, 'afterMin', e.target.value)} /></Field>
          <Field label="Tell"><select value={s.to} onChange={(e) => step(i, 'to', e.target.value)}><option value="oncall">Whoever is on call</option><option value="next">The next person on call</option>
            <optgroup label="A person">{r.users.map((u) => <option key={u.id} value={`user:${u.id}`}>{u.name}</option>)}</optgroup><optgroup label="A team">{r.groups.map((g) => <option key={g.id} value={`group:${g.id}`}>{g.name}</option>)}</optgroup></select></Field>
          {f.steps.length > 1 && <button type="button" className="btn small" onClick={() => setF({ ...f, steps: f.steps.filter((_, j) => j !== i) })}>Remove</button>}</div>)}
          {f.steps.length < 8 && <button type="button" className="btn small" onClick={() => setF({ ...f, steps: [...f.steps, { afterMin: (Number(f.steps[f.steps.length - 1]?.afterMin) || 0) + 15, to: 'next' }] })}>Add a step</button>}</fieldset>
        <Notice kind="error">{msg}</Notice>
        <div className="ops-actions"><button className="btn primary">Save</button><button type="button" className="btn" onClick={close}>Cancel</button></div>
      </form>
    </Card>
  );
}

// ======================================================================= expiry dates
export function MonitorExpiries({ page }) {
  const meta = useMeta();
  const [r, reload, err] = useLoad(() => api.get('/api/expiries'), []);
  const [tab, setTab] = useState('soon');
  const [edit, setEdit] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !meta) return <Loading />;
  const can = meta.role !== 'viewer';
  const I = r.items;
  const expired = I.filter((x) => x.daysLeft < 0), soon = I.filter((x) => x.daysLeft >= 0 && x.daysLeft <= x.warnDays);
  const list = tab === 'soon' ? [...expired, ...soon] : tab === 'all' ? I : I.filter((x) => x.kind === tab);
  const kinds = [...new Set(I.map((x) => x.kind))];
  const tone = (x) => (x.daysLeft < 0 ? 'bad' : x.daysLeft <= 14 ? 'bad' : x.daysLeft <= x.warnDays ? 'warn' : 'good');
  return (
    <>
      <Hero eyebrow="Hex · Estate" title={page.title} sub={page.sub}>{can && <button className="btn primary" onClick={() => setEdit({ kind: 'sftp_key', name: '', expiresAt: '', targetId: '', detail: '', warnDays: 30, ownerGroup: '' })}><Icon name="plus" size={16} />Add a date</button>}</Hero>
      <Stats items={[{ k: 'EXPIRED', v: expired.length, s: expired.map((x) => x.name).join(', ') || 'nothing' }, { k: 'WITHIN 30 DAYS', v: I.filter((x) => x.daysLeft >= 0 && x.daysLeft <= 30).length, s: 'warnings at 30, 14, 7 and 1 days' },
        { k: 'TRACKED', v: I.length, s: `${I.filter((x) => x.source === 'found').length} found by Hex · ${I.filter((x) => x.source === 'manual').length} entered` }]} />
      {edit && <ExpiryForm e={edit} r={r} close={() => setEdit(null)} saved={() => { setEdit(null); reload(); }} />}
      <Card title="The next twelve months" sub="Each dot is something that expires; hover for what it is. Past the right edge: later than a year.">
        <ExpiryTimeline items={I} />
      </Card>
      <Tabs label="Which dates" value={tab} onChange={setTab} items={[{ id: 'soon', name: 'Needs attention', count: expired.length + soon.length }, { id: 'all', name: 'All', count: I.length }, ...kinds.map((k) => ({ id: k, name: r.kinds[k], count: I.filter((x) => x.kind === k).length }))]} />
      <div className="table-wrap"><table className="data"><thead><tr><th>What</th><th>Expires</th><th>Database</th><th>Team</th><th>How Hex knows</th><th /></tr></thead>
        <tbody>{list.map((x) => <tr key={x.id}>
          <td><strong>{x.name}</strong><div className="muted">{r.kinds[x.kind]}{x.detail ? ` · ${x.detail}` : ''}</div></td>
          <td><span className={`pill ${tone(x)}`}>{x.daysLeft < 0 ? 'Expired' : daysTxt(x.daysLeft)}</span><div className="muted">{dateTxt(x.expiresAt)}</div></td>
          <td>{x.db ? <Link className="link" to={`/hex/monDb/${x.targetId}`}>{x.db}</Link> : '—'}</td><td>{x.team || '—'}</td>
          <td className="muted">{x.source === 'found' ? `Read from the database, ${ago(x.seenAt)}` : 'Entered by hand'}</td>
          <td>{can && <span className="ops-actions"><button className="btn small" onClick={() => setEdit({ ...x, expiresAt: x.expiresAt.slice(0, 10), targetId: x.targetId || '', ownerGroup: x.ownerGroup || '' })}>{x.source === 'manual' ? 'Renew or change' : 'Warnings'}</button>
            {x.source === 'manual' && <button className="btn small danger" onClick={async () => { if (window.confirm(`Stop tracking ${x.name}?`)) { await api.del(`/api/expiries/${x.id}`); reload(); } }}>Remove</button>}</span>}</td></tr>)}
          {!list.length && <tr><td colSpan={6} className="muted">Nothing here.</td></tr>}</tbody></table></div>
    </>
  );
}
function ExpiryTimeline({ items }) {
  const [hover, setHover] = useState(null);
  const now = Date.now(), lo = now - 30 * DAY, hi = now + 365 * DAY;
  const W = 720, H = 120, pad = { l: 12, r: 12 };
  const x = (t) => pad.l + ((Math.min(Math.max(t, lo), hi) - lo) / (hi - lo)) * (W - pad.l - pad.r);
  const months = []; const d = new Date(lo); d.setDate(1); d.setMonth(d.getMonth() + 1);
  for (; d.getTime() < hi; d.setMonth(d.getMonth() + 1)) months.push(new Date(d));
  // stack dots that land near each other
  const placed = [];
  const dots = [...items].sort((a, b) => new Date(a.expiresAt) - new Date(b.expiresAt)).map((it) => { const cx = x(new Date(it.expiresAt).getTime()); let row = 0; while (placed.some((p) => p.row === row && Math.abs(p.cx - cx) < 13)) row++; placed.push({ cx, row }); return { it, cx, cy: 70 - row * 13 }; });
  const cls = (it) => (it.daysLeft < 0 || it.daysLeft <= 14 ? 'bad' : it.daysLeft <= it.warnDays ? 'warn' : 'ok');
  return (
    <div className="rel-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${items.length} expiry dates; ${items.filter((i) => i.daysLeft < 0).length} expired, ${items.filter((i) => i.daysLeft >= 0 && i.daysLeft <= 30).length} within 30 days`}>
        <line x1={pad.l} x2={W - pad.r} y1={84} y2={84} className="hx-grid" />
        {months.map((m) => <g key={m.toISOString()}><line x1={x(m.getTime())} x2={x(m.getTime())} y1={80} y2={88} className="hx-grid" /><text x={x(m.getTime())} y={104} textAnchor="middle" className="hx-axis">{m.toLocaleDateString('en-US', { month: 'short' })}{m.getMonth() === 0 ? ` ${m.getFullYear()}` : ''}</text></g>)}
        <rect x={x(now)} y={14} width={x(now + 30 * DAY) - x(now)} height={70} className="rel-window" />
        <line x1={x(now)} x2={x(now)} y1={10} y2={88} className="ops-today" /><text x={x(now) + 4} y={20} className="hx-axis">Today</text>
        {dots.map(({ it, cx, cy }) => <circle key={it.id} cx={cx} cy={cy} r={5.5} className={`rel-exp ${cls(it)}`} tabIndex={0} onMouseEnter={() => setHover({ it, cx })} onFocus={() => setHover({ it, cx })} onMouseLeave={() => setHover(null)} onBlur={() => setHover(null)}><title>{`${it.name}: ${dateTxt(it.expiresAt)}`}</title></circle>)}
      </svg>
      {hover && <div className="rel-tip" style={{ left: `${(hover.cx / W) * 100}%` }}><strong>{hover.it.name}</strong> · {hover.it.daysLeft < 0 ? 'expired' : 'expires'} {daysTxt(hover.it.daysLeft)} ({dateTxt(hover.it.expiresAt)})</div>}
      <div className="hx-legend"><span><i className="rel-key late" />Expired or within 14 days</span><span><i className="rel-key warn" />Within its warning time</span><span><i className="rel-key" />Later</span></div>
    </div>
  );
}
function ExpiryForm({ e: x, r, close, saved }) {
  const [f, setF] = useState(x);
  const [msg, setMsg] = useState(null);
  const found = x.source === 'found';
  const save = async (ev) => { ev.preventDefault(); try {
    const b = found ? { warnDays: Number(f.warnDays), ownerGroup: f.ownerGroup || null } : { kind: f.kind, name: f.name, expiresAt: new Date(`${f.expiresAt}T12:00:00`), targetId: f.targetId ? Number(f.targetId) : null, detail: f.detail, warnDays: Number(f.warnDays), ownerGroup: f.ownerGroup || null };
    if (f.id) await api.put(`/api/expiries/${f.id}`, b); else await api.post('/api/expiries', b); saved(); } catch (y) { setMsg(y.message); } };
  return (
    <Card title={found ? `Warnings for ${x.name}` : f.id ? `Renew or change ${x.name}` : 'Add an expiry date'} sub={found ? 'Hex reads this date from the database every hour, so renewing it there updates it here.' : 'For what Hex can’t read itself: SFTP and PGP keys, API secrets, licences. Renewed? Put in the new date.'}>
      <form className="ops-form" onSubmit={save}>
        {!found && <><div className="ops-row3"><Field label="What kind"><select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>{Object.entries(r.kinds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field label="Name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="JD Edwards SFTP key" /></Field>
          <Field label="Expires on"><input required type="date" value={f.expiresAt} onChange={(e) => setF({ ...f, expiresAt: e.target.value })} /></Field></div>
          <Field label="Database" hint="Optional"><select value={f.targetId} onChange={(e) => setF({ ...f, targetId: e.target.value })}><option value="">None</option>{r.targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
          <Field label="Notes" hint="How to renew it, who holds it"><input value={f.detail} onChange={(e) => setF({ ...f, detail: e.target.value })} /></Field></>}
        <div className="ops-row3"><Field label="Start warning (days before)"><input type="number" min="1" max="365" value={f.warnDays} onChange={(e) => setF({ ...f, warnDays: e.target.value })} /></Field>
          <Field label="Team that renews it" hint="They’re told, as well as the DBAs"><select value={f.ownerGroup} onChange={(e) => setF({ ...f, ownerGroup: e.target.value })}><option value="">DBAs only</option>{r.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field></div>
        <Notice kind="error">{msg}</Notice>
        <div className="ops-actions"><button className="btn primary">Save</button><button type="button" className="btn" onClick={close}>Cancel</button></div>
      </form>
    </Card>
  );
}

// ======================================================================= Hex's own health
export function MonitorHexHealth({ page }) {
  const meta = useMeta();
  const [h, reload, err] = useLoad(() => api.get('/api/hex/health'), []);
  const [hb, setHb] = useState(null);
  const [msg, setMsg] = useState(null);
  const perMin = useMemo(() => (h?.checks.perMinute || []).map((p) => [p.at, p.n]), [h]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!h || !meta) return <Loading />;
  const admin = meta.keySource !== undefined;
  const STATE = { good: ['Healthy', 'good', 'approve'], warn: ['Needs a look', 'warn', 'clock'], bad: ['Not working properly', 'bad', 'alert'] }[h.state];
  const test = async () => { try { const r = await api.post('/api/hex/heartbeat/test'); setMsg(r.result); reload(); } catch (e) { setMsg(e.message); } };
  const saveHb = async (e) => { e.preventDefault(); try { await api.put('/api/hex/heartbeat', hb); setHb(null); setMsg('Saved.'); reload(); } catch (x) { setMsg(x.message); } };
  const H = h.heartbeat;
  return (
    <>
      <Hero eyebrow="Hex · Admin" title={page.title} sub={page.sub}><button className="btn" onClick={reload}><Icon name="refresh" size={16} />Check again</button></Hero>
      <div className={`rel-state ${STATE[1]}`}><Icon name={STATE[2]} size={22} /><div><strong>{STATE[0]}</strong>{h.problems.length ? <ul>{h.problems.map((p, i) => <li key={i} className={p.level}>{p.text}</li>)}</ul> : <span className="muted">The scheduler is running, every database was checked on time and alerts are going out.</span>}</div></div>
      <Stats items={[{ k: 'SCHEDULER', v: h.scheduler.ageSec === null ? '—' : `${Math.round(h.scheduler.ageSec)} s ago`, s: `last round took ${h.scheduler.tookMs ?? '—'} ms` },
        { k: 'CHECKS A MINUTE', v: perMin.length ? Math.round(perMin.slice(-10).reduce((a, p) => a + p[1], 0) / Math.min(10, perMin.length)) : 0, s: `${h.checks.targets} databases` },
        { k: 'OVERDUE', v: h.checks.overdue.length, s: 'not checked in 3× their interval' }, { k: 'QUIET AGENTS', v: h.agents.quiet.length, s: `of ${h.agents.total}` }]} />
      <Card title="Heartbeat" sub="A ping to an outside service every minute; that service alerts when the pings stop, so someone hears if Hex itself goes down."
        end={admin && !H.fromEnv && <button className="btn small" onClick={() => setHb({ url: '', failUrl: '' })}>{H.configured ? 'Change' : 'Set up'}</button>}>
        {hb && <form className="ops-form" onSubmit={saveHb}>
          <Field label="Ping address (https)" hint="Hex POSTs here every minute while it’s healthy. Stored encrypted; never shown again."><input type="url" value={hb.url} onChange={(e) => setHb({ ...hb, url: e.target.value })} placeholder="https://hc-ping.com/…" /></Field>
          <Field label="Failure address" hint="Optional. Hex POSTs what’s wrong here when it’s running but unwell; without one it just stops pinging."><input type="url" value={hb.failUrl} onChange={(e) => setHb({ ...hb, failUrl: e.target.value })} placeholder="https://hc-ping.com/…/fail" /></Field>
          <div className="ops-actions"><button className="btn primary">Save</button><button type="button" className="btn" onClick={() => setHb(null)}>Cancel</button></div></form>}
        {H.configured ? <dl className="rel-dl"><dt>Pings</dt><dd>{H.host}{H.fromEnv && <span className="muted"> (set by HEX_HEARTBEAT_URL)</span>}</dd>{H.failHost && <><dt>Failures to</dt><dd>{H.failHost}</dd></>}
          <dt>Last ping</dt><dd>{H.lastAt ? <>{ago(H.lastAt)} · <span className={`pill ${H.lastOk ? 'good' : 'bad'}`}>{H.lastOk ? (H.lastState === 'bad' ? 'Reported a problem' : 'Sent') : `Failed: ${H.lastError}`}</span></> : 'Not yet'}</dd></dl>
          : <p className="muted">Not set up, so nobody hears if Hex itself goes down. Make a heartbeat (dead man’s switch) check in your monitoring service, such as a Dynatrace synthetic monitor, Healthchecks.io, Better Stack or Cronitor, and give Hex its ping address{admin ? '' : ' (an admin sets it here, or with HEX_HEARTBEAT_URL)'}.</p>}
        <Notice kind="ok">{msg}</Notice>
        {H.configured && <button className="btn small" onClick={test}>Send a ping now</button>}
      </Card>
      <Card title="Checks done" sub="Each minute over the last hour.">
        <LineChart points={perMin} from={new Date(Date.now() - 3600e3)} to={new Date()} step={60} height={140} label="Checks per minute, last hour" />
      </Card>
      {h.checks.overdue.length > 0 && <Card title="Databases not checked on time"><ul className="rel-list">{h.checks.overdue.map((t) => <li key={t.id}><Icon name="clock" size={14} /><span><Link className="link" to={`/hex/monDb/${t.id}`}>{t.name}</Link> <span className="muted">({t.mode === 'agent' ? 'through an agent' : t.mode}) · last checked {t.lastCheck ? ago(t.lastCheck) : 'never'}</span></span></li>)}</ul></Card>}
      <Card title="Background jobs" sub="Everything Hex runs on a timer, with how it went last time.">
        <div className="table-wrap"><table className="data"><thead><tr><th>Job</th><th>Runs</th><th>Last run</th><th>Took</th><th>Result</th></tr></thead>
          <tbody>{h.jobs.map((j) => <tr key={j.name}><td><strong>{j.name}</strong><div className="muted">{j.about}</div></td><td>{j.schedule}</td>
            <td>{j.lastStart ? ago(j.lastStart) : 'Not yet'}{j.late && <div><span className="pill warn">Late</span></div>}</td><td className="num">{j.tookMs === null ? '—' : j.tookMs >= 1000 ? `${(j.tookMs / 1000).toFixed(1)} s` : `${j.tookMs} ms`}</td>
            <td>{j.ok === null ? '—' : <span className={`pill ${j.ok ? 'good' : 'bad'}`}>{j.ok ? 'OK' : 'Failed'}</span>} <span className="muted">{j.result}</span>{j.failures > 0 && <div className="muted">{j.failures} of {j.runs} runs failed</div>}</td></tr>)}</tbody></table></div>
      </Card>
      <div className="rel-two">
        <Card title="Alert deliveries" sub="The last 24 hours, by channel.">{h.deliveries.length ? <div className="table-wrap"><table className="data"><thead><tr><th>Channel</th><th>Sent</th><th>Failed</th><th>Logged only</th></tr></thead>
          <tbody>{h.deliveries.map((d) => <tr key={d.channel}><td>{d.channel}</td><td className="num">{d.sent}</td><td className="num">{d.failed ? <span className="pill bad">{d.failed}</span> : 0}</td><td className="num">{d.logged}</td></tr>)}</tbody></table></div> : <p className="muted">No alerts went out.</p>}</Card>
        <Card title="Hex itself"><dl className="rel-dl">
          <dt>Version</dt><dd>Hex {h.process.version} · Node {h.process.node}</dd><dt>Running for</dt><dd>{dur(h.process.uptimeSec)} on {h.process.host}</dd>
          <dt>Memory</dt><dd>{bytes(h.process.rssBytes)} ({bytes(h.process.heapBytes)} heap)</dd>
          <dt>Database</dt><dd>{h.database.ok ? `answers in ${h.database.ms} ms` : 'not reachable'} · {bytes(h.database.sizeBytes)}</dd>
          <dt>Connections</dt><dd>{h.database.pool.total} open, {h.database.pool.idle} idle{h.database.pool.waiting ? `, ${h.database.pool.waiting} waiting` : ''}</dd>
          {h.agents.quiet.length > 0 && <><dt>Quiet agents</dt><dd>{h.agents.quiet.map((a) => `${a.name} (${a.lastSeen ? ago(a.lastSeen) : 'never'})`).join(', ')}</dd></>}
        </dl></Card>
      </div>
    </>
  );
}
