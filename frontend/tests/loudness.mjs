// 🔊 Loudness check: plays each module's main playback and reads the app's own loudness meter
// (K-weighted LUFS after the master limiter — exactly what the speakers get).
// Standard (LOUD_STD in the app): every playback at -10 LUFS ±2 on a computer, -7 ±2 on a phone; Lyric Lab voice 1–6 LU over the music.
// Run: node tests/loudness.mjs            (computer)   ·   PHONE=1 node tests/loudness.mjs   (phone speaker lift)
//      ONLY="lyric" node tests/loudness.mjs  to run one.   Prints a table; exits 1 if anything is outside the standard.
import { serve, browser, profilePage, song, SWKEY, fakeApi } from "./lib.mjs";

const PHONE = !!process.env.PHONE, ONLY = (process.env.ONLY || "").toLowerCase();
const { srv, url } = await serve(); const b = await browser();
const rows = []; let bad = 0;

async function page(seed = {}) {
  const ctx = await b.newContext(PHONE ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 768 } });
  await fakeApi(ctx, null);
  const pg = await profilePage(ctx, url, seed);
  await pg.evaluate(async () => { unlockAudio(); await ac().resume(); loudStart(); });
  return { ctx, pg };
}
const measure = (pg, ms) => pg.evaluate(async (ms) => { loudReset(); await new Promise((z) => setTimeout(z, ms)); let real = true; try { real = sfInstReady("guitar") && sfInstReady("piano"); } catch (e) {} return Object.assign(loudRead(), { std: LOUD_STD, real }); }, ms);
function judge(name, r, extra = "") {
  const G = PHONE ? r.std.phone : r.std.target, lo = G - r.std.tol, hi = G + r.std.tol;
  const ok = r.I >= lo && r.I <= hi && r.peak <= 0.1, info = !ok && !r.real && /Guitar|Piano/.test(name);
  if (!ok && !info) bad++;
  rows.push(`${ok ? "✓" : info ? "·" : "✗"} ${name.padEnd(34)} I ${String(r.I).padStart(6)}  S ${String(r.S).padStart(6)}  peak ${String(r.peak).padStart(5)}  goal ${lo}…${hi}${extra}${r.real ? "" : "  (built-in fallback sound: the real instrument samples could not load here)"}`);
}
const want = (k) => !ONLY || k.includes(ONLY);

/* a sung-sounding take: a vowel-like tone with vibrato, phrasing and breaths, at a real phone-mic level (≈ -28 dBFS RMS) */
const VOICE = (`(()=>{const a=ac(),sr=a.sampleRate,secs=14,buf=a.createBuffer(1,sr*secs,sr),d=buf.getChannelData(0);const notes=[67,67,69,71,69,67,64,67,69,67];let ph=0;
  for(let i=0;i<d.length;i++){const t=i/sr,ni=Math.floor(t/1.2)%notes.length,local=t%1.2,env=local<0.05?local/0.05:local>1.0?Math.max(0,(1.2-local)/0.2):1,f=440*Math.pow(2,(notes[ni]-69)/12)*(1+0.006*Math.sin(2*Math.PI*5.5*t));ph+=2*Math.PI*f/sr;
    d[i]=__VLVL__*env*(Math.sin(ph)+0.5*Math.sin(2*ph)+0.25*Math.sin(3*ph)+0.12*Math.sin(4*ph));}
  const L=d.length,ab=new ArrayBuffer(44+L*2),v=new DataView(ab);const w=(o,s)=>{for(let k=0;k<s.length;k++)v.setUint8(o+k,s.charCodeAt(k));};w(0,"RIFF");v.setUint32(4,36+L*2,true);w(8,"WAVE");w(12,"fmt ");v.setUint32(16,16,true);v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,sr,true);v.setUint32(28,sr*2,true);v.setUint16(32,2,true);v.setUint16(34,16,true);w(36,"data");v.setUint32(40,L*2,true);
  for(let i=0;i<L;i++)v.setInt16(44+i*2,Math.max(-1,Math.min(1,d[i]))*32767,true);return new Blob([ab],{type:"audio/wav"});})()`).replace("__VLVL__", process.env.VOXLVL || "0.055");

async function lyricLab() {
  const { ctx, pg } = await page({ [SWKEY]: { v: 2, songs: [song("L1", "Loud", ["summer days are calling me", "out beyond the open sea"], { bpm: 90, prog: { Verse: 0 } })], cur: "L1" } });
  await pg.evaluate(async (VOICE) => {
    const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(), sec = sg.sections[0], tag = sec.tag;
    sg.mel[tag] = swCand(sg, tag, 0); const s16 = 60 / 90 / 4, steps = swSteps();
    const key = swTakeKey(sg, tag, 1); SW.takeBlob = SW.takeBlob || {}; SW.takeBlob[key] = eval(VOICE);
    sg.takes = { [tag]: 1 }; sg.takeSel = { [tag]: 1 }; sg.takeMeta = { [key]: { bpm: 90, at: { 0: 0.2, 1: 0.2 + steps * s16 } } }; swSave(); swDraw(); await w(300);
    window.__sec = sec.id;
  }, VOICE);
  const play = (opt) => pg.evaluate(async (opt) => { swStopPlay(); await new Promise((z) => setTimeout(z, 300)); const sg = swSong();
    if (opt.mute) Object.assign(swMix(), opt.mute);
    if (opt.line) { SW.selL = new Set([window.__sec + ":0"]); swPlayMain(); } else swPlaySecs(sg.sections); }, opt);
  const restore = () => pg.evaluate(() => { const m = swMix(); m.mel = 0.8; m.ch = 0.7; m.vox = 1; });
  await play({ line: true }); judge("Lyric Lab · play a line", await measure(pg, 6000));
  await play({}); const all = await measure(pg, 9000); judge("Lyric Lab · play the section", all);
  await play({ mute: { mel: 0, ch: 0, clk: 0 } }); const vox = await measure(pg, 9000); await restore();
  await play({ mute: { vox: 0 } }); const mus = await measure(pg, 9000); await restore();
  const diff = +(vox.I - mus.I).toFixed(1), [a, z] = all.std.voiceOverMusic, ok = diff >= a && diff <= z; if (!ok) bad++;
  rows.push(`${ok ? "✓" : "✗"} ${"Lyric Lab · voice over music".padEnd(34)} voice ${vox.I}  music ${mus.I}  → ${diff} LU  goal ${a}…${z}`);
  await pg.evaluate(() => swStopPlay()); await ctx.close();
}
async function simple(name, go, ms = 7000, arg) {
  const { ctx, pg } = await page({}); await pg.evaluate(go, arg); await pg.waitForTimeout(600); judge(name, await measure(pg, ms)); await ctx.close();
}

if (want("lyric")) await lyricLab();
const clickText = `window.__ct=(re,big)=>{const b=[...document.querySelectorAll("button")].find((x)=>re.test(x.innerText)&&x.offsetWidth>(big||0));if(b)b.click();return !!b;}`;
if (want("piano")) await simple("Piano · watch a scale", async (ct) => { eval(ct); renderPianoStudio(); await new Promise((z) => setTimeout(z, 700)); __ct(/Scales/); await new Promise((z) => setTimeout(z, 500)); __ct(/👀 Watch it/); await new Promise((z) => setTimeout(z, 300)); __ct(/Watch it/, 200); }, 7000, clickText);
if (want("strum")) await simple("Guitar · watch a strum pattern", async (ct) => { eval(ct); renderStrumTrainer("guitar"); await new Promise((z) => setTimeout(z, 900)); __ct(/Watch it/, 200); }, 8000, clickText);
if (want("karaoke")) await simple("Karaoke · Jingle Bells", async () => { renderKaraoke(); await new Promise((z) => setTimeout(z, 700)); const j = [...document.querySelectorAll("*")].find((x) => x.children.length === 0 && x.textContent.trim() === "Jingle Bells"); j && j.click(); await new Promise((z) => setTimeout(z, 700)); const s = [...document.querySelectorAll("button")].find((x) => /Start/.test(x.innerText) && x.offsetWidth); s && s.click(); }, 9000);
if (want("lyricbacking")) await simple("Lyric Lab · backing chords", async () => { renderIdeaLab(); await new Promise((z) => setTimeout(z, 600)); bkStart(); });

rows.forEach((r) => console.log(r));
console.log(bad ? `✗ ${bad} outside the loudness standard${PHONE ? " (phone)" : ""}` : `✓ all inside the loudness standard${PHONE ? " (phone)" : ""}`);
await b.close(); srv.close(); process.exit(bad ? 1 : 0);
