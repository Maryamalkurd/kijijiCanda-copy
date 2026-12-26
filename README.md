# Nearby

A local classifieds marketplace in the style of Kijiji. People post ads, message each other, review items and pay by card,
while an admin approves ads and watches over everything from a hidden panel.

**Stack:** React (Vite) · Express · PostgreSQL · Stripe · Google sign-in

---

## Contents
[Features](#features) · [Getting started](#getting-started) · [Configuration](#configuration) · [Stripe payments](#stripe-payments) ·
[Google sign-in](#google-sign-in) · [Admin panel](#admin-panel) · [Photo uploads](#photo-uploads) · [Project structure](#project-structure) ·
[API](#api-overview) · [Deployment](#deployment) · [Security notes](#security-notes) · [Troubleshooting](#troubleshooting)

---

## Features

| For users | For the admin |
|---|---|
| Browse by category (opens when you hover **Categories**), search by keyword, city and price, or by ad number such as `#000123` | Live overview: new users, ads, messages and orders, refreshed every 10 seconds |
| Every ad has an ID number, a picture, reviews (1 to 5 stars, written only after the buyer has received the item) and a **Message seller** button | Approve or reject new and edited ads, with a reason shown to the seller |
| Free items get a message box right under the ad | Open any user to see their ads, cart, purchases, sales, conversations and reviews, and delete or ban |
| Register, or **Continue with Google** | Orders: complete, cancel (a paid order is refunded automatically), delete |
| Dashboard: your ads and their status, your cart, your purchases | Read and delete reviews and conversations |
| Cart and checkout with Mastercard, Visa or American Express | Reply to users who write to the admin (Support) |
| Private buyer and seller messages, plus a chat icon to write to the admin | Settings: buyer-protection fee and the approval switch |
| Help page, advanced footer | |

---

## Getting started

**You need:** Node.js 20.6 or newer and PostgreSQL 14 or newer.
Commands below are for Windows PowerShell; on macOS or Linux drop the `&` and the `.exe` path.

### 1. Create an empty database
```powershell
& "C:\Program Files\PostgreSQL\16\bin\psql.exe" -U postgres -c "CREATE DATABASE classifieds;"
```
Change `16` to your PostgreSQL version. In pgAdmin: right-click **Databases > Create > Database**.

### 2. Configure the API
```powershell
cd server
copy .env.example .env
```
Open `server\.env` and fill in at least `DATABASE_URL`, `JWT_SECRET`, `ADMIN_USERNAME` and `ADMIN_PASSWORD` (see [Configuration](#configuration)).

### 3. Build the database
```powershell
npm install
npm run db:setup
```
The whole database is one file, `server/db/database.sql`. It prints
`Database "classifieds" is ready: 15 categories, 2 users, 200 ads.`
> **It deletes the app's tables first.** Running it again wipes all data. Never run it on a database with real data.

To start with an empty marketplace, open `database.sql` and delete everything from the line `2. Sample data` down to the last `COMMIT;`.
You can also load it without Node: `psql -U postgres -d classifieds -f db\database.sql`, or in pgAdmin: Query Tool, open the file, press **F5**.

### 4. Run it
```powershell
npm run dev                  # in server: API on http://localhost:4000
```
In a second terminal:
```powershell
cd client
npm install
npm run dev                  # website on http://localhost:5173
```
A healthy API start prints `Database: classifieds ...`, `Stripe payments: ...`, `Google sign-in: ...` and `API running on http://localhost:4000`.
Keep both terminals open.

### 5. Sign in
| Account | Where | Login | Password |
|---|---|---|---|
| Seller | the site | `demo@example.com` | `password123` |
| Buyer | the site | `buyer@example.com` | `password123` |
| Admin | `http://localhost:5173/#/admin` | `ADMIN_USERNAME` from `.env` | `ADMIN_PASSWORD` from `.env` |

### Scripts
| Folder | Command | What it does |
|---|---|---|
| `server` | `npm run dev` | Starts the API and restarts it when code changes |
| `server` | `npm start` | Starts the API for production |
| `server` | `npm run db:setup` | Rebuilds the database from `db/database.sql`, then verifies it (**wipes data**; with `NODE_ENV=production` it refuses unless you add `FORCE=1`) |
| `server` | `npm run db:check` | Checks that your database matches `db/database.sql`: tables, columns, indexes, foreign keys and required rows (read-only). The expected structure is read from `database.sql` itself, so it never goes out of date |
| `server` | `npm run bot:check` | Tests your Gemini setup: is the key accepted, which models your key can use, and does a test chat with all the assistant tools work |
| `client` | `npm run dev` | Starts the website with live reload |
| `client` | `npm run build` | Builds the website into `client/dist` |

---

## Configuration

Settings live in `server/.env` (copy `.env.example`). The file is read only when the API starts, so **restart the API after every change**.

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | `postgres://USER:PASSWORD@localhost:5432/classifieds` (URL-encode special characters in the password) |
| `JWT_SECRET` | Long random text used to sign logins |
| `PORT` | API port, default `4000` |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | The single admin account. It is not a user account and is not stored in the database |
| `STRIPE_SECRET_KEY` | Your **full** live secret key, `sk_live_...` (about 100 characters) |
| `STRIPE_WEBHOOK_SECRET` | The webhook signing secret, `whsec_...` |
| `CLIENT_URL` | Where the website runs, `http://localhost:5173` (your `https://` address in production) |
| `CURRENCY` | `cad`, `usd`, ... |
| `SHIPPING_COUNTRIES` | Countries you ship to, e.g. `CA,US`. Stripe asks the buyer for a delivery address on the payment page. Empty means pickup only |
| `ALLOW_TEST_PAYMENTS` | Keep `false`. See [Stripe payments](#stripe-payments) |
| `GOOGLE_CLIENT_ID` | Google OAuth Web client ID. Empty hides the Google button |
| `GEMINI_API_KEY` | Turns on the AI help assistant with Google Gemini (optional, see below) |
| `GEMINI_MODEL` | Gemini model for the assistant, default `gemini-3.7-flash` |
| `GEMINI_FALLBACK_MODEL` | Optional second model, used when the first one answers "high demand" (503). The assistant also retries a busy model twice by itself |
| `BOT_DAILY_LIMIT` | Assistant replies per user per 24 hours, default `30` |
| `NODE_ENV` | Set `production` when deployed |

---

## Stripe payments

Checkout sends the buyer to Stripe's own payment page, so card numbers never reach this app.

**Only real payments complete an order.** With a Stripe test key (`sk_test_...`) checkout is switched off and test payments are ignored.

1. Activate your Stripe account (business details and a bank account).
2. In the Stripe dashboard turn **Test mode off**, open Developers > API keys, and copy the live **Secret key** into `STRIPE_SECRET_KEY`.
3. Create a webhook at `https://YOUR-DOMAIN/api/stripe/webhook` for the events `checkout.session.completed`, `checkout.session.expired`,
   `checkout.session.async_payment_succeeded` and `checkout.session.async_payment_failed`. Put its signing secret in `STRIPE_WEBHOOK_SECRET`.
4. Set `CLIENT_URL` to your real `https://` address and restart. The startup line should read `Stripe payments: LIVE`.
5. Make one small real purchase yourself, then cancel it in the admin panel to check the refund.

For development only you may set `ALLOW_TEST_PAYMENTS=true` and pay with test card `5555 5555 5555 4444`. Nothing is charged and the startup line says `TEST MODE`.

**Order flow:** `unpaid` (items held for one hour) → `confirmed` (Stripe reports a live payment; items become sold) → `completed`.

**After payment, shipping:** the buyer lands on a **Payment received** page that shows the order as paid and tracks each item through **Paid → Shipped → Delivered**, with the delivery address and the tracking number. The seller sees the paid items under **Items to ship** in the dashboard (with the buyer's delivery address), types an optional tracking number and presses **Mark as shipped**. When the item arrives the buyer presses **I received it**; when every item has arrived the order becomes `completed`. Sellers can only ship items from their own paid orders, and the address is shown only to the buyer, that seller and the admin.
`cancelled` releases the items, and cancelling a paid order in the admin panel refunds it through Stripe.
Deleting a paid order does **not** refund it, so refund in Stripe first.
The buyer-protection fee (3% by default) goes to you. Paying sellers out automatically would need Stripe Connect.

---

## Google sign-in

1. At https://console.cloud.google.com create a project, then **APIs & Services > OAuth consent screen**: choose *External* and fill in the app name and your email.
   While it is in *Testing*, only the test users you add can sign in. Click **Publish app** to allow everyone.
2. **Credentials > Create credentials > OAuth client ID > Web application**. Under *Authorized JavaScript origins* add `http://localhost:5173`
   (and your `https://` address when you deploy). No redirect URI is needed.
3. Copy the **Client ID** (it ends with `.apps.googleusercontent.com`; not the secret) into `GOOGLE_CLIENT_ID` and restart the API.
   The startup line should say `Google sign-in: ON`.

The **Continue with Google** button appears on the login page for both signing in and signing up.
A Google account whose email matches an existing account is linked to it; otherwise a new account is created. Google accounts have no password.

---

## AI help assistant (optional)

The round chat button talks to an **assistant that knows your app**. It answers from two sources and can hand the chat to a human:

- **Help articles** (database table `kb_articles`, searched with PostgreSQL full-text search): how buying, fees, refunds, order statuses, posting and safety work. The admin edits them in **Admin > Knowledge**.
- **Live data through read-only tools:** the user's own ads, orders, sales and cart; public listings; the current fee and approval settings.

**Turn it on (Google Gemini)**
1. Create an API key at https://aistudio.google.com/apikey.
2. Add `GEMINI_API_KEY=your-key` to `server\.env` (and optionally `GEMINI_MODEL=...`), then restart the API. Nothing needs installing.
3. The startup line should say `Help assistant: ON (gemini, gemini-3.7-flash)`. If your key reports "model not found", pick a current model name in Google AI Studio and put it in `GEMINI_MODEL`.

Without a key the chat works exactly as before (user to admin), and the **Talk to a human** button still works.

**How permissions are enforced**
- The assistant never gets a database connection or writes SQL. It can call only the fixed tools in `server/bot.js`, and each tool is a prepared query.
- The user id comes from the server's login check on every request. No tool has a user id, email or password parameter, so the model cannot ask for someone else's data.
- Tools are read-only. It cannot refund, cancel, delete or approve anything; for those it calls `handoff_to_admin`, which flags the chat for an admin (the Support tab shows **needs a human**).
- Ad titles, descriptions and messages are treated as untrusted data (they might contain injected instructions). The system prompt tells the model to ignore instructions found in tool results.
- The assistant stays silent for 12 hours after an admin replies in the chat, and stops after `BOT_DAILY_LIMIT` replies per user per day. Every answer is saved in the chat, so the admin sees exactly what the user was told.

**Privacy and Google's terms (read before using real customer data).** The chat text and the lookup results needed for an answer are sent to the provider. Only the user's first name is sent, never email addresses or other users' data.
According to the Gemini API Additional Terms (version of 25 September 2025; check the current ones), the **unpaid** tier lets Google use submitted content to improve its products, human reviewers may read it, and you should not submit personal information to it. Once the Google Cloud project has **billing enabled**, the paid terms apply: content is not used to improve products. Apps serving users in the EEA, Switzerland or the UK must use paid services, and apps likely to be used by people under 18 are not allowed. So: use a free key only with the demo data, and turn billing on before real users chat.
Say in your privacy notice that an AI provider processes the chat. The chat window already tells users the answers are AI-generated and that admins may read the chat.

**Cost control:** replies are limited to 2048 output tokens (this includes the model's own thinking), history to 12 messages, tool loops to 6 calls, and each user to `BOT_DAILY_LIMIT` replies per day.

**Going further (vectors):** to search by meaning instead of keywords, enable the `pgvector` extension, add an `embedding` column to `kb_articles`, fill it with an embeddings provider, and replace the query in `search_help`. Keyword search is usually enough for a small help center.

## Admin panel

Open `http://localhost:5173/#/admin`. It is not linked anywhere on the site. Sign in with `ADMIN_USERNAME` and `ADMIN_PASSWORD`.
Ten wrong attempts block an address for 15 minutes, and the admin session lasts 8 hours.

Tabs: **Overview**, **Users**, **Ads**, **Orders**, **Reviews**, **Messages**, **Support**, **Knowledge** (help articles for the assistant), **Settings**.
Admins can read conversations, so keep your privacy notice accurate. Users are told in the app that messages may be reviewed.

---

## Photo uploads

The API accepts uploads (`POST /api/uploads`, JPG, PNG or WebP up to 5 MB, saved in `server/uploads`). The post-ad form still uses an image link until you add the upload field.
In `client/src/App.jsx`, inside `AdForm`, add above `const submit`:
```jsx
const uploadImage = async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const body = new FormData();
  body.append('image', file);
  try {
    const res = await fetch('/api/uploads', { method: 'POST', headers: { Authorization: `Bearer ${token}` }, body });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    setF((p) => ({ ...p, image_url: data.url }));
    setErr('');
  } catch (x) { setErr(x.message); }
};
```
and replace the "Image URL" label with:
```jsx
<label>Photo <small>optional · JPG, PNG or WebP, up to 5 MB</small>
  <input type="file" accept="image/jpeg,image/png,image/webp" onChange={uploadImage} />
</label>
{f.image_url && <img src={f.image_url} alt="Selected photo" width="160" />}
```
Most hosts erase local disks on redeploy, so keep uploads on persistent storage or a service such as S3 or Cloudinary.

---

## Project structure
```
server/
  index.js                the whole API
  bot.js                  the AI help assistant: read-only tools, tool loop, limits
  .env                    your settings (never commit)
  db/database.sql         the complete database: tables, categories, settings, sample data
  bot.js / bot-check.js   the AI help assistant, and the test for its Gemini setup (npm run bot:check)
  db/manage.js            runs database.sql (npm run db:setup) and checks the live database against it (npm run db:check)
client/
  vite.config.js          proxies /api and /uploads to the API
  src/App.jsx             pages, header, footer, dashboard, login
  src/Checkout.jsx        buy box, cart panel, checkout, order page
  src/GoogleButton.jsx    Continue with Google
  src/Reviews.jsx         reviews                   src/Messages.jsx  inbox and conversation
  src/Support.jsx         chat widget (assistant + admin)   src/Admin.jsx  hidden admin panel
  src/Help.jsx            help page                 src/lib.js        api helper and small utilities
.gitignore                keeps secrets and node_modules out of Git
```
**Ad statuses:** `pending` (awaiting approval), `active`, `rejected`, `reserved` (being paid), `sold`, `removed`.
**Tables:** `users`, `categories`, `ads` (its `id` is the ad number), `cart_items`, `orders`, `order_items`, `conversations`, `messages`, `support_messages`, `reviews`, `settings`.

---

## API overview

User calls send `Authorization: Bearer <token>`. Admin calls use the token from `POST /api/admin/login`; user tokens never reach admin routes.

| Area | Endpoints |
|---|---|
| Auth | `POST /api/auth/register`, `/api/auth/login`, `/api/auth/google`, `GET /api/auth/me` |
| Ads | `GET /api/ads` (`q`, `section`, `category`, `city`, `minPrice`, `maxPrice`, `free`, `page`, `limit`; `q=#123` finds by ad number), `GET /api/ads/:id`, `GET /api/ads/mine`, `POST`, `PUT`, `DELETE /api/ads`, `POST /api/uploads` |
| Reviews | `GET` and `POST /api/ads/:id/reviews`, `DELETE /api/reviews/:id` |
| Messages | `POST /api/conversations`, `GET /api/conversations`, `/unread`, `/:id`, `POST /api/conversations/:id/messages` |
| Support | `GET` and `POST /api/support`, `GET /api/support/unread` |
| Cart and orders | `GET` and `POST /api/cart`, `DELETE /api/cart/:adId`, `POST /api/checkout`, `/api/checkout/confirm`, `GET /api/orders/mine`, `/api/orders/:id`, `POST /api/orders/:id/pay`, `/cancel`, `GET /api/settings/public` |
| Stripe | `POST /api/stripe/webhook` (called by Stripe) |
| Admin | `POST /api/admin/login`, then `/api/admin/` `stats`, `activity`, `settings`, `users`, `ads`, `orders`, `reviews`, `conversations`, `messages`, `support`, `cart` |

---

## Deployment

1. Build the website: `npm run build` in `client`. When `client/dist` exists, the API serves it too, so one process runs everything: `npm start` in `server`.
2. Set `NODE_ENV=production`, a strong `JWT_SECRET`, your own admin login and `DATABASE_URL`. Create the database with `database.sql` once (without the sample data) and **do not run `db:setup` again**.
3. Serve over HTTPS (Render, Railway, Fly.io, or Caddy on your own server). In production the API redirects HTTP to HTTPS and trusts the proxy's address.
4. Use live Stripe keys and a live webhook, add your `https://` address to the Google client, and keep uploads on persistent storage.

## Security notes

- **Never commit `server/.env`.** `.gitignore` already excludes it, `node_modules`, `client/dist` and `server/uploads`. If a secret was ever committed, replace it.
- Passwords are stored as bcrypt hashes. Card numbers never touch the server; only the card brand and last four digits are saved.
- Prices are always read from the database at checkout, never from the browser.
- The admin login is separate from user accounts and is rate limited.

## Known limitations

Shipping is tracked by hand: sellers type the tracking number themselves; there are no carrier labels or live tracking.

Chat uses polling, not websockets. The assistant is read-only and uses keyword search over the help articles. There are no email notifications. Sellers are not paid out through Stripe. There is one admin account.
Card payments need a verified live Stripe account before anyone can check out.

---

## Troubleshooting

| What you see | Fix |
|---|---|
| Vite shows `ECONNREFUSED` for `/api/...` | The API is not running. Run `npm run dev` in `server` and keep it open. |
| `Unexpected end of JSON input` or "The API is not responding" | The API crashed. Read its terminal for the real error. |
| `database "classifieds" does not exist` | Create it (step 1) or fix the name in `DATABASE_URL`. |
| `password authentication failed` | Wrong password in `DATABASE_URL`. |
| `relation "..." does not exist` or `column ... does not exist` | The tables are missing or old: `npm run db:setup` (wipes the database). |
| `Cannot find package '...'` or `ERR_MODULE_NOT_FOUND` | Run `npm install` in the folder you are starting. |
| "Wrong email or password" for a demo account | The sample data is missing: run `npm run db:setup`. |
| Admin login fails | Use `ADMIN_USERNAME` and `ADMIN_PASSWORD` from `server\.env`, and restart the API after editing them. |
| `Stripe payments: OFF ... length 23` | The key is a placeholder or cut short. Copy the whole secret key. |
| `Stripe payments: DISABLED` | A test key is in use and only real payments are accepted. Use a live key. |
| `Could not start the payment: ...` | The text after the colon is Stripe's reason. |
| Chat answers "Sorry, I could not answer that just now" | Gemini failed. Run `npm run bot:check` in `server`: it names the cause (key, model name, quota). The real error is also in the API terminal on the line starting `Assistant error:`. |
| `Help assistant: OFF` | Set `GEMINI_API_KEY` in `server\.env` and restart the API. |
| `Assistant error: Gemini 400 ... API key not valid` | The key is wrong or cut off. Copy it again from Google AI Studio. |
| `Assistant error: Gemini 404 ... model not found` | Put a current model name from Google AI Studio in `GEMINI_MODEL`. |
| `Assistant error: Gemini 429` | Rate limit reached (common on the free tier). The chat hands over to an admin until it resets. |
| No Google button | `GOOGLE_CLIENT_ID` is missing. Set it, restart the API, press Ctrl+F5. |
| Google `invalid_client` | `GOOGLE_CLIENT_ID` is wrong or not the Web client ID. |
| Google `origin_mismatch` | Add `http://localhost:5173` to *Authorized JavaScript origins*. |
| `EADDRINUSE` on port 4000 | Close the other API window or change `PORT` (and the proxy in `client/vite.config.js`). |
| PowerShell: `Unexpected token '-U'` | Put `&` before a quoted path: `& "C:\...\psql.exe" -U postgres` |
