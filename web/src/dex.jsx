// Dex, Hex's AI agent: a silver hexagonal button in the top bar with the Dex mark at its centre.
// The button opens Dex's panel: ask about the databases in plain words; Dex answers from live Hex data, as you.
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api } from './api.js';
import { Icon } from './components/icons.jsx';

/** The Dex mark: a D in three bands, deep green to neon (redrawn from the supplied artwork). */
export function DexMark({ size = 24 }) {
  const g = useId().replace(/:/g, '');
  return (
    <svg width={size} height={size * (722 / 682)} viewBox="0 0 682 722" aria-hidden="true" style={{ display: 'block' }}>
      <defs>
        <linearGradient id={`${g}t`} x1="0" x2="1"><stop offset="0" stopColor="#0C3B2E" /><stop offset="1" stopColor="#0F493A" /></linearGradient>
        <linearGradient id={`${g}b`} x1="0" x2="1"><stop offset="0" stopColor="#3CFB15" /><stop offset="1" stopColor="#60FD00" /></linearGradient>
      </defs>
      <path d="M0 0H412L682 152V228H468L340 154H160V228H0Z" fill={`url(#${g}t)`} />
      <path d="M0 265H160V457H0Z" fill="#00BF70" />
      <path d="M520 265H682V457H520Z" fill="#11B37C" />
      <path d="M0 493H160V567H340L468 493H682V567L412 722H0Z" fill={`url(#${g}b)`} />
    </svg>
  );
}

/** A silver hexagon with a slow shimmer passing over it, and the Dex mark inside. */
/** Open Dex from anywhere and ask it something: askDex('Explain incident 12'). */
export const askDex = (question) => window.dispatchEvent(new CustomEvent('hex:dex-ask', { detail: { question } }));

export function DexButton() {
  const [open, setOpen] = useState(false), [pending, setPending] = useState(null);
  useEffect(() => { const h = (e) => { setPending(e.detail.question); setOpen(true); }; window.addEventListener('hex:dex-ask', h); return () => window.removeEventListener('hex:dex-ask', h); }, []);
  const g = useId().replace(/:/g, '');
  useEffect(() => { if (!open) return; const k = (e) => { if (e.key === 'Escape') setOpen(false); }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, [open]);
  const hex = '22,1 42,12.5 42,35.5 22,47 2,35.5 2,12.5';
  return (
    <div className="dex">
      <button type="button" className="dex-btn" aria-haspopup="dialog" aria-expanded={open} aria-label="Dex, Hex’s AI agent" title="Ask Dex" onClick={() => setOpen(!open)}>
        <svg width="44" height="48" viewBox="0 0 44 48" aria-hidden="true">
          <defs>
            <linearGradient id={`${g}s`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0" stopColor="#FBFCFE" /><stop offset="0.28" stopColor="#C9CED6" /><stop offset="0.5" stopColor="#EEF1F5" />
              <stop offset="0.72" stopColor="#9EA6B1" /><stop offset="1" stopColor="#DDE2E8" />
            </linearGradient>
            <linearGradient id={`${g}e`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#FFFFFF" /><stop offset="1" stopColor="#7E8893" /></linearGradient>
            <linearGradient id={`${g}h`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0" stopColor="#fff" stopOpacity="0" /><stop offset="0.5" stopColor="#fff" stopOpacity="0.85" /><stop offset="1" stopColor="#fff" stopOpacity="0" />
            </linearGradient>
            <clipPath id={`${g}c`}><polygon points={hex} /></clipPath>
          </defs>
          <polygon points={hex} fill={`url(#${g}s)`} stroke={`url(#${g}e)`} strokeWidth="1.6" />
          <polygon points="22,7.5 36.3,15.75 36.3,32.25 22,40.5 7.7,32.25 7.7,15.75" fill="#0B0F14" opacity="0.94" />
          <g clipPath={`url(#${g}c)`}><rect className="dex-sheen" x="-30" y="-6" width="18" height="60" fill={`url(#${g}h)`} transform="skewX(-20)" /></g>
        </svg>
        <span className="dex-mark"><DexMark size={16} /></span>
      </button>
      {open && <DexPanel onClose={() => setOpen(false)} pending={pending} onAsked={() => setPending(null)} />}
    </div>
  );
}

/* ---------- the panel ---------- */
const PAGES = { monitor: 'Live monitoring', monDb: 'Database monitor', problems: 'Problems', incidents: 'Incidents', topology: 'Topology', alertRules: 'Alert rules', monTargets: 'Monitored databases', monAgents: 'Hex agents', dbEstate: 'Databases' };
/** Where the person is: the page, and the database when they're looking at one. */
function usePlace() {
  const { pathname } = useLocation();
  const [, mod, page, id] = pathname.split('/');
  return { page: PAGES[page] || (mod === 'hex' && !page ? 'Bedrock' : page || 'Home'), targetId: page === 'monDb' && Number(id) ? Number(id) : undefined };
}
function suggestionsFor(place) {
  if (place.targetId) return ['How is this database doing?', 'What changed on it in the last day?', 'Which queries got slower?', 'Any errors in its log?'];
  if (place.page === 'Problems' || place.page === 'Incidents') return ['What’s wrong right now?', 'What changed in the last 24 hours?', 'Which queries got slower?'];
  if (place.page === 'Hex agents') return ['What does each agent do?', 'Is any agent not reporting?'];
  return ['How is everything doing?', 'Is anything wrong?', 'When will storage run out?', 'What does each agent do?'];
}

/** Dex's answers use a little Markdown: paragraphs, "- " bullets, **bold**, `code`, _italics_ and [links](/hex/…). Built as elements, never as HTML. */
function Inline({ text, onNav }) {
  const out = [];
  const re = /\*\*([^*]+)\*\*|`([^`]+)`|\[([^\]]+)\]\((\/[^)\s]*)\)|(?<![\w])_([^_\n]+)_(?![\w])/g;
  let last = 0, m, k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    if (m[1]) out.push(<strong key={k++}>{m[1]}</strong>);
    else if (m[2]) out.push(<code key={k++}>{m[2]}</code>);
    else if (m[3]) out.push(<Link key={k++} className="link" to={m[4]} onClick={onNav}>{m[3]}</Link>);
    else if (m[5]) out.push(<em key={k++}>{m[5]}</em>);
    last = re.lastIndex;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}
export function DexText({ text, onNav }) {
  const blocks = [];
  for (const line of String(text).split('\n')) {
    const b = line.match(/^\s*[-*]\s+(.*)$/), h = line.match(/^(#{1,3})\s+(.*)$/);
    const last = blocks[blocks.length - 1];
    if (h) blocks.push({ type: `h${h[1].length}`, text: h[2] });
    else if (b) { if (last?.type === 'ul') last.items.push(b[1]); else blocks.push({ type: 'ul', items: [b[1]] }); }
    else if (line.trim()) blocks.push({ type: 'p', text: line });
  }
  const H = { h1: 'h3', h2: 'h4', h3: 'h5' };
  return <div className="dex-text">{blocks.map((b, i) => H[b.type] ? (() => { const T = H[b.type]; return <T key={i}><Inline text={b.text} onNav={onNav} /></T>; })() : b.type === 'ul' ? <ul key={i}>{b.items.map((t, j) => <li key={j}><Inline text={t} onNav={onNav} /></li>)}</ul> : <p key={i}><Inline text={b.text} onNav={onNav} /></p>)}</div>;
}

const KEY = 'hex.dexConversation';
function DexPanel({ onClose, pending, onAsked }) {
  const place = usePlace();
  const [status, setStatus] = useState(null);
  const [convId, setConvId] = useState(() => { try { return Number(sessionStorage.getItem(KEY)) || null; } catch { return null; } });
  const [msgs, setMsgs] = useState([]), [text, setText] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState(null);
  const [history, setHistory] = useState(null);
  const end = useRef(null), input = useRef(null);
  useEffect(() => { api.get('/api/dex/status').then(setStatus).catch((e) => setErr(e.message)); input.current?.focus(); }, []);
  useEffect(() => { try { if (convId) sessionStorage.setItem(KEY, String(convId)); else sessionStorage.removeItem(KEY); } catch { /* private mode */ } }, [convId]);
  useEffect(() => { if (!convId || msgs.length) return; api.get(`/api/dex/conversations/${convId}`).then((c) => setMsgs(c.messages)).catch(() => setConvId(null)); }, [convId]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs, busy]);
  // a question sent from a button elsewhere in Hex starts a new conversation
  useEffect(() => { if (pending) { onAsked(); setConvId(null); setMsgs([]); setTimeout(() => ask(pending, true), 0); } }, [pending]);
  const ask = async (q, fresh = false) => {
    const message = (q ?? text).trim();
    if (!message || busy) return;
    setText(''); setErr(null); setBusy(true);
    setMsgs((m) => [...m, { id: `u${Date.now()}`, role: 'user', text: message }]);
    try {
      const r = await api.post('/api/dex/ask', { conversationId: fresh ? null : convId, message, context: { page: place.page, targetId: place.targetId } });
      setConvId(r.conversationId); setMsgs((m) => [...m, r.message]);
    } catch (e) { setErr(e.message); }
    setBusy(false); input.current?.focus();
  };
  const fresh = () => { setConvId(null); setMsgs([]); setHistory(null); setErr(null); input.current?.focus(); };
  const openHistory = async () => { if (history) return setHistory(null); setHistory(await api.get('/api/dex/conversations')); };
  const pick = async (id) => { const c = await api.get(`/api/dex/conversations/${id}`); setConvId(id); setMsgs(c.messages); setHistory(null); };
  const remove = async (id) => { await api.del(`/api/dex/conversations/${id}`); setHistory(history.filter((h) => h.id !== id)); if (id === convId) fresh(); };
  const narrow = () => { if (window.innerWidth < 900) onClose(); };
  return (
    <aside className="dex-drawer" role="dialog" aria-label="Dex">
      <header className="dex-drawer-head">
        <span className="dex-panel-mark"><DexMark size={22} /></span>
        <span className="dex-title"><strong>Dex</strong><span className="muted">{status ? status.mode === 'claude' ? `Answers with Claude · reads Hex as you` : 'Built-in answers · reads Hex as you' : '…'}</span></span>
        <button className="btn small" onClick={openHistory} aria-pressed={!!history} title="Earlier conversations"><Icon name="clock" size={15} /></button>
        <button className="btn small" onClick={fresh} title="New conversation"><Icon name="plus" size={15} /></button>
        <button className="btn small" onClick={onClose} aria-label="Close Dex"><Icon name="close" size={15} /></button>
      </header>
      {history ? <div className="dex-history">
        <div className="ag-label">Your conversations</div>
        {history.map((h) => <div key={h.id} className={`dex-hist ${h.id === convId ? 'on' : ''}`}><button onClick={() => pick(h.id)}><span>{h.title}</span><span className="muted">{new Date(h.updatedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })} · {h.messages / 2 | 0} questions</span></button><button className="btn small" onClick={() => remove(h.id)} aria-label={`Delete ${h.title}`}>Delete</button></div>)}
        {!history.length && <p className="muted">No conversations yet.</p>}
      </div> : <div className="dex-body" aria-live="polite">
        {!msgs.length && <div className="dex-hello">
          <p><strong>Ask me about your databases.</strong> I look things up in Hex as you, so I see what you can see, and I can’t change anything.</p>
          <p className="muted">{place.targetId ? 'You’re looking at a database, so “this database” means that one.' : `You’re on ${place.page}.`}</p>
        </div>}
        {msgs.map((m) => <div key={m.id} className={`dex-msg ${m.role}`}>
          {m.role === 'user' ? <p>{m.text}</p> : <><DexText text={m.text} onNav={narrow} />
            {m.links?.length > 0 && <div className="dex-links">{m.links.map((l) => <Link key={l.to} to={l.to} className="dex-link" onClick={narrow}>{l.label}<Icon name="chevron" size={13} /></Link>)}</div>}
            {m.tools?.length > 0 && <div className="dex-used muted">Looked up: {[...new Set(m.tools)].map((t) => t.replace(/_/g, ' ')).join(', ')}</div>}</>}
        </div>)}
        {busy && <div className="dex-msg dex"><span className="dex-typing" aria-label="Dex is looking that up"><i /><i /><i /></span></div>}
        {err && <p className="hx-err">{err}</p>}
        <div ref={end} />
      </div>}
      {!history && <footer className="dex-foot">
        {!msgs.length && <div className="dex-sugg">{suggestionsFor(place).map((s) => <button key={s} className="dex-chip" onClick={() => ask(s)} disabled={busy}>{s}</button>)}</div>}
        <form className="dex-input" onSubmit={(e) => { e.preventDefault(); ask(); }}>
          <textarea ref={input} rows={1} value={text} placeholder="Ask Dex about your databases…" aria-label="Your question for Dex" onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } }} />
          <button className="btn primary small" type="submit" disabled={busy || !text.trim()}>Ask</button>
        </form>
      </footer>}
    </aside>
  );
}
