import { useEffect, useRef, useState } from 'react';
import { api, ago, go } from './lib.js';

const Icon = () => (
  <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 12a8 8 0 0 1-8 8H6l-3 3V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8z" /><path d="M8 11h8M8 15h5" />
  </svg>
);

/* Floating "contact admin" button + private thread with the admin */
export function SupportWidget({ session }) {
  const token = session?.token;
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState([]);
  const [unread, setUnread] = useState(0);
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const end = useRef(null);

  useEffect(() => {
    const f = () => setOpen(true);
    window.addEventListener('open-support', f);
    return () => window.removeEventListener('open-support', f);
  }, []);

  const loadThread = () => api('/support', {}, token).then((m) => { setMsgs(m); setUnread(0); }).catch(() => {});
  useEffect(() => { // thread every 5 s while open, unread badge every 15 s while closed
    if (!token) { setMsgs([]); setUnread(0); return; }
    let on = true;
    const tick = () => (open ? loadThread() : api('/support/unread', {}, token).then((r) => on && setUnread(r.n)).catch(() => {}));
    tick();
    const t = setInterval(tick, open ? 5000 : 15000);
    return () => { on = false; clearInterval(t); };
  }, [token, open]);
  useEffect(() => { if (open) end.current?.scrollIntoView({ block: 'end' }); }, [msgs.length, open]);

  const send = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    try { await api('/support', { method: 'POST', body: { body: text } }, token); setText(''); setErr(''); loadThread(); }
    catch (x) { setErr(x.message); }
  };

  return (
    <>
      {open && (
        <div className="supportpanel" role="dialog" aria-label="Message the admin" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
          <div className="suphead"><strong>Message the admin</strong><button className="plain" onClick={() => setOpen(false)} aria-label="Close">✕</button></div>
          {!token ? (
            <div className="supbody">
              <p>Sign in to send a message to the site admin.</p>
              <button className="btn" onClick={() => { setOpen(false); go('/login'); }}>Sign in</button>
            </div>
          ) : (
            <>
              <div className="supbody thread" aria-live="polite">
                {msgs.length === 0 && <p className="hint">Questions, problems with an order or a report? Write to us here.</p>}
                {msgs.map((m) => (
                  <div key={m.id} className={'bubble ' + (m.from_admin ? 'them' : 'me')}>{m.body}<small>{m.from_admin ? 'Admin · ' : ''}{ago(m.created_at)}</small></div>
                ))}
                <div ref={end} />
              </div>
              <form className="composer" onSubmit={send}>
                <input autoFocus aria-label="Message" placeholder="Write to the admin…" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
                <button className="btn">Send</button>
              </form>
              {err && <p className="err" role="alert">{err}</p>}
            </>
          )}
        </div>
      )}
      <button className="fab" onClick={() => setOpen((o) => !o)} aria-label="Contact admin" aria-expanded={open}>
        <Icon />{unread > 0 && !open && <span className="badge fabbadge">{unread}</span>}
      </button>
    </>
  );
}
