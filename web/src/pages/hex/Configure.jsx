// Configure: each person's own settings. What alerts reach them, Dex's daily digest, and linking Teams and Slack.
import { useEffect, useState } from 'react';
import { MyChannels } from './Channels.jsx';
import { PushDevices } from './Share.jsx';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Notice, Field, Loading, Tabs, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { DexText } from '../../dex.jsx';

const hourName = (h) => new Date(2026, 0, 1, h).toLocaleTimeString('en-US', { hour: 'numeric' });

export function ConfigAlerts({ page }) {
  const [p, reload, err] = useLoad(() => api.get('/api/me/monitor-prefs'));
  const [targets] = useLoad(() => api.get('/api/monitor/targets'));
  const [f, setF] = useState(null), [msg, setMsg] = useState(null), [busy, setBusy] = useState(false);
  const nav = useNavigate();
  useEffect(() => { if (p) setF(p); }, [p]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!f || !targets) return <Loading />;
  const toggle = (k, id) => setF({ ...f, [k]: f[k].includes(id) ? f[k].filter((x) => x !== id) : [...f[k], id] });
  const save = async () => { setMsg(null); try { setF(await api.put('/api/me/monitor-prefs', f)); setMsg(['ok', 'Saved.']); reload(); } catch (e) { setMsg(['error', e.message]); } };
  const now = async () => { setBusy(true); try { const r = await api.post('/api/dex/digest/now'); nav(`/hex/digest?id=${r.id}`); } catch (e) { setMsg(['error', e.message]); } setBusy(false); };
  return (
    <>
      <Hero eyebrow="Hex · Configure" title={page.title} sub={page.sub}><button className="btn primary" onClick={save}>Save</button></Hero>
      {msg && <Notice kind={msg[0]}>{msg[1]}</Notice>}
      <div className="grid2" style={{ alignItems: 'start' }}>
        <Card title="Alerts that reach you" sub="Alert routing decides who is told about each database (Admin › Alert routing); these settings narrow it for you">
          <Field label="Tell me about"><Tabs label="Lowest severity" value={f.minSeverity} onChange={(v) => setF({ ...f, minSeverity: v })} items={[{ id: 'info', name: 'Everything' }, { id: 'warning', name: 'Warnings and critical' }, { id: 'critical', name: 'Critical only' }]} /></Field>
          <div className="ag-label" style={{ margin: '12px 0 6px' }}>Mute these databases</div>
          <ul className="cf-checks">{targets.map((t) => <li key={t.id}><label className="hx-check"><input type="checkbox" checked={f.mutedTargets.includes(t.id)} onChange={() => toggle('mutedTargets', t.id)} /> {t.name}</label></li>)}</ul>
          <p className="muted" style={{ fontSize: 13 }}>Muted databases still show their alerts in Hex; you just aren’t notified.</p>
        </Card>
        <Card title="Dex’s daily digest" sub="A summary of the last day, in your notifications each morning">
          <label className="hx-check"><input type="checkbox" checked={f.digest} onChange={(e) => setF({ ...f, digest: e.target.checked })} /> Send me a digest every day</label>
          <Field label="At"><select value={f.digestHour} onChange={(e) => setF({ ...f, digestHour: Number(e.target.value) })} disabled={!f.digest}>{Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourName(h)}</option>)}</select></Field>
          <p className="muted" style={{ fontSize: 13 }}>It covers what changed, open problems, queries that got slower (if your role shows query text), storage running out, agents not reporting and security signals. In Hex’s time zone.</p>
          <div className="tabs"><button className="btn" onClick={now} disabled={busy}><Icon name="spark" size={15} />{busy ? 'Writing it…' : 'Send me one now'}</button><Link className="btn" to="/hex/digest">Past digests</Link></div>
        </Card>
      </div>
      <MyChannels />
      <PushDevices />
    </>
  );
}

export function ConfigDigest({ page }) {
  const nav = useNavigate();
  const id = Number(new URLSearchParams(window.location.search).get('id')) || null;
  const [list, reload, err] = useLoad(() => api.get('/api/dex/digests'));
  const [d] = useLoad(() => (id ? api.get(`/api/dex/digests/${id}`) : Promise.resolve(null)), [id]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (list?.length && !id) nav(`/hex/digest?id=${list[0].id}`, { replace: true }); }, [list, id]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!list) return <Loading />;
  const now = async () => { setBusy(true); const r = await api.post('/api/dex/digest/now'); await reload(); nav(`/hex/digest?id=${r.id}`); setBusy(false); };
  return (
    <>
      <Hero eyebrow="Hex · Configure" title={page.title} sub={page.sub}><button className="btn primary" onClick={now} disabled={busy}><Icon name="spark" size={16} />{busy ? 'Writing it…' : 'Today’s digest now'}</button><Link className="btn" to="/hex/myAlerts">Digest settings</Link></Hero>
      {!list.length && <Notice>No digests yet. Turn on the daily digest under Alerts and digest, or make one now.</Notice>}
      {list.length > 0 && <div className="grid2" style={{ alignItems: 'start', gridTemplateColumns: 'minmax(0, 220px) minmax(0, 1fr)' }}>
        <Card title="Digests"><ul className="dl-list">{list.map((x) => <li key={x.id}><button className={x.id === id ? 'on' : ''} aria-pressed={x.id === id} onClick={() => nav(`/hex/digest?id=${x.id}`)}>{new Date(x.day + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</button></li>)}</ul></Card>
        <Card>{d ? <div className="wu dg"><DexText text={d.text} />
          {d.links.length > 0 && <div className="dex-links">{d.links.map((l) => <Link key={l.to} className="dex-link" to={l.to}>{l.label}<Icon name="chevron" size={13} /></Link>)}</div>}</div> : <Loading />}</Card>
      </div>}
    </>
  );
}

export function ConfigDexChat({ page }) {
  const [links, reload] = useLoad(() => api.get('/api/dex/chat/links'));
  const [status] = useLoad(() => api.get('/api/dex/chat/status'));
  const [code, setCode] = useState(null);
  const make = async () => setCode(await api.post('/api/dex/chat/code'));
  const unlink = async (p) => { await api.del(`/api/dex/chat/links/${p}`); reload(); };
  if (!links || !status) return <Loading />;
  const has = (p) => links.find((l) => l.platform === p);
  return (
    <>
      <Hero eyebrow="Hex · Configure" title={page.title} sub={page.sub} />
      {!status.slack.ready && !status.teams.ready && <Notice>Neither Teams nor Slack is set up in this Hex yet. An admin or DBA sets them up under Admin › Teams and Slack; you can link your account once they have.</Notice>}
      <div className="grid2" style={{ alignItems: 'start' }}>
        <Card title="Link your account" sub="One code, used once, within 15 minutes">
          {code ? <><div className="ag-token"><code>{code.code}</code><button className="btn small" onClick={() => navigator.clipboard?.writeText(code.code)}><Icon name="copy" size={14} />Copy</button></div>
            <ul className="ag-does" style={{ marginTop: 12 }}>
              <li><Icon name="link" size={15} /><span>In <strong>Slack</strong>, type <code>/dex link {code.code}</code></span></li>
              <li><Icon name="link" size={15} /><span>In <strong>Teams</strong>, send <code>@Dex link {code.code}</code> in the team where Dex was added</span></li></ul>
            <button className="btn small" onClick={() => { setCode(null); reload(); }}>I’ve linked it</button></>
            : <button className="btn primary" onClick={make} disabled={!status.slack.ready && !status.teams.ready}>Make a link code</button>}
        </Card>
        <Card title="Your linked accounts">
          <ul className="ag-does">{['slack', 'teams'].map((p) => <li key={p}><Icon name={has(p) ? 'check' : 'minus'} size={15} /><span><strong>{p === 'slack' ? 'Slack' : 'Microsoft Teams'}</strong>: {has(p) ? `linked ${new Date(has(p).linkedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}` : 'not linked'}
            {has(p) && <> · <button className="link-btn" onClick={() => unlink(p)}>Unlink</button></>}</span></li>)}</ul>
          <p className="muted" style={{ fontSize: 13 }}>Dex answers in chat as you: it sees what your Hex role allows, and it can’t change anything.</p>
        </Card>
      </div>
    </>
  );
}
