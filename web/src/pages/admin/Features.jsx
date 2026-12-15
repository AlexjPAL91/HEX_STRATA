// Admin › Features on and off: switch whole tabs, sections and single pages on or off, for everyone, for a role, or for
// one person. The most specific setting wins (the person's own, then admin, then their Hex role, then everyone).
import { useState } from 'react';
import { api } from '../../api.js';
import { Hero, Card, Notice, Loading, useLoad } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';

const ROLE_WORD = { viewer: 'Viewers', analyst: 'Analysts', dba: 'DBAs', admin: 'Admins' };
const FROM_WORD = (from) => (from === 'user' ? 'their own setting' : from === 'all' ? 'the setting for everyone' : from === 'default' ? 'on unless switched off' : from === 'locked' ? 'always on for admins' : from?.startsWith('role:') ? `the setting for ${ROLE_WORD[from.slice(5)]}` : '');

export function Features({ page }) {
  const [d, reload, err] = useLoad(() => api.get('/api/admin/features'), []);
  const [scope, setScope] = useState({ kind: 'all', id: '' });
  const [find, setFind] = useState(''), [msg, setMsg] = useState(null), [busy, setBusy] = useState(false);
  const [person, reloadPerson] = useLoad(() => (scope.kind === 'user' ? api.get(`/api/admin/features/for/${scope.id}`) : Promise.resolve(null)), [scope.kind, scope.id]);
  if (err) return <Notice kind="error">{err.message}</Notice>;
  if (!d) return <Loading />;
  const R = d.rules;
  const own = scope.kind === 'all' ? R.all : (R[scope.kind]?.[scope.id] || {});
  // what a key would be with no setting at this level
  const inherited = (key) => {
    if (scope.kind === 'all') return { on: true, from: 'default' };
    if (scope.kind === 'role') return R.all[key] !== undefined ? { on: R.all[key], from: 'all' } : { on: true, from: 'default' };
    const p = d.people.find((x) => x.id === scope.id);
    if (p?.isAdmin && R.role.admin?.[key] !== undefined) return { on: R.role.admin[key], from: 'role:admin' };
    if (p?.role && R.role[p.role]?.[key] !== undefined) return { on: R.role[p.role][key], from: `role:${p.role}` };
    return R.all[key] !== undefined ? { on: R.all[key], from: 'all' } : { on: true, from: 'default' };
  };
  const lockedHere = (locked) => locked === 'admins' && (scope.kind === 'role' ? scope.id === 'admin' : scope.kind === 'user' && d.people.find((x) => x.id === scope.id)?.isAdmin);
  const set = async (changes) => {
    setMsg(null); setBusy(true);
    try { await api.put('/api/admin/features', { scope: scope.kind, id: scope.id, changes }); await reload(); if (scope.kind === 'user') await reloadPerson(); }
    catch (e) { setMsg(e.message); }
    setBusy(false);
  };
  const who = scope.kind === 'all' ? 'everyone' : scope.kind === 'role' ? ROLE_WORD[scope.id] : d.people.find((x) => x.id === scope.id)?.name;
  const overrides = Object.keys(own).length;
  const f = find.trim().toLowerCase();
  return (
    <>
      <Hero eyebrow="Admin · People and access" title={page.title} sub={page.sub} />
      <Card title="Who you’re setting it for" sub="A person’s own setting beats the admin setting, which beats their Hex role, which beats the setting for everyone. Anything not set follows the level above.">
        <div className="ft-scope">
          <div className="ft-seg" role="radiogroup" aria-label="Set for">
            <button role="radio" aria-checked={scope.kind === 'all'} className={scope.kind === 'all' ? 'on' : ''} onClick={() => setScope({ kind: 'all', id: '' })}><Icon name="globe" size={15} />Everyone</button>
            {d.roles.map(([id, name]) => <button key={id} role="radio" aria-checked={scope.kind === 'role' && scope.id === id} className={scope.kind === 'role' && scope.id === id ? 'on' : ''} onClick={() => setScope({ kind: 'role', id })}><Icon name="users" size={15} />{name}{R.role[id] && Object.keys(R.role[id]).length ? <span className="ft-n">{Object.keys(R.role[id]).length}</span> : null}</button>)}
          </div>
          <label className="ft-person"><Icon name="user" size={15} /><select value={scope.kind === 'user' ? scope.id : ''} onChange={(e) => setScope(e.target.value ? { kind: 'user', id: e.target.value } : { kind: 'all', id: '' })} aria-label="One person">
            <option value="">One person…</option>{d.people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.isAdmin ? ' (admin)' : p.role ? ` (${p.role === 'dba' ? 'DBA' : p.role})` : ''}{p.overrides ? ` · ${p.overrides} set` : ''}</option>)}</select></label>
        </div>
        <div className="ft-now">
          <span>Setting for <strong>{who}</strong>{scope.kind === 'user' && person && <> · {person.isAdmin ? 'Admin' : ''}{person.isAdmin && person.role ? ', ' : ''}{person.role ? `Hex ${person.role === 'dba' ? 'DBA' : person.role}` : !person.isAdmin ? 'No Hex access' : ''}</>}</span>
          <span className="muted">{overrides ? `${overrides} switch${overrides === 1 ? '' : 'es'} set here` : 'Nothing set here yet'}</span>
          {overrides > 0 && <button className="btn small" disabled={busy} onClick={() => { if (window.confirm(`Clear every switch set for ${who}? They’ll follow the level above again.`)) set(Object.keys(own).map((key) => ({ key, on: null }))); }}>Clear all for {who}</button>}
          <div className="rl-search ft-find"><Icon name="search" size={15} /><input value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a page" aria-label="Find a page" /></div>
        </div>
        {d.people.some((p) => p.overrides) && <p className="muted ft-who">People with their own settings: {d.people.filter((p) => p.overrides).map((p, i) => <span key={p.id}>{i ? ', ' : ''}<button className="link" onClick={() => setScope({ kind: 'user', id: p.id })}>{p.name}</button> ({p.overrides})</span>)}</p>}
      </Card>
      <Notice kind="error">{msg}</Notice>
      <div className="ft-tabs">
        {d.tree.map((t) => {
          const groups = t.groups.map((g) => ({ ...g, pages: g.pages.filter((p) => !f || p.name.toLowerCase().includes(f) || g.label.toLowerCase().includes(f) || t.name.toLowerCase().includes(f)) })).filter((g) => g.pages.length);
          if (!groups.length) return null;
          const tState = own[t.key] ?? null, tEff = tState ?? inherited(t.key).on;
          const offCount = t.groups.flatMap((g) => g.pages).filter((p) => (own[p.key] ?? inherited(p.key).on) === false).length;
          return (
            <section key={t.key} className={`ft-tab ${tEff ? '' : 'off'}`}>
              <header>
                <div><h3>{t.name}</h3><span className="muted">{t.groups.reduce((n, g) => n + g.pages.length, 0)} pages{offCount ? ` · ${offCount} off` : ''}{scope.kind === 'user' && person && !person.decided[t.key]?.shown ? ' · hidden for them' : ''}</span></div>
                <Switch label={`${t.name} tab`} value={tState} inherited={inherited(t.key)} locked={lockedHere(t.locked)} whole all={scope.kind === 'all'} busy={busy} onChange={(v) => set([{ key: t.key, on: v }])} />
              </header>
              {!tEff && <p className="ft-offnote">The whole tab is off for {who}: none of its pages show, whatever they’re set to below.</p>}
              {groups.map((g) => {
                const gState = own[g.key] ?? null, gEff = gState ?? inherited(g.key).on;
                const many = t.groups.length > 1;
                return (
                  <div key={g.key} className={`ft-group ${gEff ? '' : 'off'}`}>
                    {many && <div className="ft-ghead"><strong>{g.label}</strong><Switch label={`${g.label} section`} value={gState} inherited={inherited(g.key)} locked={lockedHere(g.locked)} all={scope.kind === 'all'} busy={busy} onChange={(v) => set([{ key: g.key, on: v }])} /></div>}
                    <ul className="ft-pages">{g.pages.map((p) => {
                      const st = own[p.key] ?? null;
                      const dec = person?.decided?.[p.key];
                      return (
                        <li key={p.key} className={(st ?? inherited(p.key).on) ? '' : 'off'}>
                          <span className="ft-pname"><span className="ft-ptext">{p.name}</span>{dec && !dec.shown && <span className="ft-eff hidden" title={`Decided by ${FROM_WORD(dec.from)}`}>Hidden for them: {FROM_WORD(dec.from)}</span>}</span>
                          <Switch label={p.name} value={st} inherited={inherited(p.key)} locked={lockedHere(p.locked)} all={scope.kind === 'all'} busy={busy} onChange={(v) => set([{ key: p.key, on: v }])} />
                        </li>);
                    })}</ul>
                  </div>);
              })}
            </section>);
        })}
      </div>
      <p className="muted ft-foot">Switching something off hides it from the tabs, menus, the command palette and Dex, and closes its page. It doesn’t stop monitoring: checks, alerts and escalation carry on. Every change is in the Activity log.</p>
    </>
  );
}

/** On / off for everyone; for a role or a person, also "Same as above", which shows what that would be. */
function Switch({ label, value, inherited, onChange, all, locked, busy, whole }) {
  if (locked) return <span className="ft-lock" title="Admins can’t switch this off for admins, so nobody is locked out"><Icon name="lock" size={13} />Always on for admins</span>;
  if (all) {
    const on = value ?? true;
    return <button type="button" role="switch" aria-checked={on} aria-label={`${label}: ${on ? 'on' : 'off'}`} disabled={busy} className={`ft-switch ${on ? 'on' : ''} ${whole ? 'big' : ''}`} onClick={() => onChange(on ? false : null)}><i /><span>{on ? 'On' : 'Off'}</span></button>;
  }
  return (
    <div className="ft-tri" role="radiogroup" aria-label={label}>
      <button type="button" role="radio" aria-checked={value === null} disabled={busy} className={value === null ? 'on' : ''} onClick={() => onChange(null)} title={`No setting here: ${FROM_WORD(inherited.from)}`}>Same as above <em>({inherited.on ? 'on' : 'off'})</em></button>
      <button type="button" role="radio" aria-checked={value === true} disabled={busy} className={value === true ? 'on yes' : ''} onClick={() => onChange(true)}>On</button>
      <button type="button" role="radio" aria-checked={value === false} disabled={busy} className={value === false ? 'on no' : ''} onClick={() => onChange(false)}>Off</button>
    </div>
  );
}

/** Shown in place of a page that's switched off for this person. */
export function FeatureOff({ name, admin }) {
  return (
    <>
      <Hero eyebrow="Switched off" title={['This page is', 'switched off']} sub={`An admin has switched “${name}” off for you. Monitoring and alerts carry on as usual.`} />
      {admin && <Card><p>You can switch it back on under <a className="link" href="/admin/features">Admin › Features on and off</a>.</p></Card>}
    </>
  );
}
