import { useEffect, useRef, useState } from 'react';
import { api, ago, adRef } from './lib.js';

export function Inbox({ token }) {
  const [rows, setRows] = useState(null);
  useEffect(() => {
    const load = () => api('/conversations', {}, token).then(setRows).catch(() => setRows([]));
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, []);
  if (!rows) return <p className="empty">Loading…</p>;
  return (
    <div className="wrap">
      <h1>Messages</h1>
      {rows.length === 0 ? <p className="empty">No conversations yet. Open an ad and send the owner a message.</p> : (
        <ul className="list">
          {rows.map((c) => (
            <li key={c.id}>
              <a className="msgrow" href={`#/messages/${c.id}`}>
                <div>
                  <strong>{c.other_name}</strong> <span className="cmeta">· {c.ad_title} ({adRef(c.ad_id)})</span>
                  <p className="snip">{c.last_body || 'No messages yet'}</p>
                </div>
                <div className="cmeta">{c.last_at && ago(c.last_at)}{c.unread > 0 && <span className="badge">{c.unread}</span>}</div>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Basic conversation page. Replace the polling with websockets when you build the full chat.
export function Thread({ id, token }) {
  const [c, setC] = useState(null);
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const end = useRef(null);
  const load = () => api('/conversations/' + id, {}, token).then(setC).catch((e) => setErr(e.message));
  useEffect(() => { load(); const t = setInterval(load, 5000); return () => clearInterval(t); }, [id]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [c?.messages.length]);
  if (err && !c) return <p className="empty">{err}</p>;
  if (!c) return <p className="empty">Loading…</p>;
  const send = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    try { await api(`/conversations/${id}/messages`, { method: 'POST', body: { body: text } }, token); setText(''); setErr(''); load(); }
    catch (x) { setErr(x.message); }
  };
  return (
    <div className="wrap narrow">
      <a href="#/messages" className="plain">‹ All messages</a>
      <h1>{c.other_name}</h1>
      <p className="cmeta">About: {c.ad_id ? <a href={`#/ad/${c.ad_id}`}>{c.ad_title}</a> : c.ad_title} · Ad {adRef(c.ad_id)}</p>
      <div className="thread" aria-live="polite">
        {c.messages.length === 0 && <p className="empty">Say hello to start the conversation.</p>}
        {c.messages.map((m) => (
          <div key={m.id} className={'bubble ' + (m.sender_id === c.me ? 'me' : 'them')}>{m.body}<small>{ago(m.created_at)}</small></div>
        ))}
        <div ref={end} />
      </div>
      <form className="composer" onSubmit={send}>
        <input aria-label="Message" placeholder="Write a message…" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn">Send</button>
      </form>
      {err && <p className="err" role="alert">{err}</p>}
      <p className="hint">Site admins may review messages to keep the marketplace safe. Never share card details here.</p>
    </div>
  );
}
