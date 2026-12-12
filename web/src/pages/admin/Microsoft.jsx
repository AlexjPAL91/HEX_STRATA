// Admin › Microsoft sign-in: whether it's on, what to register in Entra, and which Strata groups follow Entra groups
// (Document Vault category access granted to those groups then follows Entra).
import { useState } from 'react';
import { api } from '../../api.js';
import { Hero, Card, Notice, useLoad, Loading, Pill } from '../../components/ui.jsx';

function GroupLink({ g, onSaved }) {
  const [v, setV] = useState(g.entra_group_id || ''), [err, setErr] = useState('');
  const save = async (value) => { setErr(''); try { await api.put(`/api/admin/groups/${g.id}/entra`, { entra_group_id: value || null }); onSaved(); } catch (x) { setErr(x.details?.[0]?.message || x.message); } };
  return (
    <div className="row">
      <span className="main"><span className="title">{g.name}</span><span className="sub">{g.members} {g.members === 1 ? 'person' : 'people'}{g.entra_group_id ? ' · follows Entra' : ' · managed in Strata'}</span>{err && <span className="sub" style={{ color: 'var(--danger)' }}>{err}</span>}</span>
      <input className="input mono" style={{ height: 34, width: 330, maxWidth: '100%' }} placeholder="Entra group Object ID" aria-label={`Entra group for ${g.name}`} value={v} onChange={(e) => setV(e.target.value.trim())} />
      <button className="btn small primary" disabled={v === (g.entra_group_id || '')} onClick={() => save(v)}>Link</button>
      {g.entra_group_id && <button className="btn small" onClick={() => { setV(''); save(''); }}>Unlink</button>}
    </div>
  );
}

export function Microsoft({ page }) {
  const [s, reload, err] = useLoad(() => api.get('/api/admin/microsoft'), []);
  if (err) return <><Hero eyebrow="Admin" title={page.title} sub={page.sub} /><Notice kind="error">{err.message}</Notice></>;
  if (!s) return <><Hero eyebrow="Admin" title={page.title} sub={page.sub} /><Loading /></>;
  const yes = (b) => <Pill status={b ? 'active' : 'draft'} labels={{ active: 'On', draft: 'Off' }} />;
  return (
    <>
      <Hero eyebrow="Admin" title={page.title} sub={page.sub} />
      <Card title="Status" end={yes(s.enabled)}>
        {!s.enabled && <Notice>Set MS_TENANT_ID, MS_CLIENT_ID and MS_CLIENT_SECRET in Render › Environment to turn it on. You can use PAL Timeline’s app registration: add the redirect address below to it. Full steps: docs/MICROSOFT-SIGN-IN.md.</Notice>}
        <div className="rows" style={{ marginTop: 10 }}>
          <div className="row"><span className="main"><span className="title">Redirect address to register</span><span className="sub">Entra › App registrations › your app › Authentication › Web</span></span><code className="mono-wrap">{s.redirectUri}</code></div>
          <div className="row"><span className="main"><span className="title">Tenant</span></span><code>{s.tenantId || 'not set'}</code></div>
          <div className="row"><span className="main"><span className="title">Create accounts on first sign-in</span><span className="sub">MS_AUTO_CREATE. Off: an admin invites people first, and their Microsoft account links by email.</span></span>{yes(s.autoCreate)}</div>
          <div className="row"><span className="main"><span className="title">Entra groups mapped to areas and roles</span><span className="sub">MS_GROUP_MAP</span></span><strong>{s.groupMap}</strong></div>
          <div className="row"><span className="main"><span className="title">Password sign-in</span><span className="sub">Admins can always use a password, so nobody is locked out.</span></span>{yes(s.passwordSignIn)}</div>
          <div className="row"><span className="main"><span className="title">Accounts linked to Microsoft</span></span><strong>{s.linkedUsers}</strong></div>
        </div>
      </Card>
      <Card title="Groups that follow Entra" sub="Document Vault access granted to these groups follows Entra">
        <p className="muted" style={{ marginTop: 0 }}>Paste a security group’s Object ID from Entra › Groups. Each time someone signs in with Microsoft, Strata adds them to or removes them from the linked groups to match. Groups left unlinked are managed in Admin › User groups. This needs a groups claim on the app registration (Token configuration › Add groups claim › Security groups, in the ID token).</p>
        <div className="rows">{s.groups.map((g) => <GroupLink key={g.id} g={g} onSaved={reload} />)}{!s.groups.length && <p className="empty">No groups yet. Create them in Admin › User groups, then link them here.</p>}</div>
      </Card>
    </>
  );
}
