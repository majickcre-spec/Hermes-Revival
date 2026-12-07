/* Karaoke "✨ Surprise us": Claude picks a handful of real, popular, singable songs for a genre and era.
 * Only titles and artists come back (no lyrics). Same key and limits idea as Line ideas. */

const MODEL = process.env.SONG_MODEL || process.env.LYRIC_MODEL || 'claude-sonnet-5-5';
const PER_HOUR = +(process.env.SONG_PER_HOUR || 30);
const PER_DAY_ALL = +(process.env.SONG_PER_DAY || 300);
const used = new Map<string, number[]>();
let day = { d: '', n: 0 };

export function songAiOn(): boolean { return !!process.env.ANTHROPIC_API_KEY; }
const clip = (s: unknown, n: number) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').slice(0, n);

export type Pick = { title: string; artist: string; year: number; why: string };
export type PickReq = { genre?: string; era?: string; avoid?: string[]; singers?: number; mood?: string };

export async function songPicks(acc: string, b: PickReq): Promise<{ songs: Pick[] }> {
  if (!songAiOn()) throw { status: 503, msg: "AI picks aren't turned on yet." };
  const today = new Date().toISOString().slice(0, 10); if (day.d !== today) day = { d: today, n: 0 };
  if (day.n >= PER_DAY_ALL) throw { status: 429, msg: 'AI picks are resting for today — the shuffle still works.' };
  const now = Date.now(), list = (used.get(acc) || []).filter((t) => now - t < 3600e3);
  if (list.length >= PER_HOUR) { used.set(acc, list); throw { status: 429, msg: 'Lots of picks this hour — use 🎲 Shuffle for a bit.' }; }
  list.push(now); used.set(acc, list); day.n++;
  const genre = clip(b.genre, 30).replace(/[^\w &\/'-]/g, '').trim() || 'any genre';
  const era = clip(b.era, 30).replace(/[^\w &\/'-]/g, '').trim() || 'any era';
  const mood = clip(b.mood, 40).replace(/[^\w &\/'-]/g, '').trim();
  const avoid = (Array.isArray(b.avoid) ? b.avoid : []).slice(0, 40).map((x) => clip(x, 80));
  const n = Math.max(1, Math.min(6, Math.round(+((b as any).count) || 6)));
  const prompt = [
    `You're the host of a fun family karaoke night. Pick ${n} real, well-known songs that are great to sing at karaoke.`,
    `- Genre: ${genre}. Era: ${era}.${mood ? ` Mood: ${mood}.` : ''}`,
    `- Every song must really exist and be popular enough that Sing King or KaraFun likely has a karaoke version on YouTube.`,
    n <= 3 ? `- Make it one big crowd-pleaser, one less obvious pick, and one fun surprise.` : `- Mix it up: a couple of big crowd-pleasers everyone knows, one or two deeper cuts, and one fun surprise wild card.`,
    `- Keep it family-friendly (no explicit songs).`,
    avoid.length ? `- Don't pick any of these (already shown): ${avoid.join('; ')}` : '',
    `- For each, a short, playful reason (max 8 words), e.g. "huge chorus, everyone joins in".`,
    `Answer with JSON only: {"songs":[{"title":"","artist":"","year":2000,"why":""}]}`,
  ].filter(Boolean).join('\n');
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': String(process.env.ANTHROPIC_API_KEY), 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: MODEL, max_tokens: 2000, messages: [{ role: 'user', content: prompt }] }),
    signal: AbortSignal.timeout(25000),
  }).catch(() => null);
  if (!r || !r.ok) {
    console.error('song-picks', r ? r.status : 0, r ? (await r.text().catch(() => '')).slice(0, 300) : 'no response');
    throw { status: 502, msg: !r ? 'The AI didn’t answer in time — try again.' : r.status === 429 ? 'The AI is busy — try again in a minute.' : 'Couldn’t get AI picks right now — the shuffle still works.' };
  }
  const j: any = await r.json().catch(() => ({}));
  const txt = String((j.content || []).filter((c: any) => c && c.type === 'text').map((c: any) => c.text || '').join(''));
  let out: any[] = [];
  try { const m = txt.match(/\{[\s\S]*\}/); out = m ? JSON.parse(m[0]).songs : []; } catch { out = []; }
  const seen = new Set<string>();
  const songs = (Array.isArray(out) ? out : []).map((s: any) => ({ title: clip(s && s.title, 80).trim(), artist: clip(s && s.artist, 60).trim(), year: Math.round(+(s && s.year) || 0), why: clip(s && s.why, 60).trim() }))
    .filter((s) => s.title && s.artist && !seen.has((s.title + s.artist).toLowerCase()) && seen.add((s.title + s.artist).toLowerCase())).slice(0, 8);
  if (!songs.length) throw { status: 502, msg: 'The AI answered but no songs came out — try again.' };
  return { songs };
}

/* Karaoke video search inside the app: only videos that are allowed to play in other apps, karaoke channels first. Needs YOUTUBE_API_KEY. */
export function ytOn(): boolean { return !!process.env.YOUTUBE_API_KEY; }
const ytUsed = new Map<string, number[]>();
export async function ytSearch(acc: string, q0: string, raw = false): Promise<{ videos: { id: string; title: string; channel: string; thumb: string }[] }> {
  if (!ytOn()) throw { status: 503, msg: 'In-app search needs a YouTube key on the server.' };
  const now = Date.now(), list = (ytUsed.get(acc) || []).filter((t) => now - t < 3600e3);
  if (list.length >= 60) { ytUsed.set(acc, list); throw { status: 429, msg: 'Lots of searches this hour — try again soon.' }; }
  list.push(now); ytUsed.set(acc, list);
  const q = clip(q0, 120).trim(); if (!q) throw { status: 400, msg: 'Type a song.' };
  const u = new URL('https://www.googleapis.com/youtube/v3/search');
  Object.entries({ part: 'snippet', type: 'video', videoEmbeddable: 'true', videoSyndicated: 'true', maxResults: raw ? '8' : '20', safeSearch: 'moderate', q: raw || /karaoke/i.test(q) ? q : q + ' karaoke', key: String(process.env.YOUTUBE_API_KEY) }).forEach(([k, v]) => u.searchParams.set(k, v));
  const r = await fetch(u, { signal: AbortSignal.timeout(10000) }).catch(() => null);
  if (!r || !r.ok) { console.error('yt-search', r ? r.status : 0); throw { status: 502, msg: 'YouTube search didn’t answer — try again.' }; }
  const j: any = await r.json().catch(() => ({}));
  const pref = /sing king|karafun|stingray|sing2piano|zoom karaoke|karaoke version/i;
  const vids = (j.items || []).map((it: any) => ({ id: String(it?.id?.videoId || ''), title: clip(it?.snippet?.title, 120).replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"'), channel: clip(it?.snippet?.channelTitle, 60), thumb: String(it?.snippet?.thumbnails?.medium?.url || it?.snippet?.thumbnails?.default?.url || '') }))
    .filter((v: any) => /^[\w-]{11}$/.test(v.id));
  if (raw) return { videos: vids.slice(0, 5) };
  /* Karaoke Find shows karaoke versions only — never the original music video, a live clip, a reaction or a lesson */
  const kar = (v: any) => isKaraokeVideo(v, pref);
  const ok = vids.filter(kar);
  ok.sort((a: any, b: any) => karaokeRank(b, pref) - karaokeRank(a, pref));
  return { videos: ok.slice(0, 5) };
}

export function isKaraokeVideo(v: { title: string; channel: string }, pref = /sing king|karafun|stingray|sing2piano|zoom karaoke|karaoke version/i): boolean {
  return (/karaoke|sing[ -]?along|backing track|instrumental|minus one|no vocals?|without vocals?|piano accompaniment/i.test(v.title) || pref.test(v.channel))
    && !/reaction|tutorial|lesson|how to sing|vocal cover|\bcover\b(?!.*karaoke)|official (music )?video|\blive\b(?!.*karaoke)/i.test(v.title);
}
/* best karaoke version first: trusted karaoke channels and proper 'karaoke version / with lyrics' uploads; odd variants (slowed, sped up, 8D, remix, changed key) last */
export function karaokeRank(v: { title: string; channel: string }, pref = /sing king|karafun|stingray|sing2piano|zoom karaoke|karaoke version/i): number {
  let r = 0; if (pref.test(v.channel)) r += 3; if (/karaoke version|karaoke with lyrics|\(karaoke\)|\[karaoke\]|karaoke - |- karaoke/i.test(v.title)) r += 2; else if (/karaoke/i.test(v.title)) r += 1;
  if (/slowed|sped up|speed up|8d|reverb|remix|nightcore|lower key|higher key|male key|female key|key of|-\d semitones?|\+\d semitones?|acoustic version|piano version|guitar version|short|#shorts/i.test(v.title)) r -= 3;
  return r;
}
const ytChk = new Map<string, { st: string; at: number }>();
export async function ytCheck(ids0: string): Promise<Record<string, string>> {
  const ids = String(ids0 || '').split(',').map((x) => x.trim()).filter((x) => /^[\w-]{11}$/.test(x)).slice(0, 40);
  const out: Record<string, string> = {};
  await Promise.all(ids.map(async (id) => {
    const c = ytChk.get(id); if (c && Date.now() - c.at < 6 * 3600e3) { out[id] = c.st; return; }
    const r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id), { signal: AbortSignal.timeout(8000) }).catch(() => null);
    const st = !r ? 'unknown' : r.ok ? 'ok' : r.status === 401 || r.status === 403 ? 'blocked' : r.status === 404 || r.status === 400 ? 'gone' : 'unknown';
    if (st !== 'unknown') ytChk.set(id, { st, at: Date.now() }); out[id] = st;
  }));
  return out;
}
