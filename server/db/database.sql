-- =====================================================================
--  nearby: the complete database in ONE file (PostgreSQL 14 or newer)
--
--  What it does
--    1. DELETES the old tables of this app (if any) and creates every table fresh
--    2. Adds the categories and the default settings
--    3. Adds sample data: 2 demo accounts, 200 ads and some reviews (section 3, optional)
--
--  WARNING: running it again wipes all app data in the database you run it in.
--
--  How to run it (create the empty database first: CREATE DATABASE classifieds;)
--    pgAdmin : open the "classifieds" database > Query Tool > open this file > press F5
--    psql    : psql -U postgres -d classifieds -f database.sql
--    Node    : cd server, then  npm run db:setup
--
--  Demo logins after running it (password for both: password123)
--    demo@example.com   (seller, owns the sample ads)
--    buyer@example.com  (buyer)
--  The admin is NOT in the database: set ADMIN_USERNAME / ADMIN_PASSWORD in server/.env
-- =====================================================================

BEGIN;

-- ---------------------------------------------------------------------
--  1. Tables
-- ---------------------------------------------------------------------
DROP TABLE IF EXISTS kb_articles, support_messages, reviews, messages, conversations, settings, cart_items, order_items, orders, ads, categories, users CASCADE;

CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT UNIQUE NOT NULL,
  password_hash TEXT,                       -- empty for Google accounts
  google_id TEXT UNIQUE,
  is_banned BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE categories (
  id SERIAL PRIMARY KEY,
  section TEXT NOT NULL,          -- top-level group shown in the nav bar
  name TEXT UNIQUE NOT NULL
);

CREATE TABLE ads (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  category_id INT NOT NULL REFERENCES categories(id),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  price NUMERIC(10,2),            -- NULL = "Please Contact"
  city TEXT NOT NULL,
  image_url TEXT,
  views INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',    -- pending | active | rejected | reserved | sold | removed
  review_note TEXT,
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE orders (
  id SERIAL PRIMARY KEY,
  buyer_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  buyer_name TEXT NOT NULL,
  buyer_email TEXT NOT NULL,
  card_last4 CHAR(4),                  -- never store full card numbers
  card_brand TEXT,                     -- mastercard, visa... (from Stripe)
  stripe_session_id TEXT,
  stripe_payment_intent TEXT,
  paid_at TIMESTAMPTZ,
  ship_name TEXT,                      -- delivery name and address typed on Stripe's payment page
  ship_address JSONB,
  amount NUMERIC(10,2) NOT NULL,       -- items subtotal
  fee NUMERIC(10,2) NOT NULL,          -- 3% buyer protection
  status TEXT NOT NULL DEFAULT 'pending', -- unpaid | confirmed | completed | cancelled (pending = old demo orders)
  created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE order_items (
  id SERIAL PRIMARY KEY,
  order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  ad_id INT REFERENCES ads(id) ON DELETE SET NULL,
  seller_id INT REFERENCES users(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  price NUMERIC(10,2) NOT NULL,
  shipped_at TIMESTAMPTZ,              -- set by the seller
  tracking TEXT,
  delivered_at TIMESTAMPTZ             -- set when the buyer presses "I received it"
);

CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT INTO settings (key, value) VALUES ('fee_percent','3'), ('require_ad_approval','true');

CREATE TABLE conversations (
  id SERIAL PRIMARY KEY,
  ad_id INT REFERENCES ads(id) ON DELETE SET NULL,
  ad_title TEXT NOT NULL,
  buyer_id  INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seller_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (ad_id, buyer_id)
);

CREATE TABLE messages (
  id SERIAL PRIMARY KEY,
  conversation_id INT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  sender_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX messages_conv_idx ON messages (conversation_id, id);

CREATE TABLE reviews (
  id SERIAL PRIMARY KEY,
  ad_id  INT NOT NULL REFERENCES ads(id)   ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (ad_id, user_id)
);

CREATE TABLE cart_items (
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ad_id INT NOT NULL REFERENCES ads(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY (user_id, ad_id)
);

CREATE TABLE support_messages (
  id SERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_admin BOOLEAN NOT NULL DEFAULT false,          -- true = sent by the support side (an admin or the assistant)
  from_bot BOOLEAN NOT NULL DEFAULT false,            -- true = written by the AI help assistant
  flagged BOOLEAN NOT NULL DEFAULT false,             -- true = the assistant handed this chat to an admin
  body TEXT NOT NULL,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX support_user_idx ON support_messages (user_id, id);

-- Help articles: the AI help assistant searches these (edit them in Admin > Knowledge)
CREATE TABLE kb_articles (
  id SERIAL PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', title || ' ' || body)) STORED,
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX kb_tsv_idx ON kb_articles USING GIN (tsv);
INSERT INTO kb_articles (title, body) VALUES ($kb$How buying works$kb$, $kb$Browse by category or search by keyword, city, price, or an ad number such as #000123. On an ad page you can message the seller, add the item to your cart, or press Buy now. At checkout you pay by card (Mastercard, Visa or American Express) on Stripe's secure payment page. While you pay, the items are held for you for up to one hour. When the payment succeeds the order is confirmed and the items are marked sold. Then the seller ships each item to the delivery address you typed on the payment page (or you arrange pickup by message). The order page shows Paid, Shipped and Delivered; press I received it when the item arrives.$kb$);
INSERT INTO kb_articles (title, body) VALUES ($kb$Payments, fees and refunds$kb$, $kb$Only real card payments are accepted. Card numbers are never stored on this site, only the card brand and the last four digits. A small buyer-protection fee is added to the total and shown at checkout. If you paid and need to cancel, contact an admin in this chat; an admin can cancel the order and the refund goes back to the original card through Stripe. Banks usually need several business days to show the refund.$kb$);
INSERT INTO kb_articles (title, body) VALUES ($kb$Order statuses$kb$, $kb$Unpaid: the order was started but the payment is not finished; the items are held for up to one hour, and you can finish paying or cancel from the order page. Confirmed: the payment was received and the items are marked sold; each item then goes from Paid to Shipped (with a tracking number if the seller added one) to Delivered when you press I received it. Completed: the order is finished. Cancelled: the order was cancelled and the items went back on sale; if you had paid, the money is refunded.$kb$);
INSERT INTO kb_articles (title, body) VALUES ($kb$Posting an ad$kb$, $kb$Press Post, choose a category, and write a title, description and city. Leave the price empty to show Please Contact, or enter 0 for a free item. Every ad gets an ad number like #000123. New ads and edited ads may be reviewed by an admin before they appear. Statuses: pending (waiting for review), active (visible to everyone), rejected (the admin gives a reason), reserved (a buyer is paying), sold, and removed. If an ad is rejected, fix it and save it again to send it back for review.$kb$);
INSERT INTO kb_articles (title, body) VALUES ($kb$Messages and safety$kb$, $kb$Use Message seller on an ad page to write to the owner; free items have a message box under the ad. Find your conversations under Messages in the top bar. Site admins may review messages to keep the marketplace safe. Never share card numbers or passwords in messages. Meet in a public place, check the item before paying, and report anything suspicious to the admin in this chat.$kb$);
INSERT INTO kb_articles (title, body) VALUES ($kb$Reviews$kb$, $kb$You can rate an item from 1 to 5 stars and write a comment only after you have received it. When you press I received it on your order page you are taken straight to the review page; you can also open it later from the order page. You can leave one review per item and edit it later. Reviews from buyers show a Verified buyer badge. You can delete your own review. Admins can remove reviews that break the rules.$kb$);
INSERT INTO kb_articles (title, body) VALUES ($kb$Account and sign in$kb$, $kb$Create an account with your email, or choose Continue with Google. A Google account has no password on this site; always use the Google button for it. If you forgot your password or need your account changed or deleted, write to an admin in this chat.$kb$);
INSERT INTO kb_articles (title, body) VALUES ($kb$Contacting the admin$kb$, $kb$Use the round chat button at the bottom right of any page. The help assistant answers common questions and can look up your own ads, orders and cart. For refunds, cancellations, reports or anything it cannot do, it passes the chat to an admin, who replies in the same conversation. You can also press Talk to a human at any time.$kb$);

CREATE INDEX ads_search_idx ON ads USING GIN (to_tsvector('english', title || ' ' || description));
CREATE INDEX ads_category_idx ON ads (category_id, created_at DESC);
CREATE INDEX ads_user_idx ON ads (user_id);

INSERT INTO categories (section, name) VALUES
  ('Buy & Sell','Furniture'),('Buy & Sell','Electronics'),('Buy & Sell','Tools'),
  ('Buy & Sell','Home - Outdoor & Garden'),('Buy & Sell','Free Stuff'),
  ('Cars & Vehicles','Cars & Trucks'),('Cars & Vehicles','Motorcycles'),('Cars & Vehicles','Auto Parts & Tires'),
  ('Real Estate','Apartments & Condos for Rent'),('Real Estate','Houses for Rent'),('Real Estate','Houses for Sale'),
  ('Jobs','General Labour'),('Services','Home Services'),('Pets','Dogs & Puppies'),('Community','Classes & Lessons');

-- ---------------------------------------------------------------------
--  2. Sample data (delete everything from here to COMMIT for an empty marketplace)
-- ---------------------------------------------------------------------
INSERT INTO users (name, email, password_hash) VALUES
  ('Demo Seller', 'demo@example.com', '$2b$12$5Y2ASY/MuILL6yRqSKwx8uNBGyo7VkZo14RwO954eVCotnUbt4qH2'),
  ('Demo Buyer',  'buyer@example.com', '$2b$12$5Y2ASY/MuILL6yRqSKwx8uNBGyo7VkZo14RwO954eVCotnUbt4qH2');

-- 200 active ads for the demo seller, spread over the last 30 days. Pictures are built in (no internet needed).
WITH img(hue, uri) AS (VALUES
  (0,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca7272%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23918130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebc7ad%22%2F%3E%3C%2Fsvg%3E'),
  (4,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca7872%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23918830%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebcbad%22%2F%3E%3C%2Fsvg%3E'),
  (8,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca7e72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23918e30%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebcfad%22%2F%3E%3C%2Fsvg%3E'),
  (12,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca8472%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%238e9130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebd3ad%22%2F%3E%3C%2Fsvg%3E'),
  (16,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca8a72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23889130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebd7ad%22%2F%3E%3C%2Fsvg%3E'),
  (20,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca9072%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23819130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebdbad%22%2F%3E%3C%2Fsvg%3E'),
  (24,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca9572%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%237b9130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebdfad%22%2F%3E%3C%2Fsvg%3E'),
  (28,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca9b72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23749130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebe3ad%22%2F%3E%3C%2Fsvg%3E'),
  (32,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23caa172%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%236e9130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebe8ad%22%2F%3E%3C%2Fsvg%3E'),
  (36,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23caa772%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23679130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23eaebad%22%2F%3E%3C%2Fsvg%3E'),
  (40,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23caad72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23619130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23e6ebad%22%2F%3E%3C%2Fsvg%3E'),
  (44,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23cab272%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%235a9130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23e1ebad%22%2F%3E%3C%2Fsvg%3E'),
  (48,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23cab872%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23549130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ddebad%22%2F%3E%3C%2Fsvg%3E'),
  (56,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23cac472%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23479130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23d5ebad%22%2F%3E%3C%2Fsvg%3E'),
  (60,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23caca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23419130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23d1ebad%22%2F%3E%3C%2Fsvg%3E'),
  (64,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23c4ca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%233a9130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23cdebad%22%2F%3E%3C%2Fsvg%3E'),
  (68,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23beca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23349130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23c9ebad%22%2F%3E%3C%2Fsvg%3E'),
  (72,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23b8ca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23309134%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23c5ebad%22%2F%3E%3C%2Fsvg%3E'),
  (76,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23b2ca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%2330913a%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23c1ebad%22%2F%3E%3C%2Fsvg%3E'),
  (80,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23adca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23309141%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23bdebad%22%2F%3E%3C%2Fsvg%3E'),
  (84,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23a7ca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23309147%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23b9ebad%22%2F%3E%3C%2Fsvg%3E'),
  (88,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23a1ca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%2330914e%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23b5ebad%22%2F%3E%3C%2Fsvg%3E'),
  (92,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%239bca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23309154%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23b0ebad%22%2F%3E%3C%2Fsvg%3E'),
  (96,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2395ca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%2330915a%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebae%22%2F%3E%3C%2Fsvg%3E'),
  (100,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2390ca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23309161%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebb3%22%2F%3E%3C%2Fsvg%3E'),
  (104,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%238aca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23309167%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebb7%22%2F%3E%3C%2Fsvg%3E'),
  (108,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2384ca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%2330916e%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebbb%22%2F%3E%3C%2Fsvg%3E'),
  (112,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%237eca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23309174%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebbf%22%2F%3E%3C%2Fsvg%3E'),
  (116,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2378ca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%2330917b%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebc3%22%2F%3E%3C%2Fsvg%3E'),
  (120,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372ca72%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23309181%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebc7%22%2F%3E%3C%2Fsvg%3E'),
  (124,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372ca78%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23309188%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebcb%22%2F%3E%3C%2Fsvg%3E'),
  (128,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372ca7e%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%2330918e%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebcf%22%2F%3E%3C%2Fsvg%3E'),
  (132,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372ca84%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23308e91%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebd3%22%2F%3E%3C%2Fsvg%3E'),
  (136,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372ca8a%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23308891%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebd7%22%2F%3E%3C%2Fsvg%3E'),
  (140,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372ca90%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23308191%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebdb%22%2F%3E%3C%2Fsvg%3E'),
  (144,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372ca95%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23307b91%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebdf%22%2F%3E%3C%2Fsvg%3E'),
  (148,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372ca9b%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23307491%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebe3%22%2F%3E%3C%2Fsvg%3E'),
  (152,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372caa1%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23306e91%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adebe8%22%2F%3E%3C%2Fsvg%3E'),
  (156,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372caa7%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23306791%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adeaeb%22%2F%3E%3C%2Fsvg%3E'),
  (160,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372caad%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23306191%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ade5eb%22%2F%3E%3C%2Fsvg%3E'),
  (172,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372cabe%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23304e91%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23add9eb%22%2F%3E%3C%2Fsvg%3E'),
  (176,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372cac4%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23304791%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23add5eb%22%2F%3E%3C%2Fsvg%3E'),
  (180,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372caca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23304191%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23add1eb%22%2F%3E%3C%2Fsvg%3E'),
  (188,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372beca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23303491%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adc9eb%22%2F%3E%3C%2Fsvg%3E'),
  (192,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372b8ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23343091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adc5eb%22%2F%3E%3C%2Fsvg%3E'),
  (196,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372b2ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%233a3091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adc1eb%22%2F%3E%3C%2Fsvg%3E'),
  (200,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372adca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23413091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adbdeb%22%2F%3E%3C%2Fsvg%3E'),
  (204,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372a7ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23473091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adb9eb%22%2F%3E%3C%2Fsvg%3E'),
  (208,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%2372a1ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%234e3091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adb5eb%22%2F%3E%3C%2Fsvg%3E'),
  (212,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23729bca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23543091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23adb0eb%22%2F%3E%3C%2Fsvg%3E'),
  (216,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%237295ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%235a3091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23aeadeb%22%2F%3E%3C%2Fsvg%3E'),
  (220,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%237290ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23613091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23b3adeb%22%2F%3E%3C%2Fsvg%3E'),
  (224,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23728aca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23673091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23b7adeb%22%2F%3E%3C%2Fsvg%3E'),
  (228,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%237284ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%236e3091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23bbadeb%22%2F%3E%3C%2Fsvg%3E'),
  (232,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23727eca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23743091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23bfadeb%22%2F%3E%3C%2Fsvg%3E'),
  (236,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%237278ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%237b3091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23c3adeb%22%2F%3E%3C%2Fsvg%3E'),
  (244,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%237872ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23883091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23cbadeb%22%2F%3E%3C%2Fsvg%3E'),
  (248,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%237e72ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%238e3091%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23cfadeb%22%2F%3E%3C%2Fsvg%3E'),
  (252,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%238472ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%2391308e%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23d3adeb%22%2F%3E%3C%2Fsvg%3E'),
  (256,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%238a72ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23913088%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23d7adeb%22%2F%3E%3C%2Fsvg%3E'),
  (264,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%239572ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%2391307b%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23dfadeb%22%2F%3E%3C%2Fsvg%3E'),
  (268,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%239b72ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23913074%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23e3adeb%22%2F%3E%3C%2Fsvg%3E'),
  (272,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23a172ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%2391306e%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23e8adeb%22%2F%3E%3C%2Fsvg%3E'),
  (280,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ad72ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23913061%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebade6%22%2F%3E%3C%2Fsvg%3E'),
  (284,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23b272ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%2391305a%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebade1%22%2F%3E%3C%2Fsvg%3E'),
  (288,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23b872ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23913054%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebaddd%22%2F%3E%3C%2Fsvg%3E'),
  (292,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23be72ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%2391304e%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebadd9%22%2F%3E%3C%2Fsvg%3E'),
  (296,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23c472ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23913047%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebadd5%22%2F%3E%3C%2Fsvg%3E'),
  (300,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca72ca%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23913041%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebadd1%22%2F%3E%3C%2Fsvg%3E'),
  (304,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca72c4%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%2391303a%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebadcd%22%2F%3E%3C%2Fsvg%3E'),
  (308,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca72be%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23913034%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebadc9%22%2F%3E%3C%2Fsvg%3E'),
  (312,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca72b8%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23913430%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebadc5%22%2F%3E%3C%2Fsvg%3E'),
  (320,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca72ad%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23914130%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebadbd%22%2F%3E%3C%2Fsvg%3E'),
  (328,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca72a1%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23914e30%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebadb5%22%2F%3E%3C%2Fsvg%3E'),
  (336,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca7295%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23915a30%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebaead%22%2F%3E%3C%2Fsvg%3E'),
  (344,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca728a%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23916730%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebb7ad%22%2F%3E%3C%2Fsvg%3E'),
  (348,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca7284%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23916e30%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebbbad%22%2F%3E%3C%2Fsvg%3E'),
  (356,'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%22600%22%20height%3D%22450%22%20viewBox%3D%220%200%20600%20450%22%3E%3Crect%20width%3D%22600%22%20height%3D%22450%22%20fill%3D%22%23ca7278%22%2F%3E%3Cpolygon%20points%3D%220%2C450%20600%2C120%20600%2C450%22%20fill%3D%22%23917b30%22%2F%3E%3Ccircle%20cx%3D%22450%22%20cy%3D%22110%22%20r%3D%2246%22%20fill%3D%22%23ebc3ad%22%2F%3E%3C%2Fsvg%3E')
),
v(category, title, description, price, city, hue, views, mins) AS (VALUES
  ('Cars & Trucks','2018 Subaru Outback, 99,000 km','2018 Subaru Outback, 99,000 km. black, automatic, new brakes. Located in Halifax. Open to reasonable offers.',26100,'Halifax',140,64,31679),
  ('Cars & Trucks','2018 Toyota Corolla, 33,000 km','2018 Toyota Corolla, 33,000 km. white, automatic, new brakes. Located in Edmonton. Price is firm.',16100,'Edmonton',132,56,6062),
  ('Apartments & Condos for Rent','2 bedroom pet friendly','2 bedroom pet friendly. Available January 1st, utilities included. Located in Victoria. Price is firm.',1850,'Victoria',196,13,26292),
  ('Furniture','white dining table with 4 chairs','white dining table with 4 chairs. gently used. Located in Ottawa. Message me for details or to arrange a viewing.',540,'Ottawa',16,26,42347),
  ('General Labour','Delivery helper needed, part time','Delivery helper needed, part time. Experience is an asset but not required. Call or message to apply. Located in Montreal. Price is firm.',NULL,'Montreal',280,235,6316),
  ('Free Stuff','Bricks, free','Bricks, free. Free to a good home, first come first served. Located in Mississauga. Smoke-free, pet-free home.',0,'Mississauga',116,138,41190),
  ('Electronics','PlayStation 5 with 2 controllers','PlayStation 5 with 2 controllers. in good condition, warranty remaining. Located in Kitchener. Message me for details or to arrange a viewing.',1180,'Kitchener',40,268,5206),
  ('Furniture','silver recliner chair','silver recliner chair. in good condition. Located in Mississauga. Open to reasonable offers.',40,'Mississauga',12,329,22495),
  ('Apartments & Condos for Rent','2 bedroom near the subway','2 bedroom near the subway. Available December 1st, gym access. Located in Halifax. Open to reasonable offers.',1850,'Halifax',200,135,26414),
  ('Tools','Cordless impact driver','Cordless impact driver. like new, works perfectly. Located in Vancouver. Pickup only, cash or e-transfer.',565,'Vancouver',68,181,11410),
  ('Apartments & Condos for Rent','Studio downtown','Studio downtown. Available January 1st, gym access. Located in Kitchener. Message me for details or to arrange a viewing.',1150,'Kitchener',192,191,21602),
  ('Tools','Table saw','Table saw. gently used, works perfectly. Located in Surrey. Message me for details or to arrange a viewing.',400,'Surrey',56,258,24176),
  ('Tools','Heavy duty workbench','Heavy duty workbench. well kept, works perfectly. Located in Vancouver. Serious buyers only please.',525,'Vancouver',64,15,14669),
  ('Houses for Sale','Charming 3 bedroom near parks','Charming 3 bedroom near parks. Close to transit, open house this weekend. Located in Surrey. Pickup only, cash or e-transfer.',425000,'Surrey',244,178,9797),
  ('Furniture','black bar stools (set of 3)','black bar stools (set of 3). in good condition. Located in Mississauga. Message me for details or to arrange a viewing.',500,'Mississauga',12,174,5406),
  ('Auto Parts & Tires','Winter tires set 205/55R16','Winter tires set 205/55R16. Brand new. Located in Calgary. Can help with loading.',725,'Calgary',176,8,24319),
  ('Houses for Sale','Modern townhouse','Modern townhouse. New roof, open house this weekend. Located in Vancouver. Price is firm.',430000,'Vancouver',248,364,31262),
  ('Cars & Trucks','2021 Honda Civic LX, 51,000 km','2021 Honda Civic LX, 51,000 km. red, automatic, recent service. Located in Calgary. Can help with loading.',20900,'Calgary',128,196,31215),
  ('Home Services','Licensed plumber, free quotes','Licensed plumber, free quotes. Same-day service. Located in Regina. Open to reasonable offers.',NULL,'Regina',304,215,11743),
  ('Furniture','red recliner chair','red recliner chair. like new. Located in Victoria. Message me for details or to arrange a viewing.',440,'Victoria',4,302,20168),
  ('Houses for Sale','Modern townhouse','Modern townhouse. Finished basement, open house this weekend. Located in London. Pickup only, cash or e-transfer.',400000,'London',256,268,33237),
  ('Cars & Trucks','2016 Toyota RAV4 AWD, 51,000 km','2016 Toyota RAV4 AWD, 51,000 km. red, automatic, recent service. Located in Regina. Can help with loading.',25700,'Regina',140,31,3180),
  ('Home Services','Cleaning service, free quotes','Cleaning service, free quotes. 10+ years of experience. Located in Saskatoon. Message me for details or to arrange a viewing.',NULL,'Saskatoon',296,141,21596),
  ('Furniture','brown bookshelf','brown bookshelf. well kept. Located in Montreal. Can help with loading.',620,'Montreal',12,221,23661),
  ('Cars & Trucks','2017 Ford F-150, 106,000 km','2017 Ford F-150, 106,000 km. blue, automatic, recent service. Located in Saskatoon. Price is firm.',34300,'Saskatoon',140,86,32109),
  ('Home - Outdoor & Garden','Trampoline 12 ft','Trampoline 12 ft. gently used. Located in Edmonton. Smoke-free, pet-free home.',480,'Edmonton',92,224,4772),
  ('Apartments & Condos for Rent','3 bedroom with parking included','3 bedroom with parking included. Available December 1st, utilities included. Located in Surrey. Open to reasonable offers.',2350,'Surrey',204,116,28032),
  ('Electronics','PlayStation 5 with 2 controllers','PlayStation 5 with 2 controllers. in excellent shape, charger included. Located in Surrey. Message me for details or to arrange a viewing.',1205,'Surrey',28,386,20270),
  ('Furniture','red leather sofa','red leather sofa. in excellent shape. Located in Hamilton. Open to reasonable offers.',850,'Hamilton',0,394,17812),
  ('Classes & Lessons','French lessons for kids and adults','French lessons for kids and adults. Per hour, small groups welcome. Located in London. Open to reasonable offers.',45,'London',344,189,38064),
  ('Furniture','blue coffee table','blue coffee table. in good condition. Located in Calgary. Smoke-free, pet-free home.',550,'Calgary',4,321,14034),
  ('Tools','Circular saw','Circular saw. like new, works perfectly. Located in Brampton. Message me for details or to arrange a viewing.',425,'Brampton',64,161,12319),
  ('Electronics','55 inch 4K smart TV','55 inch 4K smart TV. in good condition, warranty remaining. Located in Brampton. Pickup only, cash or e-transfer.',625,'Brampton',32,162,34313),
  ('Auto Parts & Tires','Alloy wheels 17 inch (set of 4)','Alloy wheels 17 inch (set of 4). Brand new. Located in Regina. Smoke-free, pet-free home.',320,'Regina',176,266,6809),
  ('Electronics','Bluetooth speaker','Bluetooth speaker. in excellent shape, warranty remaining. Located in Surrey. Message me for details or to arrange a viewing.',100,'Surrey',36,120,32705),
  ('Furniture','red office desk','red office desk. barely used. Located in Saskatoon. Smoke-free, pet-free home.',480,'Saskatoon',4,228,31422),
  ('Apartments & Condos for Rent','Studio downtown','Studio downtown. Available January 1st, laundry in building. Located in Halifax. Open to reasonable offers.',1150,'Halifax',200,208,20367),
  ('Houses for Rent','3 bedroom house with garage','3 bedroom house with garage. Available now, no smoking. Located in Victoria. Smoke-free, pet-free home.',1950,'Victoria',224,46,29522),
  ('Auto Parts & Tires','Truck bed cover','Truck bed cover. Like new. Located in Quebec City. Can help with loading.',265,'Quebec City',172,62,39130),
  ('Electronics','MacBook Air M1','MacBook Air M1. in excellent shape, charger included. Located in London. Serious buyers only please.',115,'London',28,265,42619),
  ('Apartments & Condos for Rent','2 bedroom near the subway','2 bedroom near the subway. Available now, laundry in building. Located in Saskatoon. Serious buyers only please.',1850,'Saskatoon',192,312,28389),
  ('Tools','8 ft step ladder','8 ft step ladder. like new, works perfectly. Located in Quebec City. Message me for details or to arrange a viewing.',440,'Quebec City',68,100,41449),
  ('Apartments & Condos for Rent','Studio in a quiet building','Studio in a quiet building. Available now, laundry in building. Located in Hamilton. Can help with loading.',900,'Hamilton',212,287,36623),
  ('General Labour','Moving crew member needed, part time','Moving crew member needed, part time. Experience is an asset but not required. Call or message to apply. Located in Quebec City. Smoke-free, pet-free home.',NULL,'Quebec City',268,238,14293),
  ('General Labour','Moving crew member needed, part time','Moving crew member needed, part time. Experience is an asset but not required. Call or message to apply. Located in Victoria. Open to reasonable offers.',NULL,'Victoria',272,32,26266),
  ('Cars & Trucks','2010 Subaru Outback, 215,000 km','2010 Subaru Outback, 215,000 km. silver, automatic, new brakes. Located in Toronto. Can help with loading.',12700,'Toronto',128,257,40399),
  ('Apartments & Condos for Rent','2 bedroom downtown','2 bedroom downtown. Available next month, utilities included. Located in Mississauga. Message me for details or to arrange a viewing.',2050,'Mississauga',204,15,5570),
  ('Houses for Sale','Detached 4 bedroom family home','Detached 4 bedroom family home. Finished basement, open house this weekend. Located in Vancouver. Can help with loading.',845000,'Vancouver',248,398,5741),
  ('Home Services','Lawn care and snow removal, free quotes','Lawn care and snow removal, free quotes. 10+ years of experience. Located in Ottawa. Pickup only, cash or e-transfer.',NULL,'Ottawa',292,85,42301),
  ('Auto Parts & Tires','Winter tires set 205/55R16','Winter tires set 205/55R16. One season only. Located in Montreal. Serious buyers only please.',760,'Montreal',180,307,33050),
  ('Furniture','white dining table with 4 chairs','white dining table with 4 chairs. in good condition. Located in Regina. Price is firm.',170,'Regina',8,84,19736),
  ('Tools','Rolling tool chest','Rolling tool chest. barely used, works perfectly. Located in Victoria. Smoke-free, pet-free home.',65,'Victoria',48,131,6647),
  ('Home - Outdoor & Garden','Self-propelled lawn mower','Self-propelled lawn mower. in good condition. Located in Victoria. Serious buyers only please.',765,'Victoria',76,245,31032),
  ('Electronics','Nintendo Switch OLED','Nintendo Switch OLED. in excellent shape, original box included. Located in Surrey. Price is firm.',1235,'Surrey',44,26,13399),
  ('Apartments & Condos for Rent','2 bedroom with balcony','2 bedroom with balcony. Available December 1st, gym access. Located in London. Pickup only, cash or e-transfer.',2000,'London',192,73,27836),
  ('Furniture','blue wardrobe','blue wardrobe. like new. Located in Montreal. Price is firm.',60,'Montreal',20,363,18294),
  ('Cars & Trucks','2008 Ford F-150, 94,000 km','2008 Ford F-150, 94,000 km. red, automatic, clean title. Located in London. Serious buyers only please.',22300,'London',132,306,24789),
  ('General Labour','Delivery helper needed, part time','Delivery helper needed, part time. Experience is an asset but not required. Call or message to apply. Located in Calgary. Serious buyers only please.',NULL,'Calgary',264,75,19397),
  ('Electronics','Bluetooth speaker','Bluetooth speaker. well kept, original box included. Located in Hamilton. Can help with loading.',605,'Hamilton',28,147,12178),
  ('Cars & Trucks','2014 Mazda 3, 218,000 km','2014 Mazda 3, 218,000 km. black, automatic, clean title. Located in Mississauga. Can help with loading.',6500,'Mississauga',120,91,25877),
  ('Home - Outdoor & Garden','Patio set with umbrella','Patio set with umbrella. well kept. Located in Hamilton. Pickup only, cash or e-transfer.',40,'Hamilton',76,312,38913),
  ('General Labour','Moving crew member needed, weekends','Moving crew member needed, weekends. Experience is an asset but not required. Call or message to apply. Located in London. Pickup only, cash or e-transfer.',NULL,'London',284,234,3401),
  ('Dogs & Puppies','Poodle mix puppies, vet checked','Poodle mix puppies, vet checked. Ready to go in 1 weeks, parents on site. Located in Regina. Price is firm.',1500,'Regina',312,388,17699),
  ('Cars & Trucks','2009 Toyota Corolla, 201,000 km','2009 Toyota Corolla, 201,000 km. silver, automatic, recent service. Located in Saskatoon. Serious buyers only please.',2500,'Saskatoon',120,263,24130),
  ('Cars & Trucks','2018 Honda Civic LX, 181,000 km','2018 Honda Civic LX, 181,000 km. brown, automatic, recent service. Located in Victoria. Price is firm.',14500,'Victoria',128,258,37115),
  ('Cars & Trucks','2016 Honda Civic LX, 207,000 km','2016 Honda Civic LX, 207,000 km. red, automatic, new brakes. Located in Toronto. Can help with loading.',10300,'Toronto',120,92,18218),
  ('Cars & Trucks','2019 Mazda 3, 95,000 km','2019 Mazda 3, 95,000 km. white, automatic, new brakes. Located in Vancouver. Smoke-free, pet-free home.',16000,'Vancouver',136,365,356),
  ('Motorcycles','2014 Kawasaki Ninja 400, 10,000 km','2014 Kawasaki Ninja 400, 10,000 km. Garage kept. Located in Kitchener. Can help with loading.',5100,'Kitchener',148,54,14348),
  ('Electronics','Samsung Galaxy S22','Samsung Galaxy S22. gently used, charger included. Located in Ottawa. Serious buyers only please.',1015,'Ottawa',40,378,14031),
  ('Furniture','blue TV stand','blue TV stand. barely used. Located in Surrey. Can help with loading.',900,'Surrey',12,30,33095),
  ('Electronics','Mechanical keyboard','Mechanical keyboard. well kept, warranty remaining. Located in Quebec City. Message me for details or to arrange a viewing.',1440,'Quebec City',44,142,29466),
  ('Classes & Lessons','Guitar lessons for beginners','Guitar lessons for beginners. Per hour, at your home. Located in London. Pickup only, cash or e-transfer.',70,'London',356,15,36124),
  ('Home - Outdoor & Garden','Snow blower','Snow blower. in excellent shape. Located in Vancouver. Open to reasonable offers.',630,'Vancouver',88,329,28679),
  ('Apartments & Condos for Rent','2 bedroom with balcony','2 bedroom with balcony. Available now, newly renovated. Located in Halifax. Pickup only, cash or e-transfer.',2150,'Halifax',212,344,29610),
  ('Dogs & Puppies','French bulldog puppies, vet checked','French bulldog puppies, vet checked. Ready to go in 2 weeks, parents on site. Located in Quebec City. Message me for details or to arrange a viewing.',1300,'Quebec City',328,86,2800),
  ('Electronics','Wireless noise-cancelling headphones','Wireless noise-cancelling headphones. barely used, original box included. Located in Quebec City. Serious buyers only please.',1500,'Quebec City',36,117,37711),
  ('Free Stuff','Bricks, free','Bricks, free. Free to a good home, first come first served. Located in Calgary. Pickup only, cash or e-transfer.',0,'Calgary',112,198,1177),
  ('Cars & Trucks','2019 Subaru Outback, 43,000 km','2019 Subaru Outback, 43,000 km. grey, automatic, recent service. Located in Ottawa. Can help with loading.',28900,'Ottawa',120,229,7495),
  ('Tools','Table saw','Table saw. in excellent shape, works perfectly. Located in Quebec City. Price is firm.',575,'Quebec City',56,376,18397),
  ('Electronics','MacBook Air M1','MacBook Air M1. in good condition, warranty remaining. Located in London. Smoke-free, pet-free home.',1490,'London',24,186,33331),
  ('Furniture','grey bookshelf','grey bookshelf. gently used. Located in Saskatoon. Serious buyers only please.',580,'Saskatoon',8,89,36873),
  ('Home - Outdoor & Garden','Hammock with stand','Hammock with stand. well kept. Located in Mississauga. Serious buyers only please.',80,'Mississauga',84,48,10250),
  ('Classes & Lessons','Guitar lessons for beginners','Guitar lessons for beginners. Per hour, small groups welcome. Located in Halifax. Open to reasonable offers.',70,'Halifax',344,137,36765),
  ('Houses for Rent','Bungalow with large yard','Bungalow with large yard. Available next month, pets considered. Located in Surrey. Pickup only, cash or e-transfer.',3800,'Surrey',232,165,37399),
  ('Houses for Rent','3 bedroom house with garage','3 bedroom house with garage. Available January 1st, close to schools. Located in London. Can help with loading.',2200,'London',220,244,31367),
  ('Furniture','brown TV stand','brown TV stand. like new. Located in Edmonton. Pickup only, cash or e-transfer.',750,'Edmonton',8,304,29876),
  ('Auto Parts & Tires','All-weather floor mats','All-weather floor mats. Like new. Located in Saskatoon. Price is firm.',890,'Saskatoon',180,234,5128),
  ('Free Stuff','Moving boxes, free','Moving boxes, free. Free to a good home, first come first served. Located in Halifax. Smoke-free, pet-free home.',0,'Halifax',104,354,25307),
  ('Apartments & Condos for Rent','1 bedroom in a quiet building','1 bedroom in a quiet building. Available next month, utilities included. Located in Montreal. Pickup only, cash or e-transfer.',1550,'Montreal',200,16,5282),
  ('General Labour','Moving crew member needed, part time','Moving crew member needed, part time. Experience is an asset but not required. Call or message to apply. Located in Hamilton. Open to reasonable offers.',NULL,'Hamilton',272,146,20619),
  ('Cars & Trucks','2013 Subaru Outback, 127,000 km','2013 Subaru Outback, 127,000 km. red, automatic, one owner. Located in Surrey. Can help with loading.',17900,'Surrey',124,151,43147),
  ('Home - Outdoor & Garden','Large outdoor umbrella','Large outdoor umbrella. in good condition. Located in Montreal. Smoke-free, pet-free home.',245,'Montreal',72,41,13874),
  ('Electronics','Bluetooth speaker','Bluetooth speaker. in good condition, warranty remaining. Located in Montreal. Can help with loading.',90,'Montreal',40,248,15915),
  ('Home - Outdoor & Garden','Trampoline 12 ft','Trampoline 12 ft. barely used. Located in Kitchener. Serious buyers only please.',655,'Kitchener',92,254,26751),
  ('Home Services','Licensed plumber, free quotes','Licensed plumber, free quotes. Satisfaction guaranteed. Located in London. Can help with loading.',NULL,'London',300,287,20799),
  ('Electronics','iPad 9th generation','iPad 9th generation. gently used, charger included. Located in Vancouver. Open to reasonable offers.',1285,'Vancouver',24,266,36778),
  ('General Labour','Warehouse helper needed, full time','Warehouse helper needed, full time. Experience is an asset but not required. Call or message to apply. Located in Halifax. Can help with loading.',NULL,'Halifax',268,286,21458),
  ('Home - Outdoor & Garden','Trampoline 12 ft','Trampoline 12 ft. gently used. Located in Quebec City. Pickup only, cash or e-transfer.',425,'Quebec City',76,353,38331),
  ('Home Services','Cleaning service, free quotes','Cleaning service, free quotes. Same-day service. Located in Hamilton. Pickup only, cash or e-transfer.',NULL,'Hamilton',288,344,28130),
  ('Cars & Trucks','2011 Ford F-150, 199,000 km','2011 Ford F-150, 199,000 km. red, automatic, one owner. Located in Brampton. Message me for details or to arrange a viewing.',24300,'Brampton',132,26,14649),
  ('Furniture','silver bar stools (set of 3)','silver bar stools (set of 3). well kept. Located in London. Serious buyers only please.',380,'London',4,181,29696),
  ('Cars & Trucks','2009 Toyota RAV4 AWD, 109,000 km','2009 Toyota RAV4 AWD, 109,000 km. grey, automatic, clean title. Located in Toronto. Smoke-free, pet-free home.',14300,'Toronto',128,233,7170),
  ('Furniture','green office desk','green office desk. in good condition. Located in Quebec City. Open to reasonable offers.',610,'Quebec City',4,289,36613),
  ('Houses for Rent','4 bedroom townhouse','4 bedroom townhouse. Available now, close to schools. Located in Brampton. Can help with loading.',2650,'Brampton',216,109,17631),
  ('Furniture','black bar stools (set of 3)','black bar stools (set of 3). well kept. Located in Quebec City. Can help with loading.',610,'Quebec City',20,326,3254),
  ('Houses for Rent','3 bedroom house with garage','3 bedroom house with garage. Available next month, no smoking. Located in Surrey. Open to reasonable offers.',3400,'Surrey',236,7,25668),
  ('Furniture','grey queen bed frame','grey queen bed frame. barely used. Located in Brampton. Price is firm.',720,'Brampton',8,182,8304),
  ('Tools','Table saw','Table saw. in excellent shape, works perfectly. Located in Toronto. Can help with loading.',495,'Toronto',60,332,12555),
  ('Home - Outdoor & Garden','Patio set with umbrella','Patio set with umbrella. in good condition. Located in Vancouver. Message me for details or to arrange a viewing.',250,'Vancouver',80,34,10100),
  ('Furniture','blue coffee table','blue coffee table. barely used. Located in Victoria. Smoke-free, pet-free home.',700,'Victoria',8,83,33247),
  ('Home Services','Cleaning service, free quotes','Cleaning service, free quotes. 10+ years of experience. Located in London. Pickup only, cash or e-transfer.',NULL,'London',288,373,31920),
  ('Furniture','brown leather sofa','brown leather sofa. in excellent shape. Located in Regina. Smoke-free, pet-free home.',880,'Regina',12,384,34564),
  ('Auto Parts & Tires','Winter tires set 205/55R16','Winter tires set 205/55R16. Like new. Located in Victoria. Open to reasonable offers.',235,'Victoria',188,253,55),
  ('Cars & Trucks','2009 Subaru Outback, 155,000 km','2009 Subaru Outback, 155,000 km. brown, automatic, clean title. Located in Edmonton. Open to reasonable offers.',11200,'Edmonton',128,57,8692),
  ('Houses for Rent','Bungalow with large yard','Bungalow with large yard. Available next month, close to schools. Located in Calgary. Serious buyers only please.',2700,'Calgary',236,207,22578),
  ('Tools','Table saw','Table saw. in good condition, works perfectly. Located in Kitchener. Can help with loading.',310,'Kitchener',60,321,12634),
  ('Houses for Rent','Basement suite with private entrance','Basement suite with private entrance. Available next month, close to schools. Located in Mississauga. Open to reasonable offers.',1900,'Mississauga',228,266,650),
  ('Home - Outdoor & Garden','Steel fire pit','Steel fire pit. in excellent shape. Located in Ottawa. Open to reasonable offers.',335,'Ottawa',88,95,11839),
  ('Home - Outdoor & Garden','Snow blower','Snow blower. barely used. Located in Brampton. Open to reasonable offers.',500,'Brampton',80,90,26663),
  ('Apartments & Condos for Rent','1 bedroom near the subway','1 bedroom near the subway. Available next month, laundry in building. Located in Saskatoon. Open to reasonable offers.',1500,'Saskatoon',204,173,19350),
  ('General Labour','Cleaner needed, full time','Cleaner needed, full time. Experience is an asset but not required. Call or message to apply. Located in Toronto. Price is firm.',NULL,'Toronto',280,248,23313),
  ('Houses for Rent','4 bedroom townhouse','4 bedroom townhouse. Available January 1st, close to schools. Located in London. Message me for details or to arrange a viewing.',3000,'London',216,5,26062),
  ('Home - Outdoor & Garden','Trampoline 12 ft','Trampoline 12 ft. in excellent shape. Located in Kitchener. Serious buyers only please.',510,'Kitchener',84,358,26059),
  ('Apartments & Condos for Rent','1 bedroom with balcony','1 bedroom with balcony. Available next month, gym access. Located in Kitchener. Price is firm.',1600,'Kitchener',200,343,2240),
  ('Free Stuff','Used couch, free','Used couch, free. Free to a good home, first come first served. Located in Victoria. Message me for details or to arrange a viewing.',0,'Victoria',100,217,36036),
  ('Motorcycles','2014 Suzuki SV650, 16,000 km','2014 Suzuki SV650, 16,000 km. Safetied. Located in Surrey. Smoke-free, pet-free home.',7100,'Surrey',152,316,30560),
  ('Electronics','Wireless noise-cancelling headphones','Wireless noise-cancelling headphones. in excellent shape, factory reset. Located in Hamilton. Message me for details or to arrange a viewing.',200,'Hamilton',40,251,982),
  ('Furniture','blue queen bed frame','blue queen bed frame. barely used. Located in Calgary. Open to reasonable offers.',210,'Calgary',4,189,24688),
  ('General Labour','Cleaner needed, part time','Cleaner needed, part time. Experience is an asset but not required. Call or message to apply. Located in Halifax. Serious buyers only please.',NULL,'Halifax',280,46,11506),
  ('Home - Outdoor & Garden','Self-propelled lawn mower','Self-propelled lawn mower. barely used. Located in Victoria. Smoke-free, pet-free home.',855,'Victoria',76,390,36237),
  ('Free Stuff','Kids books, free','Kids books, free. Free to a good home, first come first served. Located in Quebec City. Message me for details or to arrange a viewing.',0,'Quebec City',108,247,28322),
  ('Electronics','MacBook Air M1','MacBook Air M1. like new, factory reset. Located in Regina. Smoke-free, pet-free home.',535,'Regina',40,366,24119),
  ('Furniture','silver wardrobe','silver wardrobe. in good condition. Located in Ottawa. Message me for details or to arrange a viewing.',260,'Ottawa',0,68,28828),
  ('Auto Parts & Tires','All-weather floor mats','All-weather floor mats. Barely used. Located in London. Serious buyers only please.',750,'London',176,358,11049),
  ('Electronics','Gaming laptop RTX 3060','Gaming laptop RTX 3060. well kept, charger included. Located in Vancouver. Smoke-free, pet-free home.',255,'Vancouver',36,395,25648),
  ('Free Stuff','Packing paper, free','Packing paper, free. Free to a good home, first come first served. Located in Kitchener. Open to reasonable offers.',0,'Kitchener',96,189,17871),
  ('Classes & Lessons','Guitar lessons for all levels','Guitar lessons for all levels. Per hour, at your home. Located in Kitchener. Message me for details or to arrange a viewing.',30,'Kitchener',344,144,29791),
  ('Apartments & Condos for Rent','3 bedroom with parking included','3 bedroom with parking included. Available December 1st, newly renovated. Located in Surrey. Serious buyers only please.',2400,'Surrey',208,316,24562),
  ('Apartments & Condos for Rent','3 bedroom near the subway','3 bedroom near the subway. Available next month, utilities included. Located in Mississauga. Message me for details or to arrange a viewing.',2350,'Mississauga',204,76,14886),
  ('Electronics','PlayStation 5 with 2 controllers','PlayStation 5 with 2 controllers. in good condition, charger included. Located in Kitchener. Pickup only, cash or e-transfer.',450,'Kitchener',44,364,7311),
  ('Houses for Rent','3 bedroom house with garage','3 bedroom house with garage. Available January 1st, close to schools. Located in Winnipeg. Can help with loading.',3450,'Winnipeg',220,36,41265),
  ('Motorcycles','2010 Harley Sportster 883, 25,000 km','2010 Harley Sportster 883, 25,000 km. Safetied. Located in Hamilton. Open to reasonable offers.',6700,'Hamilton',152,122,3815),
  ('Motorcycles','2011 Royal Enfield Classic 350, 5,000 km','2011 Royal Enfield Classic 350, 5,000 km. Safetied. Located in Surrey. Message me for details or to arrange a viewing.',5500,'Surrey',144,28,31796),
  ('Furniture','grey bookshelf','grey bookshelf. in good condition. Located in Brampton. Price is firm.',860,'Brampton',0,313,20814),
  ('Free Stuff','Bricks, free','Bricks, free. Free to a good home, first come first served. Located in Calgary. Smoke-free, pet-free home.',0,'Calgary',116,248,40406),
  ('Houses for Rent','Bungalow with large yard','Bungalow with large yard. Available January 1st, pets considered. Located in Saskatoon. Open to reasonable offers.',1850,'Saskatoon',224,397,5953),
  ('Home - Outdoor & Garden','Large outdoor umbrella','Large outdoor umbrella. in good condition. Located in London. Can help with loading.',420,'London',80,31,21645),
  ('Cars & Trucks','2009 Toyota Corolla, 59,000 km','2009 Toyota Corolla, 59,000 km. red, automatic, new brakes. Located in Hamilton. Open to reasonable offers.',3600,'Hamilton',120,95,1306),
  ('Dogs & Puppies','French bulldog puppies, dewormed','French bulldog puppies, dewormed. Ready to go in 1 weeks, parents on site. Located in Edmonton. Serious buyers only please.',800,'Edmonton',328,354,38909),
  ('Electronics','PlayStation 5 with 2 controllers','PlayStation 5 with 2 controllers. like new, charger included. Located in Surrey. Message me for details or to arrange a viewing.',180,'Surrey',40,144,1182),
  ('Electronics','Bluetooth speaker','Bluetooth speaker. barely used, warranty remaining. Located in Regina. Can help with loading.',590,'Regina',44,60,10470),
  ('Classes & Lessons','French lessons for kids and adults','French lessons for kids and adults. Per hour, in person or online. Located in Halifax. Pickup only, cash or e-transfer.',65,'Halifax',348,271,10768),
  ('Furniture','green leather sofa','green leather sofa. well kept. Located in Victoria. Pickup only, cash or e-transfer.',440,'Victoria',20,47,21986),
  ('Furniture','black recliner chair','black recliner chair. barely used. Located in Halifax. Smoke-free, pet-free home.',670,'Halifax',20,291,24937),
  ('Cars & Trucks','2017 Volkswagen Golf, 160,000 km','2017 Volkswagen Golf, 160,000 km. red, automatic, clean title. Located in Vancouver. Price is firm.',14000,'Vancouver',136,379,42160),
  ('Furniture','grey corner sectional','grey corner sectional. barely used. Located in Winnipeg. Pickup only, cash or e-transfer.',650,'Winnipeg',0,187,32663),
  ('Dogs & Puppies','French bulldog puppies, vet checked','French bulldog puppies, vet checked. Ready to go in 6 weeks, parents on site. Located in Quebec City. Open to reasonable offers.',2050,'Quebec City',320,64,6890),
  ('Home - Outdoor & Garden','Snow blower','Snow blower. in excellent shape. Located in Montreal. Open to reasonable offers.',35,'Montreal',76,286,24330),
  ('Cars & Trucks','2021 Hyundai Elantra, 102,000 km','2021 Hyundai Elantra, 102,000 km. brown, automatic, recent service. Located in Saskatoon. Price is firm.',18100,'Saskatoon',140,259,6642),
  ('Furniture','blue bookshelf','blue bookshelf. barely used. Located in Montreal. Message me for details or to arrange a viewing.',900,'Montreal',12,277,31466),
  ('Furniture','grey office desk','grey office desk. barely used. Located in Surrey. Can help with loading.',660,'Surrey',20,249,5922),
  ('Houses for Sale','Charming 3 bedroom near parks','Charming 3 bedroom near parks. New roof, open house this weekend. Located in Montreal. Message me for details or to arrange a viewing.',315000,'Montreal',252,158,2484),
  ('Auto Parts & Tires','All-season tires 225/65R17','All-season tires 225/65R17. Brand new. Located in Brampton. Message me for details or to arrange a viewing.',900,'Brampton',172,300,11430),
  ('Home Services','Electrician, free quotes','Electrician, free quotes. Fully insured. Located in Halifax. Can help with loading.',NULL,'Halifax',288,43,39200),
  ('Furniture','red dining table with 4 chairs','red dining table with 4 chairs. gently used. Located in Quebec City. Open to reasonable offers.',360,'Quebec City',4,8,19076),
  ('Classes & Lessons','Piano lessons for all levels','Piano lessons for all levels. Per hour, at your home. Located in Kitchener. Serious buyers only please.',65,'Kitchener',336,314,21047),
  ('Motorcycles','2011 Kawasaki Ninja 400, 3,000 km','2011 Kawasaki Ninja 400, 3,000 km. New chain and sprockets. Located in Victoria. Open to reasonable offers.',10000,'Victoria',160,360,32851),
  ('Furniture','brown office desk','brown office desk. barely used. Located in Ottawa. Price is firm.',750,'Ottawa',4,121,11196),
  ('Apartments & Condos for Rent','2 bedroom in a quiet building','2 bedroom in a quiet building. Available next month, gym access. Located in Kitchener. Price is firm.',2100,'Kitchener',196,238,36791),
  ('Motorcycles','2018 Yamaha MT-07, 35,000 km','2018 Yamaha MT-07, 35,000 km. Garage kept. Located in Calgary. Smoke-free, pet-free home.',11100,'Calgary',156,27,5320),
  ('Home - Outdoor & Garden','Trampoline 12 ft','Trampoline 12 ft. well kept. Located in Kitchener. Price is firm.',185,'Kitchener',80,308,7404),
  ('Home Services','Handyman, free quotes','Handyman, free quotes. Satisfaction guaranteed. Located in Surrey. Serious buyers only please.',NULL,'Surrey',292,285,2818),
  ('Houses for Rent','Bungalow with large yard','Bungalow with large yard. Available January 1st, pets considered. Located in Brampton. Price is firm.',3450,'Brampton',232,168,37035),
  ('Furniture','blue corner sectional','blue corner sectional. barely used. Located in Halifax. Pickup only, cash or e-transfer.',550,'Halifax',4,400,34635),
  ('Home - Outdoor & Garden','Large outdoor umbrella','Large outdoor umbrella. in good condition. Located in Surrey. Serious buyers only please.',370,'Surrey',72,112,33440),
  ('Auto Parts & Tires','Winter tires set 205/55R16','Winter tires set 205/55R16. Barely used. Located in Hamilton. Price is firm.',760,'Hamilton',180,356,26724),
  ('Tools','8 ft step ladder','8 ft step ladder. in good condition, works perfectly. Located in Halifax. Pickup only, cash or e-transfer.',200,'Halifax',56,213,24140),
  ('Motorcycles','2021 Suzuki SV650, 12,000 km','2021 Suzuki SV650, 12,000 km. New chain and sprockets. Located in London. Price is firm.',5700,'London',156,346,4945),
  ('Apartments & Condos for Rent','1 bedroom with balcony','1 bedroom with balcony. Available next month, newly renovated. Located in Surrey. Message me for details or to arrange a viewing.',1450,'Surrey',212,337,21442),
  ('Cars & Trucks','2010 Ford F-150, 92,000 km','2010 Ford F-150, 92,000 km. white, automatic, recent service. Located in Kitchener. Price is firm.',25200,'Kitchener',120,117,12716),
  ('Classes & Lessons','Yoga classes for beginners','Yoga classes for beginners. Per hour, at your home. Located in Calgary. Serious buyers only please.',20,'Calgary',344,89,3541),
  ('Cars & Trucks','2017 Toyota RAV4 AWD, 46,000 km','2017 Toyota RAV4 AWD, 46,000 km. grey, automatic, recent service. Located in Ottawa. Can help with loading.',27800,'Ottawa',124,348,6968),
  ('Furniture','grey dining table with 4 chairs','grey dining table with 4 chairs. like new. Located in Halifax. Pickup only, cash or e-transfer.',510,'Halifax',4,77,5851),
  ('Furniture','brown coffee table','brown coffee table. in good condition. Located in Mississauga. Price is firm.',280,'Mississauga',8,297,12362),
  ('Tools','Air compressor 6 gallon','Air compressor 6 gallon. in excellent shape, works perfectly. Located in Saskatoon. Pickup only, cash or e-transfer.',560,'Saskatoon',48,266,31356),
  ('Furniture','green bar stools (set of 3)','green bar stools (set of 3). in good condition. Located in Halifax. Open to reasonable offers.',600,'Halifax',8,395,11),
  ('Cars & Trucks','2023 Subaru Outback, 108,000 km','2023 Subaru Outback, 108,000 km. silver, automatic, clean title. Located in Regina. Price is firm.',32300,'Regina',136,225,725),
  ('Electronics','Bluetooth speaker','Bluetooth speaker. well kept, factory reset. Located in Winnipeg. Pickup only, cash or e-transfer.',1115,'Winnipeg',24,71,29352),
  ('Home Services','Electrician, free quotes','Electrician, free quotes. Satisfaction guaranteed. Located in London. Serious buyers only please.',NULL,'London',308,363,34993),
  ('Apartments & Condos for Rent','3 bedroom with balcony','3 bedroom with balcony. Available December 1st, newly renovated. Located in Kitchener. Serious buyers only please.',2350,'Kitchener',200,165,20555),
  ('Home Services','Cleaning service, free quotes','Cleaning service, free quotes. Same-day service. Located in Halifax. Can help with loading.',NULL,'Halifax',300,165,30373),
  ('Houses for Sale','Modern townhouse','Modern townhouse. Updated kitchen, open house this weekend. Located in Toronto. Serious buyers only please.',645000,'Toronto',252,181,9315),
  ('Furniture','grey wardrobe','grey wardrobe. well kept. Located in London. Serious buyers only please.',740,'London',0,137,21800),
  ('Cars & Trucks','2009 Hyundai Elantra, 150,000 km','2009 Hyundai Elantra, 150,000 km. green, automatic, clean title. Located in Surrey. Price is firm.',2500,'Surrey',124,366,35097),
  ('Electronics','Wireless noise-cancelling headphones','Wireless noise-cancelling headphones. well kept, factory reset. Located in Montreal. Serious buyers only please.',1460,'Montreal',44,325,20703),
  ('Auto Parts & Tires','All-weather floor mats','All-weather floor mats. Barely used. Located in Regina. Price is firm.',185,'Regina',172,295,16059),
  ('Auto Parts & Tires','All-weather floor mats','All-weather floor mats. Brand new. Located in Calgary. Price is firm.',345,'Calgary',180,323,3693),
  ('Apartments & Condos for Rent','2 bedroom with balcony','2 bedroom with balcony. Available January 1st, newly renovated. Located in Surrey. Smoke-free, pet-free home.',2100,'Surrey',192,222,1959),
  ('General Labour','Moving crew member needed, weekends','Moving crew member needed, weekends. Experience is an asset but not required. Call or message to apply. Located in Brampton. Can help with loading.',NULL,'Brampton',268,282,22668),
  ('Dogs & Puppies','Beagle puppies, vet checked','Beagle puppies, vet checked. Ready to go in 1 weeks, parents on site. Located in Mississauga. Can help with loading.',1500,'Mississauga',320,351,15136)
)
INSERT INTO ads (user_id, category_id, title, description, price, city, image_url, views, status, created_at)
SELECT u.id, c.id, v.title, v.description, v.price, v.city, img.uri, v.views, 'active', now() - (v.mins * interval '1 minute')
FROM v
JOIN categories c ON c.name = v.category
JOIN img ON img.hue = v.hue
CROSS JOIN (SELECT id FROM users WHERE email = 'demo@example.com') u;

-- Reviews from the buyer on about one ad in six
INSERT INTO reviews (ad_id, user_id, rating, comment)
SELECT a.id, b.id,
       (ARRAY[5, 5, 5, 4, 4, 3])[1 + (a.id % 6)],
       (ARRAY['Exactly as described, great seller.', 'Good condition, quick reply.', 'Fair price, easy pickup.', 'Very friendly and on time.',
              'Better than expected.', 'Fast response, would buy again.', 'Decent, a few scratches.', 'Smooth transaction.'])[1 + (a.id % 8)]
FROM ads a
CROSS JOIN (SELECT id FROM users WHERE email = 'buyer@example.com') b
WHERE a.id % 6 = 0;

COMMIT;

-- ---------------------------------------------------------------------
--  3. Quick check: how many rows were created
-- ---------------------------------------------------------------------
SELECT 'users' AS table_name, count(*) AS total FROM users
UNION ALL SELECT 'categories', count(*) FROM categories
UNION ALL SELECT 'ads', count(*) FROM ads
UNION ALL SELECT 'reviews', count(*) FROM reviews
UNION ALL SELECT 'settings', count(*) FROM settings
UNION ALL SELECT 'kb_articles', count(*) FROM kb_articles;
