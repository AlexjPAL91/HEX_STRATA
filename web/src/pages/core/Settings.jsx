import { useEffect, useState } from 'react';
import { SCHEMES as LOOK_SCHEMES } from '../../look.js';
import { api } from '../../api.js';
import { useSession } from '../../App.jsx';
import { Hero, Card, Tabs, Field, Notice, useLoad, Loading } from '../../components/ui.jsx';

// the same schemes as Admin › Appearance
const SCHEMES = LOOK_SCHEMES;

export function Preferences({ page }) {
  const me = useSession();
  const p = { mode: 'light', scheme: '', density: 'comfortable', width: 'full', ...me.prefs };
  const save = async (o) => { await api.put('/api/me/preferences', o); me.reload(); };
  const [pw, setPw] = useState({ current: '', password: '' }), [msg, setMsg] = useState(null);
  const change = async (e) => { e.preventDefault(); try { await api.post('/api/auth/change-password', pw); setPw({ current: '', password: '' }); setMsg({ ok: 'Password changed.' }); } catch (x) { setMsg({ err: x.message }); } };
  return (
    <>
      <Hero eyebrow="Core · Preferences" title={page.title} sub={page.sub} />
      <Card title="Appearance"><Tabs label="Mode" value={p.mode} onChange={(v) => save({ mode: v })} items={[{ id: 'light', name: 'Light' }, { id: 'dark', name: 'Dark' }, { id: 'contrast', name: 'High contrast' }, { id: 'system', name: 'Match my computer' }]} /></Card>
      <Card title="Colour scheme" sub="Just for you; everyone else keeps theirs">
        <div className="lk-swatches" role="radiogroup" aria-label="Colour scheme">
          <button type="button" role="radio" aria-checked={!p.scheme} onClick={() => save({ scheme: '' })}><span className="lk-sw"><i style={{ background: 'var(--brand)' }} /><i style={{ background: 'var(--accent)' }} /></span>Same as everyone</button>
          {SCHEMES.map(([id, name, accent, brand, fam], i) => [fam !== SCHEMES[i - 1]?.[4] && <span key={'g' + fam} className="lk-group">{fam === 'future' ? 'FUTURISTIC' : 'CLASSIC'}</span>,
            <button key={id} type="button" role="radio" aria-checked={p.scheme === id} onClick={() => save({ scheme: id })}><span className="lk-sw"><i style={{ background: brand }} /><i style={{ background: accent }} /></span>{name}</button>])}
        </div>
      </Card>
      <Card title="Layout">
        <Tabs label="Logo colour" value={p.logoColor || 'same'} onChange={(v) => save({ logoColor: v })} items={[{ id: 'same', name: 'Logo: same as everyone' }, { id: 'auto', name: 'Auto' }, { id: 'theme', name: 'Match my scheme' }, { id: 'original', name: 'Original green' }]} />
        <Tabs label="Density" value={p.density} onChange={(v) => save({ density: v })} items={[{ id: 'comfortable', name: 'Comfortable' }, { id: 'compact', name: 'Compact' }]} />
        <Tabs label="Width" value={p.width} onChange={(v) => save({ width: v })} items={[{ id: 'full', name: 'Full width' }, { id: 'centered', name: 'Centred' }]} />
      </Card>
      <Card title="Password">
        <Notice kind={msg?.err ? 'error' : 'ok'}>{msg?.err || msg?.ok}</Notice>
        <form className="form-grid" onSubmit={change}>
          <Field label="Current password"><input type="password" autoComplete="current-password" required value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
          <Field label="New password (12+ characters)"><input type="password" autoComplete="new-password" required value={pw.password} onChange={(e) => setPw({ ...pw, password: e.target.value })} /></Field>
          <div style={{ alignSelf: 'end' }}><button className="btn primary">Change password</button></div>
        </form>
      </Card>
    </>
  );
}

export function Landing({ page }) {
  const me = useSession();
  const [all] = useLoad(() => api.get('/api/core/boards'));
  const [boards, setBoards] = useState(null);
  const [start, setStart] = useState(me.landing?.start || 'pulse');
  const [area, setArea] = useState('all');
  const [saved, setSaved] = useState('');
  useEffect(() => {
    if (!all) return;
    const cur = me.landing?.boards || [];
    const order = cur.map((b) => b.id).filter((id) => all.some((x) => x.id === id)).concat(all.filter((x) => !cur.some((b) => b.id === x.id)).map((x) => x.id));
    setBoards(order.map((id) => { const c = cur.find((b) => b.id === id), d = all.find((x) => x.id === id); return { id, on: c ? c.on : d.default, width: c?.width || d.width }; }));
  }, [all]); // eslint-disable-line
  if (!all || !boards) return <Loading />;
  const save = async () => { await api.put('/api/me/landing', { start, boards }); await me.reload(); setSaved('Saved.'); setTimeout(() => setSaved(''), 2000); };
  const move = (i, d) => { const b = [...boards]; const j = i + d; if (j < 0 || j >= b.length) return; [b[i], b[j]] = [b[j], b[i]]; setBoards(b); };
  const starts = me.areas.flatMap((a) => [[`${a.landing}`, `${a.name} › ${a.pages[a.landing].title.join(' ')}`], ...(a.id === 'core' ? [['tasks', 'Core › Tasks'], ['calendar', 'Core › Calendar']] : [])]);
  const areas = [...new Set(all.map((b) => b.areaName))];
  return (
    <>
      <Hero eyebrow="Core · Landing page" title={page.title} sub={page.sub}><button className="btn primary" onClick={save}>Save</button><button className="btn" onClick={() => { setBoards(boards.map((b) => ({ ...b, on: all.find((x) => x.id === b.id).default }))); setStart('pulse'); }}>Reset to default</button></Hero>
      <Notice kind="ok">{saved}</Notice>
      <Card title="Start on"><Field label="Hex opens on"><select value={start} onChange={(e) => setStart(e.target.value)}>{starts.map(([v, n]) => <option key={v} value={v}>{n}</option>)}</select></Field></Card>
      <Card title="Boards on Pulse" sub={`${boards.filter((b) => b.on).length} of ${boards.length} on`} end={<Tabs label="Area" value={area} onChange={setArea} items={[{ id: 'all', name: 'All areas' }, ...areas.map((a) => ({ id: a, name: a }))]} />}>
        <div className="rows">{boards.map((b, i) => { const d = all.find((x) => x.id === b.id); if (area !== 'all' && d.areaName !== area) return null; return (
          <div className="row" key={b.id}>
            <span className="main"><span className="sub mono">{d.areaName.toUpperCase()}</span><span className="title">{d.name}</span><span className="sub">{d.description}</span></span>
            <button className="btn small" aria-label={`Move ${d.name} up`} onClick={() => move(i, -1)}>▲</button><button className="btn small" aria-label={`Move ${d.name} down`} onClick={() => move(i, 1)}>▼</button>
            <Tabs label="Width" value={b.width} onChange={(w) => setBoards(boards.map((x) => (x.id === b.id ? { ...x, width: w } : x)))} items={[{ id: 'half', name: 'Half' }, { id: 'full', name: 'Full' }]} />
            <Tabs label="Show" value={b.on ? 'on' : 'off'} onChange={(v) => setBoards(boards.map((x) => (x.id === b.id ? { ...x, on: v === 'on' } : x)))} items={[{ id: 'on', name: 'On' }, { id: 'off', name: 'Off' }]} />
          </div>
        ); })}</div>
      </Card>
    </>
  );
}
