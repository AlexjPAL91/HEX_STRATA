import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { useSession } from '../App.jsx';
import { useLoad } from './ui.jsx';
import { dateTime } from '../format.js';

/** Show "@[Name](id)" as a highlighted name. */
function Body({ text }) {
  const parts = String(text).split(/(@\[[^\]]+\]\([0-9a-f-]{36}\))/g);
  return <span style={{ whiteSpace: 'pre-wrap' }}>{parts.map((p, i) => { const m = p.match(/^@\[([^\]]+)\]/); return m ? <strong key={i} style={{ color: 'var(--link)' }}>@{m[1]}</strong> : p; })}</span>;
}

/** Comments on any record, with an @ picker that notifies the people named. */
export default function Comments({ refKey, link }) {
  const me = useSession();
  const [list, reload, err] = useLoad(() => api.get(`/api/comments?ref=${encodeURIComponent(refKey)}`), [refKey]);
  const [text, setText] = useState(''), [pick, setPick] = useState(null), [msg, setMsg] = useState('');
  const box = useRef(null);
  useEffect(() => {
    const m = text.slice(0, box.current?.selectionStart ?? text.length).match(/@([A-Za-z][\w'-]*(?: [A-Za-z]*)?)$/);
    if (!m) { setPick(null); return; }
    const q = m[1];
    api.get(`/api/people?q=${encodeURIComponent(q)}`).then((p) => setPick({ q, people: p.slice(0, 6) })).catch(() => setPick(null));
  }, [text]);
  const choose = (p) => { const pos = box.current.selectionStart, before = text.slice(0, pos).replace(/@[\w' -]*$/, ''), after = text.slice(pos); setText(`${before}@[${p.name}](${p.id}) ${after}`); setPick(null); box.current.focus(); };
  const send = async () => {
    if (!text.trim()) return;
    try { const r = await api.post('/api/comments', { ref: refKey, link: link || window.location.pathname, body: text }); setText(''); setMsg(r.cantSee?.length ? `${r.cantSee.join(', ')} can’t see this, so ${r.cantSee.length === 1 ? 'wasn’t' : 'weren’t'} told.` : ''); reload(); }
    catch (x) { setMsg(x.message); }
  };
  return (
    <div className="rows" aria-label="Comments">
      {err && <p className="muted">{err.message}</p>}
      {(list || []).map((c) => <div className="row" key={c.id} style={{ alignItems: 'flex-start' }}>
        <span className="avatar" style={{ width: 30, height: 30, fontSize: 12 }}>{(c.author || '?').split(' ').map((x) => x[0]).join('').slice(0, 2)}</span>
        <span className="main"><span className="sub"><strong style={{ color: 'var(--ink)' }}>{c.author}</strong> · {dateTime(c.created_at)}{c.edited_at ? ' · edited' : ''}</span>{c.deleted ? <em className="muted">Deleted</em> : <Body text={c.body} />}</span>
        {c.user_id === me.user.id && !c.deleted && <button className="link" style={{ fontSize: 12 }} onClick={async () => { await api.del(`/api/comments/${c.id}`); reload(); }}>Delete</button>}
      </div>)}
      {list && !list.length && <p className="empty">No comments yet.</p>}
      <div style={{ position: 'relative' }}>
        <textarea ref={box} className="input" rows={3} style={{ height: 'auto', width: '100%', padding: 10 }} placeholder="Write a comment. Type @ to mention someone." aria-label="New comment" value={text}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(); if (e.key === 'Enter' && pick?.people.length) { e.preventDefault(); choose(pick.people[0]); } }} />
        {pick?.people.length > 0 && <div role="listbox" className="selector-menu" style={{ top: 'auto', bottom: '100%', right: 'auto', width: 260 }}>{pick.people.map((p) => <a key={p.id} href="#" role="option" onClick={(e) => { e.preventDefault(); choose(p); }}><strong>{p.name}</strong><span className="muted">{p.title}</span></a>)}</div>}
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><button className="btn primary small" onClick={send}>Comment</button><span className="muted">{msg}</span></div>
    </div>
  );
}
