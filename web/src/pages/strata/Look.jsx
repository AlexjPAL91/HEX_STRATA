// Admin › Appearance: how Hex looks for everyone. Changes show here straight away; "Save for everyone" keeps them.
import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Hero, Card, Notice } from '../../components/ui.jsx';
import { Icon } from '../../components/icons.jsx';
import { useSession } from '../../App.jsx';
import { useLook, withDefaults, applyTheme, BrandMark, SCHEMES, SECTIONS, DEFAULT_LOOK } from '../../look.js';
import { EstateMap } from './Estate.jsx';
import { StrataMap } from './Strata.jsx';
import { StrataBedrock } from './Bedrock.jsx';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function StrataLook({ page }) {
  const me = useSession();
  const { look, setLook } = useLook();
  const [draft, setDraft] = useState(() => withDefaults(look));
  const [msg, setMsg] = useState(null), [busy, setBusy] = useState(false);
  const dirty = !same(draft, look);
  const set = (part, patch) => { setDraft((d) => ({ ...d, [part]: { ...d[part], ...patch } })); setMsg(null); };
  // show colours, light or dark and density as they're picked; put the saved ones back on leaving
  useEffect(() => { applyTheme(draft, {}); }, [draft]);
  useEffect(() => () => applyTheme(look, me.prefs), [look, me.prefs]);
  const area = me.areas.find((a) => a.id === 'hex');

  const save = async () => {
    setBusy(true);
    try { const saved = await api.put('/api/admin/look', draft); setLook(saved); setDraft(withDefaults(saved)); setMsg({ ok: true, text: 'Saved. Everyone sees this look the next time a page opens.' }); }
    catch (e) { setMsg({ ok: false, text: e.message }); }
    setBusy(false);
  };
  const reset = async () => {
    if (!window.confirm('Put every appearance setting back to Hex’s defaults, for everyone?')) return;
    setBusy(true);
    try { const saved = await api.del('/api/admin/look'); setLook(saved); setDraft(withDefaults(saved)); setMsg({ ok: true, text: 'Back to the defaults.' }); }
    catch (e) { setMsg({ ok: false, text: e.message }); }
    setBusy(false);
  };
  const logo = (file) => {
    if (!file) return;
    if (file.size > 280 * 1024) { setMsg({ ok: false, text: 'That picture is over 280 KB. Use a smaller PNG, SVG or JPEG.' }); return; }
    const r = new FileReader();
    r.onload = () => set('brand', { logo: String(r.result) });
    r.readAsDataURL(file);
  };
  const move = (i, d) => setDraft((x) => { const s = [...x.dashboard.sections]; const j = i + d; if (j < 0 || j >= s.length) return x; [s[i], s[j]] = [s[j], s[i]]; return { ...x, dashboard: { ...x.dashboard, sections: s } }; });

  const b = draft.brand, es = draft.estate, tb = draft.tables, db = draft.dashboard;
  return (
    <>
      <Hero eyebrow="Admin · Appearance" title={page.title} sub={page.sub} />
      <div className="lk-bar" role="region" aria-label="Save changes">
        <span>{dirty ? <strong>Changes not saved yet.</strong> : <span className="muted">Everyone sees what’s shown here.</span>} <span className="muted">Pages below show each choice as you make it.</span></span>
        <span style={{ flex: 1 }} />
        <button type="button" className="btn small" disabled={!dirty || busy} onClick={() => { setDraft(withDefaults(look)); setMsg(null); }}>Undo changes</button>
        <button type="button" className="btn small" disabled={busy || same(draft, withDefaults(DEFAULT_LOOK))} onClick={reset}>Reset to defaults</button>
        <button type="button" className="btn primary small" disabled={!dirty || busy} onClick={save}>{busy ? 'Saving…' : 'Save for everyone'}</button>
      </div>
      {msg && <Notice kind={msg.ok ? 'ok' : 'error'}>{msg.text}</Notice>}

      <Card title="Look and brand" sub="The name, logo and colours on every page and the sign-in page">
        <div className="lk-grid">
          <div className="lk-fields">
            <label className="lk-field"><span>Name</span><input className="input" maxLength={40} value={b.name} onChange={(e) => set('brand', { name: e.target.value })} /></label>
            <label className="lk-field"><span>Line under the name</span><input className="input" maxLength={60} value={b.tagline} placeholder="Optional" onChange={(e) => set('brand', { tagline: e.target.value })} /></label>
            <div className="lk-field"><span>Logo</span>
              <span style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <label className="btn small" style={{ cursor: 'pointer' }}><Icon name="upload" size={14} />{b.logo ? 'Change the logo' : 'Upload a logo'}<input type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" hidden onChange={(e) => logo(e.target.files[0])} /></label>
                {b.logo && <button type="button" className="btn small" onClick={() => set('brand', { logo: null })}>Use Hex’s mark</button>}
                <span className="muted" style={{ fontSize: 12 }}>PNG, SVG or JPEG, up to 280 KB. Shown about 32 pixels high.</span>
              </span>
            </div>
          </div>
          <div className="lk-brandpreview" aria-label="How the name and logo look">
            <span className="muted" style={{ fontSize: 12 }}>Top of the menu</span>
            <div className="brand" style={{ padding: 0 }}><BrandMark look={draft} size={32} /><span className="brand-text"><span className="brand-name">{b.name || 'Hex'}</span>{b.tagline && <span className="brand-tag">{b.tagline}</span>}</span></div>
          </div>
        </div>
        <div className="lk-field"><span>Colours</span>
          <div className="lk-swatches" role="radiogroup" aria-label="Colours">
            {SCHEMES.map(([id, name, accent, brand, fam], i) => [fam !== SCHEMES[i - 1]?.[4] && <span key={'g' + fam} className="lk-group">{fam === 'future' ? 'FUTURISTIC' : 'CLASSIC'}</span>,
              <button key={id} type="button" role="radio" aria-checked={b.scheme === id} onClick={() => set('brand', { scheme: id })}>
              <span className="lk-sw"><i style={{ background: brand }} /><i style={{ background: accent }} /></span>{name}</button>])}
            <span className={`lk-custom ${b.scheme === 'custom' ? 'on' : ''}`}>
              <button type="button" role="radio" aria-checked={b.scheme === 'custom'} onClick={() => set('brand', { scheme: 'custom', accent: b.accent || '#3D63DD' })}><span className="lk-sw"><i style={{ background: b.accent || '#3D63DD' }} /></span>Your colour</button>
              <input type="color" aria-label="Pick your colour" value={b.accent || '#3D63DD'} onChange={(e) => set('brand', { scheme: 'custom', accent: e.target.value.toUpperCase() })} />
            </span>
          </div>
        </div>
        <div className="lk-two">
          <Choice label="Light or dark, unless someone picks their own" value={b.mode} onChange={(v) => set('brand', { mode: v })} items={[['system', 'Match each computer'], ['light', 'Light'], ['dark', 'Dark']]} />
          <Choice label="Spacing" value={b.density} onChange={(v) => set('brand', { density: v })} items={[['comfortable', 'Comfortable'], ['compact', 'Compact']]} />
        </div>
        <Choice label="Logo colour" value={b.logoColor || 'auto'} onChange={(v) => set('brand', { logoColor: v })}
          items={[['auto', 'Auto: its own colours, made readable on every scheme'], ['theme', 'Match the colour scheme'], ['original', 'Always the original green']]} />
      </Card>

      <Card title="Estate map" sub="The map of every database at the top of Bedrock">
        <Options value={es.style} onChange={(v) => set('estate', { style: v })} items={[
          ['iso', '3D blocks', 'Databases as blocks on a platform for each place; height shows size', <ThumbIso key="i" />],
          ['network', 'Network', 'Seen from above: circles sized by size, pipelines as arrows', <ThumbNet key="n" />],
          ['tiles', 'Tiles', 'A card for each database, grouped by place; no pipelines drawn', <ThumbTiles key="t" />],
          ['list', 'Table first', 'Opens on the comparison table; the 3D map is one click away', <ThumbList key="l" />]]} />
        <div className="lk-two">
          <Choice label="Colour each database by" value={es.colourBy} onChange={(v) => set('estate', { colourBy: v })} items={[['status', 'Status'], ['platform', 'Platform'], ['zone', 'Where it runs']]} />
          {es.style !== 'tiles' && <Choice label="Background" value={es.canvas} onChange={(v) => set('estate', { canvas: v })} items={[['dark', 'Dark'], ['light', 'Light']]} />}
          {es.style !== 'tiles' && <Choice label="Labels" value={es.labels} onChange={(v) => set('estate', { labels: v })} items={[['full', 'Name and platform'], ['name', 'Name only'], ['none', 'Only when selected']]} />}
          {es.style !== 'tiles' && <label className="check lk-check"><input type="checkbox" checked={es.pipelines} onChange={(e) => set('estate', { pipelines: e.target.checked })} /> Show pipelines when the map opens</label>}
        </div>
        <div className="lk-preview"><span className="lk-plabel">Preview with your data</span><EstateMap cfg={es} preview height={430} /></div>
      </Card>

      <Card title="Table maps" sub="How each database’s tables are drawn">
        <Options value={tb.style} onChange={(v) => set('tables', { style: v })} items={[
          ['cards', 'Cards with columns', 'Each table with its key columns listed', <ThumbCards key="c" />],
          ['compact', 'Compact boxes', 'Name, rows and key counts only; fits big databases', <ThumbCompact key="p" />],
          ['diagram', 'Relationship diagram', 'Circles sized by rows, with the links between them', <ThumbDiagram key="d" />]]} />
        <div className="lk-two">
          {tb.style === 'cards' && <label className="lk-field"><span>Columns listed on each card: <strong>{tb.columns === 0 ? 'none' : tb.columns}</strong></span><input type="range" min={0} max={12} value={tb.columns} onChange={(e) => set('tables', { columns: Number(e.target.value) })} /></label>}
          <Choice label="Links" value={tb.links} onChange={(v) => set('tables', { links: v })} items={[['straight', 'Straight'], ['curved', 'Curved']]} />
        </div>
        <div className="lk-preview"><span className="lk-plabel">Preview: EBSPRD</span><StrataMap cfg={tb} preview previewDb="EBSPRD" page={{ title: ['', ''], sub: '' }} /></div>
      </Card>

      <Card title="Bedrock dashboard" sub="What Hex’s home page shows, and in what order">
        <div className="lk-grid">
          <ol className="lk-sections">
            {db.sections.map((s, i) => { const [, name, sub] = SECTIONS.find(([id]) => id === s.id); return <li key={s.id} className={s.on ? '' : 'off'}>
              <label className="check"><input type="checkbox" checked={s.on} onChange={(e) => setDraft((x) => ({ ...x, dashboard: { ...x.dashboard, sections: x.dashboard.sections.map((y) => (y.id === s.id ? { ...y, on: e.target.checked } : y)) } }))} />
                <span><strong>{name}</strong><span className="muted">{sub}</span></span></label>
              <span className="lk-move"><button type="button" aria-label={`Move ${name} up`} disabled={i === 0} onClick={() => move(i, -1)}>↑</button><button type="button" aria-label={`Move ${name} down`} disabled={i === db.sections.length - 1} onClick={() => move(i, 1)}>↓</button></span>
            </li>; })}
          </ol>
          <div className="lk-fields">
            <Choice label="Figure tiles" value={db.tiles} onChange={(v) => set('dashboard', { tiles: v })} items={[['cards', 'Large cards'], ['strip', 'One slim strip']]} />
            <Choice label="Charts" value={db.chart} onChange={(v) => set('dashboard', { chart: v })} items={[['bars', 'Bars'], ['rings', 'Rings']]} />
            <Choice label="Layout" value={String(db.columns)} onChange={(v) => set('dashboard', { columns: Number(v) })} items={[['2', 'Two columns'], ['1', 'One column']]} />
            <span className="muted" style={{ fontSize: 12 }}>With two columns, two short sections next to each other in the list share a row.</span>
          </div>
        </div>
        <div className="lk-preview"><span className="lk-plabel">Preview</span>{area && <StrataBedrock area={area} page={area.pages[area.landing]} dash={db} preview />}</div>
      </Card>
    </>
  );
}

function Choice({ label, value, onChange, items }) {
  return <div className="lk-field"><span>{label}</span><span className="tabs" role="group" aria-label={label}>{items.map(([id, name]) => <button key={id} type="button" className="tab" aria-pressed={value === id} onClick={() => onChange(id)}>{name}</button>)}</span></div>;
}

function Options({ value, onChange, items }) {
  return <div className="lk-options" role="radiogroup">{items.map(([id, name, sub, thumb]) => <button key={id} type="button" role="radio" aria-checked={value === id} onClick={() => onChange(id)}>
    <span className="lk-thumb" aria-hidden="true">{thumb}</span><strong>{name}</strong><span className="muted">{sub}</span></button>)}</div>;
}

/* small pictures of each style */
const Svg = ({ children, dark }) => <svg viewBox="0 0 160 90" width="100%" height="100%" style={{ background: dark ? '#16204A' : 'var(--surface2)', borderRadius: 8 }}>{children}</svg>;
function Block({ x, y, h, c }) {
  const t = [[x, y - h], [x + 14, y - 7 - h], [x + 28, y - h], [x + 14, y + 7 - h]];
  const p = (a) => a.map((q) => q.join(',')).join(' ');
  return <g><polygon points={p([[x, y - h], [x + 14, y + 7 - h], [x + 14, y + 7], [x, y]])} fill={c[1]} /><polygon points={p([[x + 14, y + 7 - h], [x + 28, y - h], [x + 28, y], [x + 14, y + 7]])} fill={c[2]} /><polygon points={p(t)} fill={c[0]} /></g>;
}
const B = ['#8FA9D9', '#5D78B0', '#425C91'], R = ['#F2846F', '#D2513B', '#A93A28'], Y = ['#F4C766', '#D99A2B', '#B57A16'];
const ThumbIso = () => <Svg dark><polygon points="20,52 62,31 104,52 62,73" fill="#283259" stroke="#3D63DD" /><polygon points="78,44 112,27 146,44 112,61" fill="#283259" stroke="#1E9E6A" />
  <Block x={36} y={56} h={18} c={B} /><Block x={56} y={46} h={30} c={R} /><Block x={98} y={47} h={12} c={Y} /><Block x={116} y={38} h={22} c={B} /><path d="M70 18 Q90 2 112 18" stroke="#7FA3E6" strokeWidth="2" fill="none" /></Svg>;
const ThumbNet = () => <Svg dark><rect x="10" y="14" width="64" height="64" rx="9" fill="#283259" stroke="#3D63DD" /><rect x="86" y="14" width="64" height="64" rx="9" fill="#283259" stroke="#1E9E6A" />
  <path d="M42 34 Q80 20 112 40" stroke="#7FA3E6" strokeWidth="2" fill="none" /><path d="M44 58 Q80 76 116 58" stroke="#F06A52" strokeWidth="2" strokeDasharray="4 3" fill="none" />
  <circle cx="40" cy="34" r="11" fill="#6F8FCF" stroke="#fff" strokeWidth="1.5" /><circle cx="44" cy="58" r="8" fill="#E0604A" stroke="#fff" strokeWidth="1.5" /><circle cx="114" cy="40" r="13" fill="#6F8FCF" stroke="#fff" strokeWidth="1.5" /><circle cx="118" cy="60" r="7" fill="#E5A93A" stroke="#fff" strokeWidth="1.5" /></Svg>;
const ThumbTiles = () => <Svg>{[0, 1, 2].map((i) => <g key={i}><rect x={10 + i * 48} y="12" width="42" height="30" rx="5" fill="var(--surface)" stroke="var(--line)" /><rect x={10 + i * 48} y="12" width="4" height="30" rx="2" fill={['#6F8FCF', '#E0604A', '#6F8FCF'][i]} /><rect x={18 + i * 48} y="19" width="26" height="4" rx="2" fill="var(--ink2)" /><rect x={18 + i * 48} y="30" width={[20, 14, 24][i]} height="3" rx="1.5" fill="var(--accent)" /></g>)}
  {[0, 1].map((i) => <g key={i}><rect x={10 + i * 48} y="50" width="42" height="30" rx="5" fill="var(--surface)" stroke="var(--line)" /><rect x={10 + i * 48} y="50" width="4" height="30" rx="2" fill={['#E5A93A', '#6F8FCF'][i]} /><rect x={18 + i * 48} y="57" width="26" height="4" rx="2" fill="var(--ink2)" /><rect x={18 + i * 48} y="68" width={[18, 10][i]} height="3" rx="1.5" fill="var(--accent)" /></g>)}</Svg>;
const ThumbList = () => <Svg>{[0, 1, 2, 3, 4].map((i) => <g key={i}><rect x="10" y={12 + i * 14} width="140" height="11" rx="3" fill={i === 0 ? 'var(--line)' : 'var(--surface)'} /><rect x="16" y={15 + i * 14} width="40" height="5" rx="2" fill="var(--ink3)" /><rect x="68" y={15 + i * 14} width="30" height="5" rx="2" fill="var(--ink3)" opacity=".5" />{i > 0 && <rect x="112" y={15 + i * 14} width="26" height="5" rx="2.5" fill={['#6F8FCF', '#E0604A', '#E5A93A', '#6F8FCF'][i - 1]} />}</g>)}</Svg>;
const ThumbCards = () => <Svg>{[[10, 10], [84, 10], [10, 52], [84, 52]].map(([x, y], i) => <g key={i}><rect x={x} y={y} width="66" height="30" rx="4" fill="var(--surface)" stroke="#3D63DD" /><rect x={x} y={y} width="66" height="9" rx="4" fill="#3D63DD" />{[0, 1, 2].map((r) => <rect key={r} x={x + 5} y={y + 13 + r * 5.5} width={[40, 30, 46][r]} height="3" rx="1.5" fill="var(--ink3)" />)}</g>)}<path d="M76 25 L84 25 M43 40 L43 52" stroke="#5B6480" strokeWidth="1.5" /></Svg>;
const ThumbCompact = () => <Svg>{[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => { const x = 10 + (i % 3) * 49, y = 10 + Math.floor(i / 3) * 26; return <g key={i}><rect x={x} y={y} width="42" height="18" rx="3" fill="var(--surface)" stroke={['#3D63DD', '#1E9E6A', '#C77700'][i % 3]} /><rect x={x} y={y} width="42" height="7" rx="3" fill={['#3D63DD', '#1E9E6A', '#C77700'][i % 3]} /><rect x={x + 4} y={y + 11} width="26" height="3" rx="1.5" fill="var(--ink3)" /></g>; })}</Svg>;
const ThumbDiagram = () => <Svg><path d="M40 30 Q70 10 104 28 M40 30 Q50 60 70 64 M104 28 Q120 56 128 64" stroke="#5B6480" strokeWidth="1.5" fill="none" />
  <circle cx="40" cy="30" r="14" fill="#3D63DD" /><circle cx="104" cy="28" r="10" fill="#1E9E6A" /><circle cx="70" cy="64" r="8" fill="#3D63DD" /><circle cx="128" cy="64" r="12" fill="#C77700" /><circle cx="18" cy="66" r="6" fill="#8B5CF6" /></Svg>;
