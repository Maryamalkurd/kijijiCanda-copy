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
  const [ships, setShips] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    (id ? api('/ads/' + id, {}, token).then((a) => [a]) : api('/cart', {}, token))
      .then(setItems).catch((e) => { setErr(e.message); setItems([]); });
    api('/settings/public').then((s) => { setPct(s.fee_percent); setShips((s.shipping_countries || []).length > 0); }).catch(() => {});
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
      <p className="hint">You will pay on Stripe’s secure page. We accept Mastercard, Visa and American Express. Your card details never touch our server.{ships && ' You will enter your delivery address on that page.'}</p>
      {err && <p className="err" role="alert">{err}</p>}
      <button className="btn full" disabled={busy} onClick={pay}>{busy ? 'Redirecting to payment…' : `Pay ${money(subtotal + fee)} by card`}</button>
      <p className="hint">The items are held for you for up to an hour while you pay.</p>
    </div>
  );
}

const Steps = ({ stage }) => (
  <ol className="steps" aria-label="Order progress">
    {['Paid', 'Shipped', 'Delivered'].map((label, n) => (
      <li key={label} className={(n + 1 <= stage ? 'done ' : '') + (n + 1 === stage ? 'now' : '')}>{label}</li>
    ))}
  </ol>
);
const addressLines = (a) => (a ? [a.line1, a.line2, [a.city, a.state, a.postal_code].filter(Boolean).join(' '), a.country].filter(Boolean) : []);

/* The page after paying: shows that the order is paid and where the shipping stands */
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
  if (err && !o) return <p className="empty">{err}</p>;
  if (!o) return <p className="empty">Loading…</p>;
  const act = async (path, after) => {
    setBusy(true); setErr('');
    try { after(await api(`/orders/${id}/${path}`, { method: 'POST' }, token)); } catch (x) { setErr(x.message); setBusy(false); load(); }
  };
  const received = async (item) => {
    setBusy(true); setErr('');
    try {
      await api(`/orders/${id}/items/${item.item_id}/received`, { method: 'POST' }, token);
      if (item.ad_id) return go(`/review/${item.ad_id}?order=${id}`); // straight to the review page
    } catch (x) { setErr(x.message); }
    setBusy(false); load();
  };
  const card = o.card_last4 ? `${o.card_brand ? o.card_brand[0].toUpperCase() + o.card_brand.slice(1) + ' ' : ''}•••• ${o.card_last4}` : null;
  const total = Number(o.amount) + Number(o.fee);
  const paid = o.status === 'confirmed' || o.status === 'completed';
  const Totals = () => (
    <div className="sum2">
      {o.items.map((i, n) => <Row key={n} a={`${i.title} (${adRef(i.ad_id)})`} b={money(i.price)} />)}
      <span>Buyer protection</span><span>{money(o.fee)}</span>
      <strong>Total</strong><strong>{money(total)}</strong>
    </div>
  );

  if (!paid) {
    const title = { unpaid: 'Payment not completed', pending: `Order #${o.id} received`, cancelled: 'Order cancelled' }[o.status];
    const msg = {
      unpaid: 'Your items are being held for a short time. Finish paying, or cancel to release them.',
      pending: 'Your order is waiting for admin confirmation.',
      cancelled: 'This order was cancelled. If you paid, the refund goes back to your card.',
    }[o.status];
    return (
      <div className="authpage">
        <div className="authcard">
          <h1>{title}</h1>
          <p>Order #{o.id}. {msg}</p>
          <Totals />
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

  const stageOf = (i) => (i.delivered_at ? 3 : i.shipped_at ? 2 : 1);
  const allDelivered = o.items.every((i) => i.delivered_at);
  const allShipped = o.items.every((i) => i.shipped_at);
  const lines = addressLines(o.ship_address);
  const headline = allDelivered ? 'Everything has arrived. Thank you!'
    : allShipped ? 'Your order is on its way.'
    : 'Next step: the seller ships your order. You will see it here when it is on its way.';
  return (
    <div className="authpage">
      <div className="authcard wide">
        <div className="paidhero">
          <span className="check" aria-hidden="true">✓</span>
          <h1>Payment received</h1>
          <p>Order #{o.id} is <strong>paid</strong>{card ? ` with ${card}` : ''}. {headline}</p>
        </div>

        {o.items.map((i, n) => (
          <div className="shipitem" key={n}>
            <strong>{i.title} <small>({adRef(i.ad_id)})</small></strong>
            <Steps stage={stageOf(i)} />
            <span className="cmeta">
              {i.delivered_at ? 'Delivered' : i.shipped_at ? 'Shipped. It is on its way to you.' : 'Paid. Waiting for the seller to ship it.'}
              {i.tracking && <> Tracking number: <b>{i.tracking}</b></>}
            </span>
            <div className="acts">
              {i.shipped_at && !i.delivered_at && o.status === 'confirmed' && <button className="btn small" disabled={busy} onClick={() => received(i)}>I received it</button>}
              {i.delivered_at && i.ad_id && <a className="btn small" href={`#/review/${i.ad_id}?order=${id}`}>Write a review</a>}
              {i.ad_id && <button className="plain" onClick={() => messageOwner(i.ad_id, token).catch((e) => setErr(e.message))}>Message seller</button>}
            </div>
          </div>
        ))}

        <div className="addrbox">
          {lines.length ? (<><strong>Delivery address</strong><br />{o.ship_name && <>{o.ship_name}<br /></>}{lines.map((l, n) => <span key={n}>{l}<br /></span>)}</>)
            : <><strong>Pickup</strong><br />No delivery address was collected. Arrange pickup with the seller by message.</>}
        </div>

        <Totals />
        {err && <p className="err" role="alert">{err}</p>}
        <a className="btn full" href="#/dashboard">View my purchases</a>
        <a className="plain" href="#/">Keep browsing</a>
      </div>
    </div>
  );
}

/* For sellers, in the dashboard: paid items waiting to be shipped */
export function SalesPanel({ token }) {
  const [rows, setRows] = useState(null);
  const [track, setTrack] = useState({});
  const [err, setErr] = useState('');
  const load = () => api('/sales', {}, token).then(setRows).catch(() => setRows([]));
  useEffect(() => { load(); }, []);
  if (!rows || rows.length === 0) return null; // only appears once you have paid sales
  const ship = async (r) => {
    setErr('');
    try { await api(`/sales/${r.item_id}/ship`, { method: 'POST', body: { tracking: track[r.item_id] || '' } }, token); load(); }
    catch (e) { setErr(e.message); }
  };
  return (
    <section className="cartpanel">
      <h2>Items to ship</h2>
      <ul className="list">
        {rows.map((r) => {
          const lines = addressLines(r.ship_address);
          return (
            <li key={r.item_id} className="review">
              <strong>{r.title}</strong> <small>({adRef(r.ad_id)} · order #{r.order_id} · paid)</small>
              <p className="cmeta" style={{ margin: '4px 0' }}>
                {lines.length ? <>Ship to: {r.ship_name}, {lines.join(', ')}</> : 'No delivery address: arrange pickup with the buyer by message.'}
              </p>
              {r.delivered_at ? <span className="verified">Delivered</span>
                : r.shipped_at ? <span>Shipped{r.tracking ? `, tracking ${r.tracking}` : ''}. Waiting for the buyer to confirm.</span>
                : (
                  <div className="composer" style={{ padding: 0, border: 0 }}>
                    <input aria-label={`Tracking number for ${r.title}`} placeholder="Tracking number (optional)" maxLength={100} value={track[r.item_id] || ''} onChange={(e) => setTrack({ ...track, [r.item_id]: e.target.value })} />
                    <button className="btn small" onClick={() => ship(r)}>Mark as shipped</button>
                  </div>
                )}
            </li>
          );
        })}
      </ul>
      {err && <p className="err" role="alert">{err}</p>}
    </section>
  );
}

const Row = ({ a, b }) => <><span>{a}</span><span>{b}</span></>;
