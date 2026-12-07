import express from 'express';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Express, Request, Response } from 'express';
import { storage } from './storage.js';
import { initTakes, listTakes, getTake, putTake, vaultSongs, vaultFind, TAKE_MAX } from './takes.js';
import { versionsFind } from './takes.js';
import { register, login, verifyToken, loadState, saveState, accountsMode, isAdmin, findSongs, canHeads, canMeditate, medGranted, setMedAccess, accountCount, changeCode, setCode, similarNames } from './accounts.js';
import { recordUsage, usageStats } from './usage.js';
import { lyricLines, lyricAiOn } from './lyriclines.js';
import { songPicks, songAiOn, ytSearch, ytOn, ytCheck } from './songpicks.js';
import { putSession, putEeg, listSessions, getSession, getEeg, claudeKey, accountForKey, mdIndex, mdReport, csvTimeline, csvRR, putHeartlog, setResearch, deleteMine, adminSummary, adminCsv, adminFull } from './sessions.js';

function requireAuth(req: Request, res: Response): string | null {
  const h = req.headers.authorization || '';
  const tok = h.startsWith('Bearer ') ? h.slice(7) : null;
  const id = verifyToken(tok);
  if (!id) { res.status(401).json({ error: 'Not signed in.' }); return null; }
  return id;
}

export function registerRoutes(app: Express) {
  // Health check endpoint
  app.get('/health', (req: Request, res: Response) => {
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      service: 'hermes-revival-backend',
      accounts: accountsMode()
    });
  });

  // ===== Accounts + progress sync (name + code) =====
  app.post('/api/auth/register', async (req: Request, res: Response) => {
    try { const { username, code } = req.body || {}; res.json(await register(username, code)); }
    catch (e: any) { res.status(e?.status || 500).json({ error: e?.msg || 'Could not create account.' }); }
  });
  app.post('/api/auth/login', async (req: Request, res: Response) => {
    try { const { username, code } = req.body || {}; res.json(await login(username, code)); }
    catch (e: any) { res.status(e?.status || 500).json({ error: e?.msg || 'Could not sign in.' }); }
  });
  app.post('/api/auth/code', async (req: Request, res: Response) => {
    const id = requireAuth(req, res); if (!id) return;
    try { const { old, code } = req.body || {}; res.json(await changeCode(id, old, code)); }
    catch (e: any) { res.status(e?.status || 500).json({ error: e?.msg || 'Could not change the code.' }); }
  });
  app.get('/api/state', async (req: Request, res: Response) => {
    const id = requireAuth(req, res); if (!id) return;
    try { res.json(await loadState(id, String(req.query.pids || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 50))); }
    catch (e: any) { res.status(500).json({ error: 'Could not load your progress.' }); }
  });
  app.put('/api/state', async (req: Request, res: Response) => {
    const id = requireAuth(req, res); if (!id) return;
    try { const { data } = req.body || {}; const out: any = await saveState(id, data || {}); vaultSongs(id, out.saved || {}); delete out.saved; res.json(out); }
    catch (e: any) { res.status(500).json({ error: 'Could not save your progress.' }); }
  });


  // ===== Voice-take backup (each Lyric Lab take, per account) =====
  app.get('/api/takes', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    try { res.json({ takes: await listTakes(acc) }); } catch (e: any) { res.status(500).json({ error: 'Could not list takes.' }); }
  });
  app.get('/api/takes/:key', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    try { const t = await getTake(acc, req.params.key); if (!t) { res.status(404).json({ error: 'No such take.' }); return; } res.setHeader('Content-Type', t.mime); res.send(t.data); } catch (e: any) { res.status(500).json({ error: 'Could not load the take.' }); }
  });
  app.put('/api/takes/:key', express.raw({ type: () => true, limit: TAKE_MAX }), async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    try { res.json(await putTake(acc, req.params.key, String(req.headers['content-type'] || ''), req.body as Buffer)); } catch (e: any) { res.status(e?.status || 500).json({ error: e?.msg || 'Could not save the take.' }); }
  });

  // ===== Biofeedback sessions (meditation / Perception Lab reports, timelines, raw EEG) =====
  const fail = (res: Response, e: any, msg: string) => res.status(e?.status || 500).json({ error: e?.msg || msg });
  app.put('/api/sessions/:id', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    try { res.json(await putSession(acc, req.params.id, req.body || {})); } catch (e) { fail(res, e, 'Could not save the session.'); }
  });
  app.put('/api/sessions/:id/eeg/:idx', express.raw({ type: 'application/octet-stream', limit: '8mb' }), async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    try { res.json(await putEeg(acc, req.params.id, parseInt(req.params.idx, 10), req.body as Buffer)); } catch (e) { fail(res, e, 'Could not save EEG.'); }
  });
  app.get('/api/sessions', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    try { res.json({ sessions: await listSessions(acc, req.query.kind ? String(req.query.kind) : undefined) }); } catch (e) { fail(res, e, 'Could not list sessions.'); }
  });
  app.get('/api/sessions/:id', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    try { const s = await getSession(acc, req.params.id); if (!s) return res.status(404).json({ error: 'Not found' }); res.json(s); } catch (e) { fail(res, e, 'Could not load the session.'); }
  });
  app.get('/api/sessions/:id/eeg/:idx', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    try { const b = await getEeg(acc, req.params.id, parseInt(req.params.idx, 10)); if (!b) return res.status(404).end(); res.type('application/octet-stream').send(b); } catch (e) { fail(res, e, 'Could not load EEG.'); }
  });
  // background heart recordings
  app.put('/api/heartlog/:id', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    try { res.json(await putHeartlog(acc, req.params.id, req.body || {})); } catch (e) { fail(res, e, 'Could not save the recording.'); }
  });
  // a player's research sharing switch
  app.post('/api/research', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    try { const b = req.body || {}; res.json(await setResearch(acc, b.playerId, !!b.on)); } catch (e) { fail(res, e, 'Could not update sharing.'); }
  });
  // delete my uploads (one player, or the whole account)
  app.delete('/api/my-data', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    try { res.json(await deleteMine(acc, req.query.player ? String(req.query.player) : undefined)); } catch (e) { fail(res, e, 'Could not delete.'); }
  });
  // research export — admin account only (checked here on the server)
  const requireAdmin = async (req: Request, res: Response): Promise<string | null> => {
    const acc = requireAuth(req, res); if (!acc) return null;
    if (!(await isAdmin(acc))) { res.status(403).json({ error: 'Admins only.' }); return null; }
    return acc;
  };
  app.get('/api/admin/summary', async (req: Request, res: Response) => {
    const acc = await requireAdmin(req, res); if (!acc) return;
    try { res.json(await adminSummary(acc)); } catch (e) { fail(res, e, 'Could not load.'); }
  });
  app.get('/api/admin/export.csv', async (req: Request, res: Response) => {
    const acc = await requireAdmin(req, res); if (!acc) return;
    try { res.type('text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="mmu-sessions.csv"').send(await adminCsv(acc)); } catch (e) { fail(res, e, 'Could not export.'); }
  });
  app.get('/api/admin/export.json', async (req: Request, res: Response) => {
    const acc = await requireAdmin(req, res); if (!acc) return;
    try { res.set('Content-Disposition', 'attachment; filename="mmu-sessions-full.json"').json(await adminFull(acc)); } catch (e) { fail(res, e, 'Could not export.'); }
  });
  // Heads of Things: private pages, served only to the Travis and Star accounts (never in the public site files)
  app.get('/api/heads/:which', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    if (!(await canHeads(acc))) { res.status(403).json({ error: 'Private.' }); return; }
    const file = ({ halves: 'heads-halves.html', star: 'star-heads.html' } as Record<string, string>)[req.params.which];
    if (!file) { res.status(404).json({ error: 'Not found.' }); return; }
    const p = [join(process.cwd(), 'private', file), join(process.cwd(), 'backend', 'private', file)].find((f) => existsSync(f));
    if (!p) { res.status(500).json({ error: 'Missing page.' }); return; }
    res.set('Cache-Control', 'private, no-store').type('html').send(readFileSync(p, 'utf8'));
  });
  app.get('/api/heads', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return; res.json({ ok: await canHeads(acc) });
  });
  // which locked sections this account can open
  app.get('/api/access', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    res.json({ meditation: await canMeditate(acc), heads: await canHeads(acc), admin: await isAdmin(acc) });
  });
  // admin: who has Meditation (grant / remove by account name)
  app.get('/api/admin/access', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    if (!(await isAdmin(acc))) { res.status(403).json({ error: 'Admin only.' }); return; }
    res.json({ meditation: await medGranted() });
  });
  app.post('/api/admin/access', express.json(), async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    if (!(await isAdmin(acc))) { res.status(403).json({ error: 'Admin only.' }); return; }
    try { res.json({ meditation: await setMedAccess(req.body?.username, !!req.body?.meditation) }); }
    catch (e: any) { res.status(e?.status || 500).json({ error: e?.msg || e?.message || 'Could not save.' }); }
  });
  // admin: set a new sign-in code for someone by account name (from the app — no Railway needed)
  app.post('/api/admin/setcode', express.json(), async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    if (!(await isAdmin(acc))) { res.status(403).json({ error: 'Admin only.' }); return; }
    try { const u = String(req.body?.username || ''), code = String(req.body?.code || '');
      if (!(await setCode(u, code))) { const like = await similarNames(u); res.status(404).json({ error: 'No account named “' + u.trim() + '”.' + (like.length ? ' Accounts like it: ' + like.join(', ') : ''), similar: like }); return; }
      res.json({ ok: true, username: u.trim().toLowerCase() }); }
    catch (e: any) { res.status(e?.status || 500).json({ error: e?.msg || 'Could not set the code.' }); }
  });
  // anonymous usage: a random device id + minutes + short event names (sent as text/plain so no preflight / works with sendBeacon)
  app.post('/api/usage', express.text({ type: '*/*', limit: '8kb' }), async (req: Request, res: Response) => {
    try { const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
      res.status((await recordUsage(body)) ? 204 : 400).end(); }
    catch { res.status(400).end(); }
  });
  app.get('/api/admin/usage', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    if (!(await isAdmin(acc))) { res.status(403).json({ error: 'Admin only.' }); return; }
    try { res.json(await usageStats(await accountCount())); } catch (e: any) { res.status(500).json({ error: 'Could not load usage.' }); }
  });
  app.get('/api/admin/find-song', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    if (!(await isAdmin(acc))) { res.status(403).json({ error: 'Admin only.' }); return; }
    try { const q = String(req.query.q || ''), a = await findSongs(q), b = await vaultFind(q), c = await versionsFind(q, null), seen = new Set(a.map((x: any) => x.username + '|' + (x.song && x.song.id))); res.json({ hits: a.concat(b.filter((x: any) => !seen.has(x.username + '|' + (x.song && x.song.id)))), history: c }); } catch (e: any) { res.status(500).json({ error: 'Search failed.' }); }
  });
  /* anyone signed in: every saved version of their own songs (song history) */
  app.get('/api/songs/history', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    try { res.json({ history: await versionsFind(String(req.query.q || ''), acc) }); } catch (e: any) { res.status(500).json({ error: 'Search failed.' }); }
  });
  app.get('/api/admin/me', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return; res.json({ admin: await isAdmin(acc) });
  });
  // Lyric Lab: original next-line ideas that rhyme and fit the rhythm (needs ANTHROPIC_API_KEY)
  app.get('/api/lyric-lines', (req: Request, res: Response) => { res.json({ on: lyricAiOn() }); });
  app.post('/api/lyric-lines', async (req: Request, res: Response) => {
    /* signed in or not: a signed-in player is counted by account, anyone else by their connection (with a lower hourly limit) */
    const h = req.headers.authorization || '', id = verifyToken(h.startsWith('Bearer ') ? h.slice(7) : null);
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const acc = id || ('ip:' + ip);
    try { res.json(await lyricLines(acc, req.body || {}, !id)); }
    catch (e: any) { res.status(e?.status || 500).json({ error: e?.msg || 'Couldn\u2019t get ideas right now.' }); }
  });
  // Karaoke: which saved videos are allowed to play inside the app
  app.get('/api/yt-check', async (req: Request, res: Response) => { try { res.json(await ytCheck(String(req.query.ids || ''))); } catch { res.json({}); } });
  // Karaoke: find karaoke videos that can play inside the app
  app.get('/api/yt-search', async (req: Request, res: Response) => {
    if (req.query.check) return res.json({ on: ytOn() });
    const h = req.headers.authorization || '', id = verifyToken(h.startsWith('Bearer ') ? h.slice(7) : null);
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    try { res.json(await ytSearch(id || ('ip:' + ip), String(req.query.q || ''), req.query.raw === '1')); }
    catch (e: any) { res.status(e?.status || 500).json({ error: e?.msg || 'Search failed.' }); }
  });
  // Karaoke: AI song picks for a genre + era (titles and artists only)
  app.get('/api/song-picks', (req: Request, res: Response) => { res.json({ on: songAiOn() }); });
  app.post('/api/song-picks', async (req: Request, res: Response) => {
    const h = req.headers.authorization || '', id = verifyToken(h.startsWith('Bearer ') ? h.slice(7) : null);
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    try { res.json(await songPicks(id || ('ip:' + ip), req.body || {})); }
    catch (e: any) { res.status(e?.status || 500).json({ error: e?.msg || 'Couldn\u2019t get picks right now.' }); }
  });
  app.post('/api/claude-key', async (req: Request, res: Response) => {
    const acc = requireAuth(req, res); if (!acc) return;
    try { res.json({ key: await claudeKey(acc, !!(req.body && req.body.rotate)) }); } catch (e) { fail(res, e, 'Could not make a link.'); }
  });
  // Read-only plain-text views behind a secret link, so Claude can read the reports
  const claudeBase = (req: Request) => `${String(req.get('x-forwarded-proto') || req.protocol).split(',')[0]}://${req.get('host')}/api/claude/${req.params.key}`;
  app.get('/api/claude/:key', async (req: Request, res: Response) => {
    const acc = await accountForKey(req.params.key); if (!acc) return res.status(404).type('text/plain').send('Not found');
    res.type('text/plain; charset=utf-8').send(mdIndex(await listSessions(acc, req.query.kind ? String(req.query.kind) : undefined, 500), claudeBase(req)));
  });
  app.get('/api/claude/:key/:id', async (req: Request, res: Response) => {
    const acc = await accountForKey(req.params.key); if (!acc) return res.status(404).type('text/plain').send('Not found');
    const s = await getSession(acc, req.params.id); if (!s) return res.status(404).type('text/plain').send('No such session');
    res.type('text/plain; charset=utf-8').send(mdReport(s, claudeBase(req)));
  });
  app.get('/api/claude/:key/:id/:file', async (req: Request, res: Response) => {
    const acc = await accountForKey(req.params.key); if (!acc) return res.status(404).type('text/plain').send('Not found');
    const s = await getSession(acc, req.params.id); if (!s) return res.status(404).type('text/plain').send('No such session');
    if (req.params.file === 'timeline.csv') return res.type('text/plain; charset=utf-8').send(csvTimeline(s));
    if (req.params.file === 'rr.csv') return res.type('text/plain; charset=utf-8').send(csvRR(s));
    res.status(404).type('text/plain').send('Not found');
  });

  // API info endpoint
  app.get('/api', (req: Request, res: Response) => {
    res.json({
      name: 'Hermes Revival API',
      version: '1.0.0',
      endpoints: [
        { path: '/health', method: 'GET', description: 'Health check' },
        { path: '/api', method: 'GET', description: 'API information' }
      ]
    });
  });

  // Add your application routes here
  // Prefix with /api
  // Use storage for CRUD operations:
  // e.g. storage.insertUser(user) or storage.getUserByUsername(username)
}
