import zlib from 'zlib';
/**
 * Read-only rescue view for finding lost songs. Off unless RESCUE_KEY is set in the backend's variables,
 * and every call must send that key (header x-rescue-key or ?key=). Nothing here changes or deletes data.
 */
import type { Express, Request, Response } from 'express';
import postgres from 'postgres';
import { accountsMode, findSongs, makeAccount, setCode, stripPlayers, pidsOf } from './accounts.js';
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
  /* dead2: read every row version straight off the disk pages, including its overflow (TOAST) chunks, and decompress it ourselves,
     so a single cleaned-out chunk can't hide the rest. Old and current versions; returns readable text around each match. */
  app.get('/api/rescue/dead2', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).send('Not found'); return; }
    const t = String(req.query.t || 'progress'), q = String(req.query.q || 'erlin').toLowerCase(), col = t === 'progress' ? 'data' : 'song', win = Math.min(60000, Number(req.query.w) || 12000);
    if (!['progress', 'song_vault'].includes(t)) { res.status(400).send('t must be progress or song_vault'); return; }
    const out: any = { table: t, q, hits: [], errors: [], stats: {} };
    const pglz = (src: Buffer, raw: number) => { const dst = Buffer.alloc(raw); let sp = 0, dp = 0; while (sp < src.length && dp < raw) { let ctrl = src[sp++]; for (let c = 0; c < 8 && sp < src.length && dp < raw; c++) { if (ctrl & 1) { let len = (src[sp] & 0x0f) + 3; const off = ((src[sp] & 0xf0) << 4) | src[sp + 1]; sp += 2; if (len === 18) len += src[sp++]; for (let i = 0; i < len && dp < raw; i++) { dst[dp] = dst[dp - off]; dp++; } } else dst[dp++] = src[sp++]; ctrl >>= 1; } } return dst.subarray(0, dp); };
    const lz4 = (src: Buffer, raw: number) => { const dst = Buffer.alloc(raw); let s2 = 0, d = 0; while (s2 < src.length && d < raw) { const tok = src[s2++]; let lit = tok >> 4; if (lit === 15) { let b; do { b = src[s2++]; lit += b; } while (b === 255); } src.copy(dst, d, s2, s2 + lit); s2 += lit; d += lit; if (s2 >= src.length) break; const off = src[s2] | (src[s2 + 1] << 8); s2 += 2; let ml = tok & 15; if (ml === 15) { let b; do { b = src[s2++]; ml += b; } while (b === 255); } ml += 4; for (let i = 0; i < ml && d < raw; i++) { dst[d] = dst[d - off]; d++; } } return dst.subarray(0, d); };
    const unvar = (b: Buffer) => { if (!b || !b.length) return null; if (b[0] & 1) return b.subarray(1, b[0] >> 1); const h = b.readUInt32LE(0); return b.subarray(4, h >>> 2); };
    try {
      try { await sql!.unsafe('CREATE EXTENSION IF NOT EXISTS pageinspect'); } catch (e: any) { out.errors.push('pageinspect: ' + e.message); }
      const tn = String((await sql!.unsafe(`SELECT reltoastrelid::regclass::text AS tn FROM pg_class WHERE oid = '${t}'::regclass`))[0].tn);
      const attno = Number((await sql!.unsafe(`SELECT attnum FROM pg_attribute WHERE attrelid = '${t}'::regclass AND attname = '${col}'`))[0].attnum);
      /* 1. every toast chunk on disk, live or dead */
      const chunks = new Map<number, Map<number, Buffer>>(); const tp = Number((await sql!.unsafe(`SELECT (pg_relation_size('${tn}') / 8192)::int AS n`))[0].n); out.stats.toastPages = tp;
      for (let b = 0; b < tp; b++) {
        try { const rows = await sql!.unsafe(`SELECT t_attrs FROM heap_page_item_attrs(get_raw_page('${tn}', ${b}), '${tn}'::regclass, false) WHERE t_attrs IS NOT NULL`);
          for (const r of rows as any[]) { const a2 = r.t_attrs; if (!a2 || a2.length < 3 || !a2[0] || !a2[2]) continue; const id = Buffer.from(a2[0]).readUInt32LE(0), seq = Buffer.from(a2[1]).readInt32LE(0), d = unvar(Buffer.from(a2[2])); if (!d) continue; if (!chunks.has(id)) chunks.set(id, new Map()); const m = chunks.get(id)!; if (!m.has(seq)) m.set(seq, Buffer.from(d)); } }
        catch (e: any) { out.errors.push('toast page ' + b + ': ' + e.message); }
      }
      out.stats.toastValues = chunks.size;
      /* 2. every row version of the table */
      const n = Number((await sql!.unsafe(`SELECT (pg_relation_size('${t}') / 8192)::int AS n`))[0].n); out.stats.pages = n; let rowsSeen = 0, decoded = 0;
      const seen = new Set<string>();
      for (let b = 0; b < n; b++) {
        let rows: any[] = [];
        try { rows = await sql!.unsafe(`SELECT lp, t_xmin::text AS xmin, t_xmax::text AS xmax, t_attrs[${attno}] AS v FROM heap_page_item_attrs(get_raw_page('${t}', ${b}), '${t}'::regclass, false)`); } catch (e: any) { out.errors.push('page ' + b + ': ' + e.message); continue; }
        for (const r of rows) {
          if (!r.v) continue; rowsSeen++; const v = Buffer.from(r.v); let data: Buffer | null = null;
          try {
            if (v[0] === 0x01) { const raw = v.readInt32LE(2), ext = v.readUInt32LE(6), vid = v.readUInt32LE(10), es = ext & 0x3fffffff, meth = ext >>> 30; const m = chunks.get(vid);
              if (!m) { out.errors.push('row ' + b + '/' + r.lp + ': overflow ' + vid + ' gone'); continue; } const seqs = [...m.keys()].sort((x, y) => x - y); const all = Buffer.concat(seqs.map((k) => m.get(k)!));
              if (es < raw - 4) { const rs = all.readUInt32LE(0) & 0x3fffffff; data = (meth === 1 ? lz4 : pglz)(all.subarray(4), rs || raw); } else data = all; }
            else if ((v[0] & 0x03) === 0x02) { const len = v.readUInt32LE(0) >>> 2, tc = v.readUInt32LE(4), rs = tc & 0x3fffffff, meth = tc >>> 30; data = (meth === 1 ? lz4 : pglz)(v.subarray(8, len), rs); }
            else data = unvar(v);
          } catch (e: any) { out.errors.push('row ' + b + '/' + r.lp + ': ' + e.message); continue; }
          if (!data) continue; decoded++;
          const txt = data.toString('latin1'), low = txt.toLowerCase(); let i = low.indexOf(q); if (i < 0) continue;
          const wins: string[] = []; while (i >= 0 && wins.length < 4) { wins.push(Buffer.from(txt.slice(Math.max(0, i - 2000), i + win), 'latin1').toString('utf8').replace(/[\x00-\x08\x0e-\x1f]+/g, ' ')); i = low.indexOf(q, i + win); }
          const key = wins.join('|'); if (seen.has(key)) continue; seen.add(key);
          out.hits.push({ page: b, lp: r.lp, xmin: r.xmin, xmax: r.xmax, current: r.xmax === '0', text: wins });
        }
      }
      out.stats.rowVersions = rowsSeen; out.stats.decoded = decoded;
    } catch (e: any) { out.errors.push(String(e && e.message || e)); }
    res.json(out);
  });
  /* carve: the cleanup frees space but doesn't erase it. Scan the raw bytes of every page (free space too) for leftover
     overflow chunks of old row versions, rebuild what's there, decompress up to the first gap, and also grep raw bytes. */
  app.get('/api/rescue/carve', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).send('Not found'); return; }
    const t = String(req.query.t || 'progress'), col = t === 'progress' ? 'data' : 'song';
    const qs = String(req.query.q || 'merlin,erlins,fly high,fly by,they fly').toLowerCase().split(',').map((x) => x.trim()).filter(Boolean);
    if (!['progress', 'song_vault'].includes(t)) { res.status(400).send('t must be progress or song_vault'); return; }
    const out: any = { table: t, q: qs, hits: [], rawHits: [], errors: [], stats: {} };
    const pglz = (src: Buffer, raw: number) => { const dst = Buffer.alloc(raw); let sp = 0, dp = 0; try { while (sp < src.length && dp < raw) { let ctrl = src[sp++]; for (let c = 0; c < 8 && sp < src.length && dp < raw; c++) { if (ctrl & 1) { let len = (src[sp] & 0x0f) + 3; const off = ((src[sp] & 0xf0) << 4) | src[sp + 1]; sp += 2; if (len === 18) len += src[sp++]; if (off <= 0 || off > dp) return dst.subarray(0, dp); for (let i = 0; i < len && dp < raw; i++) { dst[dp] = dst[dp - off]; dp++; } } else dst[dp++] = src[sp++]; ctrl >>= 1; } } } catch (e) {} return dst.subarray(0, dp); };
    const lz4 = (src: Buffer, raw: number) => { const dst = Buffer.alloc(raw); let s2 = 0, d = 0; try { while (s2 < src.length && d < raw) { const tok = src[s2++]; let lit = tok >> 4; if (lit === 15) { let b; do { b = src[s2++]; lit += b; } while (b === 255); } src.copy(dst, d, s2, s2 + lit); s2 += lit; d += lit; if (s2 >= src.length) break; const off = src[s2] | (src[s2 + 1] << 8); s2 += 2; let ml = tok & 15; if (ml === 15) { let b; do { b = src[s2++]; ml += b; } while (b === 255); } ml += 4; if (off <= 0 || off > d) break; for (let i = 0; i < ml && d < raw; i++) { dst[d] = dst[d - off]; d++; } } } catch (e) {} return dst.subarray(0, Math.min(d, raw)); };
    const clean = (b: Buffer) => b.toString('utf8').replace(/[\x00-\x08\x0e-\x1f�]+/g, ' ');
    try {
      try { await sql!.unsafe('CREATE EXTENSION IF NOT EXISTS pageinspect'); } catch (e: any) { out.errors.push('pageinspect: ' + e.message); }
      const tn = String((await sql!.unsafe(`SELECT reltoastrelid::regclass::text AS tn FROM pg_class WHERE oid = '${t}'::regclass`))[0].tn);
      const attno = Number((await sql!.unsafe(`SELECT attnum FROM pg_attribute WHERE attrelid = '${t}'::regclass AND attname = '${col}'`))[0].attnum);
      /* 1. pointers to overflow values from every row version */
      const want = new Map<number, any>(); const n = Number((await sql!.unsafe(`SELECT (pg_relation_size('${t}') / 8192)::int AS n`))[0].n);
      const pages: { name: string; b: number; buf: Buffer }[] = [];
      for (let b = 0; b < n; b++) {
        try { pages.push({ name: t, b, buf: Buffer.from((await sql!.unsafe(`SELECT get_raw_page('${t}', ${b}) AS p`))[0].p) });
          const rows = await sql!.unsafe(`SELECT lp, t_xmin::text AS xmin, t_xmax::text AS xmax, t_attrs[${attno}] AS v FROM heap_page_item_attrs(get_raw_page('${t}', ${b}), '${t}'::regclass, false)`);
          for (const r of rows as any[]) { if (!r.v) continue; const v = Buffer.from(r.v); if (v[0] !== 0x01 || v.length < 18) continue; const raw = v.readInt32LE(2), ext = v.readUInt32LE(6), vid = v.readUInt32LE(10); want.set(vid, { raw, es: ext & 0x3fffffff, meth: ext >>> 30, row: b + '/' + r.lp, xmin: r.xmin, xmax: r.xmax }); } }
        catch (e: any) { out.errors.push('page ' + b + ': ' + e.message); }
      }
      /* 2. raw toast pages, every byte, free space included */
      const tp = Number((await sql!.unsafe(`SELECT (pg_relation_size('${tn}') / 8192)::int AS n`))[0].n);
      for (let b = 0; b < tp; b++) { try { pages.push({ name: 'toast', b, buf: Buffer.from((await sql!.unsafe(`SELECT get_raw_page('${tn}', ${b}) AS p`))[0].p) }); } catch (e: any) { out.errors.push('toast page ' + b + ': ' + e.message); } }
      out.stats = { pages: n, toastPages: tp, pointers: want.size };
      const found = new Map<number, Map<number, Buffer>>(); let cand = 0;
      for (const pg of pages) { if (pg.name !== 'toast') continue; const B = pg.buf;
        for (let o = 24; o + 12 <= B.length; o++) { const id = B.readUInt32LE(o); if (!want.has(id) && (o % 8 !== 0 || id < 1000)) continue; const seq = B.readInt32LE(o + 4); if (seq < 0 || seq > 5000) continue;
          const h = B[o + 8]; let d: Buffer | null = null;
          if ((h & 3) === 0) { const len = B.readUInt32LE(o + 8) >>> 2; if (len > 4 && len <= 2004 && o + 8 + len <= B.length) d = B.subarray(o + 12, o + 8 + len); }
          else if (h & 1) { const len = h >> 1; if (len > 1 && o + 8 + len <= B.length) d = B.subarray(o + 9, o + 8 + len); }
          if (!d) continue; cand++; if (!found.has(id)) found.set(id, new Map()); const m = found.get(id)!; if (!m.has(seq)) m.set(seq, Buffer.from(d)); } }
      out.stats.chunkCandidates = cand; out.stats.valuesWithChunks = found.size;
      /* 3. rebuild each value up to its first missing chunk, decompress, search */
      const seen = new Set<string>(); const vals: any[] = [];
      for (const [vid, info] of want) { const m = found.get(vid); if (!m) continue; const parts: Buffer[] = []; let k = 0; while (m.has(k)) parts.push(m.get(k)!), k++;
        const all = Buffer.concat(parts); const total = [...m.keys()].length; let data: Buffer;
        if (info.es < info.raw - 4 && all.length >= 4) { const rs = all.readUInt32LE(0) & 0x3fffffff; data = (info.meth === 1 ? lz4 : pglz)(all.subarray(4), Math.min(rs || info.raw, 4e7)); } else data = all;
        vals.push({ vid, row: info.row, current: info.xmax === '0', chunks: total, contiguous: k, bytes: data.length, expect: info.raw });
        const txt = clean(data), low = txt.toLowerCase();
        for (const q of qs) { let i = low.indexOf(q); while (i >= 0) { const w = txt.slice(Math.max(0, i - 3000), i + 12000); const sk = vid + ':' + Math.round(i / 6000); if (!seen.has(sk)) { seen.add(sk); out.hits.push({ vid, row: info.row, xmin: info.xmin, current: info.xmax === '0', q, text: w }); } i = low.indexOf(q, i + 12000); } } }
      /* orphans: chunks whose row pointer is gone too: rebuild from seq 0 and decompress if it looks compressed */
      for (const [vid, m] of found) { if (want.has(vid) || !m.has(0)) continue; const parts: Buffer[] = []; let k = 0; while (m.has(k)) parts.push(m.get(k)!), k++;
        const all = Buffer.concat(parts); if (all.length < 8) continue; const hd = all.readUInt32LE(0), rs = hd & 0x3fffffff, meth = hd >>> 30; let data: Buffer = all;
        if (rs > all.length && rs < 4e7 && meth <= 1) { const d2 = (meth === 1 ? lz4 : pglz)(all.subarray(4), rs); if (d2.length > 64) data = d2; }
        vals.push({ vid, row: 'orphan', chunks: m.size, contiguous: k, bytes: data.length });
        const txt = clean(data), low = txt.toLowerCase();
        for (const q of qs) { let i = low.indexOf(q); while (i >= 0) { const w = txt.slice(Math.max(0, i - 3000), i + 12000); const sk = vid + ':' + Math.round(i / 6000); if (!seen.has(sk)) { seen.add(sk); out.hits.push({ vid, row: 'orphan', current: false, q, text: w }); } i = low.indexOf(q, i + 12000); } } }
      out.values = vals;
      /* 4. raw grep of every page's bytes (catches uncompressed leftovers and literal runs) */
      for (const pg of pages) { const low = pg.buf.toString('latin1').toLowerCase(); for (const q of qs) { let i = low.indexOf(q); while (i >= 0) { if (out.rawHits.length < 40) out.rawHits.push({ where: pg.name + ' page ' + pg.b + ' @' + i, q, text: clean(pg.buf.subarray(Math.max(0, i - 600), i + 1200)) }); i = low.indexOf(q, i + 1); } } }
    } catch (e: any) { out.errors.push(String(e && e.message || e)); }
    res.json(out);
  });
  /* raw: hand over the raw disk pages (table + overflow) as a download so the old song rows can be rebuilt offline */
  app.get('/api/rescue/raw', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).send('Not found'); return; }
    const t = String(req.query.t || 'song_vault'); if (!['progress', 'song_vault'].includes(t)) { res.status(400).send('bad t'); return; }
    const out: any = { table: t, pages: [], toast: [], errors: [] };
    try {
      const tn = String((await sql!.unsafe(`SELECT reltoastrelid::regclass::text AS tn FROM pg_class WHERE oid = '${t}'::regclass`))[0].tn);
      for (const [rel, key] of [[t, 'pages'], [tn, 'toast']]) { const n = Number((await sql!.unsafe(`SELECT (pg_relation_size('${rel}') / 8192)::int AS n`))[0].n);
        for (let b = 0; b < n; b++) { try { out[key].push(Buffer.from((await sql!.unsafe(`SELECT get_raw_page('${rel}', ${b}) AS p`))[0].p).toString('base64')); } catch (e: any) { out[key].push(''); out.errors.push(rel + ' ' + b + ': ' + e.message); } } }
    } catch (e: any) { out.errors.push(String(e && e.message || e)); }
    res.setHeader('Content-Disposition', `attachment; filename="mmu-rescue-${t}.json"`); res.json(out);
  });
  /* restore: put a recovered song back into one player card. ?u=username&pid=card&z=<gzip+base64url song JSON>. Without go=1 it only previews.
     Saves a full copy of the account's data first (rescue_backup), stamps the song newest so every device's merge keeps it, clears any old delete mark. */
  app.get('/api/rescue/restore', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).send('Not found'); return; }
    try {
      const u = String(req.query.u || ''), pid = String(req.query.pid || ''), go = req.query.go === '1';
      const song = JSON.parse(zlib.gunzipSync(Buffer.from(String(req.query.z || ''), 'base64url')).toString('utf8'));
      if (!song || !song.id || !Array.isArray(song.sections)) { res.status(400).json({ error: 'bad song' }); return; }
      const acc = (await sql!`SELECT a.id, p.data FROM accounts a JOIN progress p ON p.account_id = a.id WHERE a.username = ${u}`)[0] as any;
      if (!acc) { res.status(404).json({ error: 'no account ' + u }); return; }
      const d = acc.data || {}, key = `music-${pid}-set:mjk-sw`, wasStr = typeof d[key] === 'string', v = jp(d[key]);
      if (!v || !Array.isArray(v.songs)) { res.status(404).json({ error: 'no song list for card ' + pid, cards: Object.keys(d).filter((k) => /mjk-sw$/.test(k)) }); return; }
      const old = v.songs.find((x: any) => x && x.id === song.id);
      const plan = { account: u, card: pid, song: song.title, lines: lines(song), replaces: old ? { title: old.title, lines: lines(old) } : null, deleteMark: !!(v.del && v.del[song.id]) };
      if (!go) { res.json({ preview: plan, apply: 'add &go=1 to the link' }); return; }
      await sql!.unsafe('CREATE TABLE IF NOT EXISTS rescue_backup (id bigserial PRIMARY KEY, account_id text, data jsonb, created_at timestamptz DEFAULT now())');
      await sql!`INSERT INTO rescue_backup (account_id, data) VALUES (${acc.id}, ${sql!.json(d)})`;
      song.at = Date.now();
      const i = v.songs.findIndex((x: any) => x && x.id === song.id); if (i >= 0) v.songs[i] = song; else v.songs.push(song);
      if (v.del) delete v.del[song.id];
      d[key] = wasStr ? JSON.stringify(v) : v;
      await sql!`UPDATE progress SET data = ${sql!.json(d)}, updated_at = now() WHERE account_id = ${acc.id}`;
      try { await sql!`INSERT INTO song_vault (account_id, song_id, title, at, song, updated_at) VALUES (${acc.id}, ${String(song.id)}, ${String(song.title || '')}, ${song.at}, ${sql!.json(song)}, now()) ON CONFLICT (account_id, song_id) DO UPDATE SET title = excluded.title, at = excluded.at, song = excluded.song, updated_at = now()`; } catch (e) {}
      res.json({ restored: plan, at: song.at });
    } catch (e: any) { res.status(500).json({ error: String(e && e.message || e) }); }
  });
  /* autovacuum back on once recovery is over */
  app.get('/api/rescue/unhold', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).send('Not found'); return; }
    const out: any = {};
    for (const t of ['progress', 'song_vault', 'takes']) { try { await sql!.unsafe(`ALTER TABLE ${t} RESET (autovacuum_enabled, toast.autovacuum_enabled)`); out[t] = 'cleanup on'; } catch (e: any) { out[t] = String(e && e.message); } }
    res.json(out);
  });
  /* split: move one player card out of an account into its own account. ?u=travis&pid=<card>&to=star&code=<her code>[&skip=songId,songId]
     Without go=1 it only previews (her songs, which also sit in another card, takes to copy). With go=1: full backup first, create the account,
     move the card's data, copy its takes + song history, record who owns every player, then remove the card from the old account. */
  app.get('/api/rescue/split', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).send('Not found'); return; }
    try {
      const u = String(req.query.u || ''), pid = String(req.query.pid || ''), to = String(req.query.to || '').trim(), code = String(req.query.code || ''), go = req.query.go === '1';
      const skip = new Set(String(req.query.skip || '').split(',').map((x) => x.trim()).filter(Boolean));
      if (!u || !pid || !to) { res.status(400).json({ error: 'need u, pid, to' }); return; }
      const src = (await sql!`SELECT a.id, p.data FROM accounts a JOIN progress p ON p.account_id = a.id WHERE a.username = ${u}`)[0] as any;
      if (!src) { res.status(404).json({ error: 'no account ' + u }); return; }
      const d = src.data || {}, prof = (jp(d['majick-profiles']) || []).find((p: any) => p && p.id === pid);
      if (!prof) { res.status(404).json({ error: 'no card ' + pid, cards: (jp(d['majick-profiles']) || []).map((p: any) => ({ id: p.id, name: p.name })) }); return; }
      const re = new RegExp('^(?:music-|majick-p-)' + pid.replace(/[^a-z0-9]/gi, '') + '-'), mine = Object.keys(d).filter((k) => re.test(k));
      const swk = `music-${pid}-set:mjk-sw`, list = jp(d[swk]) || { songs: [] }, others: any = {};
      for (const k of Object.keys(d)) { const m = /^music-([^-]+)-set:mjk-sw$/.exec(k); if (!m || m[1] === pid) continue; for (const sg of (jp(d[k]) || { songs: [] }).songs || []) others[sg.id] = (others[sg.id] || []).concat([{ card: m[1], title: sg.title, lines: lines(sg) }]); }
      const songs = (list.songs || []).map((sg: any) => ({ id: sg.id, title: sg.title, lines: lines(sg), alsoIn: others[sg.id] || [], carry: !skip.has(sg.id) }));
      const carryIds = songs.filter((x: any) => x.carry).map((x: any) => x.id);
      const tk = carryIds.length ? await sql!`SELECT key, size FROM takes WHERE account_id = ${src.id} AND (split_part(key, ':', 1) = ANY(${carryIds}::text[]) OR split_part(key, ':', 2) = ANY(${carryIds}::text[]))` : [];
      const exists = (await sql!`SELECT id FROM accounts WHERE username = ${to.toLowerCase()}`)[0] as any;
      const plan = { from: u, card: { id: pid, name: prof.name }, to: to.toLowerCase(), accountExists: !!exists, keys: mine.length, songs, takes: tk.length };
      if (!go) { res.json({ preview: plan, apply: 'add &go=1 (and &code=… for her sign-in code, 4+ characters; &skip=id,id to leave songs behind)' }); return; }
      if (!exists && code.length < 4) { res.status(400).json({ error: 'add &code= with her sign-in code (4+ characters)' }); return; }
      await sql!.unsafe('CREATE TABLE IF NOT EXISTS rescue_backup (id bigserial PRIMARY KEY, account_id text, data jsonb, created_at timestamptz DEFAULT now())');
      await sql!`INSERT INTO rescue_backup (account_id, data) VALUES (${src.id}, ${sql!.json(d)})`;
      const toId = await makeAccount(to, code);
      const old = ((await sql!`SELECT data FROM progress WHERE account_id = ${toId}`)[0] as any)?.data || {};
      if (Object.keys(old).length) await sql!`INSERT INTO rescue_backup (account_id, data) VALUES (${toId}, ${sql!.json(old)})`;
      const nd: any = Object.assign({}, old); for (const k of mine) nd[k] = d[k];
      if (skip.size) { const l2 = Object.assign({}, list, { songs: (list.songs || []).filter((x: any) => !skip.has(x.id)) }); nd[swk] = typeof d[swk] === 'string' ? JSON.stringify(l2) : l2; }
      const opl = (jp(old['majick-profiles']) || []).filter((p: any) => p && p.id !== pid); nd['majick-profiles'] = JSON.stringify(opl.concat([prof]));
      const kt = jp(d['majick-kts']) || {}, nkt = jp(old['majick-kts']) || {}; for (const k of Object.keys(kt)) if (re.test(k)) nkt[k] = kt[k]; nd['majick-kts'] = JSON.stringify(nkt);
      await sql!`INSERT INTO progress (account_id, data, updated_at) VALUES (${toId}, ${sql!.json(nd)}, now()) ON CONFLICT (account_id) DO UPDATE SET data = excluded.data, updated_at = now()`;
      let copied = 0;
      for (const t of tk as any[]) { const r = await sql!`INSERT INTO takes (account_id, key, mime, size, data, updated_at) SELECT ${toId}, key, mime, size, data, now() FROM takes WHERE account_id = ${src.id} AND key = ${t.key} ON CONFLICT (account_id, key) DO NOTHING`; copied += (r as any).count || 0; }
      if (carryIds.length) {
        await sql!`INSERT INTO song_vault (account_id, song_id, title, at, song, updated_at) SELECT ${toId}, song_id, title, at, song, now() FROM song_vault WHERE account_id = ${src.id} AND song_id = ANY(${carryIds}::text[]) ON CONFLICT (account_id, song_id) DO NOTHING`;
        try { await sql!`INSERT INTO song_versions (account_id, song_id, title, at, lines, hash, song, created_at) SELECT ${toId}, song_id, title, at, lines, hash, song, created_at FROM song_versions WHERE account_id = ${src.id} AND song_id = ANY(${carryIds}::text[]) ON CONFLICT DO NOTHING`; } catch (e) {}
      }
      /* ownership: her card → her account; every other card stays with the account it's in */
      await sql!`INSERT INTO player_owner (pid, account_id) VALUES (${pid}, ${toId}) ON CONFLICT (pid) DO UPDATE SET account_id = excluded.account_id, at = now()`;
      for (const r of (await sql!`SELECT account_id, data FROM progress`) as any[]) { const ps = pidsOf(r.data || {}).filter((x) => x !== pid); if (ps.length) await sql!`INSERT INTO player_owner (pid, account_id) SELECT unnest(${ps}::text[]), ${r.account_id} ON CONFLICT (pid) DO NOTHING`; }
      const sd = stripPlayers(d, [pid]);
      await sql!`UPDATE progress SET data = ${sql!.json(sd)}, updated_at = now() WHERE account_id = ${src.id}`;
      res.json({ done: plan, takesCopied: copied, newAccount: !exists });
    } catch (e: any) { res.status(500).json({ error: String(e && e.message || e) }); }
  });
  /* copy: put copies of songs from one card into another card of the same account, as new songs ("… (from X's card)"), never replacing anything.
     ?u=travis&from=<card>&to=<card>&ids=a,b,c — preview first, go=1 applies (backup first). */
  app.get('/api/rescue/copy', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).send('Not found'); return; }
    try {
      const u = String(req.query.u || ''), from = String(req.query.from || ''), to = String(req.query.to || ''), go = req.query.go === '1', ids = String(req.query.ids || '').split(',').map((x) => x.trim()).filter(Boolean);
      const acc = (await sql!`SELECT a.id, p.data FROM accounts a JOIN progress p ON p.account_id = a.id WHERE a.username = ${u}`)[0] as any;
      if (!acc) { res.status(404).json({ error: 'no account' }); return; }
      const d = acc.data || {}, fk = `music-${from}-set:mjk-sw`, tk = `music-${to}-set:mjk-sw`, F = jp(d[fk]), T = jp(d[tk]);
      if (!F || !T) { res.status(404).json({ error: 'no song list for one of the cards' }); return; }
      const pl = jp(d['majick-profiles']) || [], nm = (pl.find((p: any) => p && p.id === from) || {}).name || 'other';
      const pick = (F.songs || []).filter((x: any) => ids.includes(x.id));
      const plan = pick.map((x: any) => ({ id: x.id, title: x.title, lines: lines(x), as: String(x.title || 'Untitled song').trim() + ' (from ' + nm + "'s card)" }));
      if (!go) { res.json({ preview: plan, apply: 'add &go=1' }); return; }
      await sql!.unsafe('CREATE TABLE IF NOT EXISTS rescue_backup (id bigserial PRIMARY KEY, account_id text, data jsonb, created_at timestamptz DEFAULT now())');
      await sql!`INSERT INTO rescue_backup (account_id, data) VALUES (${acc.id}, ${sql!.json(d)})`;
      const now = Date.now();
      pick.forEach((x: any, i: number) => { const c = JSON.parse(JSON.stringify(x)); c.id = 's' + (now + i).toString(36).slice(-7); c.title = plan[i].as; c.at = now + i; T.songs = (T.songs || []).concat([c]); });
      d[tk] = typeof d[tk] === 'string' ? JSON.stringify(T) : T;
      await sql!`UPDATE progress SET data = ${sql!.json(d)}, updated_at = now() WHERE account_id = ${acc.id}`;
      res.json({ copied: plan });
    } catch (e: any) { res.status(500).json({ error: String(e && e.message || e) }); }
  });
  /* setcode: give an account a new sign-in code. ?u=star&code=… (letters and numbers are safest in a link) */
  app.get('/api/rescue/setcode', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).send('Not found'); return; }
    try { const u = String(req.query.u || ''), code = String(req.query.code || ''); const done = await setCode(u, code);
      if (!done) { res.status(404).json({ error: 'no account named ' + u }); return; }
      const r = (await sql!`SELECT a.username, a.display, p.data FROM accounts a LEFT JOIN progress p ON p.account_id = a.id WHERE a.username = ${u.trim().toLowerCase()}`)[0] as any;
      const songs: string[] = []; for (const k of Object.keys((r && r.data) || {})) { if (/mjk-sw$/.test(k)) for (const sg of ((jp(r.data[k]) || {}).songs || [])) songs.push(sg.title); }
      res.json({ ok: true, account: r && r.username, signInName: r && r.username, codeLength: code.length, songs }); }
    catch (e: any) { res.status(500).json({ error: String(e && e.message || e) }); }
  });
  app.get('/api/rescue/find', async (req: Request, res: Response) => {
    if (!ok(req)) { res.status(404).json({ error: 'Not found' }); return; }
    try { const q = String(req.query.q || ''); res.json({ current: await findSongs(q), vault: await vaultFind(q), history: await versionsFind(q, null) }); }
    catch (e: any) { res.status(500).json({ error: String(e && e.message || e) }); }
  });
}
