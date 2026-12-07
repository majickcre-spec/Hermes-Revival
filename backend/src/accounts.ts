/**
 * Accounts + progress sync — "name + code" sign-in, no email.
 * Each account stores one JSON progress blob (the player's localStorage snapshot).
 * Uses Postgres when DATABASE_URL is set; falls back to in-memory for local dev.
 */
import postgres from 'postgres';
import { randomUUID, scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';

const DATABASE_URL = process.env.DATABASE_URL;
const SECRET = process.env.AUTH_SECRET || 'dev-insecure-secret-change-me';

const sql = DATABASE_URL ? postgres(DATABASE_URL, { max: 5, onnotice: () => {} }) : null;
const mem = { accounts: new Map<string, any>(), progress: new Map<string, any>(), medAccess: new Set<string>() };

export function accountsMode() { return { store: sql ? 'database' : 'memory (accounts reset on every deploy!)', secret: process.env.AUTH_SECRET ? 'set' : 'default' }; }
export async function initAccounts(): Promise<void> {
  if (!sql) {
    console.warn('⚠  No DATABASE_URL set — accounts use an in-memory store (NOT persistent across restarts).');
    return;
  }
  await sql`CREATE TABLE IF NOT EXISTS accounts (
    id text PRIMARY KEY,
    username text UNIQUE NOT NULL,
    display text NOT NULL,
    code_hash text NOT NULL,
    created_at timestamptz DEFAULT now()
  )`;
  await sql`CREATE TABLE IF NOT EXISTS progress (
    account_id text PRIMARY KEY,
    data jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz DEFAULT now()
  )`;
  await sql`CREATE TABLE IF NOT EXISTS med_access (
    username text PRIMARY KEY,
    granted_at timestamptz DEFAULT now()
  )`;
  /* every player (card) belongs to exactly one account: no device can save one person's songs into someone else's account */
  await sql`CREATE TABLE IF NOT EXISTS player_owner (pid text PRIMARY KEY, account_id text NOT NULL, at timestamptz DEFAULT now())`;
  console.log('✓ Accounts tables ready');
}

function hashCode(code: string): string {
  const salt = randomBytes(16).toString('hex');
  const dk = scryptSync(code, salt, 64).toString('hex');
  return salt + ':' + dk;
}
function verifyCode(code: string, stored: string): boolean {
  const [salt, dk] = (stored || '').split(':');
  if (!salt || !dk) return false;
  const d2 = scryptSync(code, salt, 64).toString('hex');
  const a = Buffer.from(dk, 'hex'), b = Buffer.from(d2, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
function sign(id: string): string {
  return id + '.' + createHmac('sha256', SECRET).update(id).digest('hex');
}
export function verifyToken(tok?: string | null): string | null {
  if (!tok) return null;
  const i = tok.lastIndexOf('.');
  if (i < 0) return null;
  const id = tok.slice(0, i), h = tok.slice(i + 1);
  const exp = createHmac('sha256', SECRET).update(id).digest('hex');
  const a = Buffer.from(h), b = Buffer.from(exp);
  return a.length === b.length && timingSafeEqual(a, b) ? id : null;
}

async function findByUsername(uname: string): Promise<any> {
  if (sql) { const r = await sql`SELECT * FROM accounts WHERE username = ${uname} LIMIT 1`; return r[0] || null; }
  for (const a of mem.accounts.values()) if (a.username === uname) return a;
  return null;
}
async function insertAccount(acc: any): Promise<void> {
  if (sql) { await sql`INSERT INTO accounts (id, username, display, code_hash) VALUES (${acc.id}, ${acc.username}, ${acc.display}, ${acc.code_hash})`; return; }
  mem.accounts.set(acc.id, acc);
}
async function getProgress(id: string): Promise<any> {
  if (sql) { const r = await sql`SELECT data, updated_at FROM progress WHERE account_id = ${id} LIMIT 1`; return r[0] || null; }
  return mem.progress.get(id) || null;
}
async function setProgress(id: string, data: any): Promise<void> {
  if (sql) {
    await sql`INSERT INTO progress (account_id, data, updated_at) VALUES (${id}, ${sql.json(data)}, now())
      ON CONFLICT (account_id) DO UPDATE SET data = ${sql.json(data)}, updated_at = now()`;
    return;
  }
  mem.progress.set(id, { data, updated_at: new Date().toISOString() });
}

type Err = { status: number; msg: string };
const err = (status: number, msg: string): Err => ({ status, msg });

export async function register(username: string, code: string) {
  const display = (username || '').trim();
  const uname = display.toLowerCase();
  if (uname.length < 2 || uname.length > 24) throw err(400, 'Name must be 2–24 characters.');
  if (!code || String(code).length < 4) throw err(400, 'Code must be at least 4 characters.');
  if (await findByUsername(uname)) throw err(409, 'That name is taken — try another, or log in.');
  if (adminNames().includes(uname) || headsNames().includes(uname)) throw err(409, 'That name is taken — try another, or log in.'); /* admin + private-page names can't be claimed by a new sign-up */
  const acc = { id: randomUUID(), username: uname, display, code_hash: hashCode(String(code)) };
  await insertAccount(acc);
  return { token: sign(acc.id), username: display };
}
/* rescue only: make a reserved-name account (e.g. star) that normal sign-up refuses */
export async function makeAccount(username: string, code: string): Promise<string> {
  const uname = username.trim().toLowerCase(); const ex = await findByUsername(uname); if (ex) return ex.id;
  if (!code || code.length < 4) throw err(400, 'Code must be at least 4 characters.');
  const acc = { id: randomUUID(), username: uname, display: username.trim(), code_hash: hashCode(code) }; await insertAccount(acc); return acc.id;
}
/* rescue only: set a new sign-in code for an account */
export async function setCode(username: string, code: string): Promise<boolean> {
  const acc = await findByUsername(username.trim().toLowerCase()); if (!acc) return false;
  if (!code || code.length < 4) throw err(400, 'Code must be at least 4 characters.');
  if (sql) await sql`UPDATE accounts SET code_hash = ${hashCode(code)} WHERE id = ${acc.id}`; else acc.code_hash = hashCode(code);
  return true;
}
/* admin: names that look like the one typed (so a mistyped or different account name can be found) */
export async function similarNames(q: string): Promise<string[]> {
  const n = String(q || '').trim().toLowerCase().replace(/[%_\\]/g, ''); if (n.length < 2) return [];
  if (sql) { const r = await sql`SELECT username FROM accounts WHERE username LIKE ${'%' + n + '%'} ORDER BY username LIMIT 10`; return r.map((x: any) => x.username); }
  return [...mem.accounts.values()].map((a: any) => a.username).filter((u: string) => u.includes(n)).slice(0, 10);
}
/* a signed-in person changes their own code (needs the current one) */
export async function changeCode(id: string, oldCode: string, code: string) {
  const acc = sql ? ((await sql`SELECT id, code_hash FROM accounts WHERE id = ${id}`)[0] as any) : null;
  if (!acc) throw err(404, 'Account not found.');
  if (!verifyCode(String(oldCode || ''), acc.code_hash)) throw err(403, 'Your current code is not right.');
  if (!code || String(code).length < 4) throw err(400, 'New code must be at least 4 characters.');
  await sql!`UPDATE accounts SET code_hash = ${hashCode(String(code))} WHERE id = ${id}`; return { ok: true };
}
export async function login(username: string, code: string) {
  const uname = (username || '').trim().toLowerCase();
  const acc = await findByUsername(uname);
  if (!acc || !verifyCode(String(code), acc.code_hash)) throw err(401, 'Wrong name or code.');
  return { token: sign(acc.id), username: acc.display };
}
/* ===== one player = one account ===== */
const PKEY = /^(?:music-|majick-p-)([^-]+)-/;
const jparse = (v: any) => { try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return null; } };
export function pidsOf(data: any): string[] {
  const s = new Set<string>();
  for (const k of Object.keys(data || {})) { const m = PKEY.exec(k); if (m && m[1] !== 'guest') s.add(m[1]); }
  const pl = jparse(data && data['majick-profiles']); if (Array.isArray(pl)) pl.forEach((p: any) => { if (p && p.id) s.add(String(p.id)); });
  return [...s];
}
/* who owns these players; claim = give unowned ones to this account */
export async function owners(id: string, pids: string[], claim: boolean): Promise<{ own: string[]; foreign: string[] } | null> {
  if (!sql) return null;
  const ps = [...new Set(pids.filter((x) => x && x.length <= 40))];
  if (claim && ps.length) await sql`INSERT INTO player_owner (pid, account_id) SELECT unnest(${ps}::text[]), ${id} ON CONFLICT (pid) DO NOTHING`;
  const foreign = ps.length ? (await sql`SELECT pid FROM player_owner WHERE pid = ANY(${ps}::text[]) AND account_id <> ${id}`).map((r: any) => String(r.pid)) : [];
  const own = (await sql`SELECT pid FROM player_owner WHERE account_id = ${id}`).map((r: any) => String(r.pid));
  return { own, foreign };
}
/* drop another account's players from a state blob (their keys, their card, their timestamps) */
export function stripPlayers(data: any, drop: string[]): any {
  if (!drop.length || !data) return data; const D = new Set(drop), out: any = {};
  for (const k of Object.keys(data)) { const m = PKEY.exec(k); if (m && D.has(m[1])) continue; out[k] = data[k]; }
  const wrap = (v: any, orig: any) => (typeof orig === 'string' ? JSON.stringify(v) : v);
  const pl = jparse(out['majick-profiles']); if (Array.isArray(pl)) out['majick-profiles'] = wrap(pl.filter((p: any) => !(p && D.has(String(p.id)))), out['majick-profiles']);
  const kt = jparse(out['majick-kts']); if (kt && typeof kt === 'object') { for (const k of Object.keys(kt)) { const m = PKEY.exec(k); if (m && D.has(m[1])) delete kt[k]; } out['majick-kts'] = wrap(kt, out['majick-kts']); }
  const a = jparse(out['majick-active']); if (a && D.has(String(a))) delete out['majick-active'];
  return out;
}
export async function loadState(id: string, ask: string[] = []) {
  const p = await getProgress(id); let data = p?.data || {};
  const o = await owners(id, ask.concat(pidsOf(data)), false);
  if (o && o.foreign.length) data = stripPlayers(data, o.foreign);
  return { data, updated_at: p?.updated_at || null, own: o ? o.own : null, foreign: o ? o.foreign.filter((x) => ask.includes(x)) : [] };
}
export async function saveState(id: string, data: any) {
  data = data || {}; let dropped: string[] = [];
  const o = await owners(id, pidsOf(data), true);
  if (o && o.foreign.length) { dropped = o.foreign; data = stripPlayers(data, o.foreign); }
  await setProgress(id, data);
  return { ok: true, updated_at: new Date().toISOString(), own: o ? o.own : null, dropped, saved: data };
}

/* research admin: accounts named in ADMIN_USERS (default "travis") */
export function adminNames(): string[] { return String(process.env.ADMIN_USERS || 'travis').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean); }
/* Heads of Things (private study pages): only these accounts, default Travis + Star */
export function headsNames(): string[] { return String(process.env.HEADS_USERS || 'travis,star').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean); }
export async function accountName(id: string): Promise<string | null> {
  try {
    let u: any = null;
    if (sql) { const r = await sql`SELECT username FROM accounts WHERE id = ${id} LIMIT 1`; u = r[0]; }
    else for (const acc of mem.accounts.values()) if (acc.id === id) u = acc;
    return u ? String(u.username).toLowerCase() : null;
  } catch { return null; }
}
export async function canHeads(id: string): Promise<boolean> { const n = await accountName(id); return !!n && headsNames().includes(n); }
/* Meditation is locked: open to the admin, the Heads accounts (Travis, Star) and anyone the admin grants by name */
export async function medGranted(): Promise<string[]> {
  if (sql) { const r = await sql`SELECT username FROM med_access ORDER BY username`; return r.map((x: any) => String(x.username)); }
  return [...mem.medAccess].sort();
}
export async function setMedAccess(username: string, on: boolean): Promise<string[]> {
  const u = String(username || '').trim().toLowerCase();
  if (u.length < 2 || u.length > 24) throw err(400, 'Name must be 2–24 characters.');
  if (on && !(await findByUsername(u))) throw err(404, 'No account with that name yet — ask them to sign up first.');
  if (sql) { if (on) await sql`INSERT INTO med_access (username) VALUES (${u}) ON CONFLICT DO NOTHING`; else await sql`DELETE FROM med_access WHERE username = ${u}`; }
  else { if (on) mem.medAccess.add(u); else mem.medAccess.delete(u); }
  return medGranted();
}
export async function canMeditate(id: string): Promise<boolean> {
  const n = await accountName(id); if (!n) return false;
  if (adminNames().includes(n) || headsNames().includes(n)) return true;
  return (await medGranted()).includes(n);
}
export async function accountCount(): Promise<number> {
  if (sql) { const r = await sql`SELECT count(*)::int AS n FROM accounts`; return Number(r[0]?.n || 0); }
  return mem.accounts.size;
}
export async function isAdmin(id: string): Promise<boolean> {
  try {
    let u: any = null;
    if (sql) { const r = await sql`SELECT username FROM accounts WHERE id = ${id} LIMIT 1`; u = r[0]; }
    else for (const acc of mem.accounts.values()) if (acc.id === id) u = acc;
    return !!u && adminNames().includes(String(u.username).toLowerCase());
  } catch { return false; }
}

/* admin rescue: find a song anywhere in the saved progress of every account (by title or any lyric line) */
export async function findSongs(q: string) {
  const needle = String(q || '').trim().toLowerCase(); if (needle.length < 3) return [];
  const rows: any[] = [];
  if (sql) { const r = await sql`SELECT a.username, p.updated_at, p.data FROM progress p JOIN accounts a ON a.id = p.account_id WHERE lower(p.data::text) LIKE ${'%' + needle.replace(/[%_\\]/g, '') + '%'}`; rows.push(...r); }
  else for (const [id, v] of mem.progress.entries()) { const acc = [...mem.accounts.values()].find((x: any) => x.id === id); rows.push({ username: acc ? acc.username : id, updated_at: v.updated_at, data: v.data }); }
  const out: any[] = [];
  for (const row of rows) {
    const data = row.data || {};
    for (const key of Object.keys(data)) {
      if (!/mjk-sw$/.test(key) && !/llsong|lyric/i.test(key)) continue;
      let v: any = data[key]; try { if (typeof v === 'string') v = JSON.parse(v); } catch { continue; }
      const songs: any[] = v && Array.isArray(v.songs) ? v.songs : v && Array.isArray(v.sections) ? [v] : [];
      for (const sg of songs) { const txt = JSON.stringify(sg).toLowerCase(); if (txt.includes(needle)) out.push({ username: row.username, key, updated_at: row.updated_at, title: sg.title || '', at: sg.at || 0, song: sg }); }
    }
  }
  out.sort((a, b) => (b.at || 0) - (a.at || 0));
  return out.slice(0, 20);
}
