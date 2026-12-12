import { useState } from 'react';
import { api } from '../../api.js';
import { useSession } from '../../App.jsx';
import { Hero, Card, Stats, Pill, Field, Notice, Tabs, useLoad, Loading, More, DataTable } from '../../components/ui.jsx';
import { dateTime, when } from '../../format.js';

export function Control({ page }) {
  const [users] = useLoad(() => api.get('/api/admin/users'));
  const [act] = useLoad(() => api.get('/api/admin/activity'));
  const [mods] = useLoad(() => api.get('/api/admin/modules'));
  if (!users || !act || !mods) return <Loading />;
  const attention = users.filter((u) => u.status !== 'active');
  return (
    <>
      <Hero eyebrow="Admin · Control" title={page.title} sub={page.sub} />
      <Stats items={[{ k: 'PEOPLE', v: users.length, s: `${users.filter((u) => u.status === 'active').length} active` }, { k: 'ADMINS', v: users.filter((u) => u.is_admin).length, s: 'Can change settings' },
        { k: 'NEED ATTENTION', v: attention.length, s: 'Invited, suspended or reset' }, { k: 'AREAS AND MODULES', v: mods.length, s: `${mods.filter((m) => m.enabled).length} on` }]} />
      <div className="grid2">
        <Card title="Needs attention" end={<More to="/admin/users">Users</More>}><div className="rows">{attention.map((u) => <div className="row" key={u.id}><span className="main"><span className="title">{u.name}</span><span className="sub">{u.email}</span></span><Pill status={u.status} /></div>)}{!attention.length && <p className="empty">All clear.</p>}</div></Card>
        <Card title="Recent activity" end={<More to="/admin/activity">Activity</More>}><div className="rows">{act.slice(0, 8).map((a) => <div className="row" key={a.id}><span className="main"><span className="title">{a.action}{a.record ? ': ' + a.record : ''}</span><span className="sub">{a.person || 'System'} · {a.app}</span></span><span className="muted">{dateTime(a.at)}</span></div>)}</div></Card>
      </div>
    </>
  );
}

export function Users({ page }) {
  const me = useSession();
  const [users, reload] = useLoad(() => api.get('/api/admin/users'));
  const [f, setF] = useState({ name: '', email: '', title: '', is_admin: false }), [msg, setMsg] = useState(null);
  const invite = async (e) => { e.preventDefault(); try { const r = await api.post('/api/admin/users', f); setMsg({ ok: `Invited ${r.name}. If email isn’t set up, send them this link: ${r.inviteLink}` }); setF({ name: '', email: '', title: '', is_admin: false }); reload(); } catch (x) { setMsg({ err: x.message }); } };
  const act = async (fn, ok) => { try { const r = await fn(); setMsg({ ok: typeof ok === 'function' ? ok(r) : ok }); reload(); } catch (x) { setMsg({ err: x.message }); } };
  return (
    <>
      <Hero eyebrow="Admin · Users" title={page.title} sub={page.sub} />
      <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
      <Card title="Invite someone"><form className="form-grid" onSubmit={invite}>
        <Field label="Name"><input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Work email"><input type="email" required value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Job title"><input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <label className="check" style={{ alignSelf: 'end' }}><input type="checkbox" checked={f.is_admin} onChange={(e) => setF({ ...f, is_admin: e.target.checked })} />Admin</label>
        <div style={{ alignSelf: 'end' }}><button className="btn primary">Send invite</button></div>
      </form></Card>
      <Card title="People" sub={users ? `${users.length}` : ''}>{!users ? <Loading /> : <div className="rows">{users.map((u) => (
        <div className="row" key={u.id}>
          <span className="main"><span className="title">{u.name}{u.is_admin ? ' · admin' : ''}</span><span className="sub">{u.email} · {u.title || '—'} · {Object.entries(u.access).map(([a, r]) => `${a}${r !== 'member' ? ` (${r})` : ''}`).join(', ') || 'Core only'}</span></span>
          <span className="muted">{u.last_login_at ? 'Signed in ' + when(u.last_login_at) : 'Never signed in'}</span><Pill status={u.status} />
          {u.id !== me.user.id && <>
            <button className="btn small" onClick={() => act(() => api.post(`/api/admin/users/${u.id}/reset`), (r) => `Reset link sent to ${u.email}: ${r.link}`)}>Reset password</button>
            {u.status === 'suspended' ? <button className="btn small" onClick={() => act(() => api.patch(`/api/admin/users/${u.id}`, { status: 'active' }), `${u.name} can sign in again.`)}>Restore</button>
              : <button className="btn small danger" onClick={() => act(() => api.patch(`/api/admin/users/${u.id}`, { status: 'suspended' }), `${u.name} is suspended and signed out.`)}>Suspend</button>}
          </>}
        </div>
      ))}</div>}</Card>
    </>
  );
}

export function Groups({ page }) {
  const [groups, reload] = useLoad(() => api.get('/api/admin/groups'));
  const [users] = useLoad(() => api.get('/api/admin/users'));
  const [edit, setEdit] = useState(null), [msg, setMsg] = useState(null);
  const save = async () => { try { if (edit.id) await api.put(`/api/admin/groups/${edit.id}`, { name: edit.name, members: edit.members }); else await api.post('/api/admin/groups', { name: edit.name, members: edit.members }); setEdit(null); setMsg({ ok: 'Saved.' }); reload(); } catch (x) { setMsg({ err: x.message }); } };
  return (
    <>
      <Hero eyebrow="Admin · User groups" title={page.title} sub={page.sub}><button className="btn primary" onClick={() => setEdit({ name: '', members: [] })}>New group</button></Hero>
      <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
      {edit && users && <Card title={edit.id ? 'Edit group' : 'New group'}>
        <Field label="Name"><input value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }}>{users.map((u) => <label className="check" key={u.id}><input type="checkbox" checked={edit.members.includes(u.id)} onChange={(e) => setEdit({ ...edit, members: e.target.checked ? [...edit.members, u.id] : edit.members.filter((x) => x !== u.id) })} />{u.name}</label>)}</div>
        <div style={{ display: 'flex', gap: 8 }}><button className="btn primary" onClick={save}>Save</button><button className="btn" onClick={() => setEdit(null)}>Cancel</button></div>
      </Card>}
      <Card title="Groups">{!groups ? <Loading /> : <div className="rows">{groups.map((g) => (
        <div className="row" key={g.id}><span className="main"><span className="title">{g.name}</span><span className="sub">{g.members.map((m) => m.name).join(', ') || 'No members'}</span></span>
          <button className="btn small" onClick={() => setEdit({ id: g.id, name: g.name, members: g.members.map((m) => m.id) })}>Edit</button>
          <button className="btn small danger" onClick={async () => { await api.del(`/api/admin/groups/${g.id}`); reload(); }}>Delete</button></div>
      ))}</div>}</Card>
    </>
  );
}

export function Activity({ page }) {
  const [f, setF] = useState({ person: '', action: '', record: '' });
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const [rows] = useLoad(() => api.get('/api/admin/activity?' + qs), [qs]);
  return (
    <>
      <Hero eyebrow="Admin · Activity" title={page.title} sub={page.sub} />
      <Card title="Filter"><div className="form-grid">
        <Field label="Person"><input value={f.person} onChange={(e) => setF({ ...f, person: e.target.value })} /></Field>
        <Field label="Action"><input value={f.action} onChange={(e) => setF({ ...f, action: e.target.value })} /></Field>
        <Field label="Record or Doc ID"><input value={f.record} onChange={(e) => setF({ ...f, record: e.target.value })} /></Field>
      </div></Card>
      <Card title="Log" sub="Newest first">{!rows ? <Loading /> : <DataTable filterable={false} data={{ columns: [{ key: 'at', label: 'When', type: 'datetime' }, { key: 'person', label: 'Person' }, { key: 'app', label: 'App' }, { key: 'action', label: 'Action' }, { key: 'record', label: 'Record' }, { key: 'ip', label: 'IP' }], rows: rows.map((r) => ({ ...r, person: r.person || 'System' })), statusLabels: {} }} />}</Card>
    </>
  );
}

export function Modules({ page }) {
  const me = useSession();
  const [mods, reload] = useLoad(() => api.get('/api/admin/modules'));
  const toggle = async (m) => { await api.put(`/api/admin/modules/${m.id}`, { enabled: !m.enabled }); reload(); me.reload(); };
  return (
    <>
      <Hero eyebrow="Admin · Modules" title={page.title} sub={page.sub} />
      {!mods ? <Loading /> : mods.map((m) => (
        <Card key={m.id} title={m.name} sub={`${m.kind === 'module' ? 'Add-on module' : 'Built-in area'} · ${m.version}`} end={m.kind === 'module' ? <button className="btn small" onClick={() => toggle(m)}>{m.enabled ? 'Turn off' : 'Turn on'}</button> : <span className="pill good">Always on</span>}>
          <p style={{ margin: 0 }}>{m.description}</p>
          <p className="muted" style={{ margin: 0 }}>{m.everyone ? 'Everyone can use it.' : `${m.seats} ${m.seats === 1 ? 'person has' : 'people have'} access.`}{m.roles.length ? ' Roles: ' + m.roles.map((r) => r.name).join(', ') + '.' : ''}</p>
        </Card>
      ))}
    </>
  );
}

export function Provisioning({ page }) {
  const me = useSession();
  const [users, reload] = useLoad(() => api.get('/api/admin/users'));
  const [mods] = useLoad(() => api.get('/api/admin/modules'));
  const [msg, setMsg] = useState(null);
  if (!users || !mods) return <Loading />;
  const areas = mods.filter((m) => !['core', 'admin'].includes(m.id));
  const set = async (u, m, role) => { try { await api.put(`/api/admin/access/${u.id}/${m.id}`, { role }); reload(); if (u.id === me.user.id) me.reload(); setMsg({ ok: `${u.name}: ${m.name} ${role === 'none' ? 'removed' : 'set to ' + role}.` }); } catch (x) { setMsg({ err: x.message }); } };
  return (
    <>
      <Hero eyebrow="Admin · Provisioning" title={page.title} sub={page.sub} />
      <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
      <Card title="Who sees what" sub="Core is always on. Admin is set on the Users page.">
        <div className="table-wrap"><table className="data">
          <thead><tr><th>Person</th>{areas.map((m) => <th key={m.id}>{m.name}</th>)}</tr></thead>
          <tbody>{users.map((u) => <tr key={u.id}><td>{u.name}<div className="muted" style={{ fontWeight: 400 }}>{u.title}</div></td>
            {areas.map((m) => { const roles = m.roles.length ? m.roles : [{ id: 'member', name: 'Member' }]; const v = u.access[m.id] || 'none'; return (
              <td key={m.id}><select className="input" aria-label={`${m.name} access for ${u.name}`} value={v} onChange={(e) => set(u, m, e.target.value)} style={{ height: 34, borderColor: v === 'none' ? undefined : 'var(--accent)' }}>
                <option value="none">No access</option>{roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></td>); })}
          </tr>)}</tbody>
        </table></div>
      </Card>
    </>
  );
}

void Tabs;
