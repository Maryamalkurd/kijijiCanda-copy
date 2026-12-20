import { useEffect, useRef, useState } from 'react';
import { api, ago, go } from './lib.js';

const Icon = () => (
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 12a8 8 0 0 1-8 8H6l-3 3V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z" /><path d="M8 11h8M8 15h5" />
  </svg>
);
const who = (m) => (m.from_bot ? 'Assistant (AI)' : m.from_admin ? 'Admin' : 'You');

/* Floating chat button. With ANTHROPIC_API_KEY set on the server, an AI assistant answers first and an admin can take over. */
export function SupportWidget({ session }) {
  const token = session?.token;
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState([]);
  const [unread, setUnread] = useState(0);
  const [assistant, setAssistant] = useState(false);
  const [text, setText] = useState('');
  const [pending, setPending] = useState(''); // the message being sent, shown while the answer is prepared
  const [err, setErr] = useState('');
  const end = useRef(null);
  const panel = useRef(null);
  const fab = useRef(null);

  useEffect(() => {
    const f = () => setOpen(true);
    window.addEventListener('open-support', f);
    return () => window.removeEventListener('open-support', f);
  }, []);
  useEffect(() => { api('/settings/public').then((s) => setAssistant(!!s.assistant)).catch(() => {}); }, []);

  useEffect(() => { // clicking anywhere else on the website, or pressing Escape, closes the chat (the draft is kept)
    if (!open) return;
    const away = (e) => { if (!panel.current?.contains(e.target) && !fab.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('touchstart', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('touchstart', away); document.removeEventListener('keydown', esc); };
  }, [open]);

  const loadThread = () => api('/support', {}, token).then((m) => { setMsgs(m); setUnread(0); }).catch(() => {});
  useEffect(() => { // thread every 5 s while open, unread badge every 15 s while closed
    if (!token) { setMsgs([]); setUnread(0); return; }
    let on = true;
    const tick = () => (open ? loadThread() : api('/support/unread', {}, token).then((r) => on && setUnread(r.n)).catch(() => {}));
    tick();
    const t = setInterval(tick, open ? 5000 : 15000);
    return () => { on = false; clearInterval(t); };
  }, [token, open]);
  useEffect(() => { if (open) end.current?.scrollIntoView({ block: 'end' }); }, [msgs.length, pending, open]);

  const post = async (body, extra = {}) => {
    setErr(''); setPending(body);
    try { await api('/support', { method: 'POST', body: { body, ...extra } }, token); await loadThread(); }
    catch (x) { setErr(x.message); }
    finally { setPending(''); }
  };
  const send = (e) => {
    e.preventDefault();
    const body = text.trim();
    if (!body || pending) return;
    setText('');
    post(body);
  };

  return (
    <>
      {open && (
        <div className="supportpanel" ref={panel} role="dialog" aria-label={assistant ? 'Help assistant' : 'Message the admin'} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
          <div className="suphead"><strong>{assistant ? 'Help assistant' : 'Message the admin'}</strong><button className="minbtn" onClick={() => setOpen(false)} aria-label="Close chat" data-tip="Close chat">
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
            </button></div>
          {!token ? (
            <div className="supbody">
              <p>Sign in to chat with us.</p>
              <button className="btn" onClick={() => { setOpen(false); go('/login'); }}>Sign in</button>
            </div>
          ) : (
            <>
              {assistant && <p className="hint supnote">Answers come from an AI assistant and can be wrong. It can see your own ads, orders and cart. Admins may read this chat.</p>}
              <div className="supbody thread" aria-live="polite">
                {msgs.length === 0 && !pending && <p className="hint">{assistant ? 'Ask about an order, an ad, fees or how the site works.' : 'Questions, problems with an order or a report? Write to us here.'}</p>}
                {msgs.map((m) => (
                  <div key={m.id} className={'bubble ' + (m.from_admin ? 'them' : 'me')}>{m.body}<small>{who(m)} · {ago(m.created_at)}</small></div>
                ))}
                {pending && <div className="bubble me">{pending}<small>You · sending</small></div>}
                {pending && assistant && <div className="bubble them"><i>Assistant is typing…</i></div>}
                <div ref={end} />
              </div>
              <form className="composer" onSubmit={send}>
                <input autoFocus aria-label="Message" placeholder={assistant ? 'Ask a question…' : 'Write to the admin…'} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
                <button className="btn" disabled={!!pending}>Send</button>
              </form>
              <button className="plain humanbtn" disabled={!!pending} onClick={() => post('I would like to talk to a human admin.', { human: true })}>Talk to a human</button>
              {err && <p className="err" role="alert">{err}</p>}
            </>
          )}
        </div>
      )}
      <button className="fab" ref={fab} onClick={() => setOpen((o) => !o)} aria-label="Contact admin" aria-expanded={open}>
        <Icon />{unread > 0 && !open && <span className="badge fabbadge">{unread}</span>}
      </button>
    </>
  );
}

/* The user's thread with the admin, shown inside the dashboard */
export function SupportPanel({ token }) {
  const [msgs, setMsgs] = useState(null);
  useEffect(() => {
    const load = () => api('/support', {}, token).then(setMsgs).catch(() => setMsgs([]));
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, []);
  if (!msgs) return null;
  return (
    <section className="cartpanel">
      <h2>Messages with the admin</h2>
      {msgs.length === 0 ? <p className="hint">No messages yet. Use the chat icon to write to us.</p> : (
        <div className="thread" style={{ maxHeight: 240 }}>
          {msgs.slice(-6).map((m) => (
            <div key={m.id} className={'bubble ' + (m.from_admin ? 'them' : 'me')}>{m.body}<small>{who(m)} · {ago(m.created_at)}</small></div>
          ))}
        </div>
      )}
      <button className="btn" onClick={() => window.dispatchEvent(new Event('open-support'))}>{msgs.length ? 'Continue the chat' : 'Start a chat'}</button>
    </section>
  );
}
