/**
 * Voice-take backup + song vault.
 * - takes: each recorded take (audio file) per account, so a cleared phone gets them back on sign-in.
 * - song_vault: the newest copy of every song an account ever saved; never deleted by a sync.
 * Postgres when DATABASE_URL is set; in-memory for local dev/tests.
 */
import postgres from 'postgres';
const DATABASE_URL = process.env.DATABASE_URL;
const sql = DATABASE_URL ? postgres(DATABASE_URL, { max: 3, onnotice: () => {} }) : null;
const mem = { takes: new Map<string, { mime: string; data: Buffer; at: number }>(), vault: new Map<string, any>() };
export const TAKE_MAX = 40 * 1024 * 1024;           // one take
const ACCOUNT_MAX = 3 * 1024 * 1024 * 1024;          // all takes of one account

export async function initTakes(): Promise<void> {
  if (!sql) return;
  await sql`CREATE TABLE IF NOT EXISTS takes (account_id text NOT NULL, key text NOT NULL, mime text NOT NULL DEFAULT 'audio/wav', size int NOT NULL, data bytea NOT NULL, updated_at timestamptz DEFAULT now(), PRIMARY KEY (account_id, key))`;
  await sql`CREATE TABLE IF NOT EXISTS song_vault (account_id text NOT NULL, song_id text NOT NULL, title text, at bigint NOT NULL DEFAULT 0, song jsonb NOT NULL, updated_at timestamptz DEFAULT now(), PRIMARY KEY (account_id, song_id))`;
  console.log('✓ Take backup + song vault ready');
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
        const words = JSON.stringify(sg.sections).replace(/[^a-z]/gi, '').length; if (words < 4) continue;   // skip blank songs
        const at = Number(sg.at) || 0;
        if (sql) await sql`INSERT INTO song_vault (account_id, song_id, title, at, song, updated_at) VALUES (${acc}, ${String(sg.id)}, ${String(sg.title || '')}, ${at}, ${sql.json(sg)}, now())
          ON CONFLICT (account_id, song_id) DO UPDATE SET title = EXCLUDED.title, at = EXCLUDED.at, song = EXCLUDED.song, updated_at = now() WHERE song_vault.at <= EXCLUDED.at`;
        else { const id = acc + '|' + sg.id, o = mem.vault.get(id); if (!o || (o.at || 0) <= at) mem.vault.set(id, { acc, title: sg.title || '', at, song: sg }); }
      }
    }
  } catch (e) { console.error('vault failed', e); }
}
export async function vaultFind(needle: string) {
  const n = String(needle || '').trim().toLowerCase(); if (n.length < 3) return [];
  if (sql) return (await sql`SELECT a.username, v.title, v.at, v.song, v.updated_at FROM song_vault v JOIN accounts a ON a.id = v.account_id WHERE lower(v.song::text) LIKE ${'%' + n.replace(/[%_\\]/g, '') + '%'} ORDER BY v.at DESC LIMIT 20`).map((r: any) => ({ username: r.username, key: 'vault', updated_at: r.updated_at, title: r.title, at: Number(r.at), song: r.song }));
  return [...mem.vault.values()].filter((v) => JSON.stringify(v.song).toLowerCase().includes(n)).map((v) => ({ username: v.acc, key: 'vault', title: v.title, at: v.at, song: v.song }));
}
