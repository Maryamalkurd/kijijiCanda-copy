import express from 'express';
import cors from 'cors';
import pg from 'pg';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import crypto from 'node:crypto';
import Stripe from 'stripe';
import { OAuth2Client } from 'google-auth-library';
import { createBot, DEFAULT_KB } from './bot.js';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

// ---- Stripe (card payments) ----
const stripeKey = (process.env.STRIPE_SECRET_KEY || '').trim();
const stripe = /^(sk|rk)_(test|live)_[A-Za-z0-9_]{16,}$/.test(stripeKey) ? new Stripe(stripeKey) : null; // placeholders like sk_test_xxx do not count
// Real payments only: a Stripe test key cannot complete orders unless ALLOW_TEST_PAYMENTS=true (development only)
const LIVE_ONLY = (process.env.ALLOW_TEST_PAYMENTS || '').toLowerCase() !== 'true';
const isTestKey = /_test_/.test(stripeKey);
const paymentsReady = !!stripe && !(LIVE_ONLY && isTestKey);
console.log(!stripe
  ? `Stripe payments: OFF (STRIPE_SECRET_KEY ${stripeKey ? 'looks wrong: starts with "' + stripeKey.slice(0, 8) + '", length ' + stripeKey.length : 'is empty or not found'} in server/.env)`
  : isTestKey
    ? (LIVE_ONLY ? 'Stripe payments: DISABLED (test key found, and only real payments are accepted. Use a live key sk_live_...)' : 'Stripe payments: TEST MODE (nothing is charged for real)')
    : `Stripe payments: LIVE (key ${stripeKey.slice(0, 8)}..., length ${stripeKey.length})`);

// ---- Sign in with Google ----
const googleClientId = (process.env.GOOGLE_CLIENT_ID || '').trim();
const google = googleClientId ? new OAuth2Client(googleClientId) : null;
console.log(google ? 'Google sign-in: ON' : 'Google sign-in: OFF (add GOOGLE_CLIENT_ID to server/.env)');
const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:5173';
const CURRENCY = (process.env.CURRENCY || 'cad').toLowerCase();
// Countries we ship to. Stripe asks the buyer for a delivery address on the payment page. Empty = pickup only.
const SHIP_COUNTRIES = (process.env.SHIPPING_COUNTRIES ?? 'CA,US').split(',').map((c) => c.trim().toUpperCase()).filter(Boolean);

// Payment succeeded: confirm the order and mark its items sold (safe to call twice)
async function fulfillOrder(orderId, sessionId) {
  const s = await stripe.checkout.sessions.retrieve(sessionId, { expand: ['payment_intent.payment_method'] });
  if (s.payment_status !== 'paid') return;
  if (LIVE_ONLY && !s.livemode) { console.error(`Order ${orderId}: ignored a test-mode payment (only real payments are accepted)`); return; }
  const intent = s.payment_intent?.id || null;
  const brand = s.payment_intent?.payment_method?.card?.brand || null;
  const last4 = s.payment_intent?.payment_method?.card?.last4 || null;
  // where to ship it: the delivery address the buyer typed on Stripe's page (the field name depends on the API version)
  const ship = s.collected_information?.shipping_details || s.shipping_details || null;
  const { rowCount } = await pool.query(
    `UPDATE orders SET status='confirmed', paid_at=now(), card_brand=$2, card_last4=$3, stripe_payment_intent=$4,
       ship_name=$5, ship_address=$6::jsonb
     WHERE id=$1 AND status='unpaid'`,
    [orderId, brand, last4, intent, ship?.name || null, ship?.address ? JSON.stringify(ship.address) : null]);
  if (rowCount) await pool.query("UPDATE ads SET status='sold' WHERE id IN (SELECT ad_id FROM order_items WHERE order_id=$1)", [orderId]);
}
// Payment abandoned or expired: put the items back on sale
async function releaseOrder(orderId) {
  const { rowCount } = await pool.query("UPDATE orders SET status='cancelled' WHERE id=$1 AND status='unpaid'", [orderId]);
  if (rowCount) await pool.query("UPDATE ads SET status='active' WHERE status='reserved' AND id IN (SELECT ad_id FROM order_items WHERE order_id=$1)", [orderId]);
}
// Make sure the card-payment columns exist in the database THIS API is connected to (safe to run on every start).
try {
  const { rows: [d] } = await pool.query('SELECT current_database() AS name');
  await pool.query(`ALTER TABLE orders
    ADD COLUMN IF NOT EXISTS stripe_session_id TEXT,
    ADD COLUMN IF NOT EXISTS stripe_payment_intent TEXT,
    ADD COLUMN IF NOT EXISTS card_brand TEXT,
    ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ`);
  await pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS google_id TEXT UNIQUE');
  await pool.query('ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL');
  await pool.query('ALTER TABLE support_messages ADD COLUMN IF NOT EXISTS from_bot BOOLEAN NOT NULL DEFAULT false, ADD COLUMN IF NOT EXISTS flagged BOOLEAN NOT NULL DEFAULT false');
  await pool.query(`CREATE TABLE IF NOT EXISTS kb_articles (
    id SERIAL PRIMARY KEY, title TEXT NOT NULL, body TEXT NOT NULL,
    tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', title || ' ' || body)) STORED,
    updated_at TIMESTAMPTZ DEFAULT now())`);
  await pool.query('CREATE INDEX IF NOT EXISTS kb_tsv_idx ON kb_articles USING GIN (tsv)');
  const { rows: [kb] } = await pool.query('SELECT count(*)::int AS n FROM kb_articles');
  if (!kb.n) for (const a of DEFAULT_KB) await pool.query('INSERT INTO kb_articles (title, body) VALUES ($1, $2)', [a.title, a.body]);
  await pool.query('ALTER TABLE orders ADD COLUMN IF NOT EXISTS ship_name TEXT, ADD COLUMN IF NOT EXISTS ship_address JSONB');
  await pool.query('ALTER TABLE order_items ADD COLUMN IF NOT EXISTS shipped_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS tracking TEXT, ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ');
  console.log(`Database: ${d.name} (payment, shipping, Google sign-in and assistant tables ready)`);
} catch (e) { console.error('Database check failed:', e.message, '- run "npm run db:setup" in /server (or import server/db/database.sql)'); }

const app = express();
// Express 4 does not catch errors thrown inside async handlers (Node would crash the whole API).
// Wrap every route so a failing query becomes a JSON 500 and the real error is printed here.
for (const m of ['get', 'post', 'put', 'patch', 'delete']) {
  const orig = app[m].bind(app);
  app[m] = (path, ...handlers) =>
    orig(path, ...handlers.flat().map((h) => (req, res, next) => Promise.resolve(h(req, res, next)).catch(next)));
}
app.use(cors());
// Stripe webhook: needs the raw body, so it must come BEFORE express.json()
app.post('/api/stripe/webhook', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) return res.status(400).send('Webhook not configured');
  let event;
  try { event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], process.env.STRIPE_WEBHOOK_SECRET); }
  catch { return res.status(400).send('Bad signature'); }
  if (LIVE_ONLY && !event.livemode) return res.json({ received: true, ignored: 'test event' });
  const s = event.data.object;
  if (['checkout.session.completed', 'checkout.session.async_payment_succeeded'].includes(event.type) && s.payment_status === 'paid')
    await fulfillOrder(Number(s.client_reference_id), s.id);
  if (['checkout.session.expired', 'checkout.session.async_payment_failed'].includes(event.type))
    await releaseOrder(Number(s.client_reference_id));
  res.json({ received: true });
});

app.use(express.json());
app.set('trust proxy', 1);
app.use((req, res, next) =>
  process.env.NODE_ENV !== 'production' || req.secure ? next() : res.redirect('https://' + req.headers.host + req.url));

const getSettings = async () => {
  const { rows } = await pool.query('SELECT key,value FROM settings');
  const v = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { fee_percent: Number(v.fee_percent ?? 3), require_ad_approval: (v.require_ad_approval ?? 'true') === 'true' };
};
// Optional login: lets owners and admins open ads that are not public yet
async function viewer(req) {
  try {
    const p = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), process.env.JWT_SECRET);
    if (p.admin) return { admin: true };
    return (await pool.query('SELECT id FROM users WHERE id=$1', [p.id])).rows[0] || null;
  } catch { return null; }
}

const bot = createBot({ pool, getSettings });
console.log(bot.enabled ? `Help assistant: ON (Gemini, ${bot.model})` : 'Help assistant: OFF (set GEMINI_API_KEY in server/.env and restart the API)');

const sign = (u) => jwt.sign({ id: u.id, name: u.name }, process.env.JWT_SECRET, { expiresIn: '7d' });

async function auth(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  try {
    const { id } = jwt.verify(token, process.env.JWT_SECRET);
    const { rows: [u] } = await pool.query('SELECT id,name,is_banned FROM users WHERE id=$1', [id]);
    if (!u || u.is_banned) return res.status(401).json({ error: 'Please log in.' });
    req.user = u; next();
  } catch { res.status(401).json({ error: 'Please log in.' }); }
}
// Admin tokens only come from /api/admin/login and carry { admin: true }; user tokens never do.
function adminAuth(req, res, next) {
  try {
    const p = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), process.env.JWT_SECRET);
    if (p.admin === true) return next();
  } catch {}
  res.status(401).json({ error: 'Admin sign-in required.' });
}

// ---- Auth ----
app.post('/api/auth/register', async (req, res) => {
  const { name, email, password } = req.body;
  if (!name || !email || !password || password.length < 8)
    return res.status(400).json({ error: 'Name, email and a password of 8+ characters are required.' });
  try {
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      'INSERT INTO users (name,email,password_hash) VALUES ($1,$2,$3) RETURNING id,name',
      [name, email.toLowerCase(), hash]);
    res.status(201).json({ token: sign(rows[0]), user: rows[0] });
  } catch (e) {
    if (e.code === '23505') return res.status(409).json({ error: 'That email is already registered.' });
    res.status(500).json({ error: 'Something went wrong.' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  const { rows } = await pool.query('SELECT * FROM users WHERE email=$1', [(email || '').toLowerCase()]);
  const u = rows[0];
  if (u && !u.password_hash) return res.status(401).json({ error: 'This account uses Google. Use the Continue with Google button.' });
  if (!u || !(await bcrypt.compare(password || '', u.password_hash)))
    return res.status(401).json({ error: 'Wrong email or password.' });
  if (u.is_banned) return res.status(403).json({ error: 'This account has been suspended.' });
  res.json({ token: sign(u), user: { id: u.id, name: u.name } });
});

app.get('/api/auth/me', auth, (req, res) => {
  const { id, name } = req.user;
  res.json({ id, name });
});

app.post('/api/auth/google', async (req, res) => {
  if (!google) return res.status(503).json({ error: 'Google sign-in is not set up. Add GOOGLE_CLIENT_ID to server/.env and restart the API.' });
  let p;
  try { p = (await google.verifyIdToken({ idToken: String(req.body.credential || ''), audience: googleClientId })).getPayload(); }
  catch { return res.status(401).json({ error: 'Google sign-in failed. Please try again.' }); }
  if (!p?.email || !p.email_verified) return res.status(401).json({ error: 'Your Google email address is not verified.' });
  const email = p.email.toLowerCase();
  // match by Google id first, then by email (an existing account with the same verified email is linked)
  let u = (await pool.query(
    'SELECT * FROM users WHERE google_id=$1 OR email=$2 ORDER BY COALESCE(google_id=$1, false) DESC LIMIT 1', [p.sub, email])).rows[0];
  if (u?.is_banned) return res.status(403).json({ error: 'This account has been suspended.' });
  if (!u) u = (await pool.query('INSERT INTO users (name,email,google_id) VALUES ($1,$2,$3) RETURNING *', [p.name || email.split('@')[0], email, p.sub])).rows[0];
  else if (!u.google_id) await pool.query('UPDATE users SET google_id=$1 WHERE id=$2', [p.sub, u.id]);
  res.json({ token: sign(u), user: { id: u.id, name: u.name } });
});

// ---- Categories ----
app.get('/api/categories', async (_req, res) => {
  const { rows } = await pool.query('SELECT * FROM categories ORDER BY id');
  res.json(rows);
});

// ---- Photo uploads ----
const uploadDir = fileURLToPath(new URL('./uploads', import.meta.url));
fs.mkdirSync(uploadDir, { recursive: true });
const upload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (_req, file, cb) => cb(null, crypto.randomUUID() + path.extname(file.originalname).toLowerCase()),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)),
});
app.use('/uploads', express.static(uploadDir));
app.post('/api/uploads', auth, upload.single('image'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a JPG, PNG or WebP image up to 5 MB.' });
  res.status(201).json({ url: '/uploads/' + req.file.filename });
});

// ---- Ads ----
app.get('/api/ads', async (req, res) => {
  const { q, category, section, city, minPrice, maxPrice, free, page = 1, limit = 20 } = req.query;
  const where = ["a.status = 'active'"], params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  if (q && /^#?\d+$/.test(q.trim())) add('a.id = ?', q.trim().replace('#', '')); // search by ad number
  else if (q) add(`to_tsvector('english', a.title || ' ' || a.description) @@ plainto_tsquery('english', ?)`, q);
  if (category) add('a.category_id = ?', category);
  if (section) add('c.section = ?', section);
  if (city) add('a.city ILIKE ?', `%${city}%`);
  if (minPrice) add('a.price >= ?', minPrice);
  if (maxPrice) add('a.price <= ?', maxPrice);
  if (free) where.push('a.price = 0');
  const lim = Math.min(Math.max(+limit || 20, 1), 60), offset = (Math.max(+page, 1) - 1) * lim;
  const { rows } = await pool.query(
    `SELECT a.id,a.title,a.description,a.price,a.city,a.image_url,a.created_at,c.name AS category,c.section
     FROM ads a JOIN categories c ON c.id=a.category_id
     ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
     ORDER BY a.created_at DESC LIMIT ${lim} OFFSET ${offset}`, params);
  res.json(rows);
});

// Dashboard: the logged-in user's own ads (declared before /:id)
app.get('/api/ads/mine', auth, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT a.*, c.name AS category FROM ads a JOIN categories c ON c.id=a.category_id
     WHERE a.user_id=$1 ORDER BY a.created_at DESC`, [req.user.id]);
  res.json(rows);
});

app.get('/api/ads/:id', async (req, res) => {
  const { rows: [ad] } = await pool.query(
    `SELECT a.*, c.name AS category, c.section, u.name AS seller
     FROM ads a JOIN categories c ON c.id=a.category_id JOIN users u ON u.id=a.user_id WHERE a.id=$1`, [req.params.id]);
  if (!ad) return res.status(404).json({ error: 'Ad not found.' });
  const v = await viewer(req);
  const isPublic = ['active', 'sold', 'reserved'].includes(ad.status);
  if (!isPublic && !(v && (v.admin || v.id === ad.user_id))) return res.status(404).json({ error: 'Ad not found.' });
  if (ad.status === 'active') await pool.query('UPDATE ads SET views = views + 1 WHERE id=$1', [ad.id]);
  res.json(ad);
});

const validate = (b) => b.title && b.description && b.city && b.category_id;

app.post('/api/ads', auth, async (req, res) => {
  const { title, description, price, city, category_id, image_url } = req.body;
  if (!validate(req.body)) return res.status(400).json({ error: 'Title, description, city and category are required.' });
  const { rows } = await pool.query(
    `INSERT INTO ads (user_id,category_id,title,description,price,city,image_url,status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [req.user.id, category_id, title, description, price === '' ? null : price, city, image_url || null,
     (await getSettings()).require_ad_approval ? 'pending' : 'active']);
  res.status(201).json(rows[0]);
});

app.put('/api/ads/:id', auth, async (req, res) => {
  const { title, description, price, city, category_id, image_url } = req.body;
  if (!validate(req.body)) return res.status(400).json({ error: 'Title, description, city and category are required.' });
  const { rows } = await pool.query(
    `UPDATE ads SET title=$1,description=$2,price=$3,city=$4,category_id=$5,image_url=$6,
       status=CASE WHEN $9 AND status IN ('active','rejected') THEN 'pending' ELSE status END
     WHERE id=$7 AND user_id=$8 RETURNING *`,
    [title, description, price === '' ? null : price, city, category_id, image_url || null, req.params.id, req.user.id,
    (await getSettings()).require_ad_approval]); // edits go back to review
  rows[0] ? res.json(rows[0]) : res.status(404).json({ error: 'Ad not found or not yours.' });
});

app.delete('/api/ads/:id', auth, async (req, res) => {
  const { rowCount } = await pool.query('DELETE FROM ads WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
  rowCount ? res.status(204).end() : res.status(404).json({ error: 'Ad not found or not yours.' });
});

// ---- Public settings ----
app.get('/api/settings/public', async (_req, res) => res.json({ fee_percent: (await getSettings()).fee_percent, google_client_id: googleClientId || null, assistant: bot.enabled, shipping_countries: SHIP_COUNTRIES }));

// ---- Cart (shown inside the user's dashboard) ----
app.get('/api/cart', auth, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT a.id,a.title,a.price,a.city,a.image_url,a.status,u.name AS seller
     FROM cart_items ci JOIN ads a ON a.id=ci.ad_id JOIN users u ON u.id=a.user_id
     WHERE ci.user_id=$1 ORDER BY ci.created_at DESC`, [req.user.id]);
  res.json(rows);
});

app.post('/api/cart', auth, async (req, res) => {
  const { rows: [ad] } = await pool.query('SELECT id,user_id,price,status FROM ads WHERE id=$1', [req.body.ad_id]);
  if (!ad || ad.status !== 'active') return res.status(404).json({ error: 'This ad is no longer available.' });
  if (ad.user_id === req.user.id) return res.status(400).json({ error: 'You cannot buy your own ad.' });
  if (!(ad.price > 0)) return res.status(400).json({ error: 'This ad cannot be bought online. Message the seller instead.' });
  await pool.query('INSERT INTO cart_items (user_id,ad_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.user.id, ad.id]);
  res.status(201).json({ ok: true });
});

app.delete('/api/cart/:adId', auth, async (req, res) => {
  await pool.query('DELETE FROM cart_items WHERE user_id=$1 AND ad_id=$2', [req.user.id, req.params.adId]);
  res.status(204).end();
});

// ---- Checkout: one item (ad_id) or the whole cart. Payment is taken on Stripe's secure page. ----
app.post('/api/checkout', auth, async (req, res) => {
  if (!stripe) return res.status(503).json({ error: 'Payments are not set up yet. Put your Stripe secret key in server/.env as STRIPE_SECRET_KEY and restart the API.' });
  if (!paymentsReady) return res.status(503).json({ error: 'Card payments are switched off: only real payments are accepted, and the server is using a Stripe test key. Add your live key (sk_live_...) to server/.env and restart the API.' });
  const { ad_id } = req.body;
  const { fee_percent } = await getSettings();
  const { rows: [buyer] } = await pool.query('SELECT name,email FROM users WHERE id=$1', [req.user.id]);
  const db = await pool.connect();
  let order, items, fee;
  try {
    await db.query('BEGIN');
    const ids = ad_id ? [Number(ad_id)]
      : (await db.query('SELECT ad_id FROM cart_items WHERE user_id=$1', [req.user.id])).rows.map((r) => r.ad_id);
    if (!ids.length) throw new Error('Your cart is empty.');
    // Lock the ads so two buyers cannot pay for the same item at once.
    items = (await db.query('SELECT id,user_id,title,price,status FROM ads WHERE id = ANY($1) ORDER BY id FOR UPDATE', [ids])).rows;
    if (items.length !== ids.length) throw new Error('Some items no longer exist. Remove them from your cart.');
    const bad = items.find((i) => i.status !== 'active' || !(i.price > 0) || i.user_id === req.user.id);
    if (bad) throw new Error(`"${bad.title}" can't be bought right now. Remove it from your cart to continue.`);
    const amount = items.reduce((n, i) => n + Number(i.price), 0); // prices come from the DB, never the client
    fee = Math.round(amount * fee_percent) / 100;
    order = (await db.query(
      `INSERT INTO orders (buyer_id,buyer_name,buyer_email,amount,fee,status) VALUES ($1,$2,$3,$4,$5,'unpaid') RETURNING *`,
      [req.user.id, buyer.name, buyer.email, amount, fee])).rows[0];
    for (const i of items)
      await db.query('INSERT INTO order_items (order_id,ad_id,seller_id,title,price) VALUES ($1,$2,$3,$4,$5)', [order.id, i.id, i.user_id, i.title, i.price]);
    await db.query("UPDATE ads SET status='reserved' WHERE id = ANY($1)", [ids]); // held while the buyer pays
    await db.query('DELETE FROM cart_items WHERE ad_id = ANY($1)', [ids]);        // out of everyone's cart
    await db.query('COMMIT');
  } catch (e) {
    await db.query('ROLLBACK');
    return res.status(400).json({ error: e.message });
  } finally { db.release(); }

  try {
    const line = (name, cents) => ({ quantity: 1, price_data: { currency: CURRENCY, unit_amount: cents, product_data: { name } } });
    const params = {
      mode: 'payment',
      customer_email: buyer.email,
      client_reference_id: String(order.id),
      line_items: [
        ...items.map((i) => line(`${i.title} (Ad #${String(i.id).padStart(6, '0')})`, Math.round(Number(i.price) * 100))),
        ...(fee > 0 ? [line(`Buyer protection (${fee_percent}%)`, Math.round(fee * 100))] : []),
      ],
      expires_at: Math.floor(Date.now() / 1000) + 60 * 60, // held for an hour; released if unpaid
      ...(SHIP_COUNTRIES.length && { shipping_address_collection: { allowed_countries: SHIP_COUNTRIES } }),
      success_url: `${CLIENT_URL}/?session_id={CHECKOUT_SESSION_ID}#/order/${order.id}`,
      cancel_url: `${CLIENT_URL}/#/order/${order.id}`,
    };
    // Card only (Mastercard, Visa, Amex). Newer Stripe API versions call this setting allowed_payment_method_types;
    // if your account rejects it, fall back to the payment methods enabled in your Stripe dashboard (cards are on by default).
    let session;
    try { session = await stripe.checkout.sessions.create({ ...params, allowed_payment_method_types: ['card'] }); }
    catch (e) {
      if (!/payment_method_types/.test(e.message)) throw e;
      session = await stripe.checkout.sessions.create(params);
    }
    await pool.query('UPDATE orders SET stripe_session_id=$1 WHERE id=$2', [session.id, order.id]);
    res.status(201).json({ url: session.url, order_id: order.id });
  } catch (e) {
    console.error('Stripe error:', e.message);
    await releaseOrder(order.id);
    res.status(502).json({ error: process.env.NODE_ENV === 'production' ? 'Could not start the payment. Please try again.' : 'Could not start the payment: ' + e.message });
  }
});

// Called when the buyer returns from Stripe. Works even if the webhook is not set up (handy locally).
app.post('/api/checkout/confirm', auth, async (req, res) => {
  const { rows: [o] } = await pool.query('SELECT id,status,stripe_session_id FROM orders WHERE id=$1 AND buyer_id=$2', [req.body.order_id, req.user.id]);
  if (!o || !o.stripe_session_id || !stripe) return res.status(404).json({ error: 'Order not found.' });
  if (o.status === 'unpaid') {
    const s = await stripe.checkout.sessions.retrieve(o.stripe_session_id);
    if (s.payment_status === 'paid') await fulfillOrder(o.id, s.id);
  }
  res.json({ ok: true });
});

// Resume an unfinished payment
app.post('/api/orders/:id/pay', auth, async (req, res) => {
  const { rows: [o] } = await pool.query("SELECT id,stripe_session_id FROM orders WHERE id=$1 AND buyer_id=$2 AND status='unpaid'", [req.params.id, req.user.id]);
  if (!o || !o.stripe_session_id || !stripe) return res.status(404).json({ error: 'Order not found.' });
  const s = await stripe.checkout.sessions.retrieve(o.stripe_session_id);
  if (s.payment_status === 'paid') { await fulfillOrder(o.id, s.id); return res.status(400).json({ error: 'This order is already paid.' }); }
  if (s.status !== 'open') { await releaseOrder(o.id); return res.status(400).json({ error: 'This payment expired. Please start again.' }); }
  res.json({ url: s.url });
});

// Give up on an unfinished payment and release the items
app.post('/api/orders/:id/cancel', auth, async (req, res) => {
  const { rows: [o] } = await pool.query('SELECT id,status,stripe_session_id FROM orders WHERE id=$1 AND buyer_id=$2', [req.params.id, req.user.id]);
  if (!o) return res.status(404).json({ error: 'Order not found.' });
  if (o.status !== 'unpaid') return res.status(400).json({ error: 'Only unpaid orders can be cancelled here.' });
  if (stripe && o.stripe_session_id) {
    const s = await stripe.checkout.sessions.retrieve(o.stripe_session_id);
    if (s.payment_status === 'paid') { await fulfillOrder(o.id, s.id); return res.status(400).json({ error: 'This order was already paid.' }); }
    if (s.status === 'open') await stripe.checkout.sessions.expire(s.id).catch(() => {});
  }
  await releaseOrder(o.id);
  res.json({ ok: true });
});

// ---- Orders ----
const ORDER_SQL = `SELECT o.*, COALESCE(json_agg(json_build_object('item_id',i.id,'ad_id',i.ad_id,'title',i.title,'price',i.price,'shipped_at',i.shipped_at,'tracking',i.tracking,'delivered_at',i.delivered_at))
  FILTER (WHERE i.id IS NOT NULL), '[]') AS items FROM orders o LEFT JOIN order_items i ON i.order_id=o.id`;

app.get('/api/orders/mine', auth, async (req, res) => {
  const { rows } = await pool.query(`${ORDER_SQL} WHERE o.buyer_id=$1 GROUP BY o.id ORDER BY o.created_at DESC`, [req.user.id]);
  res.json(rows);
});
app.get('/api/orders/:id', auth, async (req, res) => {
  const { rows } = await pool.query(`${ORDER_SQL} WHERE o.id=$1 AND o.buyer_id=$2 GROUP BY o.id`, [req.params.id, req.user.id]);
  rows[0] ? res.json(rows[0]) : res.status(404).json({ error: 'Order not found.' });
});

// ---- Shipping: the seller ships each paid item; the buyer confirms it arrived ----
// Items the signed-in user sold in paid orders, with the delivery address the buyer typed on Stripe's page
app.get('/api/sales', auth, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT i.id AS item_id, i.ad_id, i.title, i.price, i.shipped_at, i.tracking, i.delivered_at,
            o.id AS order_id, o.status AS order_status, o.paid_at, o.ship_name, o.ship_address
     FROM order_items i JOIN orders o ON o.id = i.order_id
     WHERE i.seller_id = $1 AND o.status IN ('confirmed', 'completed')
     ORDER BY o.paid_at DESC NULLS LAST, i.id DESC LIMIT 50`, [req.user.id]);
  res.json(rows);
});

app.post('/api/sales/:itemId/ship', auth, async (req, res) => {
  const tracking = String(req.body.tracking || '').trim().slice(0, 100) || null;
  const { rowCount } = await pool.query(
    `UPDATE order_items i SET shipped_at = now(), tracking = $3 FROM orders o
     WHERE i.id = $1 AND i.seller_id = $2 AND o.id = i.order_id AND o.status = 'confirmed' AND i.shipped_at IS NULL`,
    [req.params.itemId, req.user.id, tracking]);
  rowCount ? res.json({ ok: true }) : res.status(400).json({ error: 'This item cannot be marked as shipped (it is not paid, already shipped, or not yours).' });
});

app.post('/api/orders/:id/items/:itemId/received', auth, async (req, res) => {
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const { rowCount } = await db.query(
      `UPDATE order_items i SET delivered_at = now() FROM orders o
       WHERE i.id = $1 AND i.order_id = $2 AND o.id = i.order_id AND o.buyer_id = $3 AND o.status = 'confirmed'
         AND i.shipped_at IS NOT NULL AND i.delivered_at IS NULL`, [req.params.itemId, req.params.id, req.user.id]);
    if (!rowCount) { await db.query('ROLLBACK'); return res.status(400).json({ error: 'This item cannot be marked as received yet.' }); }
    // when every item of the order has arrived, the order is complete
    await db.query(
      `UPDATE orders SET status = 'completed'
       WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM order_items WHERE order_id = $1 AND delivered_at IS NULL)`, [req.params.id]);
    await db.query('COMMIT');
    res.json({ ok: true });
  } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; }
  finally { db.release(); }
});

// ---- Messages between buyer and seller (admins can review threads for safety) ----
app.post('/api/conversations', auth, async (req, res) => {
  const { rows: [ad] } = await pool.query('SELECT id,user_id,title,status FROM ads WHERE id=$1', [req.body.ad_id]);
  if (!ad || ['pending', 'rejected', 'removed'].includes(ad.status)) return res.status(404).json({ error: 'Ad not found.' });
  if (ad.user_id === req.user.id) return res.status(400).json({ error: 'This is your own ad.' });
  const { rows: [c] } = await pool.query(
    `INSERT INTO conversations (ad_id,ad_title,buyer_id,seller_id) VALUES ($1,$2,$3,$4)
     ON CONFLICT (ad_id,buyer_id) DO UPDATE SET ad_title=EXCLUDED.ad_title RETURNING id`,
    [ad.id, ad.title, req.user.id, ad.user_id]);
  res.status(201).json({ id: c.id });
});

app.get('/api/conversations', auth, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.id,c.ad_id,c.ad_title,CASE WHEN c.buyer_id=$1 THEN s.name ELSE b.name END AS other_name,
       (SELECT body FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) AS last_body,
       (SELECT created_at FROM messages WHERE conversation_id=c.id ORDER BY id DESC LIMIT 1) AS last_at,
       (SELECT count(*) FROM messages WHERE conversation_id=c.id AND sender_id<>$1 AND read_at IS NULL)::int AS unread
     FROM conversations c JOIN users b ON b.id=c.buyer_id JOIN users s ON s.id=c.seller_id
     WHERE c.buyer_id=$1 OR c.seller_id=$1
     ORDER BY (SELECT max(created_at) FROM messages WHERE conversation_id=c.id) DESC NULLS LAST, c.id DESC`, [req.user.id]);
  res.json(rows);
});

app.get('/api/conversations/unread', auth, async (req, res) => {
  const { rows: [r] } = await pool.query(
    `SELECT count(*)::int AS n FROM messages m JOIN conversations c ON c.id=m.conversation_id
     WHERE (c.buyer_id=$1 OR c.seller_id=$1) AND m.sender_id<>$1 AND m.read_at IS NULL`, [req.user.id]);
  res.json(r);
});

app.get('/api/conversations/:id', auth, async (req, res) => {
  const { rows: [c] } = await pool.query(
    `SELECT c.id,c.ad_id,c.ad_title,CASE WHEN c.buyer_id=$2 THEN s.name ELSE b.name END AS other_name
     FROM conversations c JOIN users b ON b.id=c.buyer_id JOIN users s ON s.id=c.seller_id
     WHERE c.id=$1 AND (c.buyer_id=$2 OR c.seller_id=$2)`, [req.params.id, req.user.id]);
  if (!c) return res.status(404).json({ error: 'Conversation not found.' });
  await pool.query('UPDATE messages SET read_at=now() WHERE conversation_id=$1 AND sender_id<>$2 AND read_at IS NULL', [c.id, req.user.id]);
  const { rows: messages } = await pool.query('SELECT id,sender_id,body,created_at FROM messages WHERE conversation_id=$1 ORDER BY id', [c.id]);
  res.json({ ...c, me: req.user.id, messages });
});

app.post('/api/conversations/:id/messages', auth, async (req, res) => {
  const body = String(req.body.body || '').trim();
  if (!body || body.length > 2000) return res.status(400).json({ error: 'Write a message of up to 2000 characters.' });
  const { rows: [c] } = await pool.query('SELECT id FROM conversations WHERE id=$1 AND (buyer_id=$2 OR seller_id=$2)', [req.params.id, req.user.id]);
  if (!c) return res.status(404).json({ error: 'Conversation not found.' });
  const { rows: [m] } = await pool.query('INSERT INTO messages (conversation_id,sender_id,body) VALUES ($1,$2,$3) RETURNING id,sender_id,body,created_at', [c.id, req.user.id, body]);
  res.status(201).json(m);
});

// ---- Admin (hidden from the public UI; every route needs the admin token from /api/admin/login) ----
const admin = [adminAuth];
const pick = (v, allowed) => (allowed.includes(v) ? v : null);

app.get('/api/admin/stats', admin, async (_req, res) => {
  const { rows: [s] } = await pool.query(`SELECT
    (SELECT count(*) FROM users)::int AS users,
    (SELECT count(*) FROM ads WHERE status='active')::int AS active_ads,
    (SELECT count(*) FROM ads WHERE status='pending')::int AS pending_ads,
    (SELECT count(*) FROM ads WHERE status='sold')::int AS sold_ads,
    (SELECT count(*) FROM orders)::int AS orders,
    (SELECT count(*) FROM orders WHERE status='pending')::int AS pending_orders,
    (SELECT count(*) FROM conversations)::int AS conversations,
    (SELECT count(*) FROM messages)::int AS messages,
    (SELECT count(*) FROM support_messages WHERE NOT from_admin AND read_at IS NULL)::int AS unread_support,
    (SELECT count(*) FROM users u WHERE ${NEEDS_HUMAN('u.id')})::int AS needs_human,
    (SELECT COALESCE(sum(amount),0) FROM orders WHERE status IN ('confirmed','completed'))::float AS sales,
    (SELECT COALESCE(sum(fee),0) FROM orders WHERE status IN ('confirmed','completed'))::float AS fees`);
  res.json(s);
});

// Live feed of everything happening on the site
app.get('/api/admin/activity', admin, async (_req, res) => {
  const { rows } = await pool.query(`
    SELECT 'user' AS type, created_at AS at, 'New user: ' || name AS text FROM users
    UNION ALL SELECT 'ad', created_at, 'Ad #' || lpad(id::text,6,'0') || ' "' || title || '" (' || status || ')' FROM ads
    UNION ALL SELECT 'message', m.created_at, 'Message from ' || u.name || ' about ad #' || lpad(COALESCE(c.ad_id,0)::text,6,'0')
      FROM messages m JOIN conversations c ON c.id=m.conversation_id JOIN users u ON u.id=m.sender_id
    UNION ALL SELECT 'order', created_at, 'Order #' || id || ' by ' || buyer_name || ' (' || status || ')' FROM orders
    UNION ALL SELECT 'support', s.created_at, (CASE WHEN s.from_admin THEN 'Admin replied to ' ELSE 'Support message from ' END) || u.name
      FROM support_messages s JOIN users u ON u.id=s.user_id
    ORDER BY at DESC LIMIT 40`);
  res.json(rows);
});

app.get('/api/admin/settings', admin, async (_req, res) => res.json(await getSettings()));
app.put('/api/admin/settings', admin, async (req, res) => {
  const fee = Number(req.body.fee_percent);
  if (!(fee >= 0 && fee <= 30)) return res.status(400).json({ error: 'Fee must be between 0 and 30.' });
  await pool.query(
    `INSERT INTO settings (key,value) VALUES ('fee_percent',$1),('require_ad_approval',$2)
     ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [String(fee), String(!!req.body.require_ad_approval)]);
  res.json(await getSettings());
});

app.get('/api/admin/users', admin, async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT u.id,u.name,u.email,u.is_banned,u.created_at,
            (SELECT count(*) FROM ads WHERE user_id=u.id)::int AS ads FROM users u ORDER BY u.id`);
  res.json(rows);
});
app.patch('/api/admin/users/:id', admin, async (req, res) => {
  if (typeof req.body.is_banned !== 'boolean') return res.status(400).json({ error: 'is_banned must be true or false.' });
  const { rowCount } = await pool.query('UPDATE users SET is_banned=$1 WHERE id=$2', [req.body.is_banned, req.params.id]);
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'User not found.' });
});

app.get('/api/admin/ads', admin, async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT a.id,a.title,a.description,a.price,a.city,a.status,a.review_note,a.views,a.created_at,u.name AS seller,c.name AS category
     FROM ads a JOIN users u ON u.id=a.user_id JOIN categories c ON c.id=a.category_id
     ORDER BY (a.status='pending') DESC, a.created_at DESC LIMIT 300`);
  res.json(rows);
});
app.patch('/api/admin/ads/:id', admin, async (req, res) => {
  const status = pick(req.body.status, ['pending', 'active', 'rejected', 'removed', 'sold']);
  if (!status) return res.status(400).json({ error: 'Invalid status.' });
  const note = status === 'rejected' || status === 'removed' ? (req.body.note || null) : null;
  const { rowCount } = await pool.query('UPDATE ads SET status=$1, review_note=$2 WHERE id=$3', [status, note, req.params.id]);
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Ad not found.' });
});
app.delete('/api/admin/ads/:id', admin, async (req, res) => {
  await pool.query('DELETE FROM ads WHERE id=$1', [req.params.id]);
  res.status(204).end();
});

app.get('/api/admin/orders', admin, async (_req, res) => {
  const { rows } = await pool.query(`${ORDER_SQL} GROUP BY o.id ORDER BY (o.status='pending') DESC, o.created_at DESC LIMIT 200`);
  res.json(rows);
});
const FLOW = { unpaid: ['cancelled'], pending: ['confirmed', 'cancelled'], confirmed: ['completed', 'cancelled'], completed: [], cancelled: [] };
app.patch('/api/admin/orders/:id', admin, async (req, res) => {
  const { rows: [o] } = await pool.query('SELECT status,stripe_session_id,stripe_payment_intent FROM orders WHERE id=$1', [req.params.id]);
  if (!o) return res.status(404).json({ error: 'Order not found.' });
  const next = req.body.status;
  if (!(FLOW[o.status] || []).includes(next)) return res.status(400).json({ error: `A ${o.status} order cannot become ${next}.` });
  if (next === 'cancelled' && stripe) {
    if (o.status === 'confirmed' && o.stripe_payment_intent) // paid order: give the money back first
      try { await stripe.refunds.create({ payment_intent: o.stripe_payment_intent }); }
      catch (e) { return res.status(502).json({ error: 'Refund failed, order not cancelled: ' + e.message }); }
    if (o.status === 'unpaid' && o.stripe_session_id) await stripe.checkout.sessions.expire(o.stripe_session_id).catch(() => {});
  }
  await pool.query('UPDATE orders SET status=$1 WHERE id=$2', [next, req.params.id]);
  const items = 'SELECT ad_id FROM order_items WHERE order_id=$1';
  if (next === 'confirmed') await pool.query(`UPDATE ads SET status='sold' WHERE id IN (${items})`, [req.params.id]);
  if (next === 'cancelled') await pool.query(`UPDATE ads SET status='active' WHERE status IN ('reserved','sold') AND id IN (${items})`, [req.params.id]);
  res.json({ ok: true });
});

app.get('/api/admin/conversations', admin, async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT c.id,c.ad_id,c.ad_title,b.name AS buyer,s.name AS seller,
       (SELECT count(*) FROM messages WHERE conversation_id=c.id)::int AS messages,
       (SELECT max(created_at) FROM messages WHERE conversation_id=c.id) AS last_at
     FROM conversations c JOIN users b ON b.id=c.buyer_id JOIN users s ON s.id=c.seller_id
     ORDER BY last_at DESC NULLS LAST LIMIT 200`);
  res.json(rows);
});
app.get('/api/admin/conversations/:id', admin, async (req, res) => {
  const { rows } = await pool.query(
    `SELECT m.id,m.body,m.created_at,u.name AS sender FROM messages m JOIN users u ON u.id=m.sender_id
     WHERE m.conversation_id=$1 ORDER BY m.id`, [req.params.id]);
  res.json(rows);
});

// ---- Reviews (under every item) ----
const verifiedSql = `EXISTS (SELECT 1 FROM order_items i JOIN orders o ON o.id=i.order_id
  WHERE i.ad_id=r.ad_id AND o.buyer_id=r.user_id AND o.status IN ('confirmed','completed'))`;

// A buyer may review an item only after receiving it (pressed "I received it", or an admin completed the order)
const RECEIVED_SQL = `EXISTS (SELECT 1 FROM order_items i JOIN orders o ON o.id = i.order_id
  WHERE i.ad_id = $1 AND o.buyer_id = $2 AND (i.delivered_at IS NOT NULL OR o.status = 'completed'))`;

app.get('/api/ads/:id/reviews', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT r.id,r.user_id,r.rating,r.comment,r.created_at,u.name AS author, ${verifiedSql} AS verified
     FROM reviews r JOIN users u ON u.id=r.user_id WHERE r.ad_id=$1 ORDER BY r.created_at DESC`, [req.params.id]);
  const v = await viewer(req); // is the signed-in visitor allowed to write a review?
  const can_review = v?.id ? (await pool.query(`SELECT ${RECEIVED_SQL} AS ok`, [req.params.id, v.id])).rows[0].ok : false;
  res.json({ reviews: rows, count: rows.length, average: rows.length ? rows.reduce((n, r) => n + r.rating, 0) / rows.length : null, can_review });
});

app.post('/api/ads/:id/reviews', auth, async (req, res) => {
  const rating = Math.round(Number(req.body.rating));
  const comment = String(req.body.comment || '').trim().slice(0, 1000);
  if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ error: 'Choose a rating from 1 to 5.' });
  const { rows: [ad] } = await pool.query('SELECT id,user_id,status FROM ads WHERE id=$1', [req.params.id]);
  if (!ad || !['active', 'sold', 'reserved'].includes(ad.status)) return res.status(404).json({ error: 'Ad not found.' });
  if (ad.user_id === req.user.id) return res.status(400).json({ error: 'You cannot review your own ad.' });
  const { rows: [got] } = await pool.query(`SELECT ${RECEIVED_SQL} AS ok`, [ad.id, req.user.id]);
  if (!got.ok) return res.status(403).json({ error: 'You can review an item only after you have received it.' });
  await pool.query(
    `INSERT INTO reviews (ad_id,user_id,rating,comment) VALUES ($1,$2,$3,$4)
     ON CONFLICT (ad_id,user_id) DO UPDATE SET rating=EXCLUDED.rating, comment=EXCLUDED.comment, created_at=now()`,
    [ad.id, req.user.id, rating, comment]);
  res.status(201).json({ ok: true });
});

app.delete('/api/reviews/:id', auth, async (req, res) => {
  await pool.query('DELETE FROM reviews WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
  res.status(204).end();
});

// ---- Admin sign-in: one fixed account from server/.env (not a user account) ----
const digest = (v) => crypto.createHash('sha256').update(String(v)).digest();
const same = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));
const loginFails = new Map(); // ip -> { n, reset }
app.post('/api/admin/login', (req, res) => {
  const now = Date.now(), f = loginFails.get(req.ip);
  const live = f && f.reset > now;
  if (live && f.n >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
  const { ADMIN_USERNAME: U, ADMIN_PASSWORD: P } = process.env;
  if (!U || !P) return res.status(500).json({ error: 'Set ADMIN_USERNAME and ADMIN_PASSWORD in server/.env.' });
  const ok = same(req.body.username || '', U) & same(req.body.password || '', P);
  if (!ok) {
    loginFails.set(req.ip, { n: (live ? f.n : 0) + 1, reset: live ? f.reset : now + 15 * 60e3 });
    return res.status(401).json({ error: 'Wrong username or password.' });
  }
  loginFails.delete(req.ip);
  res.json({ token: jwt.sign({ admin: true }, process.env.JWT_SECRET, { expiresIn: '8h' }) });
});

// ---- Admin: everything about a user, and delete whatever is needed ----
app.get('/api/admin/users/:id', admin, async (req, res) => {
  const q = (sql) => pool.query(sql, [req.params.id]).then((r) => r.rows);
  const [[user], ads, cart, purchases, sales, conversations, reviews] = await Promise.all([
    q('SELECT id,name,email,is_banned,created_at FROM users WHERE id=$1'),
    q('SELECT id,title,price,status,views,created_at FROM ads WHERE user_id=$1 ORDER BY created_at DESC'),
    q(`SELECT a.id,a.title,a.price,a.status FROM cart_items ci JOIN ads a ON a.id=ci.ad_id WHERE ci.user_id=$1 ORDER BY ci.created_at DESC`),
    q(`${ORDER_SQL} WHERE o.buyer_id=$1 GROUP BY o.id ORDER BY o.created_at DESC`),
    q(`SELECT o.id AS order_id,i.title,i.price,o.status,o.buyer_name,o.created_at
       FROM order_items i JOIN orders o ON o.id=i.order_id WHERE i.seller_id=$1 ORDER BY o.created_at DESC`),
    q(`SELECT c.id,c.ad_id,c.ad_title,CASE WHEN c.buyer_id=$1 THEN s.name ELSE b.name END AS other_name,
         (SELECT count(*) FROM messages WHERE conversation_id=c.id)::int AS messages
       FROM conversations c JOIN users b ON b.id=c.buyer_id JOIN users s ON s.id=c.seller_id
       WHERE c.buyer_id=$1 OR c.seller_id=$1 ORDER BY c.id DESC`),
    q('SELECT id,ad_id,rating,comment,created_at FROM reviews WHERE user_id=$1 ORDER BY created_at DESC'),
  ]);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  res.json({ user, ads, cart, purchases, sales, conversations, reviews });
});

app.delete('/api/admin/users/:id', admin, async (req, res) => {
  await pool.query('DELETE FROM users WHERE id=$1', [req.params.id]); // ads, orders, messages, reviews cascade
  res.status(204).end();
});

app.delete('/api/admin/orders/:id', admin, async (req, res) => {
  const { rows: [o] } = await pool.query('SELECT status FROM orders WHERE id=$1', [req.params.id]);
  if (!o) return res.status(404).json({ error: 'Order not found.' });
  if (['pending', 'confirmed'].includes(o.status)) // put the item back on sale
    await pool.query(`UPDATE ads SET status='active' WHERE status IN ('reserved','sold')
                      AND id IN (SELECT ad_id FROM order_items WHERE order_id=$1)`, [req.params.id]);
  await pool.query('DELETE FROM orders WHERE id=$1', [req.params.id]);
  res.status(204).end();
});

app.get('/api/admin/reviews', admin, async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT r.id,r.ad_id,r.rating,r.comment,r.created_at,u.name AS author,a.title
     FROM reviews r JOIN users u ON u.id=r.user_id JOIN ads a ON a.id=r.ad_id ORDER BY r.created_at DESC LIMIT 300`);
  res.json(rows);
});
app.delete('/api/admin/reviews/:id', admin, async (req, res) => {
  await pool.query('DELETE FROM reviews WHERE id=$1', [req.params.id]); res.status(204).end();
});
app.delete('/api/admin/conversations/:id', admin, async (req, res) => {
  await pool.query('DELETE FROM conversations WHERE id=$1', [req.params.id]); res.status(204).end();
});
app.delete('/api/admin/messages/:id', admin, async (req, res) => {
  await pool.query('DELETE FROM messages WHERE id=$1', [req.params.id]); res.status(204).end();
});

// ---- Support: a user's private thread with the admin (the "contact admin" icon) ----
const supportBody = (req) => String(req.body.body || '').trim();
// A chat "needs a human" when the assistant handed it over and no admin has answered since
const NEEDS_HUMAN = (col) => `EXISTS (SELECT 1 FROM support_messages f WHERE f.user_id = ${col} AND f.flagged AND f.created_at >
  COALESCE((SELECT max(h.created_at) FROM support_messages h WHERE h.user_id = ${col} AND h.from_admin AND NOT h.from_bot), 'epoch'::timestamptz))`;

app.get('/api/support', auth, async (req, res) => {
  await pool.query('UPDATE support_messages SET read_at=now() WHERE user_id=$1 AND from_admin AND read_at IS NULL', [req.user.id]);
  const { rows } = await pool.query('SELECT id,from_admin,from_bot,flagged,body,created_at FROM support_messages WHERE user_id=$1 ORDER BY id', [req.user.id]);
  res.json(rows);
});
app.get('/api/support/unread', auth, async (req, res) => {
  const { rows: [r] } = await pool.query('SELECT count(*)::int AS n FROM support_messages WHERE user_id=$1 AND from_admin AND read_at IS NULL', [req.user.id]);
  res.json(r);
});
app.post('/api/support', auth, async (req, res) => {
  const body = supportBody(req);
  if (!body || body.length > 2000) return res.status(400).json({ error: 'Write a message of up to 2000 characters.' });
  await pool.query('INSERT INTO support_messages (user_id,from_admin,body) VALUES ($1,false,$2)', [req.user.id, body]);
  // The help assistant answers, or hands the chat to an admin. A failure here never loses the user's message.
  let reply = null;
  try { reply = req.body.human ? await bot.handoff(req.user.id) : await bot.respond(req.user.id, req.user.name); }
  catch (e) { console.error('Assistant failed:', e.message); }
  res.status(201).json({ ok: true, reply });
});

app.get('/api/admin/support', admin, async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT u.id AS user_id,u.name,u.email,
       (SELECT body FROM support_messages WHERE user_id=u.id ORDER BY id DESC LIMIT 1) AS last_body,
       (SELECT max(created_at) FROM support_messages WHERE user_id=u.id) AS last_at,
       (SELECT count(*) FROM support_messages WHERE user_id=u.id AND NOT from_admin AND read_at IS NULL)::int AS unread,
       ${NEEDS_HUMAN('u.id')} AS needs_human
     FROM users u WHERE EXISTS (SELECT 1 FROM support_messages WHERE user_id=u.id)
     ORDER BY needs_human DESC, unread DESC, last_at DESC`);
  res.json(rows);
});
app.get('/api/admin/support/:userId', admin, async (req, res) => {
  const { rows: [user] } = await pool.query('SELECT id,name,email FROM users WHERE id=$1', [req.params.userId]);
  if (!user) return res.status(404).json({ error: 'User not found.' });
  await pool.query('UPDATE support_messages SET read_at=now() WHERE user_id=$1 AND NOT from_admin AND read_at IS NULL', [user.id]);
  const { rows } = await pool.query('SELECT id,from_admin,from_bot,flagged,body,created_at FROM support_messages WHERE user_id=$1 ORDER BY id', [user.id]);
  res.json({ user, messages: rows });
});
app.post('/api/admin/support/:userId', admin, async (req, res) => {
  const body = supportBody(req);
  if (!body || body.length > 2000) return res.status(400).json({ error: 'Write a message of up to 2000 characters.' });
  await pool.query('INSERT INTO support_messages (user_id,from_admin,body) VALUES ($1,true,$2)', [req.params.userId, body]);
  res.status(201).json({ ok: true });
});
app.delete('/api/admin/support/:userId', admin, async (req, res) => {
  await pool.query('DELETE FROM support_messages WHERE user_id=$1', [req.params.userId]);
  res.status(204).end();
});
app.delete('/api/admin/cart/:userId/:adId', admin, async (req, res) => {
  await pool.query('DELETE FROM cart_items WHERE user_id=$1 AND ad_id=$2', [req.params.userId, req.params.adId]);
  res.status(204).end();
});

// ---- Help articles the assistant searches (edited in Admin > Knowledge) ----
const kbFields = (b) => ({ title: String(b.title || '').trim().slice(0, 120), body: String(b.body || '').trim().slice(0, 4000) });
app.get('/api/admin/kb', admin, async (_req, res) => {
  res.json((await pool.query('SELECT id,title,body,updated_at FROM kb_articles ORDER BY title')).rows);
});
app.post('/api/admin/kb', admin, async (req, res) => {
  const { title, body } = kbFields(req.body);
  if (!title || !body) return res.status(400).json({ error: 'A title and a text are required.' });
  res.status(201).json((await pool.query('INSERT INTO kb_articles (title,body) VALUES ($1,$2) RETURNING id', [title, body])).rows[0]);
});
app.put('/api/admin/kb/:id', admin, async (req, res) => {
  const { title, body } = kbFields(req.body);
  if (!title || !body) return res.status(400).json({ error: 'A title and a text are required.' });
  const { rowCount } = await pool.query('UPDATE kb_articles SET title=$1, body=$2, updated_at=now() WHERE id=$3', [title, body, req.params.id]);
  rowCount ? res.json({ ok: true }) : res.status(404).json({ error: 'Article not found.' });
});
app.delete('/api/admin/kb/:id', admin, async (req, res) => {
  await pool.query('DELETE FROM kb_articles WHERE id=$1', [req.params.id]); res.status(204).end();
});

for (const k of ['JWT_SECRET', 'ADMIN_USERNAME', 'ADMIN_PASSWORD'])
  if (!process.env[k]) console.warn(`WARNING: ${k} is missing in server/.env`);

// Serve the built website (run "npm run build" in /client first). Ignored if not built.
const dist = fileURLToPath(new URL('../client/dist', import.meta.url));
if (fs.existsSync(dist)) app.use(express.static(dist));

app.use((err, _req, res, _next) => {
  if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: 'Image is too large (max 5 MB).' });
  console.error(err);
  res.status(500).json({ error: 'Server error. If you just updated the project, run "npm run db:setup" in /server and restart it.' });
});

app.listen(process.env.PORT || 4000, () => console.log(`API running on http://localhost:${process.env.PORT || 4000}`));

// Every 5 minutes: settle unpaid orders older than 65 minutes (paid -> confirm, otherwise release the items)
setInterval(async () => {
  try {
    const { rows } = await pool.query("SELECT id,stripe_session_id FROM orders WHERE status='unpaid' AND created_at < now() - interval '65 minutes'");
    for (const o of rows) {
      const s = stripe && o.stripe_session_id ? await stripe.checkout.sessions.retrieve(o.stripe_session_id).catch(() => null) : null;
      if (s?.payment_status === 'paid') await fulfillOrder(o.id, s.id); else await releaseOrder(o.id);
    }
  } catch (e) { console.error('Order cleanup failed:', e.message); }
}, 5 * 60 * 1000);
