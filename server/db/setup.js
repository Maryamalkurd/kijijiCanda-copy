import pg from 'pg';
import fs from 'node:fs';

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
try {
  await db.connect();
  const { rows: [d] } = await db.query('SELECT current_database() AS name');
  await db.query(fs.readFileSync(new URL('./database.sql', import.meta.url), 'utf8'));
  const { rows: [c] } = await db.query(
    'SELECT (SELECT count(*) FROM categories)::int AS categories, (SELECT count(*) FROM users)::int AS users, (SELECT count(*) FROM ads)::int AS ads');
  console.log(`Database "${d.name}" is ready: ${c.categories} categories, ${c.users} users, ${c.ads} ads.`);
} catch (e) {
  console.error('Database setup failed:', e.message);
  process.exitCode = 1;
} finally { await db.end().catch(() => {}); }