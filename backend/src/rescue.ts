/**
 * Read-only rescue view for finding lost songs. Off unless RESCUE_KEY is set in the backend's variables,
 * and every call must send that key (header x-rescue-key or ?key=). Nothing here changes or deletes data.
 */
import type { Express, Request, Response } from 'express';
import postgres from 'postgres';
import { accountsMode, findSongs } from './accounts.js';
import { vaultFind, versionsFind } from './takes.js';
const DATABASE_URL = process.env.DATABASE_URL;
const sql = DATABASE_URL ? postgres(DATABASE_URL, { max: 2, onnotice: () => {} }) : null;
const ok = (req: Request) => { const k = process.env.RESCUE_KEY || ''; const got = String(req.headers['x-rescue-key'] || req.query.key || ''); return k.length >= 8 && got === k; };
const jp = (v: any) => { try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return null; } };
const lines = (sg: any) => (sg && sg.sections || []).reduce((n: number, x: any) => n + ((x && x.lines) || []).filter((l: any) => l && typeof l.t === 'string' && l.t.trim()).length, 0);
export function rescueRoutes(app: Express) {
  app.get('/api/rescue/overview', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).json({ error: 'Not found' }); return; }
    try {
      const out: any = { mode: accountsMode(), now: new Date().toISOString(), accounts: [] };
      if (!sql) { res.json(out); return; }
      const accs = await sql`SELECT a.username, a.created_at, p.updated_at, length(p.data::text) AS bytes, p.data FROM accounts a LEFT JOIN progress p ON p.account_id = a.id ORDER BY p.updated_at DESC NULLS LAST`;
      for (const r of accs as any[]) {
        const d = r.data || {}, players = jp(d['majick-profiles']) || [], lists: any[] = [];
        for (const k of Object.keys(d)) {
          if (!/mjk-sw$/.test(k)) continue; const v = jp(d[k]); if (!v || !Array.isArray(v.songs)) continue;
          lists.push({ key: k, deleted: Object.keys(v.del || {}).length, songs: v.songs.map((s: any) => ({ id: s.id, title: s.title || '', lines: lines(s), at: s.at ? new Date(Number(s.at)).toISOString() : null })) });
        }
        out.accounts.push({ username: r.username, created: r.created_at, lastSave: r.updated_at, bytes: Number(r.bytes || 0), active: jp(d['majick-active']), players: players.map((p: any) => ({ id: p.id, name: p.name })), lists });
      }
      try { out.vault = Number((await sql`SELECT count(*)::int AS n FROM song_vault`)[0].n); out.history = Number((await sql`SELECT count(*)::int AS n FROM song_versions`)[0].n); } catch (e: any) { out.vaultErr = String(e && e.message); }
      res.json(out);
    } catch (e: any) { res.status(500).json({ error: String(e && e.message || e) }); }
  });
  /* plain text: every copy of songs whose title or words match q, which account and player card it's under, and its lyrics */
  app.get('/api/rescue/text', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).send('Not found'); return; }
    try {
      const q = String(req.query.q || '').trim().toLowerCase(); if (q.length < 2 || !sql) { res.type('text/plain').send('Type ?q= with 2+ letters.'); return; }
      const rows = await sql`SELECT a.username, p.data FROM accounts a JOIN progress p ON p.account_id = a.id`;
      let out = '';
      for (const r of rows as any[]) {
        const d = r.data || {}, names: any = {}; (jp(d['majick-profiles']) || []).forEach((p: any) => { names[p.id] = p.name; });
        for (const k of Object.keys(d)) {
          const m = /^music-([^-]+)-set:mjk-sw$/.exec(k); if (!m) continue; const v = jp(d[k]); if (!v || !Array.isArray(v.songs)) continue;
          for (const sg of v.songs) {
            const txt = ((sg.title || '') + ' ' + JSON.stringify(sg.sections || [])).toLowerCase(); if (!txt.includes(q)) continue;
            const byId: any = {}; (sg.sections || []).forEach((x: any) => { byId[x.id] = x; });
            out += '==== ' + (sg.title || 'Untitled') + '  ·  account ' + r.username + '  ·  card "' + (names[m[1]] || m[1]) + '"  ·  changed ' + (sg.at ? new Date(Number(sg.at)).toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }) : '?') + '\n';
            const count: any = {};
            for (const x of sg.sections || []) { count[x.tag] = (count[x.tag] || 0) + 1; const src = x.same ? byId[x.same] : x; out += '\n[' + x.tag + (count[x.tag] > 1 ? ' ' + count[x.tag] : '') + (x.same ? ' (same as before)' : '') + ']\n'; for (const l of ((src && src.lines) || [])) if (l && l.t && l.t.trim()) out += l.t + '\n'; }
            out += '\n';
          }
        }
      }
      res.type('text/plain; charset=utf-8').send(out || 'No song matches "' + q + '".');
    } catch (e: any) { res.status(500).send(String(e && e.message || e)); }
  });
  /* voice takes the server holds for any account: list (?q= part of the key) and play one (?k=) */
  app.get('/api/rescue/takes', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).send('Not found'); return; }
    try {
      if (!sql) { res.json({ takes: [] }); return; }
      const k = String(req.query.k || ''), u = String(req.query.u || '');
      if (k && u) { const r = await sql`SELECT t.mime, t.data FROM takes t JOIN accounts a ON a.id = t.account_id WHERE a.username = ${u} AND t.key = ${k} LIMIT 1`; if (!r[0]) { res.status(404).send('No such take'); return; } res.type(r[0].mime || 'audio/wav').send(Buffer.from(r[0].data)); return; }
      const q = '%' + String(req.query.q || '').replace(/[%_\\]/g, '') + '%';
      const rows = await sql`SELECT a.username, t.key, t.size, t.updated_at FROM takes t JOIN accounts a ON a.id = t.account_id WHERE t.key LIKE ${q} ORDER BY t.updated_at DESC LIMIT 200`;
      res.json({ takes: rows });
    } catch (e: any) { res.status(500).send(String(e && e.message || e)); }
  });
  /* does Postgres still hold the old row versions (not yet cleaned up)? */
  app.get('/api/rescue/vacuum', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).send('Not found'); return; }
    try { if (!sql) { res.json({}); return; } res.json({ tables: await sql`SELECT relname, n_live_tup, n_dead_tup, last_vacuum, last_autovacuum, n_tup_upd FROM pg_stat_user_tables ORDER BY relname` }); }
    catch (e: any) { res.status(500).send(String(e && e.message || e)); }
  });
  /* HOLD: stop Postgres from cleaning out old row versions of these tables (they may still hold lost songs) */
  app.get('/api/rescue/hold', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).send('Not found'); return; }
    const out: any = {};
    for (const t of ['progress', 'song_vault', 'takes']) {
      try { await sql!.unsafe(`ALTER TABLE ${t} SET (autovacuum_enabled = false, toast.autovacuum_enabled = false)`); out[t] = 'held'; } catch (e: any) { out[t] = String(e && e.message); }
    }
    res.json(out);
  });
  /* read old (replaced) row versions still on disk: progress / song_vault, matching q; returns the readable text around each match */
  app.get('/api/rescue/dead', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).send('Not found'); return; }
    const t = String(req.query.t || 'song_vault'), q = String(req.query.q || 'erlin').toLowerCase(), col = t === 'progress' ? 'data' : 'song';
    if (!['progress', 'song_vault'].includes(t)) { res.status(400).send('t must be progress or song_vault'); return; }
    const out: any = { table: t, q, hits: [], errors: [] };
    try {
      try { await sql!.unsafe('CREATE EXTENSION IF NOT EXISTS pageinspect'); } catch (e: any) { out.errors.push('pageinspect: ' + e.message); }
      const n = Number((await sql!.unsafe(`SELECT (pg_relation_size('${t}') / 8192)::int AS n`))[0].n);
      const attno = Number((await sql!.unsafe(`SELECT attnum FROM pg_attribute WHERE attrelid = '${t}'::regclass AND attname = '${col}'`))[0].attnum);
      out.pages = n; const seen = new Set<string>();
      for (let b = 0; b < n; b++) {
        let rows: any[] = [];
        try { rows = await sql!.unsafe(`SELECT lp, t_xmin::text AS xmin, t_xmax::text AS xmax, t_attrs[${attno}] AS v FROM heap_page_item_attrs(get_raw_page('${t}', ${b}), '${t}'::regclass, true)`); }
        catch (e: any) { out.errors.push('page ' + b + ': ' + e.message); try { rows = await sql!.unsafe(`SELECT lp, t_xmin::text AS xmin, t_xmax::text AS xmax, t_attrs[${attno}] AS v FROM heap_page_item_attrs(get_raw_page('${t}', ${b}), '${t}'::regclass, false)`); } catch (e2: any) { out.errors.push('page ' + b + ' raw: ' + e2.message); continue; } }
        for (const r of rows) {
          if (!r.v) continue; const txt = Buffer.from(r.v).toString('latin1'), low = txt.toLowerCase(); let i = low.indexOf(q); if (i < 0) continue;
          const wins: string[] = []; while (i >= 0 && wins.length < 6) { const w = Buffer.from(txt.slice(Math.max(0, i - 1500), i + 12000), 'latin1').toString('utf8').replace(/[\x00-\x08\x0e-\x1f]+/g, ' '); wins.push(w); i = low.indexOf(q, i + 12000); }
          const key = wins.join('|').slice(0, 4000); if (seen.has(key)) continue; seen.add(key);
          out.hits.push({ page: b, lp: r.lp, xmin: r.xmin, xmax: r.xmax, live: r.xmax === '0', text: wins });
        }
      }
    } catch (e: any) { out.errors.push(String(e && e.message || e)); }
    res.json(out);
  });
  app.get('/api/rescue/find', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).json({ error: 'Not found' }); return; }
    try { const q = String(req.query.q || ''); res.json({ current: await findSongs(q), vault: await vaultFind(q), history: await versionsFind(q, null) }); }
    catch (e: any) { res.status(500).json({ error: String(e && e.message || e) }); }
  });
}
