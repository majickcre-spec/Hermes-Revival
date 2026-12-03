/* Lyric Lab "Line ideas": asks Claude for a few original next lines that rhyme and fit the rhythm.
 * Needs ANTHROPIC_API_KEY in the server's environment. Signed-in players only, with a per-player hourly cap. */

const MODEL = process.env.LYRIC_MODEL || 'claude-sonnet-5-5';
const PER_HOUR = +(process.env.LYRIC_PER_HOUR || 40);
const PER_HOUR_GUEST = +(process.env.LYRIC_PER_HOUR_GUEST || 15);
const PER_DAY_ALL = +(process.env.LYRIC_PER_DAY || 400); /* whole app, keeps the bill small */
const used = new Map<string, number[]>();
let day = { d: '', n: 0 };

export function lyricAiOn(): boolean { return !!process.env.ANTHROPIC_API_KEY; }

function allow(acc: string, guest = false): boolean {
  const now = Date.now(), hr = 3600e3, list = (used.get(acc) || []).filter((t) => now - t < hr);
  if (list.length >= (guest ? PER_HOUR_GUEST : PER_HOUR)) { used.set(acc, list); return false; }
  list.push(now); used.set(acc, list); return true;
}

const clip = (s: unknown, n: number) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').slice(0, n);

export type LineReq = {
  title?: string; theme?: string; section?: string;
  lines?: string[]; li?: number;           // the section's lines and which one we're writing
  rhyme?: string;                          // end word to rhyme with ('' = free)
  syl?: number;                            // syllables to aim for
  stress?: string;                         // the line above, spoken: CAPITALS = strong syllables
  current?: string;                        // what's on the line now (may be empty)
  sectionAbout?: string;                   // the story of this part, in the writer's words
  style?: 'talk' | 'poetic' | 'hook';      // how this part should sound
  genre?: string;                          // e.g. Pop, R&B / Soul, Hip-hop
  delivery?: 'sing' | 'rap' | 'speak';     // how this part is performed
  avoid?: string[];                        // ideas already shown
  like?: string;                           // 'More like this': an idea the singer liked — write more in that direction
  mode?: 'next' | 'fit';                   // 'fit' = rewrite the current line to sit on the beat
  pattern?: string;                        // fit: one slot per sung syllable, DUM (strong beat) / dum (beat) / da (off-beat)
};

export async function lyricLines(acc: string, b: LineReq, guest = false): Promise<{ lines: string[] }> {
  if (!lyricAiOn()) throw { status: 503, msg: "Line ideas aren't turned on yet." };
  const today = new Date().toISOString().slice(0, 10); if (day.d !== today) day = { d: today, n: 0 };
  if (day.n >= PER_DAY_ALL) throw { status: 429, msg: 'Line ideas are resting for today \u2014 back tomorrow.' };
  if (!allow(acc, guest)) throw { status: 429, msg: 'That’s a lot of ideas for one hour — try again a bit later.' };
  const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 16).map((x) => clip(x, 140));
  const li = Math.max(0, Math.min(lines.length, Math.floor(+(b.li ?? lines.length) || 0)));
  const syl = Math.max(3, Math.min(16, Math.round(+(b.syl ?? 8) || 8)));
  const rhyme = clip(b.rhyme, 30).replace(/[^A-Za-z']/g, '');
  const sheet = lines.map((t, i) => `${i + 1}. ${i === li ? '>>> (write this line)' + (b.mode === 'fit' && t.trim() ? ` [now: ${t}]` : '') : (t || '(empty)')}`).join('\n') || `1. >>> (write this line)`;
  const about = clip(b.sectionAbout, 160).trim(), theme = clip(b.theme, 120).trim();
  const story = [theme ? `The song is about: ${theme}.` : '', about ? `This ${clip(b.section, 20) || 'section'} is about: ${about}. Stay inside that story.` : ''].filter(Boolean).join(' ');
  /* the writer picks how this part sounds; conversational means really how people talk, not "lyric-y" */
  const STYLE: Record<string, string> = {
    talk: `- Style: CONVERSATIONAL. Write it the way a real person would actually say it out loud to someone \u2014 everyday words, contractions, normal word order, plain and direct. No metaphors, no poetic phrasing, no clich\u00e9s, no fancy words. If it sounds like a poem or a greeting card, it's wrong; if it sounds like something you'd text or say across a table, it's right.`,
    poetic: `- Style: POETIC. Fresh, specific images and metaphor are welcome (never clich\u00e9s); keep natural word order so it still sings easily.`,
    hook: `- Style: PUNCHY HOOK. Short, simple, memorable \u2014 the line people sing back. Strong rhythm, plain words, a phrase that sticks; repeating a word or phrase is fine.`,
  };
  const genre = clip(b.genre, 30).replace(/[^\w &\/'-]/g, '').trim();
  const DELIV: Record<string, string> = {
    sing: `- Delivery: SUNG. Favor open vowels on held and end words (oh, ay, ee, i-sounds); avoid tongue-twisting clusters; leave room to stretch the key word.`,
    rap: `- Delivery: RAPPED. Rhythmic and dense: internal rhymes and multisyllable rhymes are welcome, punchy consonants, confident flow; it can run a few syllables longer than a sung line.`,
    speak: `- Delivery: SPOKEN WORD. Natural speech rhythm, vivid and direct, pauses allowed; rhyme is optional.`,
  };
  const styleLine = (STYLE[String(b.style || '')] || STYLE.talk) + (genre ? `\n- Genre: ${genre}. Use the word choice and phrasing that fits ${genre}.` : '') + (DELIV[String(b.delivery || '')] ? '\n' + DELIV[String(b.delivery)] : '');
  const avoid = (Array.isArray(b.avoid) ? b.avoid : []).slice(0, 12).map((x) => clip(x, 140));
  const fit = b.mode === 'fit' && clip(b.current, 140).trim();
  const like = clip(b.like, 140).trim();
  const pattern = clip(b.pattern, 200).replace(/[^DUMdum a]/g, '').trim();
const SENSE = `- MOST IMPORTANT: every line must make plain, literal sense as an English sentence, and follow naturally from the line before it \u2014 a listener should get it the first time. A line that rhymes and fits the beat but doesn't make sense is worthless. Sense comes first, then rhyme, then syllable count: a slant rhyme or a syllable or two off is fine if it keeps the line natural. No random images, no words picked only because they rhyme, no word salad.`;
  const CHECK = `Before answering, read each line out loud after the line above it. Drop any that sound odd, forced or unclear, and replace it. List the strongest line first.`;
  const prompt = fit ? [
    `You are a hit songwriter and vocal coach. Song: "${clip(b.title, 60) || 'untitled'}". ${story}\nLyrics so far:\n${sheet}`,
    `Rewrite line ${li + 1}: "${fit}" so it sings naturally on the melody's rhythm.`,
    pattern ? `The melody's rhythm, one slot per sung syllable: ${pattern}\n(DUM = strong beat 1 or 3, dum = beat 2 or 4, da = between beats.)` : '',
    `- Put the syllables people naturally lean on (stressed syllables, important words) on DUM and dum slots; small words and weak syllables on da.`,
    `- These are the writer's own words: keep most of them. Keep the meaning, mood, point of view and the key words and images. Change only what the rhythm needs: reorder words, swap a word for a close synonym, add or drop small words, or use contractions. Every version should still sound like their line, not a new one.`,
    `- About ${syl} syllables (${Math.max(2, syl - 1)}\u2013${syl + 1}).`,
    rhyme ? `- Keep it ending on a word that rhymes with "${rhyme}".` : `- Keep the same end word if you can, since it may carry the rhyme.`,
    styleLine,
    SENSE,
    `- Original words only.`,
    avoid.length ? `- Don't repeat these: ${avoid.map((x) => `"${x}"`).join('; ')}` : '',
    CHECK,
    `Write 6 different versions. Reply with JSON only: {"lines":["...","..."]}`,
  ].filter(Boolean).join('\n') : [
    `You are a hit songwriter helping a singer-songwriter finish a line. Song: "${clip(b.title, 60) || 'untitled'}". Section: ${clip(b.section, 20) || 'Verse'}. ${story}`,
    `Lyrics so far:\n${sheet}`,
    `Write 6 different options for line ${li + 1}. Rules:`,
    like ? `- The singer liked this idea for the line: "${like}". Write more in that same direction — the same image or subject, the same feeling and angle, the same kind of phrasing — each in different words. Not the same line with one word changed, and never the liked line itself.` : `- These are fresh ideas for this spot: ignore whatever is written on this line now; go from the song idea, what this section is about, and the other lines.`,
    SENSE,
    `- About ${syl} syllables each (${Math.max(2, syl - 1)}–${syl + 1}).`,
    rhyme ? `- End on a word that rhymes with "${rhyme}" (perfect rhyme preferred, a close slant rhyme is ok). Don't end on "${rhyme}" itself.` : `- No rhyme needed; end on a strong, singable word.`,
    b.stress ? `- Match the stress of the line above (CAPITALS are stressed): ${clip(b.stress, 160)}. Stressed syllables in the same places so it sings to the same melody.` : '',
    styleLine,
    `- Continue the story and feeling of the lines above; keep the same point of view.`,
    `- Original words only — never borrow lines from existing songs.`,
    like ? `- Give 6 different lines that a fan of "${like}" would also love.` : `- Give 6 different takes within that style (different angles on the moment, not the same line reworded).`,
    avoid.length ? `- Don't repeat these: ${avoid.map((x) => `"${x}"`).join('; ')}` : '',
    CHECK,
    `Reply with JSON only: {"lines":["...","..."]}`,
  ].filter(Boolean).join('\n');

  day.n++;
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': String(process.env.ANTHROPIC_API_KEY), 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: MODEL, max_tokens: 4000, messages: [{ role: 'user', content: prompt }] }),
    signal: AbortSignal.timeout(25000),
  }).catch(() => null);
  if (!r || !r.ok) {
    const body = r ? (await r.text().catch(() => '')).slice(0, 400) : 'no response';
    console.error('lyric-lines', r ? r.status : 0, body);
    /* say plainly which thing is wrong, so it can be fixed in a minute */
    const why = !r ? 'The AI didn’t answer in time — try again.'
      : r.status === 401 ? 'The AI key on the server isn’t valid. Check ANTHROPIC_API_KEY in Railway (backend → Variables): no spaces or quotes.'
      : r.status === 403 ? 'The AI key isn’t allowed to do this. Check the key in the Anthropic console.'
      : /credit|billing|balance/i.test(body) ? 'The AI account has no credits yet. Add credits at console.anthropic.com → Billing.'
      : r.status === 404 || (r.status === 400 && /model/i.test(body)) ? 'The AI model (' + MODEL + ') isn’t available on this key.'
      : r.status === 429 ? 'Too many requests to the AI — wait a minute and try again.'
      : r.status >= 500 ? 'The AI service is busy — try again in a moment.'
      : 'Couldn’t get ideas (AI said ' + r.status + ') — try again.';
    throw { status: 502, msg: why };
  }
  const j: any = await r.json().catch(() => ({}));
  /* only the written answer counts (newer models may also return thinking blocks) */
  const txt = String((j.content || []).filter((c: any) => c && c.type === 'text').map((c: any) => c.text || '').join(''));
  let out: string[] = [];
  try { const m = txt.match(/\{[\s\S]*\}/); out = m ? JSON.parse(m[0]).lines : []; } catch { out = []; }
  /* JSON slightly off (a stray quote, a code fence)? pull the quoted lines out directly */
  if (!Array.isArray(out) || !out.length) { const q = [...txt.matchAll(/"((?:[^"\\]|\\.){6,160})"/g)].map((m) => m[1].replace(/\\"/g, '"')).filter((x) => x !== 'lines'); if (q.length) out = q; }
  if (!Array.isArray(out) || !out.length) out = txt.split('\n').map((x) => x.replace(/^\s*(\d+[.)]|[-*•])\s*/, '').replace(/^"|"$/g, '').trim()).filter((x) => x && x.length < 140 && !/[{}]/.test(x));
  const seen = new Set<string>();
  out = out.map((x) => clip(x, 140).trim()).filter((x) => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase())).slice(0, 8);
  if (!out.length) {
    console.error('lyric-lines empty', j.stop_reason, JSON.stringify(j.content || j).slice(0, 600));
    throw { status: 502, msg: j.stop_reason === 'max_tokens' ? 'The AI ran out of room before writing lines \u2014 try again.' : 'The AI answered but no lines came out (' + (j.stop_reason || 'no text') + ') \u2014 try again.' };
  }
  return { lines: out };
}
