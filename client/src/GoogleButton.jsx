import { useEffect, useRef, useState } from 'react';
import { api } from './lib.js';

let scriptPromise;
const loadGoogle = () => (scriptPromise ||= new Promise((resolve, reject) => {
  if (window.google?.accounts?.id) return resolve();
  const s = document.createElement('script');
  s.src = 'https://accounts.google.com/gsi/client';
  s.async = true; s.defer = true;
  s.onload = resolve;
  s.onerror = () => { scriptPromise = null; reject(new Error('Could not load Google sign-in. Check your internet connection.')); };
  document.head.appendChild(s);
}));

/* "Continue with Google". Only shown when GOOGLE_CLIENT_ID is set in server/.env */
export function GoogleButton({ onDone }) {
  const box = useRef(null);
  const [clientId, setClientId] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { api('/settings/public').then((s) => setClientId(s.google_client_id)).catch(() => {}); }, []);
  useEffect(() => {
    if (!clientId) return;
    loadGoogle().then(() => {
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: async ({ credential }) => {
          try { onDone(await api('/auth/google', { method: 'POST', body: { credential } })); }
          catch (e) { setErr(e.message); }
        },
      });
      window.google.accounts.id.renderButton(box.current, { theme: 'outline', size: 'large', text: 'continue_with', shape: 'pill', width: 340 });
    }).catch((e) => setErr(e.message));
  }, [clientId]);
  if (!clientId) return null;
  return (
    <div className="googlebox">
      <div ref={box} />
      {err && <p className="err" role="alert">{err}</p>}
      <p className="orline">or use your email</p>
    </div>
  );
}
