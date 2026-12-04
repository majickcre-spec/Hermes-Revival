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
  const prompt = [
    `You're the host of a fun family karaoke night. Pick 6 real, well-known songs that are great to sing at karaoke.`,
    `- Genre: ${genre}. Era: ${era}.${mood ? ` Mood: ${mood}.` : ''}`,
    `- Every song must really exist and be popular enough that Sing King or KaraFun likely has a karaoke version on YouTube.`,
    `- Mix it up: a couple of big crowd-pleasers everyone knows, one or two deeper cuts, and one fun surprise wild card.`,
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
