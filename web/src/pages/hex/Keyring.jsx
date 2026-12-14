// The Keyring: SSH, PGP and certificate keys and API secrets, laid out like a password manager's vault, a map of the
// pipelines with the keys on each link, and a generator that runs only in this browser.
// Only public halves and fingerprints go to Hex. A generated private key lives in this page's memory until it's downloaded
// and the panel is closed; it is never sent anywhere.
import { Fragment, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { Hero, Card, Stats, Tabs, Notice, Field, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';

const DAY = 86400e3;
const dateTxt = (d) => (d ? new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—');
const dueTxt = (n) => (n < 0 ? `${-n} ${n === -1 ? 'day' : 'days'} overdue` : n === 0 ? 'today' : `in ${n} ${n === 1 ? 'day' : 'days'}`);
const STATE = { critical: ['Critical', 'bad'], warning: ['Needs attention', 'warn'], info: ['Fine, with notes', 'info'], ok: ['Fine', 'good'], retired: ['Retired', ''] };
const KIND_ICON = { ssh_user: 'key', ssh_host: 'shield', pgp: 'lock', x509: 'shield', api_secret: 'key' };
const EVENT = { added: 'Added', changed: 'Changed', rotated: 'Rotated', retired: 'Retired', matched: 'Server key matched', mismatch: 'Server key changed', check_failed: 'Check failed', accepted: 'New server key accepted' };

// ======================================================================= the fingerprint as a picture
/** A small hex-grid picture of a fingerprint, so two keys can be told apart at a glance (like SSH's randomart). */
export function KeyGlyph({ fp, size = 40, state }) {
  const cells = useMemo(() => {
    const s = String(fp || 'none');
    let h = 2166136261;
    const bits = [];
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
    for (let i = 0; i < 64; i++) { h = (h + 0x9e3779b9) >>> 0; let z = h; z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0; z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0; bits.push((z ^ (z >>> 16)) >>> 0); }
    const hue = bits[0] % 360, hue2 = (hue + 40 + (bits[1] % 80)) % 360;
    // a hexagon of hexagons, radius 2 (19 cells), mirrored left to right
    const out = [];
    let n = 2;
    for (let q = -2; q <= 2; q++) for (let r = Math.max(-2, -q - 2); r <= Math.min(2, -q + 2); r++) {
      const key = (r + 2) * 5 + Math.min(q, -q - r) + 4; // a cell and its mirror image (q, r) ↔ (−q−r, r) share a value
      const v = bits[key % 64];
      out.push({ x: Math.sqrt(3) * (q + r / 2), y: 1.5 * r, on: (v & 3) !== 0 || (q === 0 && r === 0), tone: v & 4 ? hue : hue2, i: n++ });
    }
    return out;
  }, [fp]);
  const R = 0.92, pts = (cx, cy) => [0, 1, 2, 3, 4, 5].map((k) => { const a = Math.PI / 180 * (60 * k - 30); return `${(cx + R * Math.cos(a)).toFixed(2)},${(cy + R * Math.sin(a)).toFixed(2)}`; }).join(' ');
  return (
    <svg className={`kr-glyph ${state || ''}`} width={size} height={size} viewBox="-5.2 -5.2 10.4 10.4" aria-hidden="true">
      <polygon points={[0, 1, 2, 3, 4, 5].map((k) => { const a = Math.PI / 180 * (60 * k); return `${(5 * Math.cos(a)).toFixed(2)},${(5 * Math.sin(a)).toFixed(2)}`; }).join(' ')} className="kr-glyph-bg" />
      {cells.map((c) => <polygon key={c.i} points={pts(c.x, c.y)} fill={c.on ? `hsl(${c.tone} 62% 52%)` : 'transparent'} opacity={c.on ? 0.95 : 0} />)}
    </svg>
  );
}

// ======================================================================= the page
export function MonitorKeyring({ page }) {
  const [r, reload, err] = useLoad(() => api.get('/api/keyring'), []);
  const [map, reloadMap] = useLoad(() => api.get('/api/keyring/map'), []);
  const [params, setParams] = useSearchParams();
  const [view, setView] = useState(params.get('view') || 'vault');
  const [form, setForm] = useState(null);       // { mode: add | edit | rotate | retire | accept, key?, preset? }
  const [gen, setGen] = useState(false);
  const sel = Number(params.get('key')) || null;
  const select = (id) => { const p = new URLSearchParams(params); if (id) p.set('key', id); else p.delete('key'); setParams(p, { replace: true }); };
  const refresh = () => { reload(); reloadMap(); };
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!r) return <Loading />;
  const can = r.role === 'analyst' || r.role === 'dba';
  const S = r.summary;
  return (
    <>
      <Hero eyebrow="Hex · Estate" title={page.title} sub={page.sub}>
        <button className="btn" onClick={() => setGen(true)}><Icon name="lock" size={16} />Generate a key</button>
        {can && <button className="btn primary" onClick={() => setForm({ mode: 'add' })}><Icon name="plus" size={16} />Add a key</button>}
      </Hero>
      <Stats items={[{ k: 'KEYS', v: S.live, s: `${S.retired} retired` }, { k: 'NEED ATTENTION', v: S.attention, s: S.critical ? `${S.critical} critical` : 'none critical' },
        { k: 'DUE IN 30 DAYS', v: S.due30, s: 'expiry or rotation' }, { k: 'SERVER KEYS WATCHED', v: S.watched, s: S.changed ? `${S.changed} changed` : 'all as recorded' }]} />
      {gen && <Generator r={r} close={() => setGen(false)} add={(preset) => { setGen(false); setForm({ mode: 'add', preset }); }} can={can} />}
      {form && <KeyForms form={form} r={r} close={() => setForm(null)} saved={(id) => { setForm(null); refresh(); if (id) select(id); }} />}
      <Tabs label="View" value={view} onChange={(v) => { setView(v); const p = new URLSearchParams(params); p.set('view', v); setParams(p, { replace: true }); }}
        items={[{ id: 'vault', name: 'Vault', count: S.live }, { id: 'map', name: 'Pipeline map', count: map ? map.links.filter((l) => l.keys.length).length : undefined }]} />
      {view === 'vault' ? <Vault r={r} sel={sel} select={select} can={can} act={setForm} refresh={refresh} />
        : map ? <PipeMap map={map} open={(id) => { setView('vault'); const p = new URLSearchParams(params); p.set('view', 'vault'); p.set('key', id); setParams(p, { replace: true }); }} /> : <Loading />}
    </>
  );
}

// ======================================================================= the vault: list and detail
const FILTERS = [['all', 'All'], ['attention', 'Needs attention'], ['ssh_user', 'SSH'], ['ssh_host', 'Server keys'], ['pgp', 'PGP'], ['x509', 'Certificates'], ['api_secret', 'API secrets'], ['retired', 'Retired']];
function Vault({ r, sel, select, can, act, refresh }) {
  const [q, setQ] = useState('');
  const [f, setF] = useState('all');
  const list = r.items.filter((k) => (f === 'retired' ? k.retiredAt : !k.retiredAt))
    .filter((k) => f === 'all' || f === 'retired' || (f === 'attention' ? k.state === 'critical' || k.state === 'warning' : k.kind === f))
    .filter((k) => !q || [k.name, k.fingerprint, k.purpose, k.pipe, k.counterparty, k.subject, k.algorithm, k.host].join(' ').toLowerCase().includes(q.toLowerCase()));
  const order = { critical: 0, warning: 1, info: 2, ok: 3, retired: 4 };
  list.sort((a, b) => order[a.state] - order[b.state] || a.name.localeCompare(b.name));
  const k = r.items.find((x) => x.id === sel) || list[0] || null;
  return (
    <div className="kr-vault">
      <aside className="kr-list" aria-label="Keys">
        <div className="kr-search"><Icon name="search" size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search names, fingerprints, pipelines" aria-label="Search keys" /></div>
        <div className="kr-chips">{FILTERS.map(([id, name]) => { const n = id === 'all' ? r.summary.live : id === 'retired' ? r.summary.retired : id === 'attention' ? r.summary.attention : r.items.filter((x) => !x.retiredAt && x.kind === id).length;
          return (n || id === 'all') ? <button key={id} className={`kr-chip ${f === id ? 'on' : ''}`} onClick={() => setF(id)}>{name} <span>{n}</span></button> : null; })}</div>
        <ul>{list.map((x) => (
          <li key={x.id}><button className={`kr-row ${k && x.id === k.id ? 'on' : ''}`} onClick={() => select(x.id)}>
            <KeyGlyph fp={x.fingerprint || x.name} size={34} state={x.state} />
            <span className="kr-row-text"><strong>{x.name}</strong><span className="muted">{r.kinds[x.kind]} · {x.algorithm}{x.bits ? ` ${x.bits}` : ''}{x.pipe ? ` · ${x.pipe}` : ''}</span></span>
            <span className="kr-row-end">{x.state !== 'ok' && x.state !== 'info' && <i className={`kr-dot ${STATE[x.state][1]}`} title={STATE[x.state][0]} />}{x.due && !x.retiredAt && x.due.days <= 60 && <span className={`kr-due ${x.due.days < 0 ? 'bad' : x.due.days <= 14 ? 'warn' : ''}`}>{x.due.days < 0 ? 'overdue' : `${x.due.days} d`}</span>}</span>
          </button></li>))}
          {!list.length && <li className="muted kr-empty">{r.items.length ? 'Nothing matches.' : 'No keys yet. Add the SFTP, PGP and certificate keys your pipelines use, or generate a new one.'}</li>}</ul>
      </aside>
      <section className="kr-detail">{k ? <KeyDetail k={k} r={r} can={can} act={act} refresh={refresh} select={select} /> : <div className="kr-blank"><Icon name="lock" size={30} /><p className="muted">Select a key to see what it protects and how it’s doing.</p></div>}</section>
    </div>
  );
}

function Copy({ text, label = 'Copy' }) {
  const [done, setDone] = useState(false);
  return <button type="button" className="btn small" onClick={async () => { try { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 1400); } catch { /* not allowed */ } }}><Icon name="copy" size={14} />{done ? 'Copied' : label}</button>;
}
const download = (name, text) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };
const pubName = (k) => `${k.name.replace(/[^\w.-]+/g, '_')}${k.kind === 'pgp' ? '.asc' : k.kind === 'x509' ? '.pem' : '.pub'}`;

function KeyDetail({ k, r, can, act, refresh, select }) {
  const [ev] = useLoad(() => api.get(`/api/keyring/${k.id}/events`), [k.id, k.observed?.at, k.retiredAt]);
  const [msg, setMsg] = useState(null);
  const [showPub, setShowPub] = useState(false);
  const dba = r.role === 'dba';
  const check = async () => { setMsg(null); try { const x = await api.post(`/api/keyring/${k.id}/check`); setMsg(x.state === 'asked' ? 'Asked: the agent checks on its next round (within a few minutes).' : x.state === 'match' ? 'The server shows the recorded key.' : x.state === 'mismatch' ? 'The server shows a different key.' : 'The check didn’t work; see below.'); refresh(); } catch (e) { setMsg(e.message); } };
  const st = STATE[k.state];
  const facts = [
    ['Protects', k.purpose], ['Pipeline', k.pipe], ['With', k.counterparty], ['Private half kept in', k.kind === 'ssh_host' ? 'On the server itself' : k.keptIn || <span className="muted">Not recorded</span>],
    ['Owned by', k.team || 'DBAs'], ['Database', k.db], ['Belongs to', k.subject], ['Issued by', k.kind === 'x509' ? k.issuer : null],
    ['Key made', dateTxt(k.keyCreatedAt || k.createdAt)], ['Last rotated', dateTxt(k.rotatedAt)], ['Rotation policy', k.rotateDays ? `Every ${k.rotateDays} days` : 'None set'],
    ['Expires', k.expiresAt ? dateTxt(k.expiresAt) : k.kind === 'pgp' ? 'Never' : '—'], ['Next action', k.due && !k.retiredAt ? `${k.due.why === 'expires' ? 'Expires' : 'Rotate'} ${dueTxt(k.due.days)} (${dateTxt(k.due.at)})` : null],
    ['Server', k.host ? `${k.host}:${k.port || 22}` : null], ['Watched from', k.kind === 'ssh_host' ? (r.sites.find((s) => s.id === k.checkFrom)?.name || 'Not watched') : null],
    ['Last checked', k.observed ? `${new Date(k.observed.at).toLocaleString()} from ${k.observed.site}` : null], ['PGP key ID', k.extra?.keyId], ['Subkeys', k.extra?.subkeys?.join(', ')],
  ].filter(([, v]) => v);
  return (
    <>
      <div className="kr-head">
        <KeyGlyph fp={k.fingerprint || k.name} size={64} state={k.state} />
        <div><h2>{k.name}</h2><div className="kr-tags"><span className="pill">{r.kinds[k.kind]}</span><span className="pill">{k.algorithm}{k.bits ? ` ${k.bits}` : ''}</span>{st && <span className={`pill ${st[1]}`}>{st[0]}</span>}{k.sample && <span className="pill">Sample</span>}</div></div>
      </div>
      {k.fingerprint && <div className="kr-fp"><span className="muted">Fingerprint</span><code>{k.fingerprint}</code><Copy text={k.fingerprint} /></div>}
      {k.retiredAt && <Notice>{`Retired ${dateTxt(k.retiredAt)}: ${k.retiredWhy}`}{k.replacedBy && <> · <button className="link" onClick={() => select(k.replacedBy)}>Open its replacement</button></>}</Notice>}
      {k.checks.length > 0 && <ul className="kr-checks">{k.checks.map((c, i) => <li key={i} className={c.level}><Icon name={c.level === 'critical' ? 'alert' : c.level === 'warning' ? 'clock' : 'info'} size={15} /><span>{c.text}</span></li>)}</ul>}
      {k.observed && k.kind === 'ssh_host' && !k.observed.error && <div className={`kr-compare ${k.observed.matches ? 'good' : 'bad'}`}>
        <div><span className="muted">On record</span><code>{k.fingerprint}</code></div><Icon name={k.observed.matches ? 'approve' : 'alert'} size={18} /><div><span className="muted">The server showed</span><code>{k.observed.fingerprint}</code></div></div>}
      <dl className="kr-facts">{facts.map(([a, b]) => <Fragment key={a}><dt>{a}</dt><dd>{b}</dd></Fragment>)}</dl>
      {k.runbook && <div className="kr-runbook"><strong>How to rotate it</strong>{/^https?:\/\//.test(k.runbook) ? <a className="link" href={k.runbook} target="_blank" rel="noreferrer">{k.runbook}</a> : <p>{k.runbook}</p>}</div>}
      {k.notes && <p className="muted">{k.notes}</p>}
      {k.publicKey && <div className="kr-pub"><div className="kr-pub-bar"><strong>Public key</strong><span className="muted">Safe to share: it can only check signatures or lock files for the holder of the private half.</span>
        <button className="btn small" onClick={() => setShowPub(!showPub)}>{showPub ? 'Hide' : 'Show'}</button><Copy text={k.publicKey} /><button className="btn small" onClick={() => download(pubName(k), k.publicKey + '\n')}><Icon name="download" size={14} />Download</button></div>
        {showPub && <pre>{k.publicKey}</pre>}</div>}
      <Notice kind="ok">{msg}</Notice>
      {!k.retiredAt && <div className="ops-actions kr-actions">
        {can && <button className="btn" onClick={() => act({ mode: 'edit', key: k })}>Edit details</button>}
        {can && <button className="btn" onClick={() => act({ mode: 'rotate', key: k })}><Icon name="refresh" size={15} />Rotate</button>}
        {dba && k.kind === 'ssh_host' && k.checkFrom && k.host && <button className="btn" onClick={check}>Check the server now</button>}
        {dba && k.kind === 'ssh_host' && k.observed && !k.observed.matches && k.observed.fingerprint && <button className="btn danger" onClick={() => act({ mode: 'accept', key: k })}>Accept the new server key…</button>}
        {can && <button className="btn danger" onClick={() => act({ mode: 'retire', key: k })}>Retire</button>}
      </div>}
      <h3 className="kr-h3">History</h3>
      {ev ? <ol className="kr-events">{ev.map((e, i) => <li key={i} className={e.kind}><span className="kr-ev-kind">{EVENT[e.kind] || e.kind}</span><span>{e.detail}{e.by ? ` · ${e.by}` : ''}</span><time className="muted">{new Date(e.at).toLocaleString()}</time></li>)}</ol> : <Loading />}
    </>
  );
}

// ======================================================================= adding, changing, rotating, retiring
function KeyForms({ form, r, close, saved }) {
  if (form.mode === 'add' || form.mode === 'edit') return <KeyForm r={r} k={form.key} preset={form.preset} close={close} saved={saved} />;
  return <SmallForm form={form} r={r} close={close} saved={saved} />;
}
const blank = { kind: 'ssh_user', name: '', text: '', fingerprint: '', purpose: '', counterparty: '', keptIn: '', runbook: '', notes: '', targetId: '', pipeId: '', ownerGroup: '', expiresAt: '', rotateDays: '', rotatedAt: '', warnDays: 30, host: '', port: '', checkFrom: '' };
const dIn = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
function KeyForm({ r, k, preset, close, saved }) {
  const [f, setF] = useState(() => k ? { ...blank, ...Object.fromEntries(Object.entries(k).filter(([, v]) => v !== null && v !== undefined)), expiresAt: dIn(k.expiresAt), rotatedAt: dIn(k.rotatedAt), targetId: k.targetId || '', pipeId: k.pipeId || '', ownerGroup: k.ownerGroup || '', rotateDays: k.rotateDays || '', host: k.host || '', port: k.port || '', checkFrom: k.checkFrom || '' } : { ...blank, ...(preset || {}) });
  const [read, setRead] = useState(null), [msg, setMsg] = useState(null);
  const set = (p) => setF((x) => ({ ...x, ...p }));
  const editing = !!k;
  const ownDates = f.kind === 'pgp' || f.kind === 'x509';
  // read the pasted key as it's pasted, so people see what it is before saving
  useEffect(() => {
    if (editing || f.kind === 'api_secret' || f.text.trim().length < 40) { setRead(null); return undefined; }
    const t = setTimeout(async () => { try { const x = await api.post('/api/keyring/read', { kind: f.kind, text: f.text }); setRead(x); setMsg(null);
      if (x.host && !f.host) set({ host: x.host }); if (!f.name && x.subject) set({ name: x.subject.slice(0, 80) }); } catch (e) { setRead(null); setMsg(e.message); } }, 350);
    return () => clearTimeout(t);
  }, [f.text, f.kind]);
  const save = async (ev) => {
    ev.preventDefault(); setMsg(null);
    const num = (v) => (v === '' || v === null ? null : Number(v));
    const b = { name: f.name, purpose: f.purpose, counterparty: f.counterparty, keptIn: f.keptIn, runbook: f.runbook, notes: f.notes, targetId: num(f.targetId), pipeId: num(f.pipeId), ownerGroup: f.ownerGroup || null,
      expiresAt: !ownDates && f.expiresAt ? new Date(`${f.expiresAt}T12:00:00`) : null, rotateDays: num(f.rotateDays), rotatedAt: f.rotatedAt ? new Date(`${f.rotatedAt}T12:00:00`) : null, warnDays: Number(f.warnDays) || 30,
      host: f.kind === 'ssh_host' ? f.host || null : null, port: f.kind === 'ssh_host' ? num(f.port) : null, checkFrom: f.kind === 'ssh_host' ? f.checkFrom || null : null };
    try {
      if (editing) { await api.put(`/api/keyring/${k.id}`, b); saved(k.id); }
      else { const x = await api.post('/api/keyring', { ...b, kind: f.kind, text: f.kind === 'api_secret' ? undefined : f.text, fingerprint: f.kind === 'api_secret' ? f.fingerprint || null : undefined }); saved(x.id); }
    } catch (e) { setMsg(e.message); }
  };
  const PH = { ssh_user: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA… sftp@erp-s4', ssh_host: 'sftp.gtp.corp ssh-ed25519 AAAAC3Nza…   (a line from known_hosts or ssh-keyscan)', pgp: '-----BEGIN PGP PUBLIC KEY BLOCK-----\n…\n-----END PGP PUBLIC KEY BLOCK-----', x509: '-----BEGIN CERTIFICATE-----\n…\n-----END CERTIFICATE-----' };
  return (
    <Card title={editing ? `Change ${k.name}` : 'Add a key'} sub={editing ? 'The key itself only changes by rotating it.' : 'Paste the public half only. Hex refuses private keys, and API secrets are never pasted at all.'}>
      <form className="ops-form" onSubmit={save}>
        {!editing && <Field label="What kind"><div className="kr-kinds">{Object.entries(r.kinds).map(([id, name]) => <button type="button" key={id} className={`kr-kind ${f.kind === id ? 'on' : ''}`} onClick={() => set({ kind: id })}><Icon name={KIND_ICON[id]} size={16} />{name}</button>)}</div></Field>}
        {!editing && f.kind !== 'api_secret' && <Field label="Public key" hint={f.kind === 'ssh_host' ? 'On a machine that already trusts the server: ssh-keyscan -t ed25519 sftp.gtp.corp' : 'Anything with PRIVATE in it stays where it is.'}>
          <textarea rows={f.kind === 'pgp' || f.kind === 'x509' ? 6 : 3} className="mono" value={f.text} onChange={(e) => set({ text: e.target.value })} placeholder={PH[f.kind]} spellCheck={false} /></Field>}
        {!editing && f.kind === 'api_secret' && <Field label="Fingerprint" hint="Optional: the 16 characters the generator shows, so you can tell which secret is deployed. Never the secret itself."><input className="mono" value={f.fingerprint} onChange={(e) => set({ fingerprint: e.target.value.trim() })} placeholder="e.g. 3fa9c0d1b2e4a756" /></Field>}
        {read && <div className="kr-read"><KeyGlyph fp={read.fingerprint} size={36} /><div><strong>{read.algorithm}{read.bits ? ` ${read.bits}` : ''}</strong><code>{read.fingerprint}</code>{read.subject && <span className="muted">{read.subject}</span>}
          {read.expires && <span className="muted">Expires {dateTxt(read.expires)}</span>}{read.alreadyIn.length > 0 && <span className="kr-warn">Already in the Keyring as {read.alreadyIn.map((x) => `“${x.name}”`).join(', ')}. One key per job is safer.</span>}</div></div>}
        <div className="ops-row3"><Field label="Name"><input required value={f.name} onChange={(e) => set({ name: e.target.value })} placeholder="S/4 payments to the GTP SFTP drop" /></Field>
          <Field label="Pipeline" hint="The data pipeline it protects"><select value={f.pipeId} onChange={(e) => set({ pipeId: e.target.value })}><option value="">None</option>{r.pipes.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
          <Field label="With" hint="The other side"><input value={f.counterparty} onChange={(e) => set({ counterparty: e.target.value })} placeholder="Kyriba, JPMorgan, ERP team" /></Field></div>
        <Field label="What it protects"><input value={f.purpose} onChange={(e) => set({ purpose: e.target.value })} placeholder="Payment files from S/4HANA to the GTP inbound folder" /></Field>
        {f.kind !== 'ssh_host' && <Field label="Where the private half is kept" hint="A key vault and secret name, a server path. Never the key."><input value={f.keptIn} onChange={(e) => set({ keptIn: e.target.value })} placeholder="Azure Key Vault kv-gtp-prod, secret sftp-s4-payments" /></Field>}
        {f.kind === 'ssh_host' && <div className="ops-row3"><Field label="Server address"><input value={f.host} onChange={(e) => set({ host: e.target.value })} placeholder="sftp.gtp.corp" /></Field>
          <Field label="Port"><input type="number" min="1" max="65535" value={f.port} onChange={(e) => set({ port: e.target.value })} placeholder="22" /></Field>
          <Field label="Watch it from" hint="Hex asks the server for its key daily, without signing in"><select value={f.checkFrom} onChange={(e) => set({ checkFrom: e.target.value })}><option value="">Don’t watch</option>{r.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field></div>}
        <div className="ops-row3">
          {!ownDates ? <Field label="Expires on" hint="If the key or secret has an end date"><input type="date" value={f.expiresAt} onChange={(e) => set({ expiresAt: e.target.value })} /></Field> : <Field label="Expires on" hint="Read from the key itself"><input disabled value={read?.expires ? dateTxt(read.expires) : k?.expiresAt ? dateTxt(k.expiresAt) : 'Never'} /></Field>}
          <Field label="Rotate every (days)" hint="Blank for no policy"><input type="number" min="30" max="3650" value={f.rotateDays} onChange={(e) => set({ rotateDays: e.target.value })} placeholder="365" /></Field>
          <Field label="Last rotated"><input type="date" value={f.rotatedAt} onChange={(e) => set({ rotatedAt: e.target.value })} /></Field></div>
        <div className="ops-row3"><Field label="Team that owns it" hint="Told as well as the DBAs"><select value={f.ownerGroup} onChange={(e) => set({ ownerGroup: e.target.value })}><option value="">DBAs only</option>{r.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
          <Field label="Database" hint="Shows on its Inteli-Board"><select value={f.targetId} onChange={(e) => set({ targetId: e.target.value })}><option value="">None</option>{r.targets.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
          <Field label="Start warning (days before)"><input type="number" min="1" max="365" value={f.warnDays} onChange={(e) => set({ warnDays: e.target.value })} /></Field></div>
        <Field label="How to rotate it" hint="A runbook link, or the steps"><input value={f.runbook} onChange={(e) => set({ runbook: e.target.value })} placeholder="https://… or: generate in Hex, send the .pub to Kyriba support, swap on cut-over day" /></Field>
        <Notice kind="error">{msg}</Notice>
        <div className="ops-actions"><button className="btn primary">{editing ? 'Save' : 'Add to the Keyring'}</button><button type="button" className="btn" onClick={close}>Cancel</button></div>
      </form>
    </Card>
  );
}
function SmallForm({ form, r, close, saved }) {
  const k = form.key;
  const [f, setF] = useState({ text: '', fingerprint: '', note: '', why: '', expiresAt: '' });
  const [msg, setMsg] = useState(null);
  const go = async (ev) => {
    ev.preventDefault(); setMsg(null);
    try {
      if (form.mode === 'rotate') { const x = await api.post(`/api/keyring/${k.id}/rotate`, { text: k.kind === 'api_secret' ? undefined : f.text, fingerprint: k.kind === 'api_secret' ? f.fingerprint || null : undefined, note: f.note, expiresAt: f.expiresAt ? new Date(`${f.expiresAt}T12:00:00`) : null }); saved(x.id); }
      if (form.mode === 'retire') { await api.post(`/api/keyring/${k.id}/retire`, { why: f.why }); saved(k.id); }
      if (form.mode === 'accept') { const x = await api.post(`/api/keyring/${k.id}/accept`, { why: f.why }); saved(x.id); }
    } catch (e) { setMsg(e.message); }
  };
  const T = { rotate: [`Rotate ${k.name}`, 'Paste the new public key. The details carry across; the old key is retired and points to the new one.'], retire: [`Retire ${k.name}`, 'It stays in the history but stops being checked or warned about.'],
    accept: [`Accept the new key for ${k.name}`, `Only once you’ve confirmed the change with whoever runs ${k.host || 'the server'}, by a route other than this connection (a call, a change ticket). Accepting an attacker’s key would let them read every file.`] }[form.mode];
  return (
    <Card title={T[0]} sub={T[1]}>
      <form className="ops-form" onSubmit={go}>
        {form.mode === 'rotate' && (k.kind === 'api_secret' ? <Field label="New secret’s fingerprint" hint="Optional, from the generator"><input className="mono" value={f.fingerprint} onChange={(e) => setF({ ...f, fingerprint: e.target.value.trim() })} /></Field>
          : <Field label="New public key"><textarea rows={k.kind === 'pgp' || k.kind === 'x509' ? 6 : 3} className="mono" value={f.text} onChange={(e) => setF({ ...f, text: e.target.value })} spellCheck={false} /></Field>)}
        {form.mode === 'rotate' && k.kind !== 'pgp' && k.kind !== 'x509' && <Field label="New expiry" hint="Optional"><input type="date" value={f.expiresAt} onChange={(e) => setF({ ...f, expiresAt: e.target.value })} /></Field>}
        {form.mode === 'rotate' && <Field label="Note" hint="Optional: change ticket, who was told"><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></Field>}
        {form.mode === 'accept' && <div className="kr-compare bad"><div><span className="muted">On record</span><code>{k.fingerprint}</code></div><Icon name="alert" size={18} /><div><span className="muted">Now showing</span><code>{k.observed.fingerprint}</code></div></div>}
        {form.mode !== 'rotate' && <Field label={form.mode === 'accept' ? 'Who changed it, and how you confirmed it' : 'Why'}><input required value={f.why} onChange={(e) => setF({ ...f, why: e.target.value })} placeholder={form.mode === 'accept' ? 'Server rebuilt in CHG0042; fingerprint read out by the SFTP team on a call' : 'Kyriba moved us to certificates'} /></Field>}
        <Notice kind="error">{msg}</Notice>
        <div className="ops-actions"><button className={`btn ${form.mode === 'rotate' ? 'primary' : 'danger'}`}>{form.mode === 'rotate' ? 'Rotate' : form.mode === 'retire' ? 'Retire' : 'Accept the new key'}</button><button type="button" className="btn" onClick={close}>Cancel</button></div>
      </form>
    </Card>
  );
}

// ======================================================================= the pipeline map
/** Pipelines as a left-to-right flow: each system once, placed after whatever feeds it; keys sit on the links they protect. */
function PipeMap({ map, open }) {
  const [all, setAll] = useState(map.links.length <= 14);
  const [hover, setHover] = useState(null);
  const links = map.links.filter((l) => all || l.keys.length);
  const NW = 168, NH = 46, COL = 360, ROW = 92, TOP = 46, LEFT = 24;
  const G = useMemo(() => {
    const names = [...new Set(links.flatMap((l) => [l.from, l.to]))];
    const outs = Object.fromEntries(names.map((n) => [n, links.filter((l) => l.from === n)]));
    // depth-first from the systems nothing feeds, so a line that loops back (statements returning to GTP) is drawn as a return
    const back = new Set(), state = {};
    const visit = (n) => { state[n] = 1; for (const l of outs[n]) { if (state[l.to] === 1) back.add(l.id); else if (!state[l.to]) visit(l.to); } state[n] = 2; };
    const roots = names.filter((n) => !links.some((l) => l.to === n));
    [...roots, ...names].forEach((n) => { if (!state[n]) visit(n); });
    const fwd = links.filter((l) => !back.has(l.id));
    const layer = {};
    const depth = (n) => { if (layer[n] !== undefined) return layer[n]; layer[n] = 0; const ins = fwd.filter((l) => l.to === n); layer[n] = ins.length ? 1 + Math.max(...ins.map((l) => depth(l.from))) : 0; return layer[n]; };
    names.forEach(depth);
    const cols = [];
    names.forEach((n) => { (cols[layer[n]] ||= []).push(n); });
    const row = {};
    cols.forEach((c, ci) => { if (ci) c.sort((x, y) => avg(fwd.filter((l) => l.to === x).map((l) => row[l.from])) - avg(fwd.filter((l) => l.to === y).map((l) => row[l.from]))); c.forEach((n, i) => { row[n] = i; }); });
    const most = Math.max(...cols.map((c) => c.length), 1);
    const pos = {};
    cols.forEach((c, ci) => c.forEach((n, i) => { pos[n] = { x: LEFT + ci * COL, y: TOP + ((most - c.length) / 2 + i) * ROW + ROW / 2 }; }));
    const W = LEFT * 2 + (cols.length - 1) * COL + NW, H = TOP + most * ROW + (back.size ? 70 : 10);
    return { names, pos, W, H, cols, back };
  }, [links]);
  const WORST = (ks) => (ks.some((k) => k.state === 'critical') ? 'critical' : ks.some((k) => k.state === 'warning') ? 'warning' : ks.length ? 'ok' : 'none');
  if (!map.links.length) return <Card title="Pipeline map"><p className="muted">No pipelines are recorded yet. Add them under Pipelines (as “ERP → GTP”, “GTP → Kyriba”), then link keys to them.</p></Card>;
  const gap = COL - NW;
  return (
    <Card title="Keys along the pipelines" sub="Each system once, left to right in the order data flows. The hexagons on a line are the keys that protect it, coloured by how they’re doing; select one to open it."
      end={<label className="check"><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show pipelines without keys</label>}>
      {!links.length ? <p className="muted">No keys are linked to a pipeline yet. Edit a key and choose its pipeline.</p> : (
        <div className="kr-map-wrap">
          <svg className="kr-map" viewBox={`0 0 ${G.W} ${G.H}`} width={G.W} height={G.H} role="img" aria-label="Pipelines and the keys on each">
            <defs><marker id="kr-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" className="kr-arrowhead" /></marker></defs>
            {G.cols.map((c, i) => <text key={i} x={LEFT + i * COL + NW / 2} y={20} className="kr-col" textAnchor="middle">{i === 0 ? 'Sources' : i === G.cols.length - 1 ? 'Destinations' : `Step ${i}`}</text>)}
            {links.map((l) => {
              const a = G.pos[l.from], b = G.pos[l.to];
              const w = WORST(l.keys);
              const isBack = G.back.has(l.id) || b.x <= a.x;
              let d, bx, by, lx, ly, anchor = 'start';
              if (isBack) {
                // a return: out of the bottom of the source, along under the map, up into the bottom of the destination
                const yb = G.H - 34, sx = a.x + NW / 2, tx = b.x + NW / 2;
                d = `M${sx},${a.y + NH / 2} C${sx},${yb} ${sx},${yb} ${sx - 40},${yb} L${tx + 40},${yb} C${tx},${yb} ${tx},${yb} ${tx},${b.y + NH / 2 + 4}`;
                bx = (sx + tx) / 2 - ((l.keys.length - 1) * 24) / 2; by = yb; lx = (sx + tx) / 2; ly = yb + 24; anchor = 'middle';
              } else {
                // straight out of the source for the keys, then a curve into the destination
                const x1 = a.x + NW, y1 = a.y, x2 = b.x, y2 = b.y, run = x1 + Math.min(gap * 0.62, 34 + l.keys.length * 24);
                d = `M${x1},${y1} L${run},${y1} C${run + (x2 - run) * 0.55},${y1} ${run + (x2 - run) * 0.45},${y2} ${x2 - 4},${y2}`;
                bx = x1 + 22; by = y1; lx = x1 + 10; ly = y1 + 26;
              }
              const label = l.how ? (l.how.length > 26 ? `${l.how.slice(0, 25)}…` : l.how) : '';
              return (
                <g key={l.id} className={`kr-link ${w} ${l.tone}`}>
                  <path d={d} markerEnd="url(#kr-arrow)" markerStart={l.both ? 'url(#kr-arrow)' : undefined} />
                  <title>{`${l.name}${l.how ? ` · ${l.how}` : ''}${l.status ? ` · ${l.status}` : ''}`}</title>
                  {l.keys.map((k, i) => { const kx = bx + i * 24, ky = by;
                    return <g key={k.id} className={`kr-badge ${k.state}`} transform={`translate(${kx},${ky})`} onClick={() => open(k.id)} onMouseEnter={() => setHover({ k, l, x: kx, y: ky })} onMouseLeave={() => setHover(null)} tabIndex={0} role="button" aria-label={`${k.name}: ${STATE[k.state]?.[0]}`} onKeyDown={(e) => { if (e.key === 'Enter') open(k.id); }}>
                      <polygon points="0,-11 9.5,-5.5 9.5,5.5 0,11 -9.5,5.5 -9.5,-5.5" /><path d={k.kind === 'pgp' ? 'M-3.5,0h7v5h-7zM-2,0v-2.5a2,2 0 0 1 4,0V0' : k.kind === 'api_secret' ? 'M-3,-3h6M-3,0h6M-3,3h4' : k.kind === 'ssh_host' ? 'M-4,-3h8v6h-8zM-4,0h8' : 'M-4,1a2.3,2.3 0 1 0 0.01,0M-1.7,1h6M2.5,1v2'} className="kr-badge-ic" /></g>; })}
                  {!l.keys.length && !isBack && <text x={bx - 10} y={by - 8} className="kr-nokeys">no keys recorded</text>}
                  {label && <text x={lx} y={ly} className="kr-how" textAnchor={anchor}>{label}</text>}
                </g>
              );
            })}
            {G.names.map((n) => { const p = G.pos[n]; const bad = links.some((l) => (l.from === n || l.to === n) && l.tone === 'bad');
              return <g key={n} className={`kr-node ${bad ? 'bad' : ''}`} transform={`translate(${p.x},${p.y - NH / 2})`}><rect width={NW} height={NH} rx={10} /><text x={NW / 2} y={NH / 2 + 5} textAnchor="middle">{n.length > 22 ? `${n.slice(0, 21)}…` : n}</text></g>; })}
          </svg>
          {hover && <div className="kr-tip" style={{ left: hover.x + 6, top: hover.y + 22 }}><strong>{hover.k.name}</strong><span>{hover.k.algorithm} · {STATE[hover.k.state]?.[0]}</span>{hover.k.top && <span className="muted">{hover.k.top}</span>}<span className="muted">{hover.l.name}</span></div>}
        </div>)}
      <div className="hx-legend"><span><i className="kr-lg ok" />Keys fine</span><span><i className="kr-lg warning" />Needs attention</span><span><i className="kr-lg critical" />Critical</span><span><i className="kr-lg none" />No keys recorded</span><span>Red outline: a pipeline into or out of it is failing</span></div>
      {map.unlinked.length > 0 && <p className="muted kr-unlinked">Not on a pipeline yet: {map.unlinked.map((k, i) => <span key={k.id}>{i ? ', ' : ''}<button className="link" onClick={() => open(k.id)}>{k.name}</button></span>)}.</p>}
    </Card>
  );
}
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + (b ?? 0), 0) / xs.length : 0);

// ======================================================================= the generator (this browser only)
const enc = new TextEncoder();
const u32 = (n) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; };
const cat = (...xs) => { const out = new Uint8Array(xs.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of xs) { out.set(x, i); i += x.length; } return out; };
const sstr = (b) => cat(u32(b.length), typeof b === 'string' ? enc.encode(b) : b);
const sbytes = (b) => cat(u32(b.length), b);
const mp = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; b = b.slice(i); return sbytes(b[0] & 0x80 ? cat(new Uint8Array([0]), b) : b); };
const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const toB64 = (b) => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha256 = async (b) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));
const wrap = (s, n = 70) => s.match(new RegExp(`.{1,${n}}`, 'g')).join('\n');

/** The OpenSSH private key file (unencrypted: add a passphrase with ssh-keygen -p after moving it into place). */
function opensshPrivate(type, pubBlob, privParts, comment) {
  const check = crypto.getRandomValues(new Uint8Array(4));
  let body = cat(check, check, sstr(type), ...privParts, sstr(comment));
  const pad = []; for (let i = 1; (body.length + pad.length) % 8; i++) pad.push(i);
  body = cat(body, new Uint8Array(pad));
  const all = cat(enc.encode('openssh-key-v1\0'), sstr('none'), sstr('none'), sstr(''), u32(1), sbytes(pubBlob), sbytes(body));
  return `-----BEGIN OPENSSH PRIVATE KEY-----\n${wrap(toB64(all))}\n-----END OPENSSH PRIVATE KEY-----\n`;
}
async function makeSsh(alg, comment) {
  if (alg === 'ed25519') {
    let kp;
    try { kp = await crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']); } catch { throw new Error('This browser can’t make Ed25519 keys. Use a current Chrome, Edge, Firefox or Safari, or choose RSA 4096.'); }
    const pub = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
    const seed = fromB64u((await crypto.subtle.exportKey('jwk', kp.privateKey)).d);
    const blob = cat(sstr('ssh-ed25519'), sbytes(pub));
    return { type: 'ssh-ed25519', blob, file: 'id_ed25519', priv: opensshPrivate('ssh-ed25519', blob, [sbytes(pub), sbytes(cat(seed, pub))], comment) };
  }
  const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 4096, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const j = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const [n, e, d, p, q, qi] = [j.n, j.e, j.d, j.p, j.q, j.qi].map(fromB64u);
  const blob = cat(sstr('ssh-rsa'), mp(e), mp(n));
  return { type: 'ssh-rsa', blob, file: 'id_rsa', priv: opensshPrivate('ssh-rsa', blob, [mp(n), mp(e), mp(d), mp(qi), mp(p), mp(q)], comment) };
}

function Generator({ r, close, add, can }) {
  const [kind, setKind] = useState('ssh');
  const [o, setO] = useState({ ssh: 'ed25519', comment: 'gtp-sftp', pgp: 'rsa4096', name: 'GTP Treasury', email: '', years: 2, pass: '', pass2: '', bytes: 32, format: 'base64url', prefix: '' });
  const [out, setOut] = useState(null), [busy, setBusy] = useState(false), [msg, setMsg] = useState(null), [saved, setSaved] = useState(false);
  const set = (p) => setO((x) => ({ ...x, ...p }));
  const go = async () => {
    setMsg(null); setOut(null); setSaved(false); setBusy(true);
    try {
      if (kind === 'ssh') {
        const k = await makeSsh(o.ssh, o.comment || 'hex');
        const pub = `${k.type} ${toB64(k.blob)} ${o.comment || 'hex'}`;
        const fp = 'SHA256:' + toB64(await sha256(k.blob)).replace(/=+$/, '');
        setOut({ kind: 'ssh_user', priv: k.priv, privName: k.file, pub, pubName: `${k.file}.pub`, fp, algo: o.ssh === 'ed25519' ? 'Ed25519' : 'RSA 4096' });
      } else if (kind === 'pgp') {
        if (o.pass.length < 12) throw new Error('Give the PGP key a passphrase of 12 characters or more; it protects the private key file wherever it ends up.');
        if (o.pass !== o.pass2) throw new Error('The two passphrases don’t match.');
        const openpgp = await import('openpgp');
        const res = await openpgp.generateKey({ ...(o.pgp === 'rsa4096' ? { type: 'rsa', rsaBits: 4096 } : { type: 'ecc', curve: 'curve25519Legacy' }), userIDs: [{ name: o.name, email: o.email || undefined }], passphrase: o.pass, keyExpirationTime: Number(o.years) * 365 * 86400, format: 'armored' });
        const pk = await openpgp.readKey({ armoredKey: res.publicKey });
        const base = (o.name || 'pgp').replace(/[^\w.-]+/g, '_');
        setOut({ kind: 'pgp', priv: res.privateKey, privName: `${base}-private.asc`, pub: res.publicKey, pubName: `${base}-public.asc`, revoke: res.revocationCertificate, fp: pk.getFingerprint().toUpperCase(), algo: o.pgp === 'rsa4096' ? 'RSA 4096' : 'Ed25519 / Curve25519' });
        set({ pass: '', pass2: '' });
      } else {
        const b = crypto.getRandomValues(new Uint8Array(Number(o.bytes)));
        const body = o.format === 'hex' ? hex(b) : toB64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const secret = `${o.prefix}${body}`;
        const fp = hex(await sha256(enc.encode(secret))).slice(0, 16);
        setOut({ kind: 'api_secret', secret, fp, algo: `Random, ${Number(o.bytes) * 8} bits` });
      }
    } catch (e) { setMsg(e.message); }
    setBusy(false);
  };
  const toKeyring = () => add(out.kind === 'api_secret' ? { kind: 'api_secret', fingerprint: out.fp } : { kind: out.kind, text: out.pub });
  return (
    <Card title="Generate a key" sub="Made here in your browser with its built-in cryptography. The private half never goes to Hex: download it, put it where it belongs, and close this panel to forget it."
      end={<button className="btn small" onClick={close}>Close</button>}>
      <div className="kr-gen">
        <div className="kr-kinds">{[['ssh', 'SSH key', 'key'], ['pgp', 'PGP key', 'lock'], ['api', 'API secret', 'key']].map(([id, name, ic]) => <button key={id} type="button" className={`kr-kind ${kind === id ? 'on' : ''}`} onClick={() => { setKind(id); setOut(null); setMsg(null); }}><Icon name={ic} size={16} />{name}</button>)}</div>
        {kind === 'ssh' && <div className="ops-row3"><Field label="Type"><select value={o.ssh} onChange={(e) => set({ ssh: e.target.value })}><option value="ed25519">Ed25519 (recommended)</option><option value="rsa">RSA 4096 (for servers that need RSA)</option></select></Field>
          <Field label="Comment" hint="Shown at the end of the public key"><input value={o.comment} onChange={(e) => set({ comment: e.target.value })} /></Field></div>}
        {kind === 'pgp' && <><div className="ops-row3"><Field label="Type"><select value={o.pgp} onChange={(e) => set({ pgp: e.target.value })}><option value="rsa4096">RSA 4096 (every bank and Kyriba accept it)</option><option value="ecc">Ed25519 / Curve25519 (smaller; check the other side supports it)</option></select></Field>
          <Field label="Name"><input value={o.name} onChange={(e) => set({ name: e.target.value })} /></Field><Field label="Email" hint="Optional"><input type="email" value={o.email} onChange={(e) => set({ email: e.target.value })} /></Field></div>
          <div className="ops-row3"><Field label="Expires after"><select value={o.years} onChange={(e) => set({ years: e.target.value })}><option value="1">1 year</option><option value="2">2 years</option><option value="3">3 years</option></select></Field>
            <Field label="Passphrase" hint="12 characters or more"><input type="password" autoComplete="new-password" value={o.pass} onChange={(e) => set({ pass: e.target.value })} /></Field>
            <Field label="Passphrase again"><input type="password" autoComplete="new-password" value={o.pass2} onChange={(e) => set({ pass2: e.target.value })} /></Field></div></>}
        {kind === 'api' && <div className="ops-row3"><Field label="Strength"><select value={o.bytes} onChange={(e) => set({ bytes: e.target.value })}><option value="24">192 bits</option><option value="32">256 bits (recommended)</option><option value="48">384 bits</option></select></Field>
          <Field label="Written as"><select value={o.format} onChange={(e) => set({ format: e.target.value })}><option value="base64url">Base64 (URL-safe)</option><option value="hex">Hex</option></select></Field>
          <Field label="Prefix" hint="Optional, e.g. gtp_live_"><input value={o.prefix} onChange={(e) => set({ prefix: e.target.value.replace(/\s/g, '') })} /></Field></div>}
        <Notice kind="error">{msg}</Notice>
        <div className="ops-actions"><button className="btn primary" onClick={go} disabled={busy}>{busy ? (kind === 'pgp' && o.pgp === 'rsa4096' ? 'Making it (RSA 4096 takes a few seconds)…' : 'Making it…') : out ? 'Make another' : 'Generate'}</button></div>
        {out && <div className="kr-out">
          <div className="kr-read"><KeyGlyph fp={out.fp} size={40} /><div><strong>{out.algo}</strong><code>{out.fp}</code><span className="muted">{out.kind === 'api_secret' ? 'Fingerprint: the first 16 characters of the secret’s SHA-256. Safe to record.' : 'Fingerprint of the new key'}</span></div></div>
          {out.kind !== 'api_secret' ? <>
            <div className="kr-secret"><div className="kr-pub-bar"><strong>Private key</strong><span className="kr-warn">Download it now: it isn’t kept anywhere once you close this panel.{out.kind === 'ssh_user' ? ' Add a passphrase after moving it into place: ssh-keygen -p -f ' + out.privName : ''}</span>
              <button className="btn small primary" onClick={() => download(out.privName, out.priv)}><Icon name="download" size={14} />{out.privName}</button></div></div>
            <div className="kr-pub"><div className="kr-pub-bar"><strong>Public key</strong><span className="muted">Send this to the other side (the SFTP server’s authorized_keys, Kyriba, the bank).</span><Copy text={out.pub} /><button className="btn small" onClick={() => download(out.pubName, out.pub.endsWith('\n') ? out.pub : out.pub + '\n')}><Icon name="download" size={14} />{out.pubName}</button></div>
              <pre>{out.kind === 'pgp' ? out.pub.split('\n').slice(0, 4).join('\n') + '\n…' : out.pub}</pre></div>
            {out.revoke && <div className="kr-pub"><div className="kr-pub-bar"><strong>Revocation certificate</strong><span className="muted">Keep it apart from the private key: it cancels the key if the private half is ever lost or leaked.</span><button className="btn small" onClick={() => download(out.privName.replace('-private', '-revocation'), out.revoke)}><Icon name="download" size={14} />Download</button></div></div>}
          </> : <div className="kr-secret"><div className="kr-pub-bar"><strong>Secret</strong><span className="kr-warn">Put it straight into the key vault or the other system. It isn’t kept anywhere once you close this panel.</span><Copy text={out.secret} label="Copy the secret" /></div><pre className="kr-blur" tabIndex={0}>{out.secret}</pre></div>}
          {can && <div className="ops-actions"><button className="btn primary" onClick={() => { setSaved(true); toKeyring(); }} disabled={saved}><Icon name="plus" size={15} />Add the {out.kind === 'api_secret' ? 'fingerprint' : 'public half'} to the Keyring</button></div>}
        </div>}
      </div>
    </Card>
  );
}
