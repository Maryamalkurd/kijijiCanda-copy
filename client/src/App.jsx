import { useEffect, useRef, useState } from 'react';
import { api, money, ago, go, adRef, useUnread, useCartCount, refreshCart, shipState } from './lib.js';
import { BuyBox, CartPanel, SalesPanel, Checkout, OrderDone, messageOwner } from './Checkout.jsx';
import { SupportWidget, SupportPanel } from './Support.jsx';
import { Help } from './Help.jsx';
import { GoogleButton } from './GoogleButton.jsx';
import { Inbox, Thread } from './Messages.jsx';
import { Reviews, ReviewPage } from './Reviews.jsx';
import { AdminGate } from './Admin.jsx';

const SECTIONS = ['Buy & Sell', 'Cars & Vehicles', 'Real Estate', 'Jobs', 'Services', 'Pets', 'Community'];

function useRoute() {
  const read = () => location.hash.slice(1) || '/';
  const [h, setH] = useState(read);
  useEffect(() => { const f = () => setH(read()); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f); }, []);
  const [path, qs = ''] = h.split('?');
  return { path, query: Object.fromEntries(new URLSearchParams(qs)) };
}
const useFetch = (path, deps = []) => {
  const [data, setData] = useState(null);
  useEffect(() => { setData(null); api(path).then(setData).catch(() => setData([])); }, deps);
  return data;
};

/* ---------- app shell ---------- */
export default function App() {
  const { path, query } = useRoute();
  const [session, setSession] = useState(() => JSON.parse(localStorage.getItem('session') || 'null'));
  const saveSession = (s) => {
    setSession(s);
    s ? localStorage.setItem('session', JSON.stringify(s)) : localStorage.removeItem('session');
  };
  const token = session?.token;
  useEffect(() => { refreshCart(token); }, [token]);
  useEffect(() => {
    if (token) api('/auth/me', {}, token).then((u) => saveSession({ token, user: u })).catch(() => saveSession(null));
  }, []);
  const guard = (el) => (session ? el : <Login onDone={(s) => { saveSession(s); go(path); }} />);

  let page;
  if (path === '/search') page = <Results query={query} />;
  else if (path.startsWith('/ad/')) page = <AdPage id={path.split('/')[2]} />;
  else if (path === '/login') page = <Login onDone={(s) => { saveSession(s); go('/dashboard'); }} />;
  else if (path === '/dashboard') page = session ? <Dashboard token={token} user={session.user} /> : <Login onDone={(s) => { saveSession(s); go('/dashboard'); }} />;
  else if (path === '/post') page = session ? <AdForm token={token} /> : <Login onDone={(s) => { saveSession(s); go('/post'); }} />;
  else if (path.startsWith('/edit/')) page = session ? <AdForm token={token} editId={path.split('/')[2]} /> : <Login onDone={(s) => { saveSession(s); go(path); }} />;
  else if (path === '/checkout') page = guard(<Checkout token={token} />);
  else if (path === '/help') page = <Help />;
  else if (path.startsWith('/checkout/')) page = guard(<Checkout id={path.split('/')[2]} token={token} />);
  else if (path.startsWith('/review/')) page = guard(<ReviewPage adId={path.split('/')[2]} orderId={query.order} token={token} />);
  else if (path.startsWith('/order/')) page = guard(<OrderDone id={path.split('/')[2]} token={token} />);
  else if (path === '/messages') page = guard(<Inbox token={token} />);
  else if (path.startsWith('/messages/')) page = guard(<Thread id={path.split('/')[2]} token={token} />);
  else if (path === '/admin') page = <AdminGate />; // not linked anywhere in the public UI
  else page = <Home session={session} />;

  return (
    <>
      <a className="skip" href="#main">Skip to main content</a>
      {path !== '/admin' && <Header session={session} onLogout={() => { saveSession(null); go('/'); }} query={query} />}
      <main id="main">{page}</main>
      {path !== '/admin' && <Footer session={session} />}
      {path !== '/admin' && <SupportWidget session={session} />}
    </>
  );
}

function Header({ session, onLogout, query }) {
  const unread = useUnread(session?.token);
  const count = useCartCount();
  const [q, setQ] = useState(query.q || '');
  const [city, setCity] = useState(query.city || '');
  const submit = (e) => { e.preventDefault(); go(`/search?${new URLSearchParams(Object.entries({ q, city }).filter(([, v]) => v))}`); };
  return (
    <header className="header">
      <div className="bar">
        <a className="logo" href="#/">Nearby</a>
        <Menu />
        <form className="searchbox" onSubmit={submit} role="search">
          <input aria-label="Search" placeholder="Search or ad #" value={q} onChange={(e) => setQ(e.target.value)} />
          <input aria-label="Location" className="loc" placeholder="Canada" value={city} onChange={(e) => setCity(e.target.value)} />
          <button aria-label="Search">Search</button>
        </form>
        <nav className="acct">
          {session ? (
            <>
              <a href="#/dashboard">{session.user.name}</a>
              <button className="plain" onClick={onLogout}>Sign out</button>
            </>
          ) : <a href="#/login">Register or Sign In</a>}
          {session && <a href="#/dashboard" className="cartlink">Cart{count > 0 && <span className="badge">{count}</span>}</a>}
          {session && <a href="#/messages" className="cartlink">Messages{unread > 0 && <span className="badge">{unread}</span>}</a>}
          <a className="post" href="#/post">Post</a>
        </nav>
      </div>
    </header>
  );
}

function Menu() {
  const cats = useFetch('/categories');
  // 'auto' = shows while the mouse is over it, 'open' = opened by a click or tap, 'closed' = closed by a click until the mouse leaves
  const [mode, setMode] = useState('auto');
  const box = useRef(null);
  useEffect(() => {
    if (mode !== 'open') return;
    const away = (e) => { if (!box.current?.contains(e.target)) setMode('auto'); };
    const esc = (e) => e.key === 'Escape' && setMode('auto');
    document.addEventListener('mousedown', away);
    document.addEventListener('touchstart', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('touchstart', away); document.removeEventListener('keydown', esc); };
  }, [mode]);
  const canHover = () => window.matchMedia('(hover: hover)').matches;
  const toggle = () => setMode((m) => (m === 'open' ? 'closed' : m === 'closed' ? 'open' : canHover() ? 'closed' : 'open'));
  return (
    <div className={'menu ' + mode} ref={box} onMouseLeave={() => setMode((m) => (m === 'closed' ? 'auto' : m))}>
      <button aria-haspopup="true" aria-expanded={mode === 'open'} onClick={toggle}>Categories ▾</button>
      <div className="drop" onClick={(e) => { if (e.target.closest('a')) setMode('closed'); }}>
        {SECTIONS.map((s) => (
          <div key={s}>
            <h4><a href={`#/search?section=${encodeURIComponent(s)}`}>{s}</a></h4>
            {(cats || []).filter((c) => c.section === s).map((c) => <a key={c.id} href={`#/search?category=${c.id}`}>{c.name}</a>)}
          </div>
        ))}
      </div>
    </div>
  );
}

function Footer({ session }) {
  const openSupport = () => window.dispatchEvent(new Event('open-support'));
  return (
    <footer className="sitefooter">
      <div className="fcta">
        <div><strong>Got something to sell?</strong> <span>Post a free ad in minutes.</span></div>
        <a className="post" href="#/post">Post an ad</a>
      </div>
      <div className="fgrid">
        <div>
          <a className="logo" href="#/">Nearby</a>
          <p>Buy, sell and find almost anything, close to home.</p>
          <button className="btn small" onClick={openSupport}>Contact admin</button>
        </div>
        <nav aria-label="Marketplace">
          <h4>Marketplace</h4>
          {SECTIONS.map((s) => <a key={s} href={`#/search?section=${encodeURIComponent(s)}`}>{s}</a>)}
        </nav>
        <nav aria-label="Your account">
          <h4>Your account</h4>
          {session ? <a href="#/dashboard">Dashboard &amp; cart</a> : <a href="#/login">Sign in or register</a>}
          <a href="#/post">Post an ad</a>
          <a href="#/messages">Messages</a>
        </nav>
        <nav aria-label="Help">
          <h4>Help</h4>
          <a href="#/help">How it works</a>
          <a href="#/help">Buying &amp; payments</a>
          <a href="#/help">Safety tips</a>
          <button className="plain" onClick={openSupport}>Message the admin</button>
        </nav>
      </div>
      <p className="fsafe">Meet in public places · Never share card details · Messages may be reviewed by admins for safety</p>
      <div className="fbar">
        <span>© {new Date().getFullYear()} Nearby · Demo marketplace built with Express, React and PostgreSQL</span>
        <button className="plain" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>Back to top ↑</button>
      </div>
    </footer>
  );
}

/* ---------- shared bits ---------- */
function Card({ ad }) {
  return (
    <a className="card" href={`#/ad/${ad.id}`}>
      <div className="thumb" style={ad.image_url ? { backgroundImage: `url(${ad.image_url})` } : null} />
      <div className="cbody">
        <strong className="price">{money(ad.price)}</strong>
        <span className="ctitle">{ad.title}</span>
        <span className="cmeta">{ad.city} · {ago(ad.created_at)}</span>
      </div>
    </a>
  );
}
const CardRow = ({ ads }) => (
  ads === null ? <p className="empty">Loading…</p> :
  ads.length === 0 ? <p className="empty">No listings yet.</p> :
  <div className="row">{ads.map((a) => <Card key={a.id} ad={a} />)}</div>
);

/* ---------- home ---------- */
function Home({ session }) {
  const cats = useFetch('/categories');
  const recent = useFetch('/ads?limit=6');
  const blocks = [
    ['Cars & Vehicles', 'Autos'], ['Real Estate', 'Real Estate'], ['Buy & Sell', 'Buy and Sell'],
  ];
  return (
    <>
      <section className="hero">
        <h1>Canada's most trusted and loved marketplace</h1>
        <p>Buy, sell and find almost anything, close to home.</p>
      </section>
      <section className="wrap">
        <div className="sechead"><h2>Recently added near you</h2><a href="#/search">See All</a></div>
        <CardRow ads={recent} />

        <h2>Popular near you</h2>
        <div className="chips">
          {[['Free Stuff', '/search?free=1'], ['Apartment For Rent', '/search?q=apartment'], ['iPhone', '/search?q=iphone'],
            ['House For Rent', '/search?q=house'], ['Winter tires', '/search?q=tires'], ['Furniture', '/search?q=furniture']]
            .map(([l, to]) => <a key={l} href={`#${to}`}>{l}</a>)}
        </div>

        {blocks.map(([section, label]) => (
          <SectionBlock key={section} section={section} label={label} cats={cats} />
        ))}

        {!session && (
          <section className="member">
            <div>
              <h2>We're better when you're a member</h2>
              <p>Post ads, manage them from your dashboard, and track how many people view them.</p>
            </div>
            <a className="btn" href="#/login">Sign In</a>
          </section>
        )}
      </section>
    </>
  );
}

function SectionBlock({ section, label, cats }) {
  const ads = useFetch(`/ads?limit=6&section=${encodeURIComponent(section)}`);
  const subs = (cats || []).filter((c) => c.section === section);
  return (
    <section className="block">
      <div className="sechead"><h2>{label} in Canada</h2><a href={`#/search?section=${encodeURIComponent(section)}`}>Browse All {label}</a></div>
      <div className="chips">{subs.map((c) => <a key={c.id} href={`#/search?category=${c.id}`}>{c.name}</a>)}</div>
      <h3>Popular listings in {label}</h3>
      <CardRow ads={ads} />
    </section>
  );
}

/* ---------- search results ---------- */
function Results({ query }) {
  const cats = useFetch('/categories');
  const qs = new URLSearchParams(query).toString();
  const ads = useFetch('/ads?limit=40&' + qs, [qs]);
  const [min, setMin] = useState(query.minPrice || '');
  const [max, setMax] = useState(query.maxPrice || '');
  const apply = (extra) => go('/search?' + new URLSearchParams(Object.entries({ ...query, ...extra }).filter(([, v]) => v)));
  return (
    <div className="wrap results">
      <aside className="filters">
        <h3>Categories</h3>
        <a href="#/search" className={!query.category ? 'on' : ''}>All categories</a>
        {(cats || []).map((c) => (
          <a key={c.id} className={query.category == c.id ? 'on' : ''} href={`#/search?category=${c.id}`}>{c.name}</a>
        ))}
        <h3>Price</h3>
        <div className="pr">
          <input type="number" placeholder="Min" value={min} onChange={(e) => setMin(e.target.value)} />
          <input type="number" placeholder="Max" value={max} onChange={(e) => setMax(e.target.value)} />
        </div>
        <button className="btn" onClick={() => apply({ minPrice: min, maxPrice: max })}>Apply</button>
      </aside>
      <section>
        <h1 className="rtitle">{ads ? `${ads.length} results` : 'Searching…'}{query.q && <> for “{query.q}”</>}</h1>
        {ads && ads.length === 0 && <p className="empty">No ads match your search. Try a different keyword or clear the filters.</p>}
        <ul className="list">
          {(ads || []).map((a) => (
            <li key={a.id}>
              <a href={`#/ad/${a.id}`} className="lrow">
                <div className="thumb" style={a.image_url ? { backgroundImage: `url(${a.image_url})` } : null} />
                <div>
                  <h3>{a.title}</h3>
                  <strong className="price">{money(a.price)}</strong>
                  <p className="cmeta">{adRef(a.id)} · {a.city} · {ago(a.created_at)}</p>
                  <p className="snip">{a.description}</p>
                </div>
              </a>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/* ---------- single ad ---------- */
function AdPage({ id }) {
  const [ad, setAd] = useState(null);
  const [err, setErr] = useState('');
  useEffect(() => { api('/ads/' + id, {}, JSON.parse(localStorage.getItem('session') || 'null')?.token).then(setAd).catch((e) => setErr(e.message)); }, [id]);
  if (err) return <p className="empty">{err}</p>;
  if (!ad) return <p className="empty">Loading…</p>;
  return (
    <div className="wrap">
      <p className="crumbs"><a href="#/">Home</a> › <a href={`#/search?section=${encodeURIComponent(ad.section)}`}>{ad.section}</a> › {ad.category}</p>
      <article className="detail">
        <div className="hero-img" style={ad.image_url ? { backgroundImage: `url(${ad.image_url})` } : null} />
        <div className="panel">
          <strong className="price big">{money(ad.price)}</strong>
          <h1>{ad.title}</h1>
          <p className="cmeta">Ad {adRef(ad.id)} · {ad.city} · {ago(ad.created_at)} · {ad.views} views</p>
          <p className="seller">Posted by <b>{ad.seller}</b></p>
          <BuyBox ad={ad} />
        </div>
        <div className="desc"><h2>Description</h2><p>{ad.description}</p></div>
        <Reviews ad={ad} />
      </article>
    </div>
  );
}

/* ---------- login / register ---------- */
function Login({ onDone }) {
  const [mode, setMode] = useState('login');
  const [f, setF] = useState({ name: '', email: '', password: '' });
  const [err, setErr] = useState('');
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    try { onDone(await api(`/auth/${mode}`, { method: 'POST', body: f })); } catch (x) { setErr(x.message); }
  };
  return (
    <div className="authpage">
      <form className="authcard" onSubmit={submit}>
        <h1>{mode === 'login' ? 'Sign in' : 'Create your account'}</h1>
        <GoogleButton onDone={onDone} />
        <div className="tabs" role="tablist">
          <button type="button" className={mode === 'login' ? 'on' : ''} onClick={() => setMode('login')}>Sign in</button>
          <button type="button" className={mode === 'register' ? 'on' : ''} onClick={() => setMode('register')}>Register</button>
        </div>
        {mode === 'register' && <label>Name<input required value={f.name} onChange={set('name')} /></label>}
        <label>Email<input required type="email" value={f.email} onChange={set('email')} /></label>
        <label>Password<input required type="password" minLength={8} value={f.password} onChange={set('password')} /></label>
        {err && <p className="err" role="alert">{err}</p>}
        <button className="btn full">{mode === 'login' ? 'Sign in' : 'Create account'}</button>
        <p className="hint">Demo account after seeding: demo@example.com / password123</p>
      </form>
    </div>
  );
}

/* ---------- dashboard ---------- */
function Dashboard({ token, user }) {
  const [ads, setAds] = useState(null);
  const [orders, setOrders] = useState([]);
  useEffect(() => { api('/orders/mine', {}, token).then(setOrders).catch(() => {}); }, []);
  const load = () => api('/ads/mine', {}, token).then(setAds).catch(() => setAds([]));
  useEffect(() => { load(); }, []);
  const remove = async (id) => {
    if (!confirm('Delete this ad? This cannot be undone.')) return;
    await api('/ads/' + id, { method: 'DELETE' }, token); load();
  };
  const views = (ads || []).reduce((n, a) => n + a.views, 0);
  const top = [...(ads || [])].sort((a, b) => b.views - a.views)[0];
  return (
    <div className="wrap">
      <div className="sechead"><h1>Hello, {user.name}</h1><a className="btn" href="#/post">Post a new ad</a></div>
      <div className="stats">
        <div><span>{ads ? ads.length : '–'}</span>Active ads</div>
        <div><span>{ads ? views : '–'}</span>Total views</div>
        <div><span>{top ? top.views : '–'}</span>Best ad{top ? `: ${top.title.slice(0, 28)}` : ''}</div>
      </div>
      <CartPanel token={token} />
      <SalesPanel token={token} />
      <SupportPanel token={token} />
      <h2>My ads</h2>
      {ads && ads.length === 0 && <p className="empty">You have no ads yet. Post your first one to get started.</p>}
      {ads && ads.length > 0 && (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Ad</th><th>Category</th><th>Price</th><th>Status</th><th>Views</th><th>Posted</th><th /></tr></thead>
            <tbody>
              {ads.map((a) => (
                <tr key={a.id}>
                  <td><a href={`#/ad/${a.id}`}>{a.title}</a></td><td>{a.category}</td><td>{money(a.price)}</td>
                  <td>{a.status}{a.review_note && <small> ({a.review_note})</small>}</td><td>{a.views}</td><td>{ago(a.created_at)}</td>
                  <td className="acts"><a href={`#/edit/${a.id}`}>Edit</a><button className="plain danger" onClick={() => remove(a.id)}>Delete</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h2 style={{ marginTop: 32 }}>My purchases</h2>
      {orders.length === 0 ? <p className="empty">No purchases yet. Open a listing and choose Buy now.</p> : (
        <div className="tablewrap">
          <table>
            <thead><tr><th>Order</th><th>Item</th><th>Total</th><th>Placed</th><th>Status</th><th>Shipping</th><th /></tr></thead>
            <tbody>{orders.map((o) => (
              <tr key={o.id}><td><a href={`#/order/${o.id}`}>#{o.id}</a></td><td>{o.items.map((i) => i.title).join(', ')}</td><td>{money(Number(o.amount) + Number(o.fee))}</td><td>{ago(o.created_at)}</td><td>{o.status}</td><td>{shipState(o)}</td>
                <td>{o.items[0]?.ad_id && <button className="plain" onClick={() => messageOwner(o.items[0].ad_id, token).catch((e) => alert(e.message))}>Message seller</button>}</td></tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ---------- post / edit ad ---------- */
function AdForm({ token, editId }) {
  const cats = useFetch('/categories');
  const [f, setF] = useState({ title: '', description: '', price: '', city: '', category_id: '', image_url: '' });
  const [err, setErr] = useState('');
  useEffect(() => {
    if (editId) api('/ads/' + editId, {}, token).then((a) => setF({ title: a.title, description: a.description, price: a.price ?? '', city: a.city, category_id: a.category_id, image_url: a.image_url || '' }));
  }, [editId]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const submit = async (e) => {
    e.preventDefault(); setErr('');
    try {
      const ad = await api(editId ? '/ads/' + editId : '/ads', { method: editId ? 'PUT' : 'POST', body: f }, token);
      go('/ad/' + ad.id);
    } catch (x) { setErr(x.message); }
  };
  return (
    <form className="authcard wide" onSubmit={submit}>
      <h1>{editId ? 'Edit your ad' : 'Post an ad'}</h1>
      <label>Category
        <select required value={f.category_id} onChange={set('category_id')}>
          <option value="">Choose a category</option>
          {(cats || []).map((c) => <option key={c.id} value={c.id}>{c.section} › {c.name}</option>)}
        </select>
      </label>
      <label>Title<input required value={f.title} onChange={set('title')} /></label>
      <label>Description<textarea required rows="6" value={f.description} onChange={set('description')} /></label>
      <label>Price ($) <small>leave empty for “Please Contact”, 0 for free</small><input type="number" min="0" value={f.price} onChange={set('price')} /></label>
      <label>City<input required value={f.city} onChange={set('city')} /></label>
      <label>Image URL <small>optional</small><input value={f.image_url} onChange={set('image_url')} /></label>
      {err && <p className="err" role="alert">{err}</p>}
      <p className="hint">Ads may be reviewed by an admin before they appear publicly.</p>
      <button className="btn full">{editId ? 'Save changes' : 'Post ad'}</button>
    </form>
  );
}
