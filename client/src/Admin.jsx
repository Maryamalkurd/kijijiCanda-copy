import { useEffect, useState } from 'react';
import { api, money, ago, adRef, stars, shipState } from './lib.js';

/* Hidden staff area at #/admin. Signs in with the fixed ADMIN_USERNAME / ADMIN_PASSWORD from server/.env. */
const KEY = 'adminSession';
let expired = () => {};
const call = (token, path, method = 'GET', body) =>
  api(path, { method, body }, token).catch((e) => { if (/sign-in required/i.test(e.message)) expired(); throw e; });

function useData(path, token, ms) {
  const [data, setData] = useState(null);
  const load = () => call(token, path).then(setData).catch(() => setData(false));
  useEffect(() => {
    setData(null); load();
    if (!ms) return;
    const t = setInterval(load, ms);
    return () => clearInterval(t);
  }, [path]);
  return [data, load];
}
const Wait = ({ d }) => <p className="empty">{d === false ? 'Could not load this.' : 'Loading…'}</p>;
const Table = ({ head, children }) => (
  <div className="tablewrap"><table><thead><tr>{head.map((h, i) => <th key={i}>{h}</th>)}</tr></thead><tbody>{children}</tbody></table></div>
);
const run = async (token, path, method, body, reload, ask) => {
  if (ask && !confirm(ask)) return;
  try { await call(token, path, method, body); reload(); } catch (e) { alert(e.message); }
};
const Del = ({ onClick }) => <button className="plain danger" onClick={onClick}>Delete</button>;

export function AdminGate() {
  const [token, setToken] = useState(() => JSON.parse(localStorage.getItem(KEY) || 'null')?.token);
  const out = () => { localStorage.removeItem(KEY); setToken(null); };
  expired = out;
  return token
    ? <Admin token={token} onLogout={out} />
    : <AdminLogin onDone={(t) => { localStorage.setItem(KEY, JSON.stringify({ token: t })); setToken(t); }} />;
}

function AdminLogin({ onDone }) {
  const [f, setF] = useState({ username: '', password: '' });
  const [err, setErr] = useState('');
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    try { onDone((await api('/admin/login', { method: 'POST', body: f })).token); } catch (x) { setErr(x.message); }
  };
  return (
    <div className="authpage">
      <form className="authcard" onSubmit={submit}>
        <h1>Staff sign in</h1>
        <label>Username<input required autoComplete="username" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} /></label>
        <label>Password<input required type="password" autoComplete="current-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></label>
        {err && <p className="err" role="alert">{err}</p>}
        <button className="btn full">Sign in</button>
      </form>
    </div>
  );
}

const TABS = ['overview', 'users', 'ads', 'orders', 'reviews', 'messages', 'support', 'knowledge', 'settings'];

function Admin({ token, onLogout }) {
  const [tab, setTab] = useState('overview');
  const P = { token };
  const [stats] = useData('/admin/stats', token, 10000);
  return (
    <div className="wrap">
      <div className="sechead"><h1>Admin</h1><button className="plain" onClick={onLogout}>Sign out</button></div>
      <div className="tabs4" role="tablist">
        {TABS.map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'on' : ''} onClick={() => setTab(t)}>{t[0].toUpperCase() + t.slice(1)}{t === 'support' && stats?.unread_support > 0 && <span className="badge">{stats.unread_support}</span>}</button>)}
      </div>
      {tab === 'overview' && <Overview {...P} go={setTab} />}
      {tab === 'users' && <Users {...P} />}
      {tab === 'ads' && <Ads {...P} />}
      {tab === 'orders' && <Orders {...P} />}
      {tab === 'reviews' && <ReviewsTab {...P} />}
      {tab === 'messages' && <Messages {...P} />}
      {tab === 'support' && <Support {...P} />}
      {tab === 'knowledge' && <Knowledge {...P} />}
      {tab === 'settings' && <Settings {...P} />}
    </div>
  );
}

function Overview({ token, go }) {
  const [s] = useData('/admin/stats', token, 10000);
  const [feed] = useData('/admin/activity', token, 10000);
  if (!s) return <Wait d={s} />;
  const cards = [['Users', s.users], ['Active ads', s.active_ads], ['Sold ads', s.sold_ads], ['Orders', s.orders],
    ['Conversations', s.conversations], ['Messages', s.messages], ['Sales', money(s.sales)], ['Fees earned', money(s.fees)]];
  return (
    <>
      <div className="attn">
        <button onClick={() => go('ads')}><b>{s.pending_ads}</b> ads waiting for approval</button>
        <button onClick={() => go('orders')}><b>{s.pending_orders}</b> payments waiting for confirmation</button>
        <button onClick={() => go('support')}><b>{s.unread_support}</b> unread support messages</button>
        <button onClick={() => go('support')}><b>{s.needs_human}</b> chats waiting for a human</button>
      </div>
      <div className="stats">{cards.map(([l, v]) => <div key={l}><span>{v}</span>{l}</div>)}</div>
      <h2>Live activity <small>updates every 10 seconds</small></h2>
      {!feed || feed === false ? <Wait d={feed} /> : (
        <ul className="feed">{feed.map((e, i) => <li key={i}><span className="cmeta">{ago(e.at)}</span> {e.text}</li>)}</ul>
      )}
    </>
  );
}

function Users({ token }) {
  const [rows, load] = useData('/admin/users', token);
  const [open, setOpen] = useState(null);
  if (open) return <UserDetail id={open} token={token} back={() => { setOpen(null); load(); }} />;
  if (!rows) return <Wait d={rows} />;
  return (
    <Table head={['Name', 'Email', 'Ads', 'Joined', 'Status', '']}>
      {rows.map((u) => (
        <tr key={u.id}><td>{u.name}</td><td>{u.email}</td><td>{u.ads}</td><td>{ago(u.created_at)}</td>
          <td>{u.is_banned ? <span className="err">banned</span> : 'active'}</td>
          <td><button className="btn small" onClick={() => setOpen(u.id)}>Open</button></td></tr>
      ))}
    </Table>
  );
}

// Everything about one user in one place, with delete buttons
function UserDetail({ id, token, back }) {
  const [d, load] = useData('/admin/users/' + id, token);
  if (!d) return <Wait d={d} />;
  const { user: u } = d;
  const del = (path, what, after) => run(token, path, 'DELETE', undefined, after || load, `Delete ${what}? This cannot be undone.`);
  const Block = ({ title, list, children, head }) => (
    <section className="block"><h3>{title} ({list.length})</h3>
      {list.length ? <Table head={head}>{children}</Table> : <p className="hint">None.</p>}</section>
  );
  return (
    <div>
      <button className="plain" onClick={back}>‹ All users</button>
      <div className="sechead">
        <h2>{u.name} <small>{u.email} · joined {ago(u.created_at)}</small></h2>
        <div className="acts">
          <button className="plain" onClick={() => run(token, '/admin/users/' + id, 'PATCH', { is_banned: !u.is_banned }, load)}>{u.is_banned ? 'Unban' : 'Ban'}</button>
          <Del onClick={() => del('/admin/users/' + id, 'this user and ALL their ads, orders, messages and reviews', back)} />
        </div>
      </div>
      <Block title="Ads" list={d.ads} head={['Ad', 'Title', 'Price', 'Status', 'Views', '']}>
        {d.ads.map((a) => <tr key={a.id}><td>{adRef(a.id)}</td><td>{a.title}</td><td>{money(a.price)}</td><td>{a.status}</td><td>{a.views}</td>
          <td><Del onClick={() => del('/admin/ads/' + a.id, 'this ad')} /></td></tr>)}
      </Block>
      <Block title="Cart (products in basket)" list={d.cart} head={['Ad', 'Title', 'Price', 'Status', '']}>
        {d.cart.map((c) => <tr key={c.id}><td>{adRef(c.id)}</td><td>{c.title}</td><td>{money(c.price)}</td><td>{c.status}</td>
          <td><Del onClick={() => del('/admin/cart/' + u.id + '/' + c.id, 'this cart item')} /></td></tr>)}
      </Block>
      <Block title="Purchases (their orders)" list={d.purchases} head={['Order', 'Items', 'Total', 'Status', 'Placed', '']}>
        {d.purchases.map((o) => <tr key={o.id}><td>#{o.id}</td><td>{o.items.map((i) => i.title).join(', ')}</td>
          <td>{money(Number(o.amount) + Number(o.fee))}</td><td>{o.status}</td><td>{ago(o.created_at)}</td>
          <td><Del onClick={() => del('/admin/orders/' + o.id, 'this order')} /></td></tr>)}
      </Block>
      <Block title="Sales (items they sold)" list={d.sales} head={['Order', 'Item', 'Price', 'Buyer', 'Status']}>
        {d.sales.map((s, i) => <tr key={i}><td>#{s.order_id}</td><td>{s.title}</td><td>{money(s.price)}</td><td>{s.buyer_name}</td><td>{s.status}</td></tr>)}
      </Block>
      <Block title="Conversations" list={d.conversations} head={['With', 'About', 'Messages', '']}>
        {d.conversations.map((c) => <tr key={c.id}><td>{c.other_name}</td><td>{c.ad_title} ({adRef(c.ad_id)})</td><td>{c.messages}</td>
          <td><Del onClick={() => del('/admin/conversations/' + c.id, 'this whole conversation')} /></td></tr>)}
      </Block>
      <Block title="Reviews written" list={d.reviews} head={['Ad', 'Rating', 'Comment', '']}>
        {d.reviews.map((r) => <tr key={r.id}><td>{adRef(r.ad_id)}</td><td>{stars(r.rating)}</td><td>{r.comment}</td>
          <td><Del onClick={() => del('/admin/reviews/' + r.id, 'this review')} /></td></tr>)}
      </Block>
    </div>
  );
}

function Ads({ token }) {
  const [rows, load] = useData('/admin/ads', token, 10000);
  const [only, setOnly] = useState('pending');
  if (!rows) return <Wait d={rows} />;
  const list = only === 'pending' ? rows.filter((a) => a.status === 'pending') : rows;
  const set = (a, status, note) => run(token, '/admin/ads/' + a.id, 'PATCH', { status, note }, load);
  return (
    <>
      <div className="tabs4">
        <button className={only === 'pending' ? 'on' : ''} onClick={() => setOnly('pending')}>Waiting for approval ({rows.filter((a) => a.status === 'pending').length})</button>
        <button className={only === 'all' ? 'on' : ''} onClick={() => setOnly('all')}>All ads</button>
      </div>
      {list.length === 0 ? <p className="empty">Nothing waiting.</p> : (
        <Table head={['Ad', 'Details', 'Seller', 'Price', 'Status', '']}>
          {list.map((a) => (
            <tr key={a.id}>
              <td>{adRef(a.id)}</td>
              <td><strong>{a.title}</strong><br /><small>{a.category} · {a.city}</small><p className="snip">{a.description}</p></td>
              <td>{a.seller}</td><td>{money(a.price)}</td>
              <td>{a.status}{a.review_note && <small> ({a.review_note})</small>}</td>
              <td className="acts">
                {a.status !== 'active' && <button className="plain" onClick={() => set(a, 'active')}>Approve</button>}
                {a.status === 'pending' && <button className="plain danger" onClick={() => { const n = prompt('Reason (shown to the seller):'); if (n !== null) set(a, 'rejected', n); }}>Reject</button>}
                <Del onClick={() => run(token, '/admin/ads/' + a.id, 'DELETE', undefined, load, 'Delete this ad permanently?')} />
              </td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}

function Orders({ token }) {
  const [rows, load] = useData('/admin/orders', token, 10000);
  if (!rows) return <Wait d={rows} />;
  if (!rows.length) return <p className="empty">No orders yet.</p>;
  const next = { unpaid: [['cancelled', 'Cancel']], pending: [['confirmed', 'Confirm payment'], ['cancelled', 'Cancel']], confirmed: [['completed', 'Mark completed'], ['cancelled', 'Cancel']] };
  return (
    <Table head={['Order', 'Buyer', 'Item', 'Total', 'Card', 'Status', 'Shipping', '']}>
      {rows.map((o) => (
        <tr key={o.id}>
          <td>#{o.id}<br /><small>{ago(o.created_at)}</small></td>
          <td>{o.buyer_name}<br /><small>{o.buyer_email}</small></td>
          <td>{o.items.map((i) => `${i.title} (${adRef(i.ad_id)})`).join(', ')}</td>
          <td>{money(Number(o.amount) + Number(o.fee))}</td><td>{o.card_brand ? o.card_brand + ' ' : ''}•••• {o.card_last4 || '----'}</td><td>{o.status}</td><td>{shipState(o)}{o.ship_name && <><br /><small>{o.ship_name}</small></>}</td>
          <td className="acts">
            {(next[o.status] || []).map(([s, label]) => (
              <button key={s} className={`plain ${s === 'cancelled' ? 'danger' : ''}`} onClick={() => run(token, '/admin/orders/' + o.id, 'PATCH', { status: s }, load, s === 'cancelled' ? 'Cancel this order, refund the buyer if it was paid, and put the item back on sale?' : null)}>{label}</button>
            ))}
            <Del onClick={() => run(token, '/admin/orders/' + o.id, 'DELETE', undefined, load, 'Delete this order permanently?')} />
          </td>
        </tr>
      ))}
    </Table>
  );
}

function ReviewsTab({ token }) {
  const [rows, load] = useData('/admin/reviews', token, 15000);
  if (!rows) return <Wait d={rows} />;
  if (!rows.length) return <p className="empty">No reviews yet.</p>;
  return (
    <Table head={['Ad', 'Author', 'Rating', 'Comment', '']}>
      {rows.map((r) => <tr key={r.id}><td>{adRef(r.ad_id)}<br /><small>{r.title}</small></td><td>{r.author}</td><td>{stars(r.rating)}</td><td>{r.comment}</td>
        <td><Del onClick={() => run(token, '/admin/reviews/' + r.id, 'DELETE', undefined, load, 'Delete this review?')} /></td></tr>)}
    </Table>
  );
}

function Messages({ token }) {
  const [rows, load] = useData('/admin/conversations', token, 10000);
  const [sup, loadSup] = useData('/admin/support', token, 10000);
  const [sel, setSel] = useState(null);
  const [supSel, setSupSel] = useState(null);
  if (supSel) return <SupportThread uid={supSel} token={token} back={() => { setSupSel(null); loadSup(); }} />;
  if (sel) return <Thread id={sel} token={token} back={() => { setSel(null); load(); }} />;
  if (!rows || !sup) return <Wait d={rows === false || sup === false ? false : null} />;
  return (
    <>
      <h2>Messages sent to the admin</h2>
      {sup.length === 0 ? <p className="hint">No one has written to you yet.</p> : (
        <Table head={['User', 'Last message', 'When', 'Unread', '']}>
          {sup.map((r) => (
            <tr key={r.user_id}><td>{r.name}{r.needs_human && <span className="badge" style={{ background: '#d93025' }}>needs a human</span>}<br /><small>{r.email}</small></td><td className="snip">{r.last_body}</td><td>{ago(r.last_at)}</td>
              <td>{r.unread > 0 ? <b className="err">{r.unread}</b> : 0}</td>
              <td><button className="btn small" onClick={() => setSupSel(r.user_id)}>Open and reply</button></td></tr>
          ))}
        </Table>
      )}
      <h2 style={{ marginTop: 28 }}>Buyer and seller conversations</h2>
      {rows.length === 0 ? <p className="hint">No conversations yet.</p> : (
        <Table head={['Ad', 'Buyer', 'Seller', 'Messages', 'Last', '']}>
          {rows.map((c) => (
            <tr key={c.id}><td>{adRef(c.ad_id)}<br /><small>{c.ad_title}</small></td><td>{c.buyer}</td><td>{c.seller}</td><td>{c.messages}</td><td>{c.last_at ? ago(c.last_at) : '–'}</td>
              <td className="acts"><button className="btn small" onClick={() => setSel(c.id)}>Read</button>
                <Del onClick={() => run(token, '/admin/conversations/' + c.id, 'DELETE', undefined, load, 'Delete this whole conversation?')} /></td></tr>
          ))}
        </Table>
      )}
    </>
  );
}

function Thread({ id, token, back }) {
  const [rows, load] = useData('/admin/conversations/' + id, token, 5000);
  return (
    <div>
      <button className="plain" onClick={back}>‹ All conversations</button>
      {!rows ? <Wait d={rows} /> : (
        <ul className="feed">
          {rows.map((m) => (
            <li key={m.id}><strong>{m.sender}</strong> <span className="cmeta">{ago(m.created_at)}</span><p>{m.body}</p>
              <Del onClick={() => run(token, '/admin/messages/' + m.id, 'DELETE', undefined, load, 'Delete this message?')} /></li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Support({ token }) {
  const [rows, load] = useData('/admin/support', token, 10000);
  const [sel, setSel] = useState(null);
  if (sel) return <SupportThread uid={sel} token={token} back={() => { setSel(null); load(); }} />;
  if (!rows) return <Wait d={rows} />;
  if (!rows.length) return <p className="empty">No support messages yet.</p>;
  return (
    <Table head={['User', 'Last message', 'When', 'Unread', '']}>
      {rows.map((r) => (
        <tr key={r.user_id}><td>{r.name}{r.needs_human && <span className="badge" style={{ background: '#d93025' }}>needs a human</span>}<br /><small>{r.email}</small></td><td className="snip">{r.last_body}</td><td>{ago(r.last_at)}</td>
          <td>{r.unread > 0 ? <b className="err">{r.unread}</b> : 0}</td>
          <td className="acts"><button className="btn small" onClick={() => setSel(r.user_id)}>Open</button>
            <Del onClick={() => run(token, '/admin/support/' + r.user_id, 'DELETE', undefined, load, 'Delete this whole support thread?')} /></td></tr>
      ))}
    </Table>
  );
}

function SupportThread({ uid, token, back }) {
  const [d, load] = useData('/admin/support/' + uid, token, 5000);
  const [text, setText] = useState('');
  const send = async (e) => {
    e.preventDefault();
    if (!text.trim()) return;
    try { await call(token, '/admin/support/' + uid, 'POST', { body: text }); setText(''); load(); } catch (x) { alert(x.message); }
  };
  if (!d) return <Wait d={d} />;
  return (
    <div className="narrow">
      <button className="plain" onClick={back}>‹ All support threads</button>
      <h2>{d.user.name} <small>{d.user.email}</small></h2>
      <div className="thread">
        {d.messages.map((m) => <div key={m.id} className={'bubble ' + (m.from_admin ? 'me' : 'them')}>{m.body}<small>{m.from_bot ? 'Assistant (AI) · ' : m.from_admin ? 'You · ' : ''}{m.flagged ? 'handed over · ' : ''}{ago(m.created_at)}</small></div>)}
      </div>
      <form className="composer" onSubmit={send}>
        <input aria-label="Reply" placeholder="Reply to the user…" maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} />
        <button className="btn">Send</button>
      </form>
    </div>
  );
}

function Knowledge({ token }) {
  const [rows, load] = useData('/admin/kb', token);
  const [edit, setEdit] = useState(null);
  const [msg, setMsg] = useState('');
  if (!rows) return <Wait d={rows} />;
  const save = async (e) => {
    e.preventDefault(); setMsg('');
    try {
      await call(token, edit.id ? '/admin/kb/' + edit.id : '/admin/kb', edit.id ? 'PUT' : 'POST', { title: edit.title, body: edit.body });
      setEdit(null); load();
    } catch (x) { setMsg(x.message); }
  };
  return (
    <>
      <p className="hint">The help assistant answers from these articles. Keep them short and correct. Do not put secrets or personal data here.</p>
      <button className="btn small" onClick={() => setEdit({ title: '', body: '' })}>New article</button>
      {edit && (
        <form className="authcard wide" onSubmit={save} style={{ margin: '16px 0' }}>
          <label>Title<input required maxLength={120} value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></label>
          <label>Text<textarea required rows="8" maxLength={4000} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} /></label>
          {msg && <p className="err" role="alert">{msg}</p>}
          <div className="acts"><button className="btn">Save</button><button type="button" className="plain" onClick={() => setEdit(null)}>Cancel</button></div>
        </form>
      )}
      <Table head={['Title', 'Updated', '']}>
        {rows.map((a) => (
          <tr key={a.id}><td>{a.title}</td><td>{ago(a.updated_at)}</td>
            <td className="acts"><button className="plain" onClick={() => setEdit({ id: a.id, title: a.title, body: a.body })}>Edit</button>
              <Del onClick={() => run(token, '/admin/kb/' + a.id, 'DELETE', undefined, load, 'Delete this article?')} /></td></tr>
        ))}
      </Table>
    </>
  );
}

function Settings({ token }) {
  const [s, setS] = useState(null);
  const [msg, setMsg] = useState('');
  useEffect(() => { call(token, '/admin/settings').then(setS).catch(() => setS(false)); }, []);
  if (!s) return <Wait d={s} />;
  const save = async (e) => {
    e.preventDefault();
    try { setS(await call(token, '/admin/settings', 'PUT', s)); setMsg('Saved.'); } catch (x) { setMsg(x.message); }
  };
  return (
    <form className="authcard wide" onSubmit={save}>
      <h2>Marketplace settings</h2>
      <label>Buyer protection fee (%)<input type="number" min="0" max="30" step="0.5" value={s.fee_percent} onChange={(e) => setS({ ...s, fee_percent: e.target.value })} /></label>
      <label className="check"><input type="checkbox" checked={s.require_ad_approval} onChange={(e) => setS({ ...s, require_ad_approval: e.target.checked })} />
        New and edited ads must be approved by an admin before they go public</label>
      {msg && <p className="hint" role="status">{msg}</p>}
      <button className="btn">Save settings</button>
    </form>
  );
}
