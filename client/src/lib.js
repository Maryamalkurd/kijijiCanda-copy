import { useEffect, useState } from 'react';

export const api = async (path, { method = 'GET', body } = {}, token) => {
  let res;
  try {
    res = await fetch('/api' + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
  } catch { throw new Error('Cannot reach the server. Is the API running on port 4000?'); }
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok)
    throw new Error(data?.error || (res.status >= 500
      ? 'The API is not responding. Check the API terminal for errors, then run "npm run db:setup" in /server and restart it.'
      : 'Request failed'));
  return data;
};
export const money = (p) => (p == null ? 'Please Contact' : Number(p) === 0 ? 'Free' : `$${Number(p).toLocaleString(undefined, { minimumFractionDigits: Number(p) % 1 ? 2 : 0 })}`);
export const ago = (d) => {
  const h = Math.floor((Date.now() - new Date(d)) / 36e5);
  return h < 1 ? 'Just now' : h < 24 ? `${h} hours ago` : `${Math.floor(h / 24)} days ago`;
};
export const go = (path) => { location.hash = path; window.scrollTo(0, 0); };
export const adRef = (id) => (id == null ? '#—' : '#' + String(id).padStart(6, '0')); // the ad's ID number
export const stars = (n) => '★'.repeat(Math.round(n)) + '☆'.repeat(5 - Math.round(n));

// Unread message count for the header badge (checked every 15 s while signed in)
export const useUnread = (token) => {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!token) { setN(0); return; }
    let on = true;
    const load = () => api('/conversations/unread', {}, token).then((r) => on && setN(r.n)).catch(() => {});
    load();
    const t = setInterval(load, 15000);
    return () => { on = false; clearInterval(t); };
  }, [token]);
  return n;
};

// Cart item count for the header badge
let cartCount = 0;
const cartSubs = new Set();
export const useCartCount = () => {
  const [n, setN] = useState(cartCount);
  useEffect(() => { const f = () => setN(cartCount); cartSubs.add(f); return () => cartSubs.delete(f); }, []);
  return n;
};
export const refreshCart = async (token) => {
  try { cartCount = token ? (await api('/cart', {}, token)).length : 0; } catch { cartCount = 0; }
  cartSubs.forEach((f) => f());
};

// Shipping progress of an order, for lists: Waiting to ship > Partly shipped > Shipped > Delivered
export const shipState = (o) => {
  if (o.status === 'unpaid') return 'Not paid yet';
  if (o.status === 'pending') return 'Waiting for confirmation';
  if (o.status === 'cancelled') return '–';
  if (o.status === 'completed') return 'Delivered';
  const it = o.items || [];
  if (!it.length) return '–';
  if (it.every((i) => i.delivered_at)) return 'Delivered';
  if (it.every((i) => i.shipped_at)) return 'Shipped';
  if (it.some((i) => i.shipped_at)) return 'Partly shipped';
  return 'Waiting to ship';
};
