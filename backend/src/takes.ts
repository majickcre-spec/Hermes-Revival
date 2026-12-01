/**
 * Voice-take backup + song vault.
 * - takes: each recorded take (audio file) per account, so a cleared phone gets them back on sign-in.
 * - song_vault: the newest copy of every song an account ever saved; never deleted by a sync.
 * Postgres when DATABASE_URL is set; in-memory for local dev/tests.
 */
import postgres from 'postgres';
import { createHash } from 'crypto';
const DATABASE_URL = process.env.DATABASE_URL;
const sql = DATABASE_URL ? postgres(DATABASE_URL, { max: 3, onnotice: () => {} }) : null;
const mem = { takes: new Map<string, { mime: string; data: Buffer; at: number }>(), vault: new Map<string, any>(), versions: [] as any[] };
export const TAKE_MAX = 40 * 1024 * 1024;           // one take
const ACCOUNT_MAX = 3 * 1024 * 1024 * 1024;          // all takes of one account

export async function initTakes(): Promise<void> {
  if (!sql) return;
  await sql`CREATE TABLE IF NOT EXISTS takes (account_id text NOT NULL, key text NOT NULL, mime text NOT NULL DEFAULT 'audio/wav', size int NOT NULL, data bytea NOT NULL, updated_at timestamptz DEFAULT now(), PRIMARY KEY (account_id, key))`;
  await sql`CREATE TABLE IF NOT EXISTS song_vault (account_id text NOT NULL, song_id text NOT NULL, title text, at bigint NOT NULL DEFAULT 0, song jsonb NOT NULL, updated_at timestamptz DEFAULT now(), PRIMARY KEY (account_id, song_id))`;
  /* every different version of every song, append-only: a sync, an empty copy or a mistake can never erase an earlier version */
  await sql`CREATE TABLE IF NOT EXISTS song_versions (id bigserial PRIMARY KEY, account_id text NOT NULL, song_id text NOT NULL, title text, at bigint NOT NULL DEFAULT 0, lines int NOT NULL DEFAULT 0, hash text NOT NULL, song jsonb NOT NULL, created_at timestamptz DEFAULT now())`;
  await sql`CREATE UNIQUE INDEX IF NOT EXISTS song_versions_uniq ON song_versions (account_id, song_id, hash)`;
  await sql`CREATE INDEX IF NOT EXISTS song_versions_acc ON song_versions (account_id, song_id, created_at DESC)`;
  console.log('✓ Take backup + song vault + song history ready');
}
const okKey = (k: string) => typeof k === 'string' && k.length > 0 && k.length < 300 && !/[\/\\\x00-\x1f]/.test(k);
export async function listTakes(acc: string) {
  if (sql) return (await sql`SELECT key, size FROM takes WHERE account_id = ${acc}`).map((r: any) => ({ key: r.key, size: r.size }));
  return [...mem.takes.keys()].filter((k) => k.startsWith(acc + '|')).map((k) => ({ key: k.slice(acc.length + 1), size: mem.takes.get(k)!.data.length }));
}
export async function getTake(acc: string, key: string) {
  if (!okKey(key)) return null;
  if (sql) { const r = await sql`SELECT mime, data FROM takes WHERE account_id = ${acc} AND key = ${key} LIMIT 1`; return r[0] ? { mime: r[0].mime, data: Buffer.from(r[0].data) } : null; }
  const t = mem.takes.get(acc + '|' + key); return t ? { mime: t.mime, data: t.data } : null;
}
export async function putTake(acc: string, key: string, mime: string, data: Buffer) {
  if (!okKey(key)) throw { status: 400, msg: 'Bad take name.' };
  if (!data || !data.length) throw { status: 400, msg: 'Empty take.' };
  if (data.length > TAKE_MAX) throw { status: 413, msg: 'Take too big.' };
  const m = /^audio\/[\w.+-]+$/.test(mime || '') ? mime : 'audio/wav';
  if (sql) {
    const u = await sql`SELECT COALESCE(SUM(size),0)::bigint AS n FROM takes WHERE account_id = ${acc} AND key <> ${key}`;
    if (Number(u[0].n) + data.length > ACCOUNT_MAX) throw { status: 413, msg: 'Take backup is full.' };
    await sql`INSERT INTO takes (account_id, key, mime, size, data, updated_at) VALUES (${acc}, ${key}, ${m}, ${data.length}, ${data}, now())
      ON CONFLICT (account_id, key) DO UPDATE SET mime = ${m}, size = ${data.length}, data = ${data}, updated_at = now()`;
  } else mem.takes.set(acc + '|' + key, { mime: m, data, at: Date.now() });
  return { ok: true, size: data.length };
}
/* keep the newest copy of every song in every Lyric Lab save; sync merges can't erase these */
export async function vaultSongs(acc: string, data: any) {
  try {
    for (const k of Object.keys(data || {})) {
      if (!/mjk-sw$/.test(k)) continue;
      let v: any = data[k]; try { if (typeof v === 'string') v = JSON.parse(v); } catch { continue; }
      for (const sg of (v && Array.isArray(v.songs) ? v.songs : [])) {
        if (!sg || !sg.id || !Array.isArray(sg.sections)) continue;
        const words = (sg.sections || []).map((x: any) => ((x && x.lines) || []).map((l: any) => (l && l.t) || '').join(' ')).join(' ').replace(/[^a-z]/gi, '').length; if (words < 4) continue;   // skip songs with no lyrics (only their lines count, not the song's structure)
        const at = Number(sg.at) || 0;
        await keepVersion(acc, sg, at);
        if (sql) await sql`INSERT INTO song_vault (account_id, song_id, title, at, song, updated_at) VALUES (${acc}, ${String(sg.id)}, ${String(sg.title || '')}, ${at}, ${sql.json(sg)}, now())
          ON CONFLICT (account_id, song_id) DO UPDATE SET title = EXCLUDED.title, at = EXCLUDED.at, song = EXCLUDED.song, updated_at = now() WHERE song_vault.at <= EXCLUDED.at`;
        else { const id = acc + '|' + sg.id, o = mem.vault.get(id); if (!o || (o.at || 0) <= at) mem.vault.set(id, { acc, title: sg.title || '', at, song: sg }); }
      }
    }
  } catch (e) { console.error('vault failed', e); }
}
const songLines = (sg: any) => (sg.sections || []).reduce((n: number, x: any) => n + ((x && x.lines) || []).filter((l: any) => l && typeof l.t === 'string' && l.t.trim()).length, 0);
/* the words and melody of a song (not its timestamp): two saves with the same content are one version */
const songHash = (sg: any) => { const c = Object.assign({}, sg); delete c.at; return createHash('sha1').update(JSON.stringify(c)).digest('hex'); };
async function keepVersion(acc: string, sg: any, at: number) {
  try {
    const h = songHash(sg), n = songLines(sg), id = String(sg.id);
    if (sql) await sql`INSERT INTO song_versions (account_id, song_id, title, at, lines, hash, song) VALUES (${acc}, ${id}, ${String(sg.title || '')}, ${at}, ${n}, ${h}, ${sql.json(sg)}) ON CONFLICT (account_id, song_id, hash) DO NOTHING`;
    else if (!mem.versions.some((v) => v.acc === acc && v.song_id === id && v.hash === h)) mem.versions.push({ acc, song_id: id, title: sg.title || '', at, lines: n, hash: h, song: JSON.parse(JSON.stringify(sg)), created_at: new Date().toISOString() });
  } catch (e) { console.error('version failed', e); }
}
/* search song history: one account (acc) or every account (acc = null, admin); newest first, the fullest version of each song id on top */
export async function versionsFind(needle: string, acc: string | null) {
  const n = String(needle || '').trim().toLowerCase(); if (n.length < 3) return [];
  const like = '%' + n.replace(/[%_\\]/g, '') + '%';
  let rows: any[] = [];
  if (sql) rows = acc ? await sql`SELECT a.username, v.song_id, v.title, v.at, v.lines, v.song, v.created_at FROM song_versions v JOIN accounts a ON a.id = v.account_id WHERE v.account_id = ${acc} AND lower(v.song::text) LIKE ${like} ORDER BY v.created_at DESC LIMIT 60`
    : await sql`SELECT a.username, v.song_id, v.title, v.at, v.lines, v.song, v.created_at FROM song_versions v JOIN accounts a ON a.id = v.account_id WHERE lower(v.song::text) LIKE ${like} ORDER BY v.created_at DESC LIMIT 60`;
  else rows = mem.versions.filter((v) => (!acc || v.acc === acc) && JSON.stringify(v.song).toLowerCase().includes(n)).map((v) => ({ username: v.acc, ...v })).reverse();
  return rows.map((r: any) => ({ username: r.username, key: 'history', title: r.title, at: Number(r.at), lines: r.lines, saved: r.created_at, song: r.song }));
}
export async function vaultFind(needle: string) {
  const n = String(needle || '').trim().toLowerCase(); if (n.length < 3) return [];
  if (sql) return (await sql`SELECT a.username, v.title, v.at, v.song, v.updated_at FROM song_vault v JOIN accounts a ON a.id = v.account_id WHERE lower(v.song::text) LIKE ${'%' + n.replace(/[%_\\]/g, '') + '%'} ORDER BY v.at DESC LIMIT 20`).map((r: any) => ({ username: r.username, key: 'vault', updated_at: r.updated_at, title: r.title, at: Number(r.at), song: r.song }));
  return [...mem.vault.values()].filter((v) => JSON.stringify(v.song).toLowerCase().includes(n)).map((v) => ({ username: v.acc, key: 'vault', title: v.title, at: v.at, song: v.song }));
}
