// One tool for the database:
//   npm run db:setup    builds everything from database.sql (DELETES the app's tables first, then verifies the result)
//   npm run db:check    compares the live database with database.sql (read-only, changes nothing)
// database.sql is the single source of truth: the checker reads the expected tables, columns and indexes from it.
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const SQL_FILE = new URL('./database.sql', import.meta.url);
const AD_STATUS = ['pending', 'active', 'rejected', 'reserved', 'sold', 'removed'];
const ORDER_STATUS = ['unpaid', 'pending', 'confirmed', 'completed', 'cancelled'];

// ---- reading database.sql ----
// Remove comments and the text inside quotes, so only the structure is left
export function stripSql(sql) {
  sql = sql.replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "''"); // $kb$ ... $kb$ blocks
  let out = '', i = 0;
  while (i < sql.length) {
    if (sql[i] === "'") { // a quoted string; '' inside it is an escaped quote
      i++;
      while (i < sql.length && !(sql[i] === "'" && sql[i + 1] !== "'")) i += sql[i] === "'" ? 2 : 1;
      i++; out += "''"; continue;
    }
    if (sql[i] === '-' && sql[i + 1] === '-') { while (i < sql.length && sql[i] !== '\n') i++; continue; }
    out += sql[i++];
  }
  return out;
}

// What database.sql creates: { tables: { name: [columns] }, indexes: [names], foreignKeys: { name: count } }
export function parseSql(sql) {
  const body = stripSql(sql), tables = {}, foreignKeys = {};
  for (const m of body.matchAll(/CREATE TABLE (\w+) \(/g)) {
    const start = m.index + m[0].length;
    let i = start, depth = 1;
    while (depth && i < body.length) { const c = body[i++]; if (c === '(') depth++; else if (c === ')') depth--; }
    const block = body.slice(start, i - 1);
    const parts = []; let d = 0, cur = '';
    for (const c of block) { // split at commas that are not inside brackets
      if (c === '(') d++; else if (c === ')') d--;
      if (c === ',' && d === 0) { parts.push(cur); cur = ''; } else cur += c;
    }
    if (cur.trim()) parts.push(cur);
    tables[m[1]] = parts.map((p) => p.trim().split(/\s+/)[0]).filter((w) => w && !/^(PRIMARY|UNIQUE|FOREIGN|CONSTRAINT|CHECK)$/i.test(w));
    foreignKeys[m[1]] = (block.match(/REFERENCES/g) || []).length;
  }
  const indexes = [...body.matchAll(/CREATE (?:UNIQUE )?INDEX (\w+)/g)].map((m) => m[1]);
  return { tables, indexes, foreignKeys };
}

// ---- check: is the live database built the way database.sql says? ----
export async function check(db, sql = fs.readFileSync(SQL_FILE, 'utf8')) {
  const want = parseSql(sql);
  const out = []; // { level: 'ok' | 'warn' | 'error', text }
  const add = (level, text) => out.push({ level, text });
  const q = async (text) => (await db.query(text)).rows;

  add('ok', `Connected to database "${(await q('SELECT current_database() AS name'))[0].name}"`);

  const have = {}; // 1. tables and columns
  for (const r of await q("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'"))
    (have[r.table_name] ||= new Set()).add(r.column_name);
  for (const [table, cols] of Object.entries(want.tables)) {
    if (!have[table]) { add('error', `Table "${table}" is missing`); continue; }
    const missing = cols.filter((c) => !have[table].has(c));
    const extra = [...have[table]].filter((c) => !cols.includes(c));
    if (missing.length) add('error', `Table "${table}" is missing column(s): ${missing.join(', ')}`);
    else add('ok', `Table "${table}" has all ${cols.length} columns`);
    if (extra.length) add('warn', `Table "${table}" has extra column(s) not in database.sql: ${extra.join(', ')}`);
  }
  for (const t of Object.keys(have)) if (!want.tables[t]) add('warn', `Extra table "${t}" is not in database.sql`);

  const idx = new Set((await q("SELECT indexname FROM pg_indexes WHERE schemaname = 'public'")).map((r) => r.indexname)); // 2. indexes
  const noIdx = want.indexes.filter((i) => !idx.has(i));
  add(noIdx.length ? 'warn' : 'ok', noIdx.length ? `Missing index(es): ${noIdx.join(', ')} (search and lists will be slower)` : `All ${want.indexes.length} indexes exist`);

  const fk = Object.fromEntries((await q( // 3. foreign keys keep the data consistent
    "SELECT conrelid::regclass::text AS t, count(*)::int AS n FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace GROUP BY 1")).map((r) => [r.t, r.n]));
  let fkProblems = 0;
  for (const [t, n] of Object.entries(want.foreignKeys))
    if (n && have[t] && (fk[t] || 0) < n) { fkProblems++; add('error', `Table "${t}" has ${fk[t] || 0} foreign key(s), expected ${n}`); }
  if (!fkProblems) add('ok', 'Foreign keys are in place');

  if (Object.keys(want.tables).every((t) => have[t])) { // 4. data the app needs
    const [c] = await q('SELECT (SELECT count(*) FROM categories)::int AS categories, (SELECT count(*) FROM kb_articles)::int AS kb, (SELECT count(*) FROM users)::int AS users, (SELECT count(*) FROM ads)::int AS ads');
    add(c.categories > 0 ? 'ok' : 'error', `${c.categories} categories (the site needs at least one)`);
    add(c.kb > 0 ? 'ok' : 'warn', `${c.kb} help articles for the assistant`);
    add('ok', `${c.users} users, ${c.ads} ads`);
    const keys = (await q('SELECT key FROM settings')).map((r) => r.key);
    for (const k of ['fee_percent', 'require_ad_approval']) add(keys.includes(k) ? 'ok' : 'warn', keys.includes(k) ? `Setting "${k}" exists` : `Setting "${k}" is missing (the default is used)`);
    const badAd = (await q('SELECT DISTINCT status FROM ads')).map((r) => r.status).filter((s) => !AD_STATUS.includes(s));
    const badOrder = (await q('SELECT DISTINCT status FROM orders')).map((r) => r.status).filter((s) => !ORDER_STATUS.includes(s));
    if (badAd.length) add('warn', `Unknown ad status value(s): ${badAd.join(', ')}`);
    if (badOrder.length) add('warn', `Unknown order status value(s): ${badOrder.join(', ')}`);
  } else add('warn', 'Row checks skipped because tables are missing');
  return out;
}

// ---- setup: run database.sql (it drops and recreates the app's tables, then adds the sample data) ----
export async function setup(db, sql = fs.readFileSync(SQL_FILE, 'utf8')) {
  const { rows: [d] } = await db.query('SELECT current_database() AS name');
  await db.query(sql);
  const { rows: [c] } = await db.query('SELECT (SELECT count(*) FROM categories)::int AS categories, (SELECT count(*) FROM users)::int AS users, (SELECT count(*) FROM ads)::int AS ads');
  return { name: d.name, ...c };
}

// ---- command line ----
const show = (out) => {
  const mark = { ok: '  ok  ', warn: ' warn ', error: ' FAIL ' };
  for (const o of out) console.log(`[${mark[o.level]}] ${o.text}`);
  return { errors: out.filter((o) => o.level === 'error').length, warns: out.filter((o) => o.level === 'warn').length };
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cmd = process.argv[2];
  if (!['setup', 'check'].includes(cmd)) {
    console.log('Usage:  node db/manage.js setup   (build the database from database.sql, deletes the app\'s data)\n        node db/manage.js check   (compare the database with database.sql, read-only)');
    process.exit(1);
  }
  if (cmd === 'setup' && process.env.NODE_ENV === 'production' && !(process.argv.includes('--force') || process.env.FORCE === '1')) {
    console.error('Refusing to wipe a production database. If you are sure, run with --force (or set FORCE=1).');
    process.exit(1);
  }
  const { default: pg } = await import('pg');
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  try {
    await db.connect();
    if (cmd === 'setup') {
      const r = await setup(db);
      console.log(`Database "${r.name}" is ready: ${r.categories} categories, ${r.users} users, ${r.ads} ads.`);
      if (r.users) console.log('Demo logins: demo@example.com / password123 (seller), buyer@example.com / password123 (buyer)');
      const { errors } = show((await check(db)).filter((o) => o.level !== 'ok')); // setup double-checks itself: only problems are printed
      console.log(errors ? '\nThe structure check found problems (see above).' : '\nStructure check passed.');
      process.exitCode = errors ? 1 : 0;
    } else {
      const { errors, warns } = show(await check(db));
      console.log(errors ? `\n${errors} problem(s) found. Run "npm run db:setup" (wipes data) or import database.sql to fix them.`
        : warns ? `\nStructure is fine, with ${warns} warning(s).` : '\nThe database matches database.sql.');
      process.exitCode = errors ? 1 : 0;
    }
  } catch (e) {
    console.error(`Database ${cmd} failed:`, e.message);
    process.exitCode = 1;
  } finally { await db.end().catch(() => {}); }
}
