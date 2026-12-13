// Admin › Notification channels (shared destinations, text-message setup, the delivery log),
// and each person's own email, text and call choices under Configure.
import { useState } from 'react';
import { api } from '../../api.js';
import { Hero, Card, Notice, Field, Loading, Tabs, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';

export const KIND = {
  teams: { name: 'Microsoft Teams', icon: 'users', what: 'An alert card in a channel, with Acknowledge, Ask Dex and Open in Hex.', field: 'url',
    how: 'In the Teams channel: … › Workflows › “Post to a channel when a webhook request is received”. Copy the address it gives you.' },
  slack: { name: 'Slack', icon: 'link', what: 'An alert message in a channel, with the same three buttons.', field: 'url',
    how: 'In Slack: create an app, turn on Incoming Webhooks, add one for the channel and copy its https://hooks.slack.com/services/… address.' },
  pagerduty: { name: 'PagerDuty', icon: 'bell', what: 'Opens a PagerDuty incident for each alert and resolves it when Hex’s clears, so on-call rotations and escalation apply.', field: 'routingKey',
    how: 'In PagerDuty: Service › Integrations › Add › Events API v2. Copy its integration (routing) key.' },
  webhook: { name: 'Webhook', icon: 'zap', what: 'A signed JSON post for ServiceNow, Opsgenie, your own tools… Each post carries X-Hex-Signature: sha256 of “timestamp.body” with the signing secret.', field: 'url',
    how: 'Give an https address that accepts POST. Add a signing secret so the receiver can check it came from Hex.' },
};
const SEV = [['info', 'Info and up'], ['warning', 'Warnings and up'], ['critical', 'Critical only']];
const STATUS = { sent: 'good', failed: 'bad', logged: 'neutral', skipped: 'warn' };
const CH = { email: 'Email', sms: 'Text', call: 'Call', teams: 'Teams', slack: 'Slack', webhook: 'Webhook', pagerduty: 'PagerDuty' };
const when = (d) => new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export function MonitorChannels({ page }) {
  const [r, reload, err] = useLoad(() => api.get('/api/notify/channels'), []);
  const [targets] = useLoad(() => api.get('/api/monitor/targets'), []);
  const [groups] = useLoad(() => api.get('/api/monitor/routing').then((x) => x.groups || []).catch(() => []), []);
  const [me] = useLoad(() => api.get('/api/me'), []);
  const [adding, setAdding] = useState(null), [editing, setEditing] = useState(null), [msg, setMsg] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r || !me) return <Loading />;
  const admin = me.user.is_admin;
  const test = async (c) => { setMsg(null); const x = await api.post(`/api/notify/channels/${c.id}/test`); setMsg(x.ok ? ['ok', `Sent a test to ${c.name}. Check it arrived.`] : ['error', `${c.name}: ${x.error}`]); reload(); };
  const remove = async (c) => { if (!window.confirm(`Remove ${c.name}?`)) return; await api.del(`/api/notify/channels/${c.id}`); reload(); };
  return (
    <>
      <Hero eyebrow="Hex · Monitoring setup" title={page.title} sub={page.sub} />
      {msg && <Notice kind={msg[0]}>{msg[1]}</Notice>}
      {!admin && <Notice>Admins add and change channels. You can send tests and read the log.</Notice>}
      <div className="nc-kinds">{Object.entries(KIND).map(([k, v]) => (
        <div key={k} className="nc-kind"><span className={`nc-ic k-${k}`}><Icon name={v.icon} size={18} /></span><div><strong>{v.name}</strong><span className="muted">{v.what}</span></div>
          {admin && <button className="btn small" onClick={() => { setEditing(null); setAdding(k); }}><Icon name="plus" size={14} />Add</button>}</div>))}</div>
      {(adding || editing) && <ChannelForm kind={adding || editing.kind} start={editing} targets={targets || []} groups={groups || []} onDone={() => { setAdding(null); setEditing(null); reload(); }} />}
      <Card title="Shared destinations" sub="Each one gets every alert that matches its filters. During planned maintenance, a window’s alert workflow decides first.">
        {!r.items.length ? <p className="muted" style={{ margin: 0 }}>None yet. Add Teams, Slack, PagerDuty or a webhook above.</p> :
          <ul className="nc-list">{r.items.map((c) => (
            <li key={c.id} className={c.enabled ? '' : 'off'}>
              <span className={`nc-ic k-${c.kind}`}><Icon name={KIND[c.kind].icon} size={16} /></span>
              <div><strong>{c.name}</strong> <span className="muted">· {KIND[c.kind].name} · {c.hint}</span>
                <div className="muted nc-meta">{SEV.find(([k]) => k === c.minSeverity)?.[1]}{c.targetIds.length ? ` · ${c.targetIds.length} databases` : ' · every database'}{c.groupId ? ` · ${(groups || []).find((g) => g.id === c.groupId)?.name || 'one owner group'}` : ''}{c.onClear ? ' · says when it clears' : ''}{c.security ? ' · security signals' : ''}{c.enabled ? '' : ' · switched off'}</div>
                <div className="nc-meta">{c.lastError ? <span className="nc-bad"><Icon name="alert" size={13} /> {c.lastError}</span> : c.lastOkAt ? <span className="nc-good"><Icon name="check" size={13} /> Last delivered {when(c.lastOkAt)}</span> : <span className="muted">Nothing sent yet</span>}</div></div>
              <span className="tabs"><button className="btn small" onClick={() => test(c)}>Send a test</button>{admin && <><button className="btn small" onClick={() => { setAdding(null); setEditing(c); }}>Change</button><button className="btn small" onClick={() => remove(c)} aria-label={`Remove ${c.name}`}><Icon name="close" size={13} /></button></>}</span>
            </li>))}</ul>}
      </Card>
      <div className="grid2" style={{ alignItems: 'start' }}>
        <Card title="Email" sub="Each person turns it on for themselves under Configure › Alerts and digest.">
          {r.email.ready ? <p style={{ margin: 0 }}><span className="pill good">Ready</span> Sent from {r.email.from}.</p>
            : <Notice kind="warn">No SMTP server is set, so emails are kept in Hex’s outbox instead of sent. Set SMTP_HOST, SMTP_USER, SMTP_PASS and SMTP_FROM on the server.</Notice>}
        </Card>
        <SmsSetup sms={r.sms} admin={admin} reload={reload} />
      </div>
      <Card title="Links in alerts" sub="Acknowledge, Ask Dex and Open in Hex point here. Set PUBLIC_URL on the server if it’s wrong.">
        <code>{r.publicUrl}</code>
      </Card>
      <Card title="What was sent" sub="The last 60 deliveries on every channel.">
        <div className="table-wrap"><table className="data"><thead><tr><th>When</th><th>Channel</th><th>To</th><th>What</th><th>Result</th></tr></thead>
          <tbody>{r.deliveries.map((d) => <tr key={d.id}><td style={{ whiteSpace: 'nowrap' }}>{when(d.at)}</td><td>{CH[d.channel] || d.channel}</td><td>{d.person || d.channel_name || '—'}</td><td>{d.title}</td>
            <td><span className={`pill ${STATUS[d.status] || 'neutral'}`}>{{ sent: 'Sent', failed: 'Failed', logged: 'Kept (not set up)', skipped: 'Skipped' }[d.status] || d.status}</span>{d.error && <div className="muted" style={{ fontSize: 12 }}>{d.error}</div>}</td></tr>)}
            {!r.deliveries.length && <tr><td colSpan={5} className="muted">Nothing sent yet.</td></tr>}</tbody></table></div>
      </Card>
    </>
  );
}

function ChannelForm({ kind, start, targets, groups, onDone }) {
  const K = KIND[kind];
  const [f, setF] = useState(() => ({ name: start?.name || K.name, url: '', signingSecret: '', routingKey: '', minSeverity: start?.minSeverity || (kind === 'pagerduty' ? 'critical' : 'warning'),
    targetIds: start?.targetIds || [], groupId: start?.groupId || '', onClear: start?.onClear ?? true, security: start?.security ?? kind !== 'pagerduty', enabled: start?.enabled ?? true }));
  const [msg, setMsg] = useState(null), [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = async () => {
    setBusy(true); setMsg(null);
    const body = { kind, name: f.name, minSeverity: f.minSeverity, targetIds: f.targetIds, groupId: f.groupId || null, onClear: f.onClear, security: f.security, enabled: f.enabled,
      ...(f.url ? { url: f.url } : {}), ...(f.signingSecret ? { signingSecret: f.signingSecret } : {}), ...(f.routingKey ? { routingKey: f.routingKey } : {}) };
    try { if (start) await api.put(`/api/notify/channels/${start.id}`, body); else await api.post('/api/notify/channels', body); onDone(); } catch (e) { setMsg(e.message); }
    setBusy(false);
  };
  return (
    <Card title={start ? `Change ${start.name}` : `Add ${K.name}`} sub={K.how}>
      <div className="hx-form">
        <Field label="Name"><input value={f.name} onChange={set('name')} placeholder="#db-alerts" /></Field>
        {K.field === 'url' ? <Field label="Address" hint={start ? 'Leave empty to keep the saved one. Stored encrypted.' : 'Stored encrypted; never shown again'}><input value={f.url} onChange={set('url')} placeholder="https://…" autoComplete="off" /></Field>
          : <Field label="Routing key" hint={start ? 'Leave empty to keep the saved one.' : 'Stored encrypted'}><input value={f.routingKey} onChange={set('routingKey')} autoComplete="off" /></Field>}
        {kind === 'webhook' && <Field label="Signing secret" hint="Optional but recommended"><input value={f.signingSecret} onChange={set('signingSecret')} autoComplete="off" /></Field>}
        <Field label="Which alerts"><select value={f.minSeverity} onChange={set('minSeverity')}>{SEV.map(([k, n]) => <option key={k} value={k}>{n}</option>)}</select></Field>
        <Field label="Only databases owned by"><select value={f.groupId} onChange={set('groupId')}><option value="">Any owner</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
      </div>
      <div className="ag-label">Databases <span className="muted" style={{ textTransform: 'none', letterSpacing: 0 }}>(none chosen: every database)</span></div>
      <div className="mt-pick">{targets.map((t) => <button key={t.id} type="button" className="db-kind" aria-pressed={f.targetIds.includes(t.id)} onClick={() => setF({ ...f, targetIds: f.targetIds.includes(t.id) ? f.targetIds.filter((x) => x !== t.id) : [...f.targetIds, t.id] })}>{t.name}</button>)}</div>
      <div className="tabs" style={{ marginTop: 10 }}>
        <label className="hx-check"><input type="checkbox" checked={f.onClear} onChange={set('onClear')} /> Say when an incident clears{kind === 'pagerduty' ? ' (resolves it in PagerDuty)' : ''}</label>
        <label className="hx-check"><input type="checkbox" checked={f.security} onChange={set('security')} /> Security signals too</label>
        <label className="hx-check"><input type="checkbox" checked={f.enabled} onChange={set('enabled')} /> On</label></div>
      {msg && <Notice kind="error">{msg}</Notice>}
      <div className="tabs"><button className="btn primary" disabled={busy || !f.name.trim() || (!start && !(f.url || f.routingKey))} onClick={save}>{start ? 'Save changes' : 'Add it'}</button><button className="btn" onClick={onDone}>Cancel</button></div>
    </Card>
  );
}

function SmsSetup({ sms, admin, reload }) {
  const [f, setF] = useState({ sid: '', token: '', from: '' }), [open, setOpen] = useState(false), [msg, setMsg] = useState(null);
  const save = async () => { setMsg(null); try { await api.put('/api/notify/sms', f); setOpen(false); setF({ sid: '', token: '', from: '' }); reload(); } catch (e) { setMsg(e.message); } };
  return (
    <Card title="Text messages and phone calls" sub="Through Twilio. Each person adds their mobile number under Configure; calls are for critical alerts only. At most 20 texts and calls per person an hour."
      end={admin && <button className="btn small" onClick={() => setOpen(!open)}>{sms.ready ? 'Change' : 'Set up'}</button>}>
      {sms.ready ? <p style={{ margin: 0 }}><span className="pill good">Ready</span> From {sms.from} · account {sms.sid}{sms.source === 'env' ? ' · from the server’s TWILIO_* settings' : ''}</p>
        : <p className="muted" style={{ margin: 0 }}>Not set up. Texts and calls are logged instead of sent.</p>}
      {open && <div className="hx-form" style={{ marginTop: 10 }}>
        <Field label="Account SID"><input value={f.sid} onChange={(e) => setF({ ...f, sid: e.target.value })} placeholder="AC…" autoComplete="off" /></Field>
        <Field label="Auth token" hint="Stored encrypted"><input type="password" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} autoComplete="new-password" /></Field>
        <Field label="From number"><input value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} placeholder="+15551234567" /></Field>
        {msg && <Notice kind="error">{msg}</Notice>}
        <div className="tabs"><button className="btn primary" onClick={save}>Save</button>{sms.ready && sms.source === 'settings' && <button className="btn" onClick={async () => { await api.put('/api/notify/sms', { clear: true }); reload(); }}>Remove</button>}</div></div>}
    </Card>
  );
}

/** Configure › Alerts and digest: how alerts reach me. */
export function MyChannels() {
  const [r, reload, err] = useLoad(() => api.get('/api/me/channels'), []);
  const [f, setF] = useState(null), [msg, setMsg] = useState(null);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const v = f || r;
  const set = (k, val) => setF({ ...v, [k]: val });
  const save = async () => { setMsg(null); try { await api.put('/api/me/channels', { emailOn: v.emailOn, emailMin: v.emailMin, phone: v.phone, smsOn: v.smsOn, smsMin: v.smsMin, callOn: v.callOn }); setF(null); reload(); setMsg(['ok', 'Saved.']); } catch (e) { setMsg(['error', e.message]); } };
  const test = async () => { setMsg(null); const x = await api.post('/api/me/channels/test'); setMsg(x.sent.length ? ['ok', `Test: ${x.sent.map((s) => `${CH[s.channel]} ${s.status === 'logged' ? 'kept (not set up on the server)' : s.status}${s.error ? ` (${s.error})` : ''}`).join(', ')}.`] : ['error', 'Turn on email, texts or calls first.']); reload(); };
  return (
    <Card title="How alerts reach you" sub="Besides the bell. You get what the alert routes send you, by your lowest severity above; these choose the channels.">
      <div className="nc-me">
        <div className="nc-row"><label className="hx-check"><input type="checkbox" checked={v.emailOn} onChange={(e) => set('emailOn', e.target.checked)} /> <strong>Email</strong> <span className="muted">to {r.email}</span></label>
          <Tabs label="Email severity" value={v.emailMin} onChange={(x) => set('emailMin', x)} items={[{ id: 'warning', name: 'Warnings and up' }, { id: 'critical', name: 'Critical only' }]} />
          {!r.emailReady && <span className="muted nc-note">The server has no SMTP settings yet, so emails are kept, not sent.</span>}</div>
        <div className="nc-row"><Field label="Mobile number" hint="International form, such as +15551234567"><input value={v.phone} onChange={(e) => set('phone', e.target.value)} placeholder="+1…" inputMode="tel" /></Field></div>
        <div className="nc-row"><label className="hx-check"><input type="checkbox" checked={v.smsOn} onChange={(e) => set('smsOn', e.target.checked)} /> <strong>Text message</strong></label>
          <Tabs label="Text severity" value={v.smsMin} onChange={(x) => set('smsMin', x)} items={[{ id: 'warning', name: 'Warnings and up' }, { id: 'critical', name: 'Critical only' }]} /></div>
        <div className="nc-row"><label className="hx-check"><input type="checkbox" checked={v.callOn} onChange={(e) => set('callOn', e.target.checked)} /> <strong>Phone call</strong> <span className="muted">for critical alerts only: Hex reads the alert out</span></label>
          {!r.smsReady && <span className="muted nc-note">Texts and calls aren’t set up on the server yet, so they’re logged, not sent.</span>}</div>
      </div>
      {msg && <Notice kind={msg[0]}>{msg[1]}</Notice>}
      <div className="tabs"><button className="btn primary" onClick={save} disabled={!f}>Save</button><button className="btn" onClick={test}>Send me a test</button></div>
      {r.recent.length > 0 && <><div className="ag-label" style={{ marginTop: 12 }}>Recently sent to you</div>
        <ul className="nc-recent">{r.recent.map((d, i) => <li key={i}><span className={`pill ${STATUS[d.status] || 'neutral'}`}>{CH[d.channel]}</span>{d.title}<span className="muted">{when(d.at)}</span></li>)}</ul></>}
    </Card>
  );
}
