import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useSession } from '../../App.jsx';
import { Hero, Card, Pill, Tabs, Field, Notice, useLoad, Loading } from '../../components/ui.jsx';
import { money, when, date, time, dateTime } from '../../format.js';

const STATUSES = [['open', 'Open'], ['in_progress', 'In progress'], ['waiting', 'Waiting'], ['in_review', 'In review'], ['done', 'Done']];

export function Tasks({ page }) {
  const [scope, setScope] = useState('mine');
  const [tasks, reload] = useLoad(() => api.get(`/api/core/tasks?scope=${scope}`), [scope]);
  const [form, setForm] = useState({ title: '', summary: '', priority: 'normal', due: '' });
  const [msg, setMsg] = useState(null);
  const add = async (e) => {
    e.preventDefault();
    try { await api.post('/api/core/tasks', { title: form.title, summary: form.summary, priority: form.priority, due_at: form.due ? new Date(form.due + 'T17:00:00').toISOString() : null }); setForm({ title: '', summary: '', priority: 'normal', due: '' }); setMsg({ ok: 'Task added.' }); reload(); }
    catch (x) { setMsg({ err: x.message }); }
  };
  const setStatus = async (code, status) => { await api.patch(`/api/core/tasks/${code}`, { status }); reload(); };
  return (
    <>
      <Hero eyebrow="Core · Tasks" title={page.title} sub={page.sub} />
      <Card title="New task">
        <form className="form-grid" onSubmit={add}>
          <Field label="What needs doing"><input required value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
          <Field label="Due"><input type="date" value={form.due} onChange={(e) => setForm({ ...form, due: e.target.value })} /></Field>
          <Field label="Priority"><select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}><option value="high">High</option><option value="normal">Normal</option><option value="low">Low</option></select></Field>
          <Field label="Notes"><input value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} /></Field>
          <div style={{ alignSelf: 'end' }}><button className="btn primary">Add task</button></div>
        </form>
        <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
      </Card>
      <Card title="Tasks" end={<Tabs label="Whose" value={scope} onChange={setScope} items={[{ id: 'mine', name: 'Mine' }, { id: 'all', name: 'Everyone’s' }]} />}>
        {!tasks ? <Loading /> : (
          <div className="rows">{tasks.map((t) => (
            <div className={`row ${t.priority === 'high' && t.status !== 'done' ? 'hi' : ''}`} key={t.id}>
              <span className="main"><span className="sub mono">{t.code}{t.from_text ? ' · ' + t.from_text : ''}{scope === 'all' ? ' · ' + (t.owner || '') : ''}</span><span className="title">{t.title}</span>{t.summary && <span className="sub">{t.summary}</span>}{t.waiting_on && <span className="sub">Waiting on {t.waiting_on}</span>}</span>
              <span className="muted">{when(t.due_at)}</span>
              <select className="input" aria-label={`Status of ${t.code}`} value={t.status} onChange={(e) => setStatus(t.code, e.target.value)} style={{ height: 34 }}>{STATUSES.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select>
            </div>
          ))}{!tasks.length && <p className="empty">No tasks.</p>}</div>
        )}
      </Card>
    </>
  );
}

export function Approvals({ page }) {
  const me = useSession();
  const [status, setStatus] = useState('pending');
  const [list, reload] = useLoad(() => api.get(`/api/core/approvals?status=${status}`), [status]);
  const [reason, setReason] = useState({}), [msg, setMsg] = useState(null);
  const decide = async (a, decision) => {
    try { await api.post(`/api/core/approvals/${a.id}/decide`, { decision, reason: reason[a.id] || '' }); setMsg({ ok: `${decision === 'approved' ? 'Approved' : 'Rejected'}: ${a.title}` }); reload(); me.reload(); }
    catch (x) { setMsg({ err: x.message }); }
  };
  return (
    <>
      <Hero eyebrow="Core · Approvals" title={page.title} sub={page.sub} />
      <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
      <Card title="Approvals" end={<Tabs label="Status" value={status} onChange={setStatus} items={[{ id: 'pending', name: 'Waiting' }, { id: 'approved', name: 'Approved' }, { id: 'rejected', name: 'Rejected' }, { id: 'all', name: 'All' }]} />}>
        {!list ? <Loading /> : <div className="rows">{list.map((a) => (
          <div className="row" key={a.id}>
            <span className="main"><span className="sub">{a.app}{a.ref ? ' · ' + a.ref : ''} · from {a.requested_by_name || 'Strata'}</span><span className="title">{a.title}</span><span className="sub">{a.detail}</span>{a.reason && <span className="sub">Reason: {a.reason}</span>}</span>
            {a.amount !== null && <strong>{money(a.amount, a.currency || 'USD')}</strong>}
            <span className="muted">{a.due_at ? 'Due ' + dateTime(a.due_at) : ''}</span>
            {a.status === 'pending' && a.approver_id === me.user.id ? (
              <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <input className="input" placeholder="Reason (needed to reject)" aria-label="Reason" value={reason[a.id] || ''} onChange={(e) => setReason({ ...reason, [a.id]: e.target.value })} style={{ height: 34 }} />
                <button className="btn small primary" onClick={() => decide(a, 'approved')}>Approve</button><button className="btn small danger" onClick={() => decide(a, 'rejected')}>Reject</button>
              </span>
            ) : <Pill status={a.status} />}
          </div>
        ))}{!list.length && <p className="empty">Nothing here.</p>}</div>}
      </Card>
    </>
  );
}

export function Notifications({ page }) {
  const me = useSession();
  const [list, reload] = useLoad(() => api.get('/api/notifications'));
  const all = async () => { await api.post('/api/notifications/read', { all: true }); reload(); me.reload(); };
  return (
    <>
      <Hero eyebrow="Core · Notifications" title={page.title} sub={page.sub}><button className="btn" onClick={all}>Mark all read</button></Hero>
      <Card title="Notifications">{!list ? <Loading /> : <div className="rows">{list.map((n) => (
        <Link className="row" key={n.id} to={n.link || '/core/notifications'} style={{ textDecoration: 'none', color: 'inherit', opacity: n.read_at ? 0.7 : 1 }}>
          <span className="main"><span className="sub">{n.app}</span><span className="title">{n.title}</span>{n.body && <span className="sub">{n.body}</span>}</span><span className="muted">{dateTime(n.created_at)}</span>{!n.read_at && <span className="pill info">New</span>}
        </Link>
      ))}{!list.length && <p className="empty">No notifications.</p>}</div>}</Card>
    </>
  );
}

const iso = (d) => d.toISOString().slice(0, 10);
export function Calendar({ page }) {
  const [start, setStart] = useState(() => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d; });
  const end = new Date(start); end.setDate(end.getDate() + 6);
  const [evs, reload] = useLoad(() => api.get(`/api/core/calendar?from=${iso(start)}&to=${iso(end)}`), [iso(start)]);
  const [f, setF] = useState({ title: '', date: iso(new Date()), time: '09:00', location: '' });
  const add = async (e) => { e.preventDefault(); await api.post('/api/core/calendar', { title: f.title, starts_at: new Date(`${f.date}T${f.time}`).toISOString(), location: f.location }); setF({ ...f, title: '' }); reload(); };
  const days = [...Array(7)].map((_, i) => { const d = new Date(start); d.setDate(d.getDate() + i); return d; });
  const shift = (n) => { const d = new Date(start); d.setDate(d.getDate() + n); setStart(d); };
  return (
    <>
      <Hero eyebrow="Core · Calendar" title={page.title} sub={page.sub}><button className="btn" onClick={() => shift(-7)}>‹ Previous</button><button className="btn" onClick={() => shift(7)}>Next ›</button></Hero>
      <Card title={`Week of ${date(start)}`}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 }}>
          {days.map((d) => (
            <div key={iso(d)} style={{ border: '1px solid var(--line2)', borderRadius: 12, padding: 10, minHeight: 120, background: iso(d) === iso(new Date()) ? 'var(--accent-soft)' : 'var(--surface2)' }}>
              <strong>{d.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric' })}</strong>
              {(evs || []).filter((e) => iso(new Date(e.starts_at)) === iso(d)).map((e) => <div key={e.id} style={{ marginTop: 6, fontSize: 13 }}><span className="mono muted">{e.all_day ? 'All day' : time(e.starts_at)}</span><br />{e.title}</div>)}
            </div>
          ))}
        </div>
      </Card>
      <Card title="Add an event"><form className="form-grid" onSubmit={add}>
        <Field label="Title"><input required value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label="Date"><input type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="Time"><input type="time" required value={f.time} onChange={(e) => setF({ ...f, time: e.target.value })} /></Field>
        <Field label="Where"><input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} /></Field>
        <div style={{ alignSelf: 'end' }}><button className="btn primary">Add</button></div>
      </form></Card>
    </>
  );
}

export function Time({ page }) {
  const [week, setWeek] = useState(() => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return iso(d); });
  const [rows, reload] = useLoad(() => api.get(`/api/core/time?week=${week}`), [week]);
  const [f, setF] = useState({ work_date: iso(new Date()), item: '', category: 'Project', hours: '1', billable: true });
  const [msg, setMsg] = useState(null);
  const add = async (e) => { e.preventDefault(); try { await api.post('/api/core/time', { ...f, hours: Number(f.hours) }); setF({ ...f, item: '' }); setMsg(null); reload(); } catch (x) { setMsg({ err: x.message }); } };
  const submit = async () => { const r = await api.post('/api/core/time/submit', { week }); setMsg({ ok: `${r.submitted} entries submitted.` }); reload(); };
  const total = (rows || []).reduce((n, r) => n + Number(r.hours), 0);
  return (
    <>
      <Hero eyebrow="Core · Time entry" title={page.title} sub={page.sub}><button className="btn primary" onClick={submit}>Submit the week</button></Hero>
      <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
      <Card title="Log time"><form className="form-grid" onSubmit={add}>
        <Field label="Date"><input type="date" required value={f.work_date} onChange={(e) => setF({ ...f, work_date: e.target.value })} /></Field>
        <Field label="What"><input required value={f.item} onChange={(e) => setF({ ...f, item: e.target.value })} /></Field>
        <Field label="Category"><select value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>{['Project', 'Meeting', 'Admin', 'Travel', 'Training'].map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Hours"><input type="number" step="0.25" min="0" max="24" required value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value })} /></Field>
        <label className="check" style={{ alignSelf: 'end' }}><input type="checkbox" checked={f.billable} onChange={(e) => setF({ ...f, billable: e.target.checked })} />Billable</label>
        <div style={{ alignSelf: 'end' }}><button className="btn primary">Add</button></div>
      </form></Card>
      <Card title={`Week of ${date(week)}`} sub={`${total} hours`} end={<span className="tabs"><button className="tab" onClick={() => { const d = new Date(week); d.setDate(d.getDate() - 7); setWeek(iso(d)); }}>‹</button><button className="tab" onClick={() => { const d = new Date(week); d.setDate(d.getDate() + 7); setWeek(iso(d)); }}>›</button></span>}>
        {!rows ? <Loading /> : <div className="rows">{rows.map((r) => (
          <div className="row" key={r.id}><span className="mono">{date(r.work_date)}</span><span className="main"><span className="title">{r.item}</span><span className="sub">{r.category}{r.billable ? ' · billable' : ''}</span></span><strong>{r.hours} h</strong><Pill status={r.status} />
            {r.status === 'draft' && <button className="btn small danger" onClick={async () => { await api.del(`/api/core/time/${r.id}`); reload(); }}>Delete</button>}</div>
        ))}{!rows.length && <p className="empty">Nothing logged this week.</p>}</div>}
      </Card>
    </>
  );
}
