import { useEffect, useState } from 'react';
import { api, money, go, adRef, refreshCart } from './lib.js';

export async function messageOwner(adId, token) {
  const c = await api('/conversations', { method: 'POST', body: { ad_id: adId } }, token);
  go('/messages/' + c.id);
}

/* Buttons under an ad: message the owner (inline box for free items), add to cart, or buy now */
export function BuyBox({ ad }) {
  const session = JSON.parse(localStorage.getItem('session') || 'null');
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const notes = {
    pending: 'This ad is waiting for admin approval.',
    rejected: `This ad was not approved${ad.review_note ? ': ' + ad.review_note : '.'}`,
    removed: ad.review_note ? `This ad was removed: ${ad.review_note}` : 'This ad was removed.',
    reserved: 'A purchase of this item is waiting for admin confirmation.',
    sold: 'This item has been sold.',
  };
  if (ad.status !== 'active') return <p className={ad.status === 'sold' ? 'sold' : 'hint'}>{notes[ad.status]}</p>;
  if (session?.user.id === ad.user_id) return <p className="hint">This is your ad.</p>;

  const free = Number(ad.price) === 0;
  const open = async (first) => {
    if (!session) return go('/login');
    try {
      const c = await api('/conversations', { method: 'POST', body: { ad_id: ad.id } }, session.token);
      if (first) await api(`/conversations/${c.id}/messages`, { method: 'POST', body: { body: first } }, session.token);
      go('/messages/' + c.id);
    } catch (e) { setErr(e.message); }
  };
  const addToCart = async () => {
    if (!session) return go('/login');
    try {
      await api('/cart', { method: 'POST', body: { ad_id: ad.id } }, session.token);
      await refreshCart(session.token);
      setErr(''); setNote('Added to your cart.');
    } catch (e) { setErr(e.message); }
  };
  return (
    <>
      {free ? (
        <form className="msgbox" onSubmit={(e) => { e.preventDefault(); open(text); }}>
          <label>Message the owner about this free item
            <textarea required rows="3" placeholder={`Hi, is ad ${adRef(ad.id)} still available?`} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <button className="btn full buy">{session ? 'Send message' : 'Sign in to send a message'}</button>
        </form>
      ) : (
        <>
          <button className="btn full buy" onClick={() => open()}>Message seller</button>
          {ad.price > 0 ? (
            <>
              <button className="btn full ghost" onClick={addToCart}>Add to cart</button>
              <button className="btn full ghost" onClick={() => go(session ? '/checkout/' + ad.id : '/login')}>Buy now</button>
            </>
          ) : <p className="hint">Message the seller to agree on a price.</p>}
        </>
      )}
      {note && <p className="hint" role="status">{note} <a href="#/dashboard">View cart</a></p>}
      {err && <p className="err" role="alert">{err}</p>}
    </>
  );
}

/* The user's cart, shown inside the dashboard */
export function CartPanel({ token }) {
  const [items, setItems] = useState(null);
  const [err, setErr] = useState('');
  const load = () => api('/cart', {}, token).then(setItems).catch(() => setItems([]));
  useEffect(() => { load(); }, []);
  const remove = async (id) => { await api('/cart/' + id, { method: 'DELETE' }, token); await load(); refreshCart(token); };
  if (!items) return null;
  const ok = items.filter((i) => i.status === 'active');
  const total = ok.reduce((n, i) => n + Number(i.price), 0);
  return (
    <section className="cartpanel">
      <h2>My cart ({items.length})</h2>
      {items.length === 0 ? <p className="hint">Your cart is empty. Open a listing and choose “Add to cart”.</p> : (
        <>
          <ul className="list">
            {items.map((i) => (
              <li key={i.id} className="cartrow">
                <div className="thumb" style={i.image_url ? { backgroundImage: `url(${i.image_url})` } : null} />
                <div>
                  <a href={`#/ad/${i.id}`}><h3>{i.title}</h3></a>
                  <p className="cmeta">Ad {adRef(i.id)} · {i.city} · sold by {i.seller}</p>
                  {i.status !== 'active' && <p className="err">No longer available. Remove it to continue.</p>}
                </div>
                <div className="amt">
                  {money(i.price)}<br />
                  <button className="plain" onClick={() => messageOwner(i.id, token).catch((e) => setErr(e.message))}>Message seller</button>{' '}
                  <button className="plain danger" onClick={() => remove(i.id)}>Remove</button>
                </div>
              </li>
            ))}
          </ul>
          <div className="carttotal">
            <span>Subtotal ({ok.length} item{ok.length === 1 ? '' : 's'})</span><strong>{money(total)}</strong>
            <button className="btn" disabled={ok.length !== items.length} onClick={() => go('/checkout')}>Checkout</button>
          </div>
        </>
      )}
      {err && <p className="err" role="alert">{err}</p>}
    </section>
  );
}

/* Checkout for one item (/checkout/:id) or the whole cart (/checkout). The card is entered on Stripe's own page. */
export function Checkout({ id, token }) {
  const [items, setItems] = useState(null);
  const [pct, setPct] = useState(3);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    (id ? api('/ads/' + id, {}, token).then((a) => [a]) : api('/cart', {}, token))
      .then(setItems).catch((e) => { setErr(e.message); setItems([]); });
    api('/settings/public').then((s) => setPct(s.fee_percent)).catch(() => {});
  }, [id]);
  if (!items) return <p className="empty">Loading…</p>;
  if (!items.length) return <p className="empty">{err || 'Nothing to check out.'} <a href="#/">Keep browsing</a></p>;
  if (items.some((i) => i.status !== 'active' || !(i.price > 0)))
    return <p className="empty">Some items can’t be bought right now. <a href="#/dashboard">Review your cart</a></p>;
  const subtotal = items.reduce((n, i) => n + Number(i.price), 0);
  const fee = Math.round(subtotal * pct) / 100;
  const pay = async () => {
    setErr(''); setBusy(true);
    try {
      const r = await api('/checkout', { method: 'POST', body: id ? { ad_id: id } : {} }, token);
      await refreshCart(token);
      window.location.href = r.url; // Stripe's secure payment page
    } catch (x) { setErr(x.message); setBusy(false); }
  };
  return (
    <div className="authcard wide">
      <h1>Checkout</h1>
      {items.map((i) => (
        <div className="sum" key={i.id}>
          <div className="thumb" style={i.image_url ? { backgroundImage: `url(${i.image_url})` } : null} />
          <div><strong>{i.title}</strong><p className="cmeta">Ad {adRef(i.id)} · {i.city}</p></div>
          <div className="amt">{money(i.price)}</div>
        </div>
      ))}
      <div className="sum2">
        <span>Items ({items.length})</span><span>{money(subtotal)}</span>
        <span>Buyer protection ({pct}%)</span><span>{money(fee)}</span>
        <strong>Total</strong><strong>{money(subtotal + fee)}</strong>
      </div>
      <p className="hint">You will pay on Stripe’s secure page. We accept Mastercard, Visa and American Express. Your card details never touch our server.</p>
      {err && <p className="err" role="alert">{err}</p>}
      <button className="btn full" disabled={busy} onClick={pay}>{busy ? 'Redirecting to payment…' : `Pay ${money(subtotal + fee)} by card`}</button>
      <p className="hint">The items are held for you for 30 minutes while you pay.</p>
    </div>
  );
}

export function OrderDone({ id, token }) {
  const [o, setO] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => api('/orders/' + id, {}, token).then(setO).catch((e) => setErr(e.message));
  useEffect(() => {
    const sid = new URLSearchParams(location.search).get('session_id');
    (async () => {
      if (sid) { // back from Stripe: confirm the payment, then tidy the address bar
        await api('/checkout/confirm', { method: 'POST', body: { order_id: id } }, token).catch(() => {});
        window.history.replaceState(null, '', location.pathname + location.hash);
      }
      load();
    })();
  }, [id]);
  if (err) return <p className="empty">{err}</p>;
  if (!o) return <p className="empty">Loading…</p>;
  const act = async (path, after) => {
    setBusy(true); setErr('');
    try { after(await api(`/orders/${id}/${path}`, { method: 'POST' }, token)); } catch (x) { setErr(x.message); setBusy(false); load(); }
  };
  const card = o.card_last4 ? `${o.card_brand ? o.card_brand[0].toUpperCase() + o.card_brand.slice(1) + ' ' : ''}•••• ${o.card_last4}` : null;
  const title = { unpaid: 'Payment not completed', pending: `Order #${o.id} received`, confirmed: 'Payment received', completed: 'Order complete', cancelled: 'Order cancelled' }[o.status];
  const msg = {
    unpaid: 'Your items are being held for a short time. Finish paying, or cancel to release them.',
    pending: 'Your order is waiting for admin confirmation.',
    confirmed: `Thank you! The sellers have been notified and will contact you to arrange pickup.${card ? ' Paid with ' + card + '.' : ''}`,
    completed: 'This order is complete.',
    cancelled: 'This order was cancelled. If you paid, the refund goes back to your card.',
  }[o.status];
  return (
    <div className="authpage">
      <div className="authcard">
        <h1>{title}</h1>
        <p>Order #{o.id}. {msg}</p>
        <div className="sum2">
          {o.items.map((i, n) => <Row key={n} a={`${i.title} (${adRef(i.ad_id)})`} b={money(i.price)} />)}
          <span>Buyer protection</span><span>{money(o.fee)}</span>
          <strong>Total</strong><strong>{money(Number(o.amount) + Number(o.fee))}</strong>
        </div>
        {err && <p className="err" role="alert">{err}</p>}
        {o.status === 'unpaid' && (
          <>
            <button className="btn full" disabled={busy} onClick={() => act('pay', (r) => { window.location.href = r.url; })}>Pay now</button>
            <button className="btn full ghost" disabled={busy} onClick={() => act('cancel', () => { setBusy(false); load(); })}>Cancel order</button>
          </>
        )}
        <a className="btn full" href="#/dashboard">View my purchases</a>
        <a className="plain" href="#/">Keep browsing</a>
      </div>
    </div>
  );
}
const Row = ({ a, b }) => <><span>{a}</span><span>{b}</span></>;
