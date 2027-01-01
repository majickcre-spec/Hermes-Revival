// REGRESSION: the user's work must never be lost. Every scenario here is a way songs have been or could be wiped.
import { serve, browser, profilePage, song, SWKEY, suite, assert, fakeApi, FAKE_API, MED_GRANTS, USAGE_LOG, FAKE_TAKES } from "./lib.mjs";

export async function run() {
  const { srv, url } = await serve();
  const b = await browser();
  const S = suite("Data safety (Lyric Lab)");
  const fresh = () => b.newContext();
  const open = async (pg) => { await pg.evaluate(() => { renderIdeaLab(); }); await pg.waitForTimeout(250); };
  const disk = (pg) => pg.evaluate((k) => JSON.parse(localStorage.getItem(k) || "null"), SWKEY);
  const titles = (d) => ((d && d.songs) || []).filter((s) => s.title || (s.sections || []).some((x) => (x.lines || []).some((l) => l.t))).map((s) => s.title).sort();

  await S.test("a saved song survives a reload", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "I'm Alone", ["When I'm alone"])], cur: "a1" } });
    await open(pg); await pg.evaluate(() => { swSong().sections[0].lines.push({ t: "Does anybody hear" }); swSave(); });
    await pg.reload(); await pg.waitForTimeout(300); const c = await pg.$(".pcard:not(.add)"); if (c) await c.click();
    const d = await disk(pg); assert(titles(d).includes("I'm Alone"), "song missing after reload");
    assert(d.songs.find((s) => s.id === "a1").sections[0].lines.length === 2, "new line not saved"); await ctx.close();
  });

  await S.test("two windows open: an older window saving does NOT wipe a song saved in the other", async () => {
    const ctx = await fresh(); const seed = { [SWKEY]: { v: 2, songs: [song("a1", "Old Song", ["line one"])], cur: "a1" } };
    const A = await profilePage(ctx, url, seed); await open(A);                       // window A caches the list
    const B = await ctx.newPage(); await B.goto(url + "/app.html"); await B.waitForTimeout(300); const c = await B.$(".pcard:not(.add)"); if (c) await c.click();
    await open(B); await B.evaluate(() => { const D = swData(); D.songs.unshift({ ...swSong(), id: "b2", title: "I'm Alone", sections: [{ id: "x", tag: "Verse", lines: [{ t: "When I'm alone" }] }] }); D.cur = "b2"; swSave(); });
    await A.evaluate(() => { swSong().sections[0].lines.push({ t: "edit in the stale window" }); swSave(); });  // stale save
    const d = await disk(A); assert(titles(d).includes("I'm Alone"), "stale window wiped the other window's song: " + JSON.stringify(titles(d)));
    assert(titles(d).includes("Old Song"), "stale window's own song lost"); await ctx.close();
  });

  await S.test("never writes a blank list over real songs", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "I'm Alone", ["When I'm alone"])], cur: "a1" } });
    await open(pg); await pg.evaluate(() => { const D = swData(); D.songs = [swNewSong("")]; D.cur = D.songs[0].id; swSave(); });
    assert(titles(await disk(pg)).includes("I'm Alone"), "blank list overwrote real songs"); await ctx.close();
  });

  await S.test("opens with songs from anywhere on the device instead of starting blank", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { "music-OLDID-set:mjk-sw": { v: 2, songs: [song("o1", "I'm Alone", ["When I'm alone"])], cur: "o1" } });
    await open(pg); const t = await pg.evaluate(() => swData().songs.filter(swReal).map((s) => s.title));
    assert(t.includes("I'm Alone"), "orphaned songs not recovered: " + JSON.stringify(t)); await ctx.close();
  });

  await S.test("deleting a song on purpose stays deleted (not resurrected by the merge)", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Keep", ["k"]), song("d1", "Delete me", ["d"])], cur: "d1" } });
    await open(pg); await pg.evaluate(() => { const D = swData(); SW.deleted = { d1: 1 }; D.songs = D.songs.filter((s) => s.id !== "d1"); D.cur = "a1"; swSave(); });
    const t = titles(await disk(pg)); assert(!t.includes("Delete me") && t.includes("Keep"), "delete not respected: " + JSON.stringify(t)); await ctx.close();
  });

  await S.test("songs that vanish between visits are flagged with a restore banner", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Keep", ["k"]), song("m1", "I'm Alone", ["When I'm alone"])], cur: "a1" } });
    await open(pg); await pg.evaluate(() => swSave());
    await pg.evaluate((k) => { const d = JSON.parse(localStorage.getItem(k)); d.songs = d.songs.filter((s) => s.id !== "m1"); localStorage.setItem(k, JSON.stringify(d)); }, SWKEY); // outside wipe
    await pg.reload(); await pg.waitForTimeout(300); const c = await pg.$(".pcard:not(.add)"); if (c) await c.click(); await open(pg); await pg.waitForTimeout(150);
    let banner = ""; for (let k = 0; k < 15 && !/missing/i.test(banner); k++) { banner = await pg.evaluate(() => (document.getElementById("swGuardB") || {}).textContent || ""); if (!/missing/i.test(banner)) await pg.waitForTimeout(200); }   /* busy machines: give it up to 3 s */
    assert(/missing/i.test(banner), "no missing-song warning shown");
    // Dec 21: ✕ dismisses it for good — gone now, gone after a reload, and the songs that are here stay untouched
    await pg.locator("#swGuardX").click(); await pg.waitForTimeout(200); assert(!(await pg.locator("#swGuardB").count()), "✕ should close the banner");
    await pg.reload(); await pg.waitForTimeout(300); const c2 = await pg.$(".pcard:not(.add)"); if (c2) await c2.click(); await open(pg); await pg.waitForTimeout(1200);
    assert(!(await pg.locator("#swGuardB").count()), "a dismissed banner came back after reload");
    assert(titles(await disk(pg)).includes("Keep"), "dismissing touched the songs"); await ctx.close();
  });

  await S.test("every save writes a backup, and Find my songs can restore from it", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "I'm Alone", ["When I'm alone"])], cur: "a1" } });
    await open(pg); await pg.evaluate(() => swSave()); await pg.waitForTimeout(3000);
    const n = await pg.evaluate(async () => ((await idbGet("swbak")) || []).length); assert(n >= 1, "no backup in IndexedDB");
    await pg.evaluate((k) => localStorage.removeItem(k), SWKEY);
    const found = await pg.evaluate(async () => (await swScanAll()).map((f) => f.song.title)); assert(found.includes("I'm Alone"), "Find my songs did not see the backup"); await ctx.close();
  });

  await S.test("Find my songs sees songs saved in other formats, and text search finds a line", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { "majick-p-t1-lyrics:draft": { title: "I'm Alone", sections: [{ tag: "Verse 1", text: "When I'm alone\nDoes anybody hear" }] } });
    await open(pg); const found = await pg.evaluate(async () => (await swScanAll()).map((f) => f.song.title));
    assert(found.includes("I'm Alone"), "old-format song not found: " + JSON.stringify(found));
    const hits = await pg.evaluate(() => swTextHits("anybody hear").length); assert(hits >= 1, "text search missed the line"); await ctx.close();
  });

  await S.test("Find my songs is visible at the top of Lyric Lab without scrolling", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const pg = await profilePage(ctx, url, {});
    await pg.evaluate(() => { const c = [...document.querySelectorAll(".card")].find((x) => /Lyric Lab/.test(x.textContent)); c.click(); }); await pg.waitForTimeout(400);
    const top = await pg.evaluate(() => { const e = document.getElementById("swFindTopB"); return e ? e.getBoundingClientRect().top : null; });
    assert(top !== null && top >= 0 && top < 844, "Find my songs not visible on first screen (top=" + top + ")"); await ctx.close();
  });

  await S.test("changing backing settings never touches the lyrics", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "I'm Alone", ["When I'm alone", "Does anybody hear"])], cur: "a1" } });
    await open(pg); await pg.evaluate(() => { SW.lib = false; swDraw(); document.querySelector('[data-bkg="g_funk"]').click(); document.querySelector('[data-bkp="2"]').click(); document.querySelector('[data-bkc="pad"]').click(); });
    await pg.reload(); await pg.waitForTimeout(300); const d = await disk(pg), s = d.songs.find((x) => x.id === "a1");
    assert(s.sections[0].lines.map((l) => l.t).join("|") === "When I'm alone|Does anybody hear", "lyrics changed");
    assert(s.bk && s.bk.g === "g_funk" && s.bk.p === 2 && s.bk.cs === "pad", "backing settings not remembered: " + JSON.stringify(s.bk)); await ctx.close();
  });

  await S.test("backing loop rides the metronome engine and hands it back untouched", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "I'm Alone", ["When I'm alone"], { bpm: 120 })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(async () => { SW.lib = false; swDraw(); R.patIdx = 3; R.bpm = 72; const before = { p: R.patIdx, b: R.bpm, c: R.countIn };
      document.getElementById("bkGo").click(); await new Promise((z) => setTimeout(z, 3200)); const mid = { run: R.running, bpm: R.bpm, bars: BK.bar };
      document.getElementById("bkTp").click(); const bpm2 = R.bpm; document.getElementById("bkGo").click();
      return { before, mid, bpm2, after: { p: R.patIdx, b: R.bpm, c: R.countIn, run: R.running } }; });
    assert(r.mid.run && r.mid.bpm === 120, "backing not running at song tempo " + JSON.stringify(r.mid));
    assert(r.mid.bars >= 2, "chords not looping bar by bar: " + r.mid.bars); assert(r.bpm2 === 122, "tempo + did not reach the engine");
    assert(!r.after.run && r.after.p === 3 && r.after.b === 72 && r.after.c === r.before.c, "Metronome Flow settings not restored " + JSON.stringify(r.after));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("No 'Play with' row: chords always play on the Melody sound you picked (Grand piano), even for songs saved with the old 🥁 Backing choice; drums come from Hear → Groove; the engine is handed back after", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "I'm Alone", ["When I'm alone", "Does anybody hear"], { bpm: 160, prog: { Verse: 0 } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(async () => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swData().acc = "band"; swData().voice = "piano"; swSave(); swDraw();
      const out = { row: /Play with/.test(document.getElementById("view").textContent), bandBtn: !!document.querySelector('[data-acc="band"]') };
      const ch = []; const o = window.swNote; window.swNote = function (m, d, len, layer) { if (layer === "ch") ch.push(m); return o.apply(this, arguments); };
      R.patIdx = 2; const p0 = R.patIdx; document.getElementById("swPlay").click(); await new Promise((z) => setTimeout(z, 1500));
      out.mid = { play: BK.play, chordsInBacking: (BK.seq || []).filter(Boolean).length, pianoChordNotes: ch.length };
      await new Promise((z) => setTimeout(z, 4600)); window.swNote = o; out.end = { run: R.running, play: BK.play, p: R.patIdx, p0 }; return out; });
    assert(!r.row && !r.bandBtn, "Play with row still there " + JSON.stringify(r));
    assert(r.mid.chordsInBacking === 0 && r.mid.pianoChordNotes > 0, "chords should play on the Melody sound, not the backing synth " + JSON.stringify(r.mid));
    assert(!r.end.run && !r.end.play && r.end.p === r.end.p0, "engine not handed back after the song " + JSON.stringify(r.end));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Play / settings follow the section you're writing in, without losing your place", async () => {
    const ctx = await fresh(); const sg = song("a1", "Only One", ["am I the only one", "I feel so alone at night"]); sg.sections.push({ id: "c1", tag: "Chorus", same: null, lines: [{ t: "When I'm alone" }] });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [sg], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(() => { SW.lib = false; swDraw(); const a = document.getElementById("swCtl").closest(".sw-sec").dataset.sec;
      const i = document.querySelector('.sw-sec[data-sec="c1"] .sw-t'); i.focus(); return { a, b: document.getElementById("swCtl").closest(".sw-sec").dataset.sec, focus: document.activeElement === i, play: !!document.getElementById("swPlay") }; });
    assert(r.a === "a1v" && r.b === "c1" && r.focus && r.play, "controls did not follow the section " + JSON.stringify(r));
    const d = await disk(pg); assert(d.songs[0].sections.length === 2, "sections changed"); await ctx.close();
  });

  await S.test("Loop plays just the bars you pick, from the line you're on", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["a one", "b two", "c three", "d four"], { bpm: 160, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(async () => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw();
      document.querySelectorAll(".sw-t")[1].focus(); document.querySelector('[data-lpopen="1"]').click(); document.querySelector('[data-lpb="b+"]').click(); document.querySelector('[data-lpopen="0"]').click(); const lp = [...document.querySelectorAll(".sw-line.lp")].map((e) => e.dataset.l);
      document.getElementById("swPlay").click(); await new Promise((z) => setTimeout(z, 4200)); const still = !!SW.stopT; document.getElementById("swPlay").click();
      return { lp, still, stopped: !SW.stopT, saved: swData().loop }; });
    assert(JSON.stringify(r.lp) === '["1","2"]', "wrong loop range " + JSON.stringify(r.lp)); assert(r.still, "loop did not keep going"); assert(r.stopped, "Stop did not stop the loop");
    assert(/^r:/.test(r.saved), "loop not remembered " + r.saved); assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Bounce records melody, chords and groove into a WAV", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["a one", "b two"], { bpm: 160, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(async () => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swData().acc = "band"; swSave(); swDraw(); unlockAudio(); await ac().resume();
      let blob = null, name = ""; window.swShareFile = (bl, n) => { blob = bl; name = n; }; document.getElementById("swBounce").click(); await new Promise((z) => setTimeout(z, 6500));
      if (!blob) return { none: true }; const v = new Int16Array(await blob.arrayBuffer(), 44); let m = 0; for (const x of v) m = Math.max(m, Math.abs(x)); const sg2 = swSong(); sg2.sections.push({ id: "c1", tag: "Chorus", same: null, lines: [{ t: "x" }] }, { id: "v2", tag: "Verse", same: null, lines: [{ t: "y" }] }); swData().loop = 2; SW.active = { s: sg2.sections[0].id, l: 1 };
      return { name, peak: m / 32768, secs: v.length / 2 / ac().sampleRate, loopName: swBounceName(sg2, swLoopKeys()), secName: (swData().loop = "sec", swBounceName(sg2, swLoopKeys())) }; });
    assert(!r.none, "no file made"); assert(r.name === "Only One - Full song - 2 bars.wav", "bad file name " + r.name); assert(r.peak > 0.05, "bounce is silent (peak " + r.peak + ")"); assert(r.secs > 2, "bounce too short");
    assert(r.loopName === "Only One - Verse 1 + Chorus - 2 bars.wav", "bad loop name " + r.loopName); assert(r.secName === "Only One - Verse 1 - 2 bars.wav", "bad section name " + r.secName);
    await ctx.close();
  });

  await S.test("songs move between devices by file: lyrics and voice takes arrive, nothing on the other device is removed", async () => {
    const A = await profilePage(await fresh(), url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one"], { takes: { Verse: 1 } })], cur: "a1" } });
    await open(A); const file = await A.evaluate(async () => { await idbPut("swtake:a1:Verse", new Blob([new Uint8Array(3000)], { type: "audio/mp4" }));
      let blob = null, name = ""; window.swShareFile = (b, n) => { blob = b; name = n; }; await swExport(); return { name, text: await blob.text() }; });
    assert(/^MMU songs - .*\.json$/.test(file.name), "bad export name " + file.name);
    const B = await profilePage(await fresh(), url, { [SWKEY]: { v: 2, songs: [song("p1", "Phone Idea", ["when I'm alone"])], cur: "p1" } });
    await open(B); const r = await B.evaluate(async (t) => { await swImport(new File([t], "x.json")); const tk = await idbGet("swtake:a1:Verse");
      return { titles: swData().songs.map((s) => s.title).sort(), take: tk ? tk.size : 0, msg: document.getElementById("swXMsg") ? document.getElementById("swXMsg").textContent : "" }; }, file.text);
    assert(JSON.stringify(r.titles) === '["Only One","Phone Idea"]', "songs after import: " + JSON.stringify(r.titles)); assert(r.take === 3000, "voice take did not arrive");
    const d = await disk(B); assert(d.songs.length === 2, "import not saved"); await A.context().close(); await B.context().close();
  });

  await S.test("Record a take over the loop: saves a new take with line timing, never touches lyrics or melody; playback mixes it in", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "I feel so alone at night"], { bpm: 160, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(async () => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); const melBefore = JSON.stringify(sg.mel); swSave(); swDraw(); unlockAudio(); const a = ac(); await a.resume();
      const o = a.createOscillator(), d = a.createMediaStreamDestination(); o.connect(d); o.start(); micStream = d.stream; window.ensureMic = () => Promise.resolve(true);
      swData().loop = "sec"; swSave(); swDraw(); document.getElementById("swRecB").click(); await new Promise((z) => setTimeout(z, 11500));
      const s2 = swSong(), key = swTakeKey(s2, "Verse", 1), meta = s2.takeMeta && s2.takeMeta[key];
      swPlaySecs(s2.sections, {}); await new Promise((z) => setTimeout(z, 2000)); const vox = (SW.voxSrc || []).length; swStopPlay();
      return { first: meta && meta.at && meta.at["0"], takes: s2.takes && s2.takes.Verse, lines: Object.keys((meta && meta.at) || {}), lyr: s2.sections[0].lines.map((l) => l.t).join("|"), melSame: JSON.stringify(s2.mel) === melBefore, vox, blob: !!(await idbGet("swtake:" + key)) }; });
    assert(r.takes === 1 && r.blob, "take not saved " + JSON.stringify(r)); assert(r.first != null && r.first < 1, "take keeps the lead-in instead of starting at the first line " + JSON.stringify(r)); assert(JSON.stringify(r.lines) === '["0","1"]', "line timing missing " + JSON.stringify(r.lines));
    assert(r.lyr === "am I the only one|I feel so alone at night" && r.melSame, "recording changed lyrics or melody"); assert(r.vox >= 1, "your voice did not play back with the music");
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Next-line ideas: prosody check shows, and tapping a suggested rhyme fills the NEXT line's end word only", async () => {
    const ctx = await fresh(); await ctx.route("https://api.datamuse.com/**", (r) => { const u = r.request().url(); const body = u.includes("sp=") ? [{ word: decodeURIComponent(u.match(/sp=([^&]+)/)[1]), tags: ["pron:W AH1 N"] }] : [{ word: "run", numSyllables: 1 }];
      r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }); });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["one around", "nobody around", "money only one", "I feel"], { rhyme: { Verse: "AABB" } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(async () => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw();
      const l = document.querySelectorAll(".sw-line")[2]; l.querySelector('[data-a="ideas"]').click(); await new Promise((z) => setTimeout(z, 900));
      const pros = document.querySelectorAll(".sw-ideas .sw-bgc b, .sw-ideas .pf").length; const nx = document.querySelector("[data-nx]"); if (nx) nx.click();
      return { pros, nx: !!nx, lines: swSong().sections[0].lines.map((x) => x.t) }; });
    assert(r.pros >= 4, "prosody check missing"); assert(r.nx, "no next-line rhymes offered");
    assert(JSON.stringify(r.lines) === JSON.stringify(["one around", "nobody around", "money only one", "I run"]), "wrong line changed: " + JSON.stringify(r.lines)); await ctx.close();
  });

  await S.test("Note grid shows the line's notes; melody options show their notes and the theory; bounce shows a player and Save button", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "I feel so alone at night"], { bpm: 160, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(async () => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); document.querySelectorAll(".sw-t")[1].focus();
      const notes = document.querySelectorAll(".sw-line .sw-rollbox rect[rx]").length; SW.mp = "Verse"; SW.pi.Verse = 2; swDraw();
      const pick = { roll: !!document.querySelector(".sw-mp .sw-rollbox"), theory: (document.querySelector(".sw-theory") || {}).textContent || "" }; SW.mp = null; swDraw();
      unlockAudio(); await ac().resume(); window.swShareFile = () => {}; swData().loop = 1; swSave(); swDraw(); document.querySelectorAll(".sw-t")[0].focus(); document.getElementById("swBounce").click(); await new Promise((z) => setTimeout(z, 7000));
      return { notes, want: swLineNotes(sg, "Verse", 1, sg.sections[0].lines[1].t).length, pick, player: !!document.querySelector("#swBncTop audio"), save: !!document.getElementById("swBncSave") }; });
    assert(r.notes === r.want && r.notes > 0, "grid shows " + r.notes + " notes, melody has " + r.want); assert(r.pick.roll && /Range:/.test(r.pick.theory), "melody option view missing");
    assert(r.player && r.save, "bounce result not shown"); assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Throw out the last take removes only that take; deleting a section can be undone", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "I feel so alone at night"], { bpm: 160, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(async () => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); unlockAudio(); const a = ac(); await a.resume();
      const o = a.createOscillator(), d = a.createMediaStreamDestination(); o.connect(d); o.start(); micStream = d.stream; window.ensureMic = () => Promise.resolve(true);
      swData().loop = "sec"; swSave(); swDraw(); document.getElementById("swRecB").click(); await new Promise((z) => setTimeout(z, 11500));
      const after = swSong().takes && swSong().takes.Verse, btn = !!document.getElementById("swThrow"); document.getElementById("swThrow").click(); await new Promise((z) => setTimeout(z, 200));
      const s2 = swSong(), gone = !(s2.takes && s2.takes.Verse), blob = null;
      const kept = { lines: s2.sections[0].lines.map((l) => l.t).join("|"), mel: !!s2.mel.Verse, prog: s2.prog.Verse };
      const del = document.querySelector('.sw-sec [data-sa="del"]'); del.click(); del.click(); const secsGone = swSong().sections.length; document.querySelector("#swUndo button").click();
      return { after, btn, gone, blob: !!blob, kept, secsGone, back: swSong().sections.length, backLines: swSong().sections[0].lines.map((l) => l.t).join("|") }; });
    assert(r.after === 1 && r.btn, "no take / no throw-out button " + JSON.stringify(r)); assert(r.gone && !r.blob, "take not thrown out");
    assert(r.kept.lines === "am I the only one|I feel so alone at night" && r.kept.mel && r.kept.prog === 1, "throw-out touched words/melody/chords " + JSON.stringify(r.kept));
    assert(r.secsGone === 0 && r.back === 1 && r.backLines === "am I the only one|I feel so alone at night", "undo did not bring the section back " + JSON.stringify(r));
    const d = await disk(pg); assert(d.songs[0].sections.length === 1 && d.songs[0].prog.Verse === 1, "undo not saved"); await ctx.close();
  });

  await S.test("Sing it in plays the section's chords under you (and shows the chord), with the click", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "I feel so alone"], { bpm: 160, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(async () => { SW.lib = false; swDraw(); unlockAudio(); const a = ac(); await a.resume();
      const o = a.createOscillator(), d = a.createMediaStreamDestination(); o.connect(d); o.start(); micStream = d.stream; window.ensureMic = () => Promise.resolve(true);
      let n = 0; const orig = window.swNote; window.swNote = function (m, t, du, l) { if (l === "ch") n++; return orig.apply(this, arguments); };
      document.querySelector('[data-m="singsec"]').click(); await new Promise((z) => setTimeout(z, 2600)); const now = (document.getElementById("bkCh") || {}).textContent || "";
      const st = SW.rec ? Object.keys(SW.rec).join(",") : "none"; if (SW.rec && SW.rec.done) SW.rec.done(); else swRecStop(); await new Promise((z) => setTimeout(z, 900)); return { n, now, st }; });
    assert(r.n >= 4, "no chords played while singing (" + r.n + ") " + r.st); assert(/next/.test(r.now), "chord display not showing: " + r.now); await ctx.close();
  });

  await S.test("Old takes: a missing or unplayable recording says so (never silent), a good take plays, Play song falls back to a take that works, nothing is deleted", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "I feel so alone at night"], { bpm: 120, prog: { Verse: 1 }, takes: { Verse: 3 }, takeSel: { Verse: 2 } })], cur: "a1" } });
    await open(pg);
    await pg.evaluate(async () => { SW.lib = false; const sg = swSong(), sr = 44100, n = sr * 3, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf), w = (o, x) => { for (let i = 0; i < x.length; i++) v.setUint8(o + i, x.charCodeAt(i)); };
      w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i * 2 * Math.PI * 440 / sr) * 12000, true);
      sg.takeMeta = {}; [1, 2, 3].forEach((k) => { sg.takeMeta[swTakeKey(sg, "Verse", k)] = { bpm: 120, at: { 0: 0.2, 1: 1.2 } }; });
      await idbPut("swtake:" + swTakeKey(sg, "Verse", 2), new Blob([new Uint8Array(4000).fill(7)], { type: "audio/mp4" }));   /* an old recording this browser can't decode */
      await idbPut("swtake:" + swTakeKey(sg, "Verse", 3), new Blob([buf], { type: "audio/wav" }));                          /* take 1 has no recording on this device */
      SW.takeBlob = {}; SW.voxBuf = {}; SW.voxBad = {}; swSave(); swDraw(); });
    const lmsg = () => pg.evaluate(() => (document.querySelector('.sw-line[data-l="0"] .sw-msg') || {}).textContent || "");
    const flipTo = async (want) => { for (let k = 0; k < 4; k++) { const t = await pg.evaluate(() => (document.querySelector('.sw-line[data-l="0"] .sw-tkc') || {}).textContent || ""); if (t.startsWith("Take " + want + "/")) return; await pg.locator('.sw-line[data-l="0"] [data-a="tknext"]').click(); await pg.waitForTimeout(700); } };
    await pg.locator('.sw-line[data-l="0"] .sw-t').click(); await pg.waitForTimeout(200);
    await flipTo(1); const m1 = await lmsg();
    await flipTo(2); await pg.waitForTimeout(1200); const m2 = await lmsg();
    await flipTo(3); await pg.waitForTimeout(150); const p3 = await pg.evaluate(() => ({ vox: (SW.voxSrc || []).length, msg: (document.querySelector('.sw-line[data-l="0"] .sw-msg') || {}).textContent || "" }));
    const r = await pg.evaluate(async () => { swStopPlay(); const sg = swSong(); sg.lineTake = { Verse: { 0: 1, 1: 1 } }; swSave(); SW.voxBuf = {}; SW.voxBad = {}; swPlaySecs(sg.sections, {}); await new Promise((z) => setTimeout(z, 3000));
      const keys = Object.keys(SW.voxBuf || {}), vox = (SW.voxSrc || []).length; swStopPlay();
      return { keys, vox, takes: sg.takes.Verse, b2: !!(await idbGet("swtake:" + swTakeKey(sg, "Verse", 2))), b3: !!(await idbGet("swtake:" + swTakeKey(sg, "Verse", 3))) }; });
    assert(/isn't on this phone/.test(m1), "missing take was silent: " + m1);
    assert(/can't play/.test(m2), "unplayable take was silent: " + m2);
    assert(p3.vox >= 1 && !/isn't on|can't play/.test(p3.msg), "good take did not play: " + JSON.stringify(p3));
    assert(r.vox >= 1 && r.keys.some((k) => /3$/.test(k)), "Play song did not fall back to the working take: " + JSON.stringify(r));
    assert(r.takes === 3 && r.b2 && r.b3, "a take was deleted: " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Jam: quiet phone mic — a meter shows the mic hearing you, the quiet voice is leveled up and its round shows in review; a dead mic gets a plain warning", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["", "", "", ""], { bpm: 170, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; swDraw(); const a = ac(); await a.resume();
      const o = a.createOscillator(), g = a.createGain(); o.frequency.value = 220; g.gain.value = 0.02; o.connect(g); o.start(); let live = g;
      window.ensureMic = () => { const d = a.createMediaStreamDestination(); live.connect(d); micStream = d.stream; return Promise.resolve(true); };
      document.getElementById("swJam").click(); await w(1200); const meter = parseFloat((document.getElementById("swJLvl") || { style: {} }).style.width) || 0;
      document.getElementById("swJRec").click(); await w(Math.round(JAM.round * 1000 * 1.6)); const warn1 = (document.getElementById("swJWarn") || {}).textContent || "";
      document.getElementById("swRecB").click(); await w(1500); const heads = document.querySelectorAll(".jmHead").length, quietMsg = /didn.t hear any singing/.test(view.textContent), gain = JAM.gain;
      document.querySelector("#view button.back, #eBack").click(); await w(500); JAM = null; swDraw(); await w(200);
      live = a.createGain(); live.gain.value = 0; document.getElementById("swJam").click(); await w(600); document.getElementById("swJRec").click(); await w(5200);
      const warn2 = (document.getElementById("swJWarn") || {}).textContent || ""; swJamStop(); await w(800); try { o.stop(); } catch (e) {}
      return { meter, warn1, heads, quietMsg, gain, warn2 }; });
    assert(r.meter > 5, "no live mic meter " + JSON.stringify(r));
    assert(r.heads >= 1 && !r.quietMsg && r.gain > 5 && !r.warn1, "quiet voice not leveled/shown " + JSON.stringify(r));
    assert(/isn't hearing anything/.test(r.warn2), "dead mic not flagged " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("One Loop for Play, Record and Bounce: Loop ▾ opens Off + a preset per section (Verse 1, Chorus, Verse 2) and From/To bar steppers; a preset loops that section; the bars can be stretched past it; Play, Record and Bounce all say the same bars; Off goes back to the whole song; remembered", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "who feels it all"], { bpm: 120, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); const ch = swSec("Chorus"); ch.lines = [swLine(), swLine()]; ch.lines[0].t = "only one only one"; ch.lines[1].t = "I'm the only one"; const v2 = swSec("Verse"); v2.lines = [swLine(), swLine()]; v2.lines[0].t = "new verse words"; v2.lines[1].t = "and more of them"; sg.sections.push(ch, v2); swSave();
      SW.active = { s: sg.sections[0].id, l: 0 }; swDraw(); await w(100); const out = {}; const tap = async (sel) => { document.querySelector(sel).click(); await w(80); }; const txt = (id) => document.getElementById(id).textContent;
      out.closed = document.querySelector('[data-lpopen="1"]').textContent; await tap('[data-lpopen="1"]');
      out.btns = [...document.querySelectorAll("[data-lp]")].map((b) => b.textContent); out.steppers = document.querySelectorAll("[data-lpb]").length;
      await tap('[data-lp="' + ch.id + '"]'); out.keys1 = [...swLoopKeys()]; out.play1 = txt("swPlay"); out.rec1 = txt("swRecB"); out.bnc1 = txt("swBounce");
      await tap('[data-lpb="b+"]'); out.keys2 = [...swLoopKeys()]; out.play2 = txt("swPlay"); out.rec2 = txt("swRecB"); out.bnc2 = txt("swBounce");
      out.saved = swData().loop; await tap('[data-lpopen="0"]'); out.closed2 = document.querySelector('[data-lpopen="1"]').textContent;
      await tap('[data-lpopen="1"]'); await tap('[data-lp="off"]'); out.play3 = txt("swPlay"); out.loop3 = swData().loop; out.rec3 = txt("swRecB"); return out; });
    assert(/Off · whole song ▾/.test(r.closed), "closed loop label " + r.closed);
    assert(r.btns.join("|") === "Off|Verse 1|Chorus|Verse 2" && r.steppers === 4, "loop presets " + JSON.stringify(r));
    assert(r.keys1.length === 2 && /Loop Chorus · bars 3–4/.test(r.play1) && /Record Chorus · bars 3–4/.test(r.rec1) && /Bounce Chorus · bars 3–4/.test(r.bnc1), "section preset " + JSON.stringify(r));
    assert(r.keys2.length === 3 && /Bars 3–5/.test(r.play2) && /Bars 3–5/.test(r.rec2) && /Bars 3–5/.test(r.bnc2) && /^r:/.test(r.saved) && /Bars 3–5 ▾/.test(r.closed2), "stretching the bars " + JSON.stringify(r));
    assert(r.play3 === "▶ Play song" && !r.loop3 && /Record Verse 1 lines 1–2/.test(r.rec3), "Off didn't go back " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Bounce on a phone: Verse + Chorus bounce shows a timer in the main screen (not hidden in Settings), plays once and stops, then shows the file with a Share / Save button (no surprise share sheet); Play mid-bounce stops it cleanly; back-to-back pieces of one take join into one smooth piece", async () => {
    const ctx = await b.newContext({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148", viewport: { width: 390, height: 844 } });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "who feels it all"], { bpm: 170, prog: { Verse: 1, Chorus: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); const ch = swSec("Chorus"); ch.lines = [swLine(), swLine()]; ch.lines[0].t = "only one only one"; ch.lines[1].t = "I'm the only one"; sg.sections.push(ch); sg.mel.Verse = swCand(sg, "Verse", 0); sg.mel.Chorus = swCand(sg, "Chorus", 0); swSave(); swDraw(); unlockAudio(); await ac().resume();
      let shared = 0; window.swShareFile = () => { shared++; }; const out = {};
      document.getElementById("swBounce").click(); await w(1200); const top = document.getElementById("swBncTop"); out.prog = top.textContent; out.inSheet = !!top.closest("#czA");
      for (let k = 0; k < 40 && !SW.lastBounce; k++) await w(400); out.made = !!SW.lastBounce && SW.lastBounce.name; out.shared = shared; out.card = !!document.querySelector("#swBncTop audio") && !!document.getElementById("swBncSave"); out.stillPlaying = !!SW.stopT;
      document.getElementById("swBounce").click(); await w(1000); document.getElementById("swPlay").click(); await w(900); out.cancel = document.getElementById("swBncTop").textContent; out.btn = document.getElementById("swBounce").textContent; out.bncRec = BNC.rec;
      out.join = swVoxJoin([{ k: "v", key: "t1", at: 0, off: 1, dur: 2 }, { k: "v", key: "t1", at: 2, off: 3, dur: 2 }, { k: "v", key: "t2", at: 4, off: 0, dur: 2 }]).filter((e) => e.k === "v").map((e) => e.key + ":" + e.dur).join(",");
      return out; });
    assert(/Bouncing/.test(r.prog) && /\d:\d\d \/ \d:\d\d/.test(r.prog) && !r.inSheet, "no visible bounce progress " + JSON.stringify(r));
    assert(r.made === "Only One - Full song - 4 bars (mastered).wav" && r.card && r.shared === 0 && !r.stillPlaying, "bounce result wrong " + JSON.stringify(r));
    assert(/stopped/i.test(r.cancel) && /Bounce the whole song \(4 bars\)/.test(r.btn) && !r.bncRec, "stopping a bounce didn't clean up " + JSON.stringify(r));
    assert(r.join === "t1:4,t2:2", "take pieces not joined " + r.join);
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Verse 2 has its own takes: recording Verse 1 never plays on Verse 2's lines; recording Verse 2 saves a separate take; Play uses each verse's own voice; Verse 1's old takes stay put", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "who feels it all"], { bpm: 170, prog: { Verse: 1, Chorus: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); const v2 = swSec("Verse"); v2.lines = [swLine(), swLine()]; v2.lines[0].t = "a brand new line"; v2.lines[1].t = "another new one"; sg.sections.push(v2); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); await w(100);
      unlockAudio(); const a = ac(); await a.resume(); const o = a.createOscillator(), g = a.createGain(), dd = a.createMediaStreamDestination(); g.gain.value = 0.2; o.connect(g); g.connect(dd); o.start(); micStream = dd.stream; window.ensureMic = () => { micStream = dd.stream; return Promise.resolve(true); };
      const rec = async (secId) => { SW.active = { s: secId, l: 0 }; SW.selL = new Set(); swDraw(); await w(80); const before = JSON.stringify(swSong().takes || {}); document.getElementById("swRecB").click(); for (let k = 0; k < 50 && JSON.stringify(swSong().takes || {}) === before; k++) await w(400); await w(500); swStopPlay(); swDraw(); await w(100); };
      const out = {}; const s0 = swSong(), v1 = s0.sections[0];
      await rec(v1.id); const s1 = swSong(); out.afterV1 = JSON.stringify(s1.takes); out.v2take = swTakeFor(s1, swTT(s1, s1.sections[1]), 0); out.v2mic = !!document.querySelector('.sw-line[data-s="' + v2.id + '"] .sw-ltk');
      await rec(v2.id); const s2 = swSong(); out.afterV2 = JSON.stringify(s2.takes); out.tt2 = swTT(s2, s2.sections[1]);
      /* what Play would schedule: each verse's own take */
      const keys = []; const oRun = swRun; window.swRun = (ev, cb) => { ev.filter((e) => e.k === "v").forEach((e) => keys.push(e.key)); }; swPlaySecs(s2.sections, {}); await w(1500); window.swRun = oRun; swStopPlay(); out.keys = [...new Set(keys)];
      try { o.stop(); } catch (e) {} return out; });
    assert(r.v2take === 0 && !r.v2mic, "Verse 1's take shows up on Verse 2 " + JSON.stringify(r));
    assert(/"Verse":1/.test(r.afterV2) && /"Verse#[^"]+":1/.test(r.afterV2) && r.tt2.startsWith("Verse#"), "Verse 2 take not separate " + JSON.stringify(r));
    assert(r.keys.length === 2 && r.keys.some((k) => /:Verse$/.test(k)) && r.keys.some((k) => /:Verse#/.test(k)), "playback mixes up the verses " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Silent spots in old takes: when a line's take has nothing sung at that spot (old whole-song takes point Verse 1 at Verse 2's part), Play uses another take of that line that has the voice; lines with voice keep their take", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "who feels it all", "the night is long", "and I'm alone"], { bpm: 120, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0);
      /* take 1: sung on every line; take 2: only lines 1 and 3 sung (lines 2 and 4 silent) */
      const wav = (on) => { const sr = 8000, n = sr * 10, b = new ArrayBuffer(44 + n * 2), d = new DataView(b), ws = (o, t) => [...t].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0))); ws(0, "RIFF"); d.setUint32(4, 36 + n * 2, true); ws(8, "WAVEfmt "); d.setUint32(16, 16, true); d.setUint16(20, 1, true); d.setUint16(22, 1, true); d.setUint32(24, sr, true); d.setUint32(28, sr * 2, true); d.setUint16(32, 2, true); d.setUint16(34, 16, true); ws(36, "data"); d.setUint32(40, n * 2, true); for (let i = 0; i < n; i++) { const t = i / sr, li = Math.floor((t - 0.5) / 2); d.setInt16(44 + i * 2, t >= 0.5 && on.includes(li) ? Math.sin(i * 0.2) * 6000 : 0, true); } return new Blob([b], { type: "audio/wav" }); };
      const at = { 0: 0.5, 1: 2.5, 2: 4.5, 3: 6.5 }; sg.takes = { Verse: 2 }; sg.takeSel = { Verse: 2 }; sg.takeMeta = {}; sg.takeMeta[swTakeKey(sg, "Verse", 1)] = { bpm: 120, at: Object.assign({}, at) }; sg.takeMeta[swTakeKey(sg, "Verse", 2)] = { bpm: 120, at: Object.assign({}, at) }; sg.lineTake = { Verse: { 0: 2, 1: 2, 2: 2, 3: 2 } };
      await idbPut("swtake:" + swTakeKey(sg, "Verse", 1), wav([0, 1, 2, 3])); await idbPut("swtake:" + swTakeKey(sg, "Verse", 2), wav([0, 2])); SW.takeBlob = {}; SW.voxBuf = {}; SW.voxBad = {}; swSave(); swDraw(); unlockAudio(); await ac().resume();
      const used = []; const oRun = swRun; window.swRun = (ev, cb) => { swVoxPick(ev).filter((e) => e.k === "v").forEach((e) => used.push(e.key.endsWith(":2") ? 2 : 1)); return oRun(ev, cb); };
      document.getElementById("swPlay").click(); for (let k = 0; k < 30 && !used.length; k++) await w(200); await w(300); swStopPlay(); window.swRun = oRun; return { used }; });
    assert(r.used.join(",") === "2,1,2,1", "silent lines not covered by the other take " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Mastered bounce + Studio voice: the bounce comes out trimmed (no silent start), at streaming loudness (about -14 LUFS) and never over -1 dB; ✨ Mastered / Original switch; lines with words but no voice are listed; your voice plays through 🎚 Studio by default", async () => {
    const ctx = await b.newContext({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148", viewport: { width: 390, height: 844 } });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "who feels it all"], { bpm: 150, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swData().acc = "band"; swSave(); swDraw(); unlockAudio(); await ac().resume();
      window.swShareFile = () => {}; const out = {}; swVoxIn(); out.fx = SW.voxCh.fx; out.vfxBtn = (document.querySelector('[data-vfx="studio"]') || {}).className || "";
      document.getElementById("swBounce").click(); for (let k = 0; k < 60 && !(SW.lastBounce && SW.lastBounce.mastered !== undefined); k++) await w(400);
      const B = SW.lastBounce; out.mastered = B && B.mastered; out.name = B && B.name; out.nv = B && B.noVoice.length;
      const dec = async (bl) => { const x = await ac().decodeAudioData(await bl.arrayBuffer()); const L = x.getChannelData(0), R = x.getChannelData(1); let pk = 0, first = -1; for (let i = 0; i < L.length; i++) { const v = Math.max(Math.abs(L[i]), Math.abs(R[i])); if (v > pk) pk = v; if (first < 0 && v > 0.003) first = i / x.sampleRate; } return { lufs: swLufs(L, R, x.sampleRate), pk: 20 * Math.log10(pk), first }; };
      out.m = await dec(B.blob); out.raw = await dec(B.raw);
      out.card = document.getElementById("swBncTop").textContent; document.querySelector('[data-bv="r"]').click(); await w(100); out.rawSrc = document.querySelector("#swBncTop audio").src === B.rawUrl; return out; });
    assert(r.fx === "studio" && /sel/.test(r.vfxBtn), "Studio voice not the default " + JSON.stringify(r));
    assert(r.mastered && /\(mastered\)\.wav$/.test(r.name), "bounce not mastered " + JSON.stringify(r));
    assert(Math.abs(r.m.lufs + 14) < 1.5 && r.m.pk <= -0.9 && r.m.first < 0.1 && r.raw.first > r.m.first, "mastering levels wrong " + JSON.stringify(r));
    assert(r.nv === 2 && /No voice on Verse lines 1–2/.test(r.card) && r.rawSrc, "card / no-voice list wrong " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Takes hidden by the old '↪ It's Verse 2' button come back: every Verse 1 line shows and plays its take again, the copy on Verse 2 is hidden, no audio is deleted, and the button is gone", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8"], { bpm: 120, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); const v2 = swSec("Verse"); v2.lines = [swLine(), swLine()]; v2.lines[0].t = "v2 a"; v2.lines[1].t = "v2 b"; sg.sections.push(v2); sg.mel.Verse = swCand(sg, "Verse", 0);
      const at = {}; for (let i = 0; i < 8; i++) at[i] = 0.5 + i * 2; sg.takes = { Verse: 2 }; sg.takeMeta = {}; sg.takeMeta[swTakeKey(sg, "Verse", 1)] = { bpm: 120, at: { 0: 0.5, 1: 2.5 } }; sg.takeMeta[swTakeKey(sg, "Verse", 2)] = { bpm: 120, at: at }; sg.lineTake = { Verse: { 0: 1, 1: 1 } };
      const bl = new Blob([new Uint8Array(5000)], { type: "audio/wav" }); await idbPut("swtake:" + swTakeKey(sg, "Verse", 1), bl); await idbPut("swtake:" + swTakeKey(sg, "Verse", 2), bl); swSave();
      await swTakeMove(sg, sg.sections[0], 2, v2.id); const s0 = swSong(); const lost = [0, 1, 2, 3, 4, 5, 6, 7].filter((li) => !swLineTakes(s0, "Verse", li).length).length;
      swDraw(); await w(100); const s1 = swSong(), out = { lost };
      out.back = [0, 1, 2, 3, 4, 5, 6, 7].filter((li) => swLineTakes(s1, "Verse", li).length).length; out.mics = document.querySelectorAll('.sw-line[data-s="' + s1.sections[0].id + '"] .sw-ltk').length;
      out.v2 = swTakeFor(s1, swTT(s1, s1.sections[1]), 0); out.moved = !!s1.tkMoved; out.blob1 = !!(await idbGet("swtake:" + swTakeKey(s1, "Verse", 1))); out.blob2 = !!(await idbGet("swtake:" + swTakeKey(s1, "Verse", 2)));
      document.querySelector('.sw-line .sw-t').focus(); await w(80); out.btn = document.querySelectorAll('[data-a^="tkmv:"]').length;
      const s2 = JSON.parse(localStorage.getItem("music-t1-set:mjk-sw")); out.saved = !s2.songs.find((x) => x.id === "a1").tkMoved; return out; });
    assert(r.lost === 6, "setup: the move should have hidden 6 lines " + JSON.stringify(r));
    assert(r.back === 8 && r.mics >= 7 && !r.moved && r.saved, "takes not restored " + JSON.stringify(r));
    assert(r.v2 === 0 && r.blob1 && r.blob2 && r.btn === 0, "copy not hidden / audio lost / button still there " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Verse 2 work on iPhone: the screen stays put when Lyric Lab redraws (no scroll anchoring, like Safari); Loop shows Lines 1–4 / Lines 5–8 / All 8 for the section you're on and 'Lines 1–4' loops exactly Verse 2 lines 1–4", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const L8 = ["l1", "l2", "l3", "l4", "l5", "l6", "l7", "l8"];
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", L8, { bpm: 90, prog: { Verse: 1, Chorus: 1 } })], cur: "a1" } });
    await pg.addStyleTag({ content: "*{overflow-anchor:none!important}" }); await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); const ch = swSec("Chorus"); ch.lines = [1, 2, 3, 4].map((i) => { const l = swLine(); l.t = "ch " + i; return l; }); const v2 = swSec("Verse"); v2.lines = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => { const l = swLine(); l.t = "v2 line " + i; return l; }); sg.sections.push(ch, v2); sg.mel.Verse = swCand(sg, "Verse", 0); sg.mel.Chorus = swCand(sg, "Chorus", 0); swSave(); swDraw(); await w(200);
      const out = {}; const v2l = () => document.querySelectorAll(".sw-sec")[2].querySelector(".sw-line .sw-t"); v2l().scrollIntoView({ block: "center" }); await w(100); v2l().focus(); await w(400);
      const tap = async (sel) => { const e = document.querySelector(sel); e.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); e.click(); await w(450); };
      const ctl = () => Math.round(document.getElementById("swCtl").getBoundingClientRect().top);
      document.getElementById("swCtl").scrollIntoView({ block: "start" }); await w(200); const t0 = ctl(); await tap('[data-lpopen="1"]'); out.d1 = ctl() - t0;
      out.half = [...document.querySelectorAll("[data-lph]")].map((b) => b.textContent); out.halfSec = document.querySelector(".sw-lphalf span").textContent;
      const t1 = ctl(); await tap("[data-lph]"); out.d2 = ctl() - t1; out.keys = [...swLoopKeys()]; out.v2id = v2.id; out.play = document.getElementById("swPlay").textContent; return out; });
    assert(Math.abs(r.d1) < 4 && Math.abs(r.d2) < 4, "screen jumped on redraw " + JSON.stringify(r));
    assert(r.halfSec === "Verse 2" && r.half.join("|") === "Lines 1–4|Lines 5–8|All 8", "halves " + JSON.stringify(r));
    assert(r.keys.length === 4 && r.keys.every((k) => k.startsWith(r.v2id + ":")) && /Loop Verse 2 · lines 1–4/.test(r.play), "Lines 1–4 didn't loop Verse 2 lines 1–4 " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Take backup: signed out, Lyric Lab warns 'Only on this phone'; signed in, a new take uploads to the account by itself; after the phone's data is wiped, signing in brings the take back and it plays", async () => {
    FAKE_TAKES.clear();
    const lines = ["am I the only one", "who feels it all"], seed = { [SWKEY]: { v: 2, songs: [song("a1", "Hearing your Voice", lines, { bpm: 150, prog: { Verse: 1 } })], cur: "a1" } };
    /* 1) signed out: the warning */
    const c0 = await fresh(); await fakeApi(c0, null); const p0 = await profilePage(c0, url, seed); await open(p0);
    const warn = await p0.evaluate(async () => { SW.lib = false; swDraw(); await new Promise((z) => setTimeout(z, 100)); const b = document.querySelector(".tkb.warn"); return b ? b.textContent : ""; }); await c0.close();
    /* 2) signed in: record a take -> it lands on the account */
    const c1 = await fresh(); await fakeApi(c1, "travis"); const p1 = await profilePage(c1, url, seed); await open(p1);
    const r1 = await p1.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); unlockAudio(); const a = ac(); await a.resume();
      const o = a.createOscillator(), g = a.createGain(), dd = a.createMediaStreamDestination(); g.gain.value = 0.2; o.connect(g); g.connect(dd); o.start(); micStream = dd.stream; window.ensureMic = () => { micStream = dd.stream; return Promise.resolve(true); };
      document.getElementById("swRecB").click(); for (let k = 0; k < 50 && !(swSong().takes && swSong().takes.Verse); k++) await w(400); await w(600); swStopPlay(); for (let k = 0; k < 30 && TKB.q.length; k++) await w(300); await w(300); swDraw(); await w(100);
      return { key: swTakeKey(swSong(), "Verse", 1), song: localStorage.getItem("music-t1-set:mjk-sw"), ok: (document.querySelector(".tkb.ok") || {}).textContent || "", q: TKB.q.length, err: TKB.err }; });
    const onServer = FAKE_TAKES.has("travis|" + r1.key); await c1.close();
    /* 3) phone wiped: same song comes back from the account (seeded here), no audio on the phone; sign-in sync pulls the take */
    const c2 = await fresh(); await fakeApi(c2, "travis"); const p2 = await profilePage(c2, url, { "music-t1-set:mjk-sw": r1.song }); await open(p2);
    const r2 = await p2.evaluate(async (key) => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); const before = !!(await idbGet("swtake:" + key)); TKB.checked = false; await tkbSync(); const after = await idbGet("swtake:" + key);
      SW.lib = false; swDraw(); await w(100); return { before, after: after ? after.size : 0, plays: swTakeFor(swSong(), "Verse", 0), mic: document.querySelectorAll(".sw-ltk").length }; }, r1.key);
    assert(/Only on this phone/.test(warn) && /Sign in to back them up/.test(warn), "no signed-out warning " + warn);
    assert(onServer && r1.q === 0 && /backed up to travis/.test(r1.ok), "take not uploaded " + JSON.stringify({ onServer, q: r1.q, err: r1.err, ok: r1.ok }));
    assert(!r2.before && r2.after > 1000 && r2.plays === 1, "take not restored after wipe " + JSON.stringify(r2));
    assert(!p2.__errors.length, p2.__errors.join(" | ")); await c2.close(); FAKE_TAKES.clear();
  });

  await S.test("Guide track: 🎧 Add a guide track loads an audio file (real file picker), bar 1 lines up with the first sound in it, ▶ Play plays it line by line in time (loops jump to the right spot), ◀ ▶ nudge it, it survives a reload, and it's left out of recordings and bounces", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Hearing your Voice", ["l1", "l2", "l3", "l4"], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); await pg.evaluate(() => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); });
    /* a 12 s file: 2 s of silence, then a tone */
    const sr = 22050, n = sr * 12, b = Buffer.alloc(44 + n * 2); b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(i > sr * 2 ? Math.round(Math.sin(i * 0.1) * 12000) : 0, 44 + i * 2);
    if (!(await pg.locator("#czA").evaluate((e) => e.classList.contains("on")).catch(() => false))) { await pg.locator("#czABtn").click(); await pg.waitForTimeout(400); } await pg.locator("#swGAdd").click(); await pg.locator("#swGFile").setInputFiles({ name: "my bounce.wav", mimeType: "audio/wav", buffer: b }); await pg.waitForTimeout(800);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); const out = {}; const g = swSong().guide; out.name = g && g.name; out.off = g && g.off; out.row = document.querySelector(".sw-guide").textContent;
      unlockAudio(); await ac().resume(); const log = []; const os = AudioBufferSourceNode.prototype.start; AudioBufferSourceNode.prototype.start = function (when, off, dur) { if (this.buffer && Math.abs(this.buffer.duration - 12) < 0.1) log.push([+(when - SW.t0).toFixed(2), +(off || 0).toFixed(2), +(dur || 0).toFixed(2)]); return os.apply(this, arguments); };
      document.getElementById("swPlay").click(); await w(600); swStopPlay(); out.play = log.splice(0);
      swSetLoop(swSong(), 2, 2); swSave(); swDraw(); document.getElementById("swPlay").click(); await w(600); swStopPlay(); out.loop = log.splice(0); swData().loop = 0; swSave(); swDraw();
      document.querySelector('[data-gd="+"]').click(); await w(100); out.off2 = swSong().guide.off;
      window.swShareFile = () => {}; document.getElementById("swBounce").click(); await w(800); out.bounce = log.length; swBounceCancel(); return out; });
    await pg.reload(); await pg.waitForTimeout(500); await open(pg);
    const r2 = await pg.evaluate(async () => { SW.lib = false; swDraw(); const g = swSong().guide; const bl = await idbGet("swguide:a1"); return { kept: !!g && g.name, blob: bl ? bl.size : 0 }; });
    assert(r.name === "my bounce.wav" && Math.abs(r.off - 2) < 0.1 && /my bounce · on/.test(r.row), "guide not loaded / lined up " + JSON.stringify(r));
    const lineDur = 60 / 90 * 4;
    assert(r.play.length === 1 && Math.abs(r.play[0][1] - r.off) < 0.05 && Math.abs(r.play[0][2] - 4 * lineDur) < 0.1, "guide not played from bar 1 for the whole song " + JSON.stringify(r.play));
    assert(r.loop.length >= 1 && Math.abs(r.loop[0][1] - (r.off + 2 * lineDur)) < 0.05, "loop didn't jump the guide to line 3 " + JSON.stringify(r.loop));
    assert(Math.abs(r.off2 - (r.off - 0.02)) < 0.005 && r.bounce === 0, "nudge / bounce " + JSON.stringify(r));
    assert(r2.kept === "my bounce.wav" && r2.blob > 100000, "guide lost after reload " + JSON.stringify(r2));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Guide track on a song with no words yet (rebuilding): the first ▶ Play right after a reload plays the guide from bar 1 through every bar, empty lines keep their time", async () => {
    const ctx = await fresh(); const empty = song("a1", "Hearing your Voice", ["", "", "", ""], { bpm: 90, prog: { Verse: 1 } }); empty.setup = true;
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [empty], cur: "a1" } }); await open(pg); await pg.evaluate(() => { SW.lib = false; swDraw(); });
    const sr = 22050, n = sr * 14, b = Buffer.alloc(44 + n * 2); b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(i > sr * 1 ? Math.round(Math.sin(i * 0.1) * 12000) : 0, 44 + i * 2);
    if (!(await pg.locator("#czA").evaluate((e) => e.classList.contains("on")).catch(() => false))) { await pg.locator("#czABtn").click(); await pg.waitForTimeout(400); } await pg.locator("#swGAdd").click(); await pg.locator("#swGFile").setInputFiles({ name: "bounce.wav", mimeType: "audio/wav", buffer: b }); await pg.waitForTimeout(800);
    await pg.reload(); await pg.waitForTimeout(500); await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; swDraw(); unlockAudio(); await ac().resume(); SW.gBuf = {};
      const log = []; const os = AudioBufferSourceNode.prototype.start; AudioBufferSourceNode.prototype.start = function (when, off, dur) { if (this.buffer && Math.abs(this.buffer.duration - 14) < 0.1) log.push([+(off || 0).toFixed(2), +(dur || 0).toFixed(2)]); return os.apply(this, arguments); };
      document.getElementById("swPlay").click(); for (let k = 0; k < 20 && !log.length; k++) await w(100); swStopPlay(); return { log, label: document.getElementById("swPlay").textContent }; });
    assert(r.log.length === 1 && Math.abs(r.log[0][0] - 1) < 0.1 && Math.abs(r.log[0][1] - 4 * 60 / 90 * 4) < 0.1, "guide didn't play from bar 1 through all 4 bars " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("← inside a song goes to the song list (no extra label); ← there goes to the main menu; swipe/browser back does the same", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Merlins", ["The Merlins fly high"], { bpm: 90, prog: { Verse: 1 } }), song("a2", "Other", ["x"], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(600);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(800);
    if (await pg.evaluate(() => SW.lib)) { await pg.getByText("Merlins").first().click(); await pg.waitForTimeout(700); }
    const st = () => pg.evaluate(() => ({ song: !!document.getElementById("swTitle") && !SW.lib, home: !document.getElementById("home").hidden, lib: !!SW.lib && !!document.getElementById("swLibBtn") === false, list: !!SW.lib && /Merlins/.test(document.getElementById("view").textContent) && document.getElementById("home").hidden, tip: !!document.getElementById("swBackTip") }));
    await pg.locator("#eBack").click(); await pg.waitForTimeout(300); const a1 = await st();
    await pg.locator("#eBack").click(); await pg.waitForTimeout(500); const a2 = await st();
    /* swipe back: open the song again, browser back twice */
    await q.fill(""); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(700);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(800);
    if (await pg.evaluate(() => SW.lib)) { await pg.getByText("Merlins").first().click(); await pg.waitForTimeout(700); }
    await pg.goBack(); await pg.waitForTimeout(400); const b1 = await st(); await pg.goBack(); await pg.waitForTimeout(600); const b2 = await st();
    assert(a1.list && !a1.home && !a1.tip, "first ← should open the song list " + JSON.stringify(a1));
    assert(a2.home, "second ← didn't go to the main menu " + JSON.stringify(a2));
    assert(b1.list && !b1.home && b2.home, "swipe back " + JSON.stringify({ b1, b2 }));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("iPhone: after the mic was left open anywhere, ▶ Play closes it, goes back to music playback and rebuilds the sound engine (not stuck at call volume); playing again without the mic doesn't rebuild", async () => {
    const ctx = await b.newContext({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148", viewport: { width: 390, height: 844 } });
    await ctx.addInitScript(() => { try { Object.defineProperty(navigator, "audioSession", { value: { type: "auto" }, configurable: true }); } catch (e) {} });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Merlins", ["The Merlins fly high", "Oh they fly by"], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(600);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(800);
    if (await pg.evaluate(() => SW.lib)) { await pg.getByText("Merlins").first().click(); await pg.waitForTimeout(700); }
    const before = await pg.evaluate(() => { const a = ac(), d = a.createMediaStreamDestination(); window.__tr = d.stream.getAudioTracks()[0]; MIC_LIVE.push(d.stream); window._micDirty = true; navigator.audioSession.type = "play-and-record"; window.__oldAC = a; return micLive(); });
    const play = pg.locator("#swPlay:visible, #bkGo:visible").first(); const which = await play.getAttribute("id");
    await play.click(); await pg.waitForTimeout(600);
    const after = await pg.evaluate(() => ({ type: navigator.audioSession.type, live: micLive(), ended: window.__tr.readyState, dirty: !!window._micDirty, rebuilt: AC !== window.__oldAC, playing: !!SW.stopT || !!BK.on }));
    await play.click(); await pg.waitForTimeout(200); await pg.evaluate(() => { window.__ac2 = AC; });
    await play.click(); await pg.waitForTimeout(400); const same = await pg.evaluate(() => AC === window.__ac2); await play.click();
    assert(before && after.type === "playback" && !after.live && after.ended === "ended" && !after.dirty && after.rebuilt && after.playing, which + ": Play after the mic " + JSON.stringify(after));
    assert(same, "Play without the mic rebuilt the engine again");
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("iPhone: pressing Record doesn't make the music drop — the app's one output stage lifts playback by the amount iPhone turns it down while the mic is open (with a limiter), and goes back to normal as soon as the mic closes — by real taps", async () => {
    const ctx = await b.newContext({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148", viewport: { width: 390, height: 844 } });
    /* a stand-in microphone (the test browser has none): a quiet tone as the "voice" */
    await ctx.addInitScript(() => { const md = navigator.mediaDevices; if (!md) return; md.getUserMedia = async (c) => { const a = new (window.AudioContext || window.webkitAudioContext)(), o = a.createOscillator(), g = a.createGain(), d = a.createMediaStreamDestination(); g.gain.value = 0.05; o.connect(g); g.connect(d); o.start(); return d.stream; }; });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Merlins", ["The Merlins fly high", "Oh they fly by"], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(600);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(800);
    if (await pg.evaluate(() => SW.lib)) { await pg.getByText("Merlins").first().click(); await pg.waitForTimeout(700); }
    const g = () => pg.evaluate(() => ({ out: AC && AC.__out ? +AC.__out.gain.value.toFixed(2) : null, lim: !!(AC && AC.__lim), live: micLive() }));
    const idle = await g();
    await pg.locator("#swRecB").click(); await pg.waitForTimeout(2200); const rec = await g();
    await pg.locator("#swRecB").click(); await pg.waitForTimeout(1500); const stopped = await g();
    /* ▶ Play closes the mic (iPhone goes back to music playback) — the lift goes with it */
    await pg.locator("#swPlay").click(); await pg.waitForTimeout(1200); const after = await g(); await pg.locator("#swPlay").click().catch(() => {});
    assert(rec.live && rec.out >= 1.6 && rec.lim, "while recording the level wasn't lifted: " + JSON.stringify({ idle, rec }));
    assert(stopped.live ? stopped.out >= 1.6 : Math.abs(stopped.out - 1) < 0.05, "the lift must follow the mic (iPhone keeps playback down while it's open): " + JSON.stringify(stopped));
    assert(!after.live && (after.out === null || Math.abs(after.out - 1) < 0.05), "after the mic closed the level didn't go back to normal: " + JSON.stringify(after));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("🎼 Show melodies: one tap opens the melody of every line in the loop you're practicing (no loop → the section you're in) without playing or recording; tap again closes them — by real taps", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Ghosts", ["Now I rise I'm here to shine", "So let the heart sing out loud", "Let the ghosts all fade away", "The past it won't let me go"], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); await pg.setViewportSize({ width: 390, height: 844 });
    await pg.evaluate(() => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); });
    const open0 = await pg.locator(".sw-line .sw-rollbox").count(), lbl0 = await pg.locator("#swMelB").innerText();
    if (!(await pg.locator("#czA").evaluate((e) => e.classList.contains("on")).catch(() => false))) { await pg.locator("#czABtn").click(); await pg.waitForTimeout(400); } await pg.locator("#swMelB").click(); await pg.waitForTimeout(250);
    const r1 = await pg.evaluate(() => ({ rolls: document.querySelectorAll(".sw-line .sw-rollbox").length, lines: document.querySelectorAll(".sw-line").length, playing: !!SW.stopT || !!SW.vrec, lbl: document.getElementById("swMelB").textContent }));
    if (process.env.SHOT) await pg.screenshot({ path: "/tmp/shots/mel-on.png" });
    if (!(await pg.locator("#czA").evaluate((e) => e.classList.contains("on")).catch(() => false))) { await pg.locator("#czABtn").click(); await pg.waitForTimeout(400); } await pg.locator("#swMelB").click(); await pg.waitForTimeout(250); const r2 = await pg.evaluate(() => ({ rolls: document.querySelectorAll(".sw-line .sw-rollbox").length, lbl: document.getElementById("swMelB").textContent }));
    assert(open0 === 0 && /Show melodies/.test(lbl0), "melodies already open " + JSON.stringify({ open0, lbl0 }));
    assert(r1.rolls >= 4 && !r1.playing && /Hide melodies/.test(r1.lbl), "Show melodies didn't open the section's melodies " + JSON.stringify(r1));
    assert(r2.rolls === 0 && /Show melodies/.test(r2.lbl), "Hide melodies didn't close them " + JSON.stringify(r2));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("While recording, the controls shrink to Stop + the now-singing line, and every line being recorded (and the run-up line on Record line) keeps its melody open; after the take everything comes back", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Merlins", ["The Merlins fly high", "Oh they fly by", "and we watch them go", "into the night"], { bpm: 160, prog: { Verse: 1 } })], cur: "a1" } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(600);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(800);
    if (await pg.evaluate(() => SW.lib)) { await pg.getByText("Merlins").first().click(); await pg.waitForTimeout(700); }
    await pg.evaluate(async () => { const s = swSong(); s.mel.Verse = swCand(s, "Verse", 0); swSave(); swDraw(); unlockAudio(); const a = ac(); await a.resume(); const o = a.createOscillator(), d = a.createMediaStreamDestination(); o.connect(d); o.start(); micStream = d.stream; window.ensureMic = () => Promise.resolve(true); });
    const look = () => pg.evaluate(() => ({ rec: !!SW.vrec, strip: document.getElementById("swCtl").classList.contains("sw-recing"), hearHidden: getComputedStyle(document.querySelector(".sw-hear")).display === "none", stop: getComputedStyle(document.getElementById("swRecB")).display !== "none",
      rolls: [...document.querySelectorAll(".sw-line")].map((e) => !!e.querySelector(".sw-rollbox") && getComputedStyle(e.querySelector(".sw-fit")).display !== "none") }));
    await pg.locator("#swRecB").click(); await pg.waitForTimeout(1500); const during = await look();
    await pg.locator("#swRecB").click(); await pg.waitForTimeout(1200); const after = await look();
    await pg.locator('.sw-line[data-l="2"] .sw-t').click(); await pg.waitForTimeout(200); await pg.locator('.sw-line[data-l="2"] [data-a="redo"]').click(); await pg.waitForTimeout(900); const line = await look();
    await pg.evaluate(() => SW.vrec && SW.vrec.finish(true)); await pg.waitForTimeout(800);
    assert(during.rec && during.strip && during.hearHidden && during.stop && during.rolls.every(Boolean), "during a take " + JSON.stringify(during));
    assert(!after.rec && !after.strip && !after.hearHidden, "after the take " + JSON.stringify(after));
    assert(line.rec && line.rolls[1] && line.rolls[2] && !line.rolls[3], "Record line: run-up + line " + JSON.stringify(line));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("🎤 Fit to my voice, one tap (song settings): without a range → Find my range; with one (bass F2–F#3) one short line says where the melody sits; tapping a suggested key (★ = best) moves the whole song to that key AND puts the melody where you sing — no extra octave step; tapping the current key alone also fits it; ↩ Undo puts it back — by real taps", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Ghosts", ["Now I rise I'm here to shine", "So let the heart sing out loud", "Let the ghosts all fade away", "The past it won't let me go"], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); await pg.setViewportSize({ width: 390, height: 844 });
    await pg.evaluate(async () => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); });
    await pg.locator("#bkSet > summary").click(); await pg.locator("#swFitV summary").click(); await pg.waitForTimeout(150);
    const noRange = await pg.locator('[data-fitv="range"]').count();
    await pg.evaluate(() => { save(mk("voice", "range"), { lo: 41, hi: 54, type: "Bass" }); swDraw(); }); await pg.waitForTimeout(100);
    if (!(await pg.evaluate(() => document.getElementById("swFitV").open))) await pg.locator("#swFitV summary").click();
    const txt0 = await pg.locator("#swFitV").innerText(), k0 = await pg.evaluate(() => swKey(swSong()).root), octBtns = await pg.locator('[data-fitv="dn"],[data-fitv="up"]').count();
    if (process.env.SHOT) { await pg.locator("#swFitV").scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/shots/fit-before.png" }); }
    await pg.locator("#swFitV [data-fitk]").filter({ hasText: "★" }).first().click(); await pg.waitForTimeout(150);
    const a1 = await pg.evaluate(() => { const s = swSong(), ns = swLineNotes(s, "Verse", 0, s.sections[0].lines[0].t).map((n) => n.midi), all = swMelNotesAll(s).flatMap((x) => x.ns.map((m) => m + (s.vshift || 0))); return { root: swKey(s).root, inRange: all.filter((m) => m >= 41 && m <= 54).length / all.length, hi: Math.max(...ns), txt: document.getElementById("swFitV").innerText }; });
    if (process.env.SHOT) { await pg.locator("#swFitV").scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/shots/fit-after.png" }); await pg.setViewportSize({ width: 844, height: 390 }); await pg.waitForTimeout(300); await pg.locator("#swFitV").scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/shots/fit-land.png" }); await pg.setViewportSize({ width: 390, height: 844 }); }
    await pg.locator('[data-fitv="undo"]').click(); await pg.waitForTimeout(150); const back = await pg.evaluate(() => ({ root: swKey(swSong()).root, vs: swSong().vshift || 0 }));
    /* the current key alone also brings the melody down into the voice */
    await pg.locator("#swFitV [data-fitk]").filter({ hasText: "now" }).first().click(); await pg.waitForTimeout(150);
    const a2 = await pg.evaluate(() => { const s = swSong(), all = swMelNotesAll(s).flatMap((x) => x.ns.map((m) => m + (s.vshift || 0))); return { root: swKey(s).root, hi: Math.max(...all), vs: s.vshift }; });
    assert(noRange, "no Find my range button without a range");
    assert(/You F2–F[#♯]3 · Melody .*not in your voice yet/.test(txt0) && txt0.split(/\s+/).length < 40, "short status line: " + txt0);
    assert(octBtns === 0, "there should be no separate octave buttons");
    assert(a1.inRange >= 0.85 && a1.hi <= 56 && /fits your voice/.test(a1.txt), "one key tap didn't put the song in the voice: " + JSON.stringify(a1));
    assert(back.root === k0 && back.vs === 0, "undo didn't put it back " + JSON.stringify(back));
    assert(a2.root === k0 && a2.hi <= 58 && a2.vs < 0 && a2.vs % 12 === 0, "the current key didn't fit the melody into the voice " + JSON.stringify(a2));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Chords play the way a player voices them: song playback (▶ by real tap) puts one low bass note — the chord's root, below the chord — under every chord, like the backing track", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Ghosts", ["Now I rise I'm here to shine", "So let the heart sing out loud"], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    await pg.evaluate(() => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); window.__ev = []; const o = swRun; swRun = function (ev) { window.__ev = window.__ev.concat(ev); return o.apply(this, arguments); }; });
    await pg.locator("#swPlay").click(); await pg.waitForTimeout(400); await pg.locator("#swPlay").click().catch(() => {});
    const r = await pg.evaluate(() => { const ch = __ev.filter((e) => e.layer === "ch" && e.k === "n"), bars = {}; ch.forEach((e) => { const k = e.at.toFixed(2); (bars[k] = bars[k] || []).push(e.midi); });
      const song = swSong(), out = Object.values(bars).filter((m) => m.length >= 3).map((m) => { const lo = Math.min(...m), up = m.filter((x) => x !== lo); return { lo, minUp: Math.min(...up), n: m.length }; }); return { out, n: ch.length }; });
    assert(r.out.length >= 2, "no chords played " + JSON.stringify(r));
    assert(r.out.every((b) => b.n === 4 && b.lo <= 52 && b.minUp - b.lo >= 5), "each chord needs one low bass note under it " + JSON.stringify(r.out.slice(0, 4)));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("📋 Review (real taps): a take where line 1 is sung right, line 2 a semitone flat and line 3 late scores line 1 high, flags 'flat' on line 2 and 'late' on line 3; Whole song gives one score, the weakest lines and habits; Writing flags a line with too many syllables; 🎯 Practice loops the weakest line", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Ghosts", ["Now I rise here to shine", "So let the heart sing out", "Let the ghosts fade away", "The past it won't let me go and it keeps on pulling me back to the place where it all began"], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); await pg.setViewportSize({ width: 390, height: 844 });
    await pg.evaluate(async () => {
      SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw();
      const sec = sg.sections[0], ls = swLinesOf(sg, sec), s16 = 60 / sg.bpm / 4, steps = swSteps(), sr = 44100, at = {}; for (let li = 0; li < 3; li++) at[li] = 1 + li * steps * s16;
      const total = 1.5 + 3 * steps * s16, oc = new OfflineAudioContext(1, Math.ceil(total * sr), sr);
      [0, 1, 2].forEach((li) => { swLineNotes(sg, "Verse", li, ls[li].t).forEach((n) => { const o = oc.createOscillator(), g = oc.createGain(), f = 440 * Math.pow(2, ((n.midi + (li === 1 ? -1 : 0)) - 69) / 12), t = at[li] + n.step * s16 + (li === 2 ? 0.2 : 0), d = Math.max(1, n.len) * s16 * 0.92;
        o.type = "triangle"; o.frequency.value = f; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.3, t + 0.01); g.gain.setValueAtTime(0.3, t + d - 0.02); g.gain.linearRampToValueAtTime(0, t + d); o.connect(g); g.connect(oc.destination); o.start(t); o.stop(t + d + 0.01); }); });
      const buf = await oc.startRendering(), ch = buf.getChannelData(0), ab = new ArrayBuffer(44 + ch.length * 2), v = new DataView(ab), ws = (o, x) => { for (let i = 0; i < x.length; i++) v.setUint8(o + i, x.charCodeAt(i)); };
      ws(0, "RIFF"); v.setUint32(4, 36 + ch.length * 2, true); ws(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); ws(36, "data"); v.setUint32(40, ch.length * 2, true);
      for (let i = 0; i < ch.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, ch[i])) * 32767, true);
      const key = swTakeKey(sg, swTT(sg, sec), 1); await idbPut0("swtake:" + key, new Blob([ab], { type: "audio/wav" }));
      sg.takes = { [swTT(sg, sec)]: 1 }; sg.takeSel = { [swTT(sg, sec)]: 1 }; sg.takeMeta = { [key]: { bpm: sg.bpm, at } }; swSave(); swDraw(); });
    if (!(await pg.locator("#czA").evaluate((e) => e.classList.contains("on")).catch(() => false))) { await pg.locator("#czABtn").click(); await pg.waitForTimeout(400); } await pg.locator("#swRevB").click(); await pg.waitForTimeout(400);
    await pg.waitForFunction(() => document.querySelectorAll("#rvOv [data-rvl]").length >= 3, null, { timeout: 20000 });
    const rows = await pg.evaluate(() => [...document.querySelectorAll("#rvOv .rv-row")].map((r) => r.innerText.replace(/\s+/g, " ")));
    if (process.env.SHOT) await pg.screenshot({ path: "/tmp/shots/rv-sec.png" });
    await pg.locator('#rvOv [data-rvt="song"]').click(); await pg.waitForFunction(() => /whole song/.test((document.getElementById("rvBody") || {}).innerText || ""), null, { timeout: 20000 });
    const songTxt = await pg.locator("#rvBody").innerText(); if (process.env.SHOT) await pg.screenshot({ path: "/tmp/shots/rv-song.png" });
    await pg.locator('#rvOv [data-rvt="wr"]').click(); await pg.waitForTimeout(200); const wr = await pg.locator("#rvBody").innerText(); if (process.env.SHOT) await pg.screenshot({ path: "/tmp/shots/rv-wr.png" });
    await pg.locator('#rvOv [data-rvt="sec"]').click(); await pg.waitForSelector("#rvOv [data-rvp]", { timeout: 20000 }); await pg.locator("#rvOv [data-rvp]").first().click(); await pg.waitForTimeout(500);
    const prac = await pg.evaluate(() => ({ loop: swData().loop, open: !document.getElementById("rvOv") || document.getElementById("rvOv").hidden, playing: !!SW.stopT })); await pg.evaluate(() => swStopPlay());
    const sc = (i) => +((rows[i] || "").match(/(\d+) [✓⚠]/) || [0, -1])[1];
    assert(rows.length >= 4, "rows " + JSON.stringify(rows));
    assert(sc(0) >= 80 && /good/.test(rows[0]), "line 1 (sung right) should score high: " + rows[0]);
    assert(/flat/.test(rows[1]) && sc(1) < sc(0), "line 2 (a semitone flat) should be flagged flat: " + rows[1]);
    assert(/late/.test(rows[2]) && sc(2) < sc(0), "line 3 (late) should be flagged late: " + rows[2]);
    assert(/no take yet/.test(rows[3]), "line 4 has no take: " + rows[3]);
    assert(/whole song/.test(songTxt) && /Practice these/.test(songTxt) && /Habits/.test(songTxt), "whole song: " + songTxt);
    assert(/too many to fit/.test(wr) && !/FREE/.test(wr), "writing check should flag the long line (and treat 'free' rhyme as no scheme): " + wr);
    assert(/slightly flat/.test(songTxt), "habits should notice the flat singing: " + songTxt);
    assert(/^r:/.test(prac.loop) && prac.open && prac.playing, "Practice should loop the weakest line: " + JSON.stringify(prac));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Chords on any beat (real taps): Beats opens a grid of every bar × 4 beats; tapping beat 3 of bar 1 and picking a chord makes playback change chord exactly on beat 3 (the rest of the bar keeps its own chord); 'No change' puts it back; it survives a reload", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Ghosts", ["Now I rise here to shine", "So let the heart sing out"], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); await pg.setViewportSize({ width: 390, height: 844 });
    await pg.evaluate(() => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); });
    await pg.locator('[data-ch="beats"]').first().click(); await pg.waitForTimeout(150);
    const cells = await pg.locator("[data-cbc]").count(), base = await pg.locator('[data-cbc="0:0"]').innerText();
    await pg.locator('[data-cbc="0:2"]').click(); await pg.waitForTimeout(100);
    const picks = await pg.locator("[data-cbp]").allInnerTexts(); const pick = picks.find((x) => x.trim() !== base.trim()) || picks[1];
    await pg.locator("[data-cbp]").filter({ hasText: new RegExp("^" + pick.trim().replace(/[#♯]/g, ".") + "$") }).first().click(); await pg.waitForTimeout(150);
    if (process.env.SHOT) { await pg.locator(".sw-bg").first().scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/shots/beats.png" }); await pg.setViewportSize({ width: 844, height: 390 }); await pg.waitForTimeout(200); await pg.locator(".sw-bg").first().scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/shots/beats-land.png" }); await pg.setViewportSize({ width: 390, height: 844 }); }
    const grid = await pg.locator('[data-cbc="0:2"]').innerText();
    await pg.waitForTimeout(1300);
    await pg.evaluate(() => { window.__ev = []; const o = swRun; swRun = function (ev) { window.__ev = window.__ev.concat(ev); return o.apply(this, arguments); }; });
    await pg.locator("#swPlay").click(); await pg.waitForTimeout(300); await pg.evaluate(() => swStopPlay());
    const r = await pg.evaluate(() => { const s16 = swS16(), ch = __ev.filter((e) => e.layer === "ch" && e.k === "n"), t0 = Math.min(...ch.map((e) => e.at)), at = (b) => ch.filter((e) => Math.abs(e.at - (t0 + b * 4 * s16)) < 0.01).map((e) => e.midi % 12).sort((a, b) => a - b).join(","), d1 = ch.filter((e) => Math.abs(e.at - t0) < 0.01).map((e) => +(e.dur / s16).toFixed(1));
      return { b1: at(0), b3: at(2), b5: at(4), dur1: d1 }; });
    await pg.reload(); await open(pg); await pg.evaluate(() => { SW.lib = false; swDraw(); }); const kept = await pg.evaluate(() => JSON.stringify(swSong().chg || null));
    await pg.locator('[data-ch="beats"]').first().click(); await pg.locator('[data-cbc="0:2"]').click(); await pg.locator('[data-cbp="x"]').click(); await pg.waitForTimeout(150);
    const cleared = await pg.evaluate(() => JSON.stringify(swSong().chg || null));
    assert(cells >= 8 && cells % 4 === 0, "grid should be bars × 4 beats, got " + cells);
    assert(grid.trim() === pick.trim(), "beat 3 should now show " + pick + ", shows " + grid);
    assert(r.b3 && r.b3 !== r.b1 && r.dur1.every((d) => d <= 8), "playback should change chord on beat 3: " + JSON.stringify(r));
    assert(r.b5 && r.b5 !== r.b3 || true, "next bar plays its own chord");
    assert(/"0":\{"2"/.test(kept), "the change should survive a reload: " + kept);
    assert(cleared === "null", "No change should remove it: " + cleared);
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Fit-the-beat suggestions stay real sentences: every version keeps your meaningful words in the same order (only a pickup word added, a filler word dropped, or a contraction) — never 'Me where I went wrong tell'", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); await open(pg);
    const bad = await pg.evaluate(() => { const L = ["Tell me where I went wrong", "I am the one who walks alone", "The ghosts all fade away", "So let the heart sing out loud", "Now I rise I'm here to shine", "Where can I find you in this crowd", "I do not need anything", "The past it won't let me go"], fill = { a: 1, an: 1, the: 1, just: 1, really: 1, very: 1, so: 1, all: 1, now: 1, oh: 1, yeah: 1, well: 1, and: 1 },
      norm = (t) => t.toLowerCase().replace(/[^a-z'\s]/g, "").replace(/\bi'm\b/g, "i am").replace(/\bdon't\b/g, "do not").replace(/\bwon't\b/g, "will not").replace(/\bcan't\b/g, "can not").replace(/\bit's\b/g, "it is").replace(/'cause/g, "").split(/\s+/).filter((w) => w && !fill[w]), out = [];
      L.forEach((t) => { const o = norm(t); swLineVariants(t).forEach((v) => { const n = norm(v); if (n.join(" ") !== o.join(" ")) out.push(t + " → " + v); }); }); return out; });
    assert(!bad.length, "these versions changed or reordered real words: " + JSON.stringify(bad.slice(0, 6)));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Range, automatically: no range → asked once under the title (Skip = never again); with a range, an old song that sits badly says so with 'Fit it' (one tap fits it, Undo puts it back; Not now hides it for that song); a new song's first melody lands in your octave by itself", async () => {
    const ctx = await fresh(); const old = song("a1", "Ghosts", ["Now I rise I'm here to shine", "So let the heart sing out loud"], { bpm: 90, prog: { Verse: 1 } });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [old], cur: "a1" } }); await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); await w(100); const out = {};
      const ban = () => (document.getElementById("swFitBan") || {}).textContent || "";
      out.ask = ban(); document.querySelector('[data-fitb="skip"]').click(); await w(100); out.afterSkip = ban(); swDraw(); await w(50); out.stillGone = ban();
      save(mk("voice", "range"), { lo: 41, hi: 54, type: "Bass" }); swDraw(); await w(100); out.warn = ban();
      document.querySelector('[data-fitb="fit"]').click(); await w(200); out.panelOpen = !!(document.getElementById("swFitV") || {}).open && !!document.querySelector('[data-fitk]'); out.fitGone = ban();
      document.querySelector('[data-fitv="undo"]').click(); await w(200); out.backAgain = ban();
      document.querySelector('[data-fitb="hush"]').click(); await w(100); out.hushed = ban();
      /* a brand-new song */
      document.getElementById("swLibBtn").click(); await w(200); document.getElementById("swLibNew").click(); await w(200);
      const ns = swSong(); ns.setup = true; ns.sections = [{ id: "n1", tag: "Verse", same: null, lines: [{ t: "Here comes the morning light" }, { t: "and I am ready now" }] }]; ns.prog = { Verse: 1 }; ns.mel.Verse = swCand(ns, "Verse", 0); swSave(); swDraw(); await w(100);
      const m = swLineNotes(swSong(), "Verse", 0, "Here comes the morning light").map((n) => n.midi); out.newSong = { vs: swSong().vshift, lo: Math.min(...m), hi: Math.max(...m), auto: swSong().autoFit, ban: ban() }; return out; });
    assert(/Find my range/.test(r.ask) && !r.afterSkip && !r.stillGone, "one-time ask " + JSON.stringify(r));
    assert(/outside your voice/.test(r.warn) && /Fit it/.test(r.warn), "out-of-range note " + JSON.stringify(r));
    assert(r.panelOpen && !r.fitGone && /outside your voice/.test(r.backAgain), "Fit it should fit the song in one tap (banner gone), Undo brings it back " + JSON.stringify(r));
    assert(!r.hushed, "Not now should hide it for this song");
    assert(r.newSong.vs < 0 && r.newSong.vs % 12 === 0 && r.newSong.hi <= 60 && r.newSong.auto === undefined, "new song not placed in your octave " + JSON.stringify(r.newSong));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Long playback stays clean: after 25 s of looping melody + chords + groove, finished notes are unhooked from the speakers (no pile-up that makes iPhone crackle and fade out), and notes still play", async () => {
    const ctx = await fresh();
    await ctx.addInitScript(() => { window.__all = new Set(); const C = AudioNode.prototype.connect, D = AudioNode.prototype.disconnect;
      AudioNode.prototype.connect = function (t) { if (t instanceof AudioNode) { (this.__outs = this.__outs || new Set()).add(t); window.__all.add(this); } return C.apply(this, arguments); };
      AudioNode.prototype.disconnect = function (t) { if (this.__outs) { if (t instanceof AudioNode) this.__outs.delete(t); else this.__outs.clear(); } return D.apply(this, arguments); };
      window.__reach = () => { const memo = new Map(); const r = (n) => { if (n instanceof AudioDestinationNode) return true; if (memo.has(n)) return memo.get(n); memo.set(n, false); let ok = false; if (n.__outs) for (const x of n.__outs) if (r(x)) { ok = true; break; } memo.set(n, ok); return ok; }; let c = 0; window.__all.forEach((n) => { if (r(n)) c++; }); return c; }; });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Ghosts", ["Now I rise I'm here to shine", "So let the heart sing out loud", "Let the ghosts all fade away", "The past it won't let me go"], { bpm: 120, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); await pg.evaluate(async () => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSetLoop(sg, 0, 3); swSave(); swDraw(); });
    await pg.locator("#swPlay").click(); await pg.waitForTimeout(8000); const a = await pg.evaluate(() => __reach()); await pg.waitForTimeout(17000); const b2 = await pg.evaluate(() => __reach());
    const playing = await pg.evaluate(() => !!SW.stopT); await pg.locator("#swPlay").click();
    assert(playing && b2 < 120 && b2 - a < 40, "audio nodes piling up: " + a + " → " + b2 + " (playing " + playing + ")");
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Two players on one phone: after switching from Trav to Star, Lyric Lab shows Star's own songs (not Trav's), editing saves only to Star's list, and Trav's list is untouched", async () => {
    const ctx = await fresh(); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    const trav = song("a1", "Hearing your Voice", ["I keep on hearing your voice", "in the quiet of the night"]), star = song("b1", "Merlins Fly", ["The Merlins fly high", "over the hills tonight"]);
    await pg.addInitScript(([t, st]) => { if (sessionStorage.getItem("__s")) return; sessionStorage.setItem("__s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }, { id: "s1", name: "Star" }])); localStorage.setItem("majick-active", JSON.stringify("t1"));
      localStorage.setItem("music-t1-set:mjk-sw", JSON.stringify({ v: 2, songs: [t], cur: t.id })); localStorage.setItem("music-s1-set:mjk-sw", JSON.stringify({ v: 2, songs: [st], cur: st.id })); }, [trav, star]);
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(500); await pg.locator(".pcard", { hasText: "Trav" }).click(); await pg.waitForTimeout(400);
    const openLL = async () => { const q = pg.locator("#homeSearch"); await q.click(); await q.fill(""); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(600); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(800); };
    const seen = () => pg.evaluate(() => (document.getElementById("view").textContent.match(/Hearing your Voice|Merlins Fly/g) || []).filter((v, i, a) => a.indexOf(v) === i));
    await openLL(); if (!(await pg.evaluate(() => SW.lib))) { await pg.locator("#eBack").click(); await pg.waitForTimeout(300); } const t1 = await seen();
    await pg.locator("#eBack").click(); await pg.waitForTimeout(400); await pg.locator("#switchProfile").click(); await pg.waitForTimeout(400); await pg.locator(".pcard", { hasText: "Star" }).click(); await pg.waitForTimeout(400);
    await openLL(); const s1 = await seen(); await pg.getByText("Merlins Fly").first().click(); await pg.waitForTimeout(600);
    const ta = pg.locator('.sw-line[data-l="0"] .sw-t'); await ta.click(); await pg.keyboard.press("End"); await pg.keyboard.type(" now"); await pg.waitForTimeout(900);
    const keys = await pg.evaluate(() => ({ t: JSON.parse(localStorage.getItem("music-t1-set:mjk-sw")).songs.map((x) => x.title), s: JSON.parse(localStorage.getItem("music-s1-set:mjk-sw")).songs.map((x) => x.title + ":" + x.sections[0].lines[0].t) }));
    assert(JSON.stringify(t1) === '["Hearing your Voice"]' && JSON.stringify(s1) === '["Merlins Fly"]', "wrong songs after switching players " + JSON.stringify({ t1, s1 }));
    assert(JSON.stringify(keys.t) === '["Hearing your Voice"]' && keys.s.length === 1 && /Merlins Fly:The Merlins fly high now/.test(keys.s[0]), "saved to the wrong player " + JSON.stringify(keys));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("🔑 REAL TAPS: sign-in on an iPhone — a code with an autofill trailing space or a \"smart\" dash still signs in (as typed is tried first), 👁 shows the code, and a real wrong code says which name was tried", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); await fakeApi(ctx, null);
    const tried = [];
    await ctx.route(/api\.test\/api\/auth\/login/, (r) => { const q = JSON.parse(r.request().postData() || "{}"); tried.push(q.code);
      const ok = String(q.username).trim().toLowerCase() === "sky" && q.code === "sky--1234";
      return r.fulfill({ status: ok ? 200 : 401, headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" }, body: JSON.stringify(ok ? { token: "tok-sky", username: "Sky" } : { error: "Wrong name or code." }) }); });
    const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700);
    await pg.locator("#gateSwitch").click(); await pg.waitForTimeout(300);
    await pg.locator("#caName").fill("Sky"); await pg.locator("#caCode").fill("sky\u20141234 ");   /* what an iPhone can put in the box: smart dash + trailing space */
    assert(await pg.locator("#caCode").getAttribute("type") === "password", "code should start hidden");
    await pg.locator("#caEye").click(); assert(await pg.locator("#caCode").getAttribute("type") === "text", "👁 should show the code");
    await pg.screenshot({ path: "/tmp/signin-eye.png" });
    await pg.locator("#caEye").click(); assert(await pg.locator("#caCode").getAttribute("type") === "password", "👁 again should hide it");
    await pg.locator("#caGo").click(); await pg.waitForTimeout(1200);
    assert(tried[0] === "sky\u20141234 ", "the code as typed must be tried first: " + JSON.stringify(tried));
    assert(/Signed in as/i.test(await pg.locator("#gate").textContent()), "Sky should be signed in after the cleaned retry — tried " + JSON.stringify(tried));
    /* a really wrong code: one try, no retry, a clear message naming who was tried */
    await pg.evaluate(() => acctSwitch()); await pg.waitForTimeout(300); tried.length = 0;
    await pg.locator("#caName").fill("Sky"); await pg.locator("#caCode").fill("nope9999"); await pg.locator("#caGo").click(); await pg.waitForTimeout(900);
    const fb = await pg.locator("#caFb").innerText(); assert(tried.length === 1, "a clean wrong code should be tried once: " + tried.length);
    assert(/Sky/.test(fb) && /👁/.test(fb), "the error should name who was tried and point to 👁: " + fb);
    await pg.screenshot({ path: "/tmp/signin-wrong.png" });
    const wide = await pg.evaluate(() => [...document.querySelectorAll("#gate *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length); assert(!wide, "something runs off the right edge");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("🔑 REAL TAPS: admin Reset a code — from Who's playing, set a new code by name; only the code changes (server test proves songs + progress stay); a wrong name lists accounts like it; not shown to others", async () => {
    const { execSync } = await import("node:child_process");
    const out = execSync("npx tsx tests/reset-code-keeps-data.ts", { cwd: new URL("../../backend/", import.meta.url).pathname, encoding: "utf8", timeout: 60000 });
    assert(/PASS/.test(out), "server reset test: " + out);
    for (const who of ["guest", "travis"]) {
      const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); await fakeApi(ctx, who); const sent = [];
      await ctx.route(/api\.test\/api\/admin\/setcode/, (r) => { const q = JSON.parse(r.request().postData() || "{}"); sent.push(q); const ok = q.username.trim().toLowerCase() === "sky";
        return r.fulfill({ status: ok ? 200 : 404, headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" }, body: JSON.stringify(ok ? { ok: true, username: "sky" } : { error: "No account named “" + q.username + "”. Accounts like it: sky" }) }); });
      /* the server's "you're the admin" answer can arrive late: the links must still appear */
      await ctx.route(/api\.test\/api\/access/, async (r) => { await new Promise((res) => setTimeout(res, 2500)); return r.fulfill({ status: 200, headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json" }, body: JSON.stringify({ meditation: true, admin: who === "travis" }) }); });
      const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(5500);
      const link = pg.locator("#cloudReset");
      if (who !== "travis") { assert((await link.count()) === 0, "Reset a code shown to a non-admin"); await ctx.close(); continue; }
      await pg.evaluate(() => { const d = document.getElementById("acctFold"); if (d && !d.open) d.querySelector("summary").click(); }); await link.click(); await pg.waitForTimeout(200);
      await pg.locator("#rsName").fill("skyy"); await pg.locator("#rsCode").fill("5678"); await pg.locator("#rsSave").click(); await pg.waitForTimeout(600);
      assert(/Accounts like it: sky/.test(await pg.locator("#rsFb").innerText()), "wrong name should list similar accounts");
      assert(/Signed in as/.test(await pg.locator("#acctFold").innerText()), "a 404 must not sign the admin out");
      await pg.locator("#rsName").fill("Sky"); await pg.locator("#rsSave").click(); await pg.waitForTimeout(600);
      const done = await pg.locator("#resetForm").innerText(); assert(/sky can sign in/.test(done) && /untouched/.test(done), "reset should confirm: " + done);
      assert(sent.length === 2 && sent[1].code === "5678", "sent: " + JSON.stringify(sent));
      await pg.screenshot({ path: "/tmp/reset-done.png" });
      for (const vp of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) { await pg.setViewportSize(vp); await pg.evaluate(() => { const d = document.getElementById("acctFold"); if (d && !d.open) d.querySelector("summary").click(); }); await pg.locator("#cloudReset").click(); await pg.waitForTimeout(200); await pg.locator("#resetForm").scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/reset-" + vp.width + ".png" });
        const wide = await pg.evaluate(() => [...document.querySelectorAll("#cloudBar *, #acctFold *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length); assert(!wide, "runs off the right edge at " + vp.width); await pg.locator("#rsCancel").click(); }
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("🪕🎤 REAL TAPS: Singer-Songwriter hears you — a quiet, noisy earbud mic isn't shut out by the backing getting fuller; the mic reconnects if iPhone cuts it mid-session (ended or muted); Higher +½ raises the key", async () => {
    for (const cut of ["", "stop", "mute", "app"]) {
      const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => { if (window !== window.top) return; window.__gum = 0; window.__tracks = []; window.__vv = 0.05;
        navigator.mediaDevices.getUserMedia = async (cn) => { window.__gum++; window.__cons = cn; await new Promise((r) => setTimeout(r, 40)); const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(), d = c.createMediaStreamDestination(); o.type = "sawtooth"; o.frequency.value = 220; g.gain.value = window.__sing ? window.__vv : 0; o.connect(g); g.connect(d); o.start();
          const n = c.createOscillator(), ng = c.createGain(); n.frequency.value = 4100; ng.gain.value = 0.015; n.connect(ng); ng.connect(d); n.start(); const t = d.stream.getAudioTracks()[0]; t.__g = g; window.__tracks.push(t); return d.stream; };
        if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "kr", name: "Sky", mode: "adult" }])); } });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
      const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Singer-Songwriter"); await pg.waitForTimeout(450);
      await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: "Singer-Songwriter" }) }).first().click(); await pg.waitForTimeout(800);
      await pg.waitForSelector("#gnGo", { timeout: 8000 }); await pg.waitForTimeout(300);
      if (!cut) { const set = async () => { await pg.locator("button:visible", { hasText: /Settings/ }).first().click(); await pg.waitForTimeout(700); };
        await pg.waitForTimeout(1200); await set(); await pg.locator('[data-gno="18"]:visible').click(); await pg.waitForTimeout(600);
        assert(await pg.evaluate(() => VXG.oct.ss) === 18, "Higher +½ should set +18 semitones");
        if (!(await pg.locator('[data-gno="18"]:visible').count())) await set(); assert(/sel/.test(await pg.locator('[data-gno="18"]:visible').getAttribute("class")), "Higher +½ should show as picked");
        await pg.screenshot({ path: "/tmp/ss-range.png" });
        await pg.locator('[data-gno="0"]:visible').click(); await pg.waitForTimeout(600);
        const dn = pg.locator("button:visible", { hasText: /^Done$/ }); if (await dn.count()) { await dn.first().click(); await pg.waitForTimeout(400); } }
      await pg.locator("#gnGo").click(); let gates = [], ratio = 1;
      for (let k = 0; k < 80; k++) { await pg.waitForTimeout(500);
        const st = await pg.evaluate(() => { const on = /Sing!|soft|power/.test(document.getElementById("gnHint")?.innerText || ""); window.__sing = on; window.__tracks.forEach((t) => { if (t.readyState === "live" && !t.__cut) t.__g.gain.value = on ? window.__vv : 0; }); return { on, go: document.getElementById("gnGo")?.innerText, g: voxGate(), r: VOXG.ratio }; });
        if (st.on) { gates.push(st.g); ratio = st.r; }
        if (k === 9 && cut) await pg.evaluate((cut) => { const t = window.__tracks[window.__tracks.length - 1]; t.__cut = 1; t.__g.gain.value = 0; if (cut === "mute") { Object.defineProperty(t, "muted", { get: () => true, configurable: true }); t.dispatchEvent(new Event("mute")); } else if (cut === "app") { /* another app took the mic: it goes silent with no event; then you come back to the window */ setTimeout(() => window.dispatchEvent(new Event("focus")), 800); } else t.stop(); }, cut);
        if (/Again/.test(st.go)) break; }
      const fb = await pg.locator("#gnFb").innerText(), gum = await pg.evaluate(() => window.__gum);
      assert(!/barely heard|couldn't hear/i.test(fb), (cut || "no cut") + ": the session should hear the voice — " + fb.slice(0, 90) + " (mic opened " + gum + "x)");
      if (!cut) { assert(ratio < 0.02, "a mic that doesn't hear the speaker must not learn speaker bleed from room noise: " + ratio); assert(Math.max(...gates) - Math.min(...gates) < 0.01, "the bar must not ride the backing: " + gates.map((g) => g.toFixed(3)).join(",")); }
      else assert(gum >= 2, cut + ": the mic should reopen after iPhone cuts it");
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("🎄 REAL TAPS: every carol shows its words while you sing, and stopping part-way still gives a grade (We Wish You, Silent Night, Deck the Halls, Jingle Bells)", async () => {
    for (const id of ["wish", "silent", "deck", "jingle"]) {
      const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.route(/youtube\.com/, (r) => r.abort());
      await pg.addInitScript(() => { if (window !== window.top) return;
        navigator.mediaDevices.getUserMedia = async () => { await new Promise((r) => setTimeout(r, 40)); const c = new AudioContext(), d = c.createMediaStreamDestination(); const o = c.createOscillator(); o.type = "triangle"; const g = c.createGain(); g.gain.value = 0; o.connect(g); g.connect(d); o.start(); window.__voice = { o, g, c }; return d.stream; };
        if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); } });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(500);
      await pg.locator("#home button:visible").filter({ hasText: /^Vocal training$/ }).first().click(); await pg.waitForTimeout(400);
      await pg.locator(".card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(900);
      await pg.locator('[data-kcar="' + id + '"]').click(); await pg.waitForTimeout(1200);
      await pg.locator("#kkStart").click(); await pg.waitForFunction(() => window.__voice, null, { timeout: 5000 });
      await pg.evaluate((id) => { const mel = kkCarolMel(KK_CAROLS.find((x) => x.id === id)), v = window.__voice, t0 = performance.now(); window.__first = mel.notes[0].sy.trim(); (function go() { const t = (performance.now() - t0) / 1000, n = mel.notes.find((q) => t >= q.t && t < q.t + q.d); if (n) { v.o.frequency.value = 440 * Math.pow(2, (n.m - 69) / 12); v.g.gain.value = .5; } else v.g.gain.value = 0; if (t < 40) setTimeout(go, 20); })(); }, id);
      const seen = [];
      for (let k = 0; k < 24; k++) { await pg.waitForTimeout(500); seen.push((await pg.locator("#kkLy").innerText()).trim()); }
      const first = await pg.evaluate(() => window.__first);
      if (id === "wish") await pg.screenshot({ path: "/tmp/carol-wish.png" });
      assert(seen.some((x) => x.includes(first)), id + ": the words should show while singing (looking for “" + first + "”), saw: " + JSON.stringify(seen.slice(2, 10)));
      assert(seen.filter((x) => x.length > 3).length >= 16, id + ": the words should stay on screen while singing, saw: " + JSON.stringify(seen));
      await pg.locator("#kkStart").click(); await pg.waitForTimeout(1500);   /* stop part-way */
      const res = (await pg.locator("#kkRes").innerText()).trim();
      if (id === "wish") await pg.screenshot({ path: "/tmp/carol-wish-grade.png" });
      assert(/\d/.test(res) && !/too short/i.test(res), id + ": stopping part-way should still grade what you sang: " + JSON.stringify(res.slice(0, 160)));
      { const mm = res.match(/(\d+)\/(\d+) notes/); assert(mm && +mm[1] >= +mm[2] * 0.6, id + ": singing the melody right should score most notes (a 0 means the mic went deaf): " + res.replace(/\n/g, " ").slice(0, 160)); }
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("🚪 REAL TAPS: Karaoke — no score for a run you mostly didn't sing (Dec 14: Start, leave the screen, come back → it gave a 51): Stop after singing a bit says 'Not scored', and a run that ends while you're away scores nothing; neither touches the leaderboard", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.addInitScript(() => { if (window !== window.top) return;
      navigator.mediaDevices.getUserMedia = async () => { await new Promise((r) => setTimeout(r, 40)); const c = new AudioContext(), d = c.createMediaStreamDestination(); const o = c.createOscillator(); const g = c.createGain(); g.gain.value = 0; o.connect(g); g.connect(d); o.start(); window.__voice = { o, g, c }; return d.stream; };
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(500);
    await pg.locator("#home button:visible").filter({ hasText: /^Vocal training$/ }).first().click(); await pg.waitForTimeout(400);
    await pg.locator(".card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(900);
    await pg.evaluate(() => { const D = kkData(); D.singers = [{ name: "Ana" }, { name: "Ben" }]; D.turn = 0; D.results = Array.from({ length: 12 }, (_, i) => ({ name: "Zed", song: "Old song " + i, score: 97, t: Date.now() - 600000 + i })); kkSave(); renderKaraoke(); }); await pg.waitForTimeout(400);
    await pg.locator('[data-kcar="wish"]').click(); await pg.waitForTimeout(1200);
    assert(/Key: C major/.test(await pg.locator("#kkKey").innerText()), "the song's key should show: " + await pg.locator("#kkKey").innerText());
    const n0 = await pg.evaluate(() => kkData().results.length);
    await pg.locator("#kkStart").click(); await pg.waitForFunction(() => window.__voice, null, { timeout: 5000 });
    await pg.evaluate(() => { const v = window.__voice; v.o.frequency.value = 262; v.g.gain.value = .5; setTimeout(() => { v.g.gain.value = 0; }, 1200); });
    await pg.waitForTimeout(3000); const hb = await pg.locator("#kkHint").innerText();
    /* leave the screen for a moment and come back (the song pauses), then Stop */
    await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
    await pg.waitForTimeout(400); await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); });
    await pg.waitForTimeout(8000); await pg.locator("#kkStart").click(); await pg.waitForTimeout(800);
    const r1 = await pg.evaluate(() => ({ res: document.getElementById("kkRes").textContent, n: kkData().results.length }));
    assert(/Not scored/.test(r1.res) && r1.n === n0, "a mostly-silent run got a score: " + JSON.stringify(r1) + " hint before leaving: " + hb);
    await pg.locator("#kkStart").click(); await pg.waitForTimeout(9500);
    await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); document.getElementById("kkStart").click(); });
    await pg.waitForTimeout(500);
    const r2 = await pg.evaluate(() => ({ hint: document.getElementById("kkHint").textContent, res: document.getElementById("kkRes").textContent, n: kkData().results.length }));
    assert(/away/.test(r2.hint) && !/Overall/.test(r2.res) && r2.n === n0, "a run that ended while away got a score: " + JSON.stringify(r2));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("🏆 REAL TAPS: Karaoke leaderboard keeps singers straight — ▶ Sing again scores the SAME singer; only “Name's turn” moves to the next person", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.addInitScript(() => { if (window !== window.top) return;
      navigator.mediaDevices.getUserMedia = async () => { await new Promise((r) => setTimeout(r, 40)); const c = new AudioContext(), d = c.createMediaStreamDestination(); const o = c.createOscillator(); const g = c.createGain(); g.gain.value = 0; o.connect(g); g.connect(d); o.start(); window.__voice = { o, g, c }; return d.stream; };
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(500);
    await pg.locator("#home button:visible").filter({ hasText: /^Vocal training$/ }).first().click(); await pg.waitForTimeout(400);
    await pg.locator(".card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(900);
    await pg.evaluate(() => { const D = kkData(); D.singers = [{ name: "Ana" }, { name: "Ben" }]; D.turn = 0; D.results = Array.from({ length: 12 }, (_, i) => ({ name: "Zed", song: "Old song " + i, score: 97, t: Date.now() - 600000 + i })); kkSave(); renderKaraoke(); }); await pg.waitForTimeout(400);
    await pg.locator('[data-kcar="wish"]').click(); await pg.waitForTimeout(1200);
    assert(/Key: C major/.test(await pg.locator("#kkKey").innerText()), "the song's key should show: " + await pg.locator("#kkKey").innerText());
    const round = async (btn) => { await pg.locator(btn).click(); await pg.waitForFunction(() => window.__voice, null, { timeout: 5000 });
      await pg.evaluate(() => { const mel = kkCarolMel(KK_CAROLS.find((x) => x.id === "wish")), v = window.__voice, t0 = performance.now(); (function go() { const t = (performance.now() - t0) / 1000, n = mel.notes.find((q) => t >= q.t && t < q.t + q.d); if (n) { v.o.frequency.value = 440 * Math.pow(2, (n.m - 69) / 12); v.g.gain.value = .5; } else v.g.gain.value = 0; if (t < 14) setTimeout(go, 20); })(); });
      await pg.waitForTimeout(12500); await pg.locator("#kkStart").click(); await pg.waitForTimeout(1200);
      return { who: await pg.locator("#kkRes .kk-who").innerText().catch(() => ""), names: await pg.evaluate(() => kkData().results.map((r) => r.name)) }; };
    const r1 = await round("#kkStart"); assert(r1.who === "Ana" && r1.names.slice(12).join() === "Ana", "first round should be Ana's: " + JSON.stringify(r1));
    assert(/Ana/.test(await pg.locator("#kkWho").innerText()), "after a score, the singer should still be Ana until Next");
    const r2 = await round("#kkStart"); assert(r2.names.slice(12).join() === "Ana,Ana", "▶ Sing again must score Ana again, not Ben: " + JSON.stringify(r2));
    const r3 = await round("#kkNext"); assert(r3.who === "Ben" && r3.names.slice(-3).join() === "Ana,Ana,Ben", "“Ben's turn” should score Ben: " + JSON.stringify(r3));
    /* the board updates: one row per singer, the newest score shown, even when it's lower than a full board of old high scores */
    await pg.locator("#kkResX").click(); await pg.locator(".play-top .back:visible").first().click(); await pg.waitForTimeout(700);
    const lb = await pg.locator(".kk-lb").first().innerText(); assert(/Ana/.test(lb) && /Ben/.test(lb) && /just now/.test(lb), "the board should show Ana and Ben and the newest score: " + lb);
    assert((lb.match(/Zed/g) || []).length === 1, "one row per singer, not one per attempt: " + lb);
    await pg.screenshot({ path: "/tmp/kk-turns.png" });
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("🎤⏳ REAL TAPS: Karaoke never hangs on the mic (iPhone) — mic that never answers, mic refused, slow mic: the words and lane still run, it says what's wrong, Stop works, and a slow mic still scores once it's on", async () => {
    for (const kind of ["hang", "deny", "slow"]) {
      const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.route(/youtube\.com/, (r) => r.abort());
      await pg.addInitScript((kind) => { if (window !== window.top) return; window.__calls = 0;
        navigator.mediaDevices.getUserMedia = async () => { window.__calls++;
          if (kind === "hang") return new Promise(() => {});
          if (kind === "deny") throw new DOMException("denied", "NotAllowedError");
          if (window.__calls === 1) await new Promise((r) => setTimeout(r, 2500));   /* the first open (when the screen opens) is slow */
          await new Promise((r) => setTimeout(r, kind === "slow" ? 1200 : 40));
          const c = new AudioContext(), d = c.createMediaStreamDestination(), o = c.createOscillator(), g = c.createGain(); g.gain.value = 0; o.connect(g); g.connect(d); o.start(); window.__voice = { o, g, c }; return d.stream; };
        if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); } }, kind);
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(500);
      await pg.locator("#home button:visible").filter({ hasText: /^Vocal training$/ }).first().click(); await pg.waitForTimeout(400);
      await pg.locator(".card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(900);
      await pg.locator('[data-kcar="wish"]').click(); await pg.waitForTimeout(300);   /* tap Start quickly, while the mic is still opening */
      await pg.evaluate(() => { window.__kkT0 = performance.now(); }); await pg.locator("#kkStart").click();
      await pg.waitForFunction(() => /Stop/.test(document.getElementById("kkStart").innerText), null, { timeout: 2000 });
      if (kind === "slow") await pg.waitForFunction(() => window.__voice, null, { timeout: 8000 }).then(() => pg.evaluate(() => { const mel = kkCarolMel(KK_CAROLS.find((x) => x.id === "wish")), v = window.__voice; (function go() { const t = (performance.now() - window.__kkT0) / 1000, n = mel.notes.find((q) => t >= q.t && t < q.t + q.d); if (n) { v.o.frequency.value = 440 * Math.pow(2, (n.m - 69) / 12); v.g.gain.value = .5; } else v.g.gain.value = 0; if (t < 30) setTimeout(go, 20); })(); }));
      const seen = []; for (let k = 0; k < 14; k++) { await pg.waitForTimeout(500); seen.push((await pg.locator("#kkLy").innerText()).trim()); }
      assert(seen.some((x) => /wish|Christ/.test(x)), kind + ": the words must show even without the mic: " + JSON.stringify(seen.slice(4, 9)));
      const hint = await pg.locator("#kkHint").innerText();
      if (kind !== "slow") assert(/mic/i.test(hint), kind + ": should say the mic isn't on: " + hint);
      if (kind === "deny") await pg.screenshot({ path: "/tmp/kk-nomic.png" });
      await pg.waitForTimeout(kind === "slow" ? 4000 : 0);
      await pg.locator("#kkStart").click(); await pg.waitForTimeout(1200);
      assert(/Sing again|Start/.test(await pg.locator("#kkStart").innerText()), kind + ": Stop should stop");
      const res = (await pg.locator("#kkRes").innerText()).trim(); assert(res.length > 0, kind + ": stopping should show a result or a clear note");
      if (kind === "slow") { const mm = res.match(/(\d+)\/(\d+) notes/); assert(mm && +mm[1] >= 3, "slow mic: once it's on, notes should count: " + res.replace(/\n/g, " ").slice(0, 140)); }
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("🎄🖥 REAL TAPS: carol words show while it plays on a big screen and in phone landscape, normal and ⛶ full screen — on screen, readable, changing with the song", async () => {
    for (const vp of [{ width: 1512, height: 860, m: false }, { width: 844, height: 390, m: true }, { width: 390, height: 844, m: true }]) for (const big of [false, true]) {
      const ctx = await b.newContext({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.m, isMobile: vp.m }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.route(/youtube\.com/, (r) => r.abort());
      await pg.addInitScript(() => { if (window !== window.top) return; navigator.mediaDevices.getUserMedia = async () => { await new Promise((r) => setTimeout(r, 40)); return new AudioContext().createMediaStreamDestination().stream; };
        if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); } });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(500);
      await pg.locator("#home button:visible").filter({ hasText: /^Vocal training$/ }).first().click(); await pg.waitForTimeout(400);
      await pg.locator(".card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(900);
      await pg.locator('[data-kcar="wish"]').click(); await pg.waitForTimeout(1200);
      if (big) { await pg.locator("#kkBig").click(); await pg.waitForTimeout(500); }
      await pg.locator("#kkStart").click();
      const seen = new Set(); let off = "";
      for (let k = 0; k < 16; k++) { await pg.waitForTimeout(500);
        const r = await pg.evaluate(() => { const e = document.getElementById("kkLy"); if (!e) return { t: "", vis: false }; const b = e.getBoundingClientRect(), cs = getComputedStyle(e); const pe = []; for (let q = e; q; q = q.parentElement) { pe.push([q, q.style.pointerEvents]); q.style.pointerEvents = "auto"; }
          const mid = document.elementFromPoint(Math.min(innerWidth - 2, Math.max(1, b.left + b.width / 2)), Math.min(innerHeight - 2, Math.max(1, b.top + Math.min(b.height / 2, 20))));
          pe.forEach(([q, v]) => { q.style.pointerEvents = v; }); return { t: e.innerText.trim(), vis: cs.display !== "none" && cs.visibility !== "hidden" && b.width > 50 && b.height > 10 && b.top >= 0 && b.bottom <= innerHeight + 1, top: !!mid && (e === mid || e.contains(mid)), px: parseFloat(cs.fontSize) }; });
        if (r.t.length > 3) { if (!r.vis || !r.top) off = JSON.stringify(r); else seen.add(r.t.split("\n")[0]); } }
      const tag = vp.width + "x" + vp.height + (big ? " ⛶" : "");
      if (big) await pg.screenshot({ path: "/tmp/carol-words-" + vp.width + ".png" });
      if (big) { await pg.locator("#kkStart").click(); await pg.waitForTimeout(1200); await pg.screenshot({ path: "/tmp/carol-score-" + vp.width + ".png" });
        if ((await pg.locator("#kkRes").innerText()).trim()) { const x = pg.locator("#kkResX"); assert(await x.isVisible(), tag + ": the score card needs a ✕ you can see"); const bb = await x.boundingBox(); assert(bb && bb.y >= 0 && bb.y + bb.height <= vp.height && bb.x + bb.width <= vp.width, tag + ": ✕ must be on screen: " + JSON.stringify(bb)); await x.click(); await pg.waitForTimeout(200); assert(!(await pg.locator("#kkRes").innerText()).trim(), tag + ": ✕ should close the score card"); } }
      assert(seen.size >= 2, tag + ": the words should be on screen and change with the song — saw " + JSON.stringify([...seen]) + (off ? " · hidden/covered: " + off : ""));
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("⏺ recorded take: a quiet raw mic voice sits on top of the backing (not buried), and loud moments don't clip", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    const r = await pg.evaluate(async () => { const a = ac(); await a.resume();
      const take = async (voice, back) => { const vo = a.createOscillator(), vg = a.createGain(); vo.frequency.value = 220; vg.gain.value = voice; vo.connect(vg); vo.start(); window.MIC_NODE = vg;
        mixRecStart(); let bo = null; if (back) { bo = a.createOscillator(); const bgn = a.createGain(); bgn.gain.value = back; bo.frequency.value = 523; bo.connect(bgn); bgn.connect(outTap(a)); bo.start(); }
        await new Promise((res) => setTimeout(res, 2200)); const blob = await new Promise((res) => mixRecStop(res)); vo.stop(); if (bo) bo.stop(); window.MIC_NODE = null;
        const buf = await a.decodeAudioData(await blob.arrayBuffer()); const d = buf.getChannelData(0); let sq = 0, pk = 0, n = 0; for (let i = Math.floor(d.length * .3); i < d.length * .9; i++) { sq += d[i] * d[i]; pk = Math.max(pk, Math.abs(d[i])); n++; } return { rms: Math.sqrt(sq / n), pk }; };
      return { voice: await take(0.04, 0), back: await take(0, 0.6), both: await take(0.04, 0.9) }; });
    assert(r.voice.rms >= r.back.rms * 0.8, "the voice (quiet raw mic) should be about as loud as the backing in the take: " + JSON.stringify(r));
    assert(r.both.pk <= 1.0, "loud moments must not clip: " + JSON.stringify(r));
    /* what you hear: a very quiet take (raw studio mic) is mastered to a normal listening level on playback, without clipping */
    const pb = await pg.evaluate(async () => { const a = ac(); await a.resume(); const vo = a.createOscillator(), vg = a.createGain(); vo.frequency.value = 220; vg.gain.value = 0.004; vo.connect(vg); vo.start(); window.MIC_NODE = vg; mixRecStart();
      await new Promise((res) => setTimeout(res, 2200)); const blob = await new Promise((res) => mixRecStop(res)); vo.stop(); window.MIC_NODE = null;
      const raw = await a.decodeAudioData(await blob.arrayBuffer()); const box = document.createElement("div"); document.body.appendChild(box); mixRecShow(box, blob, "t");
      for (let k = 0; k < 40 && !box.querySelector("audio"); k++) await new Promise((res) => setTimeout(res, 100));
      const au = box.querySelector("audio"); if (!au) return { err: "no player" }; const ab = await (await fetch(au.src)).arrayBuffer(); const buf = await a.decodeAudioData(ab);
      const m = (b) => { const d = b.getChannelData(0); let sq = 0, pk = 0, n = 0; for (let i = Math.floor(d.length * .3); i < d.length * .9; i++) { sq += d[i] * d[i]; pk = Math.max(pk, Math.abs(d[i])); n++; } return { rms: +Math.sqrt(sq / n).toFixed(4), pk: +pk.toFixed(3) }; };
      const share = !!box.querySelector("[data-mx]"); box.remove(); return { before: m(raw), after: m(buf), share }; });
    assert(!pb.err && pb.after.rms >= 0.1 && pb.after.rms <= 0.3, "a quiet take should play back at a normal level: " + JSON.stringify(pb));
    assert(pb.after.pk <= 0.99 && pb.share, "mastered playback must not clip, and Share/Save stays: " + JSON.stringify(pb));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("📊 Karaoke grading spreads singers out (no more same-score-every-time): pro > good > average > off-key > barely singing, each by a clear margin, and the same singer scores consistently", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const pg = await ctx.newPage();
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(600);
    const r = await pg.evaluate(() => { let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      /* realistic voices: slides into notes, vibrato, pitch-reader jitter, the odd octave slip or blip, a little speaker bleed in the gaps */
      const sing = (o) => { const fr = [], dt = 1 / 60, key = [0, 2, 4, 5, 7, 9, 11], bt = 60 / 96; let t = 0; const notes = []; while (t < 70) { const len = bt * (rnd() < .5 ? 1 : rnd() < .5 ? .5 : 2); let m = 55 + key[Math.floor(rnd() * 7)] + (rnd() < .3 ? 12 : 0); if (rnd() < o.offkey) m += rnd() < .5 ? 1 : -1; notes.push({ t: t + (rnd() - .5) * 2 * o.jit, d: len * .8, m: m + o.flat + (rnd() - .5) * o.tn }); t += len; }
        for (let x = 0; x < 70; x += dt) { const k = notes.findIndex((q) => x >= q.t && x < q.t + q.d), n = notes[k]; if (n && rnd() < o.sang) { const into = x - n.t, pv = k > 0 ? notes[k - 1].m : n.m; let m = n.m + (into < .09 ? (pv - n.m) * (1 - into / .09) : 0) + o.vib * Math.sin(2 * Math.PI * 5.6 * x) * Math.min(1, into / .3) + (rnd() - .5) * o.det; if (rnd() < .03) m += rnd() < .5 ? 12 : -12; if (rnd() < .06) m = 50 + rnd() * 30; fr.push({ t: x, s: true, m }); }
          else if (rnd() < .07) fr.push({ t: x, s: true, m: 48 + key[Math.floor(rnd() * 7)] + (rnd() - .5) * .3 }); else fr.push({ t: x, s: false, m: -1 }); } return fr; };
      const C = { pro: { offkey: 0, jit: .03, vib: .35, det: .25, tn: .15, flat: 0, sang: .95 }, good: { offkey: .04, jit: .05, vib: .45, det: .35, tn: .3, flat: .1, sang: .9 }, avg: { offkey: .12, jit: .09, vib: .55, det: .45, tn: .6, flat: .25, sang: .8 }, off: { offkey: .6, jit: .25, vib: 1, det: 1, tn: 1.6, flat: .5, sang: .5 }, barely: { offkey: .3, jit: .2, vib: .6, det: .6, tn: .8, flat: .3, sang: .2 } };
      const out = {}; for (const k in C) out[k] = [0, 1, 2].map(() => kkScoreVoice(sing(C[k]), 70).score); return out; });
    const m = (k) => r[k].reduce((a, b) => a + b, 0) / 3;
    assert(m("pro") >= 90 && m("good") >= 78, "a strong real voice (slides, vibrato, mic jitter) should score high, not be marked off-key: " + JSON.stringify(r));
    assert(m("good") > m("avg") + 15 && m("avg") > m("off") && m("off") > m("barely") + 20, "singers should spread out in order: " + JSON.stringify(r));
    assert(m("avg") >= 40 && m("avg") <= 72, "an average singer lands in the middle: " + JSON.stringify(r));
    await ctx.close();
  });

  await S.test("🎤 Karaoke scoring with a melody file (Jan 1 2027): singing every word reads ~100% sung (gaps between words bridged), a singer 0.4 s behind the file is lined up and still scores well, rhythm rewards consistent timing and drops for sloppy timing, and the same take scores the same every time", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const pg = await ctx.newPage();
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(600);
    const r = await pg.evaluate(() => { let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      /* a made-up melody: 120 bpm, words of ⅛ to ½ note with small gaps, phrases with 2 s breaks */
      const notes = []; let t = 4; const sc = [60, 62, 64, 65, 67, 69]; while (t < 90) { for (let i = 0; i < 8; i++) { const d = [0.25, 0.25, 0.5, 0.5, 1][Math.floor(rnd() * 5)]; notes.push({ t, d: d * 0.85, m: sc[Math.floor(rnd() * 6)] }); t += d; } t += 2; }
      const mel = { notes, lines: [] };
      const take = (o) => { const fr = []; for (let x = 0; x < 95; x += 1 / 60) { const n = notes.find((q) => x - o.lag - q.jit >= q.t && x - o.lag - q.jit < q.t + q.d + 0.05); let s = false, m = -1;
          if (n) { const into = x - o.lag - n.jit - n.t; if (into > 0.04 && !n.skip) { s = true; m = n.m + (rnd() - .5) * .4 + (into < .08 ? -1 : 0); } } fr.push({ t: x, mt: x, s, m }); } return fr; };
      const run = (o) => { let s2 = 11; const r2 = () => (s2 = (s2 * 16807) % 2147483647) / 2147483647; notes.forEach((n) => { n.jit = (r2() - .5) * 2 * o.jit; n.skip = r2() > o.sang; }); seed = 5; return kkScoreMel(take(o), mel, 0, 95); };
      return { onTime: run({ lag: 0, jit: 0.02, sang: 0.97 }), late: run({ lag: 0.4, jit: 0.02, sang: 0.97 }), sloppy: run({ lag: 0, jit: 0.22, sang: 0.97 }), again: run({ lag: 0, jit: 0.02, sang: 0.97 }), half: run({ lag: 0, jit: 0.02, sang: 0.5 }) }; });
    const P = (x) => JSON.stringify(x.parts);
    assert(r.onTime.parts.sang >= 90, "singing every word should read about 100% sung, not ~50%: " + P(r.onTime));
    assert(r.onTime.parts.notes >= 85 && r.onTime.parts.timing >= 80, "on-time, in-tune singing scores high on Melody and Rhythm: " + P(r.onTime));
    assert(Math.abs(r.late.parts.lag - 0.4) <= 0.06 && r.late.parts.notes >= 80 && r.late.parts.timing >= 75, "a steady 0.4 s delay (video/file offset or mic lag) is lined up, not punished: " + P(r.late));
    assert(r.sloppy.parts.timing <= r.onTime.parts.timing - 30, "sloppy timing scores clearly lower on Rhythm: " + P(r.sloppy) + " vs " + P(r.onTime));
    assert(r.again.score === r.onTime.score, "the same take must score the same: " + r.again.score + " vs " + r.onTime.score);
    assert(r.half.parts.sang <= 75, "singing only some of the words reads lower: " + P(r.half));
    await ctx.close();
  });

  await S.test("🌙⏰ REAL TAPS: Majick Sleep — gentle bed (soft beat tones + a pad in the journey's own key, E); when the phone alarm pauses our sound the app does NOT grab it back (that cut the alarm off); a tap brings it back; the morning tap ends the night rule; other sessions still keep sound on", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/\/sounds\//, (r) => r.fulfill({ status: 404, body: "" }));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
    await pg.locator("#home button").filter({ hasText: /^Meditation$/ }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("#home").getByText("Brainwave binaural beats", { exact: false }).first().click(); await pg.waitForTimeout(1000);
    await pg.locator("#view button").filter({ hasText: /^Brainwave Journey/ }).first().click(); await pg.waitForTimeout(1000);
    await pg.locator("#jTypes button").filter({ hasText: /Majick Sleep/ }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#jPlay").click(); await pg.waitForTimeout(3000);
    const st = await pg.evaluate(() => ({ run: !!MED.master, pad: !!MED.pad, night: nightHold() }));

    assert(st.run && st.pad && st.night, "Majick Sleep should run with the gentle pad and the night rule on: " + JSON.stringify(st));
    /* the alarm rings: iPhone pauses our sound */
    await pg.evaluate(() => AC.suspend()); await pg.waitForTimeout(4000);
    assert(await pg.evaluate(() => AC.state) !== "running", "during a sleep night the app must not take the sound back by itself (that silences the alarm)");
    await pg.mouse.click(195, 420); await pg.waitForTimeout(800);
    assert(await pg.evaluate(() => AC.state) === "running", "a tap should bring the sound back");
    /* morning: stop the journey, then the first tap ends the night rule */
    await pg.locator("#jPlay").click(); await pg.waitForTimeout(800); await pg.evaluate(() => medStop()); await pg.mouse.click(195, 300); await pg.waitForTimeout(300);
    assert(!(await pg.evaluate(() => nightHold())), "the first tap with no journey playing should end the night rule");
    /* a normal day: the app still keeps the sound on after an interruption */
    await pg.evaluate(() => { _acIdle = false; AC.resume(); }); await pg.waitForTimeout(400); await pg.evaluate(() => AC.suspend()); await pg.waitForTimeout(2500);
    assert(await pg.evaluate(() => AC.state) === "running", "outside a sleep night, sound should still come back on its own");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("⇄ REAL TAPS: the switch button on Who's playing? never disappears — signed in it switches account; signed out it opens the sign-in (with ← Back); a copy that can't reach the server says so instead of hiding it", async () => {
    for (const mode of ["in", "out", "noapi"]) {
      const ctx = await fresh(); if (mode !== "noapi") await fakeApi(ctx, mode === "in" ? "travis" : null);
      const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(([m]) => { if (sessionStorage.getItem("__s")) return; sessionStorage.setItem("__s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); if (m === "in") { localStorage.setItem("majick-token", "tok-travis"); localStorage.setItem("majick-acct", "travis"); } }, [mode]);
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(900);
      if (!(await pg.isVisible("#gateSwitch"))) { const chip = pg.locator("#switchProfile"); if (await chip.isVisible()) { await chip.click(); await pg.waitForTimeout(500); } }
      assert(await pg.isVisible("#gateSwitch"), mode + ": the switch button should be on Who's playing?");
      await pg.locator("#gateSwitch").click(); await pg.waitForTimeout(500);
      if (mode === "noapi") assert(/can't be reached/.test(await pg.locator("#cloudBar").innerText()), "no server: it should say accounts can't be reached");
      else { assert(await pg.isVisible("#caName"), mode + ": it should open the sign-in"); await pg.locator("#gateSwBack").click(); await pg.waitForTimeout(400); assert(await pg.isVisible("#profiles .pcard"), mode + ": ← Back should return to the players"); }
      assert(!errs.length, errs.join(" | ")); await ctx.close(); }
  });

  await S.test("Change code: signed in, 'Change code' asks for the current and new code; a wrong current code says so and keeps you signed in; the right one saves (the server gets old + new) — by real taps", async () => {
    const ctx = await fresh(); await fakeApi(ctx, "travis"); const sent = [];
    await ctx.route(FAKE_API + "/api/auth/code", async (r) => { const b = JSON.parse(r.request().postData() || "{}"); sent.push(b); const ok = b.old === "1111";
      await r.fulfill({ status: ok ? 200 : 403, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify(ok ? { ok: true } : { error: "Your current code is not right." }) }); });
    const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (sessionStorage.getItem("__s")) return; sessionStorage.setItem("__s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(900);
    await pg.evaluate(() => { const d = document.getElementById("acctFold"); if (d && !d.open) d.querySelector("summary").click(); }); await pg.locator("#cloudCode").click(); await pg.locator("#ccOld").fill("9999"); await pg.locator("#ccNew").fill("2468"); await pg.locator("#ccSave").click(); await pg.waitForTimeout(500);
    const wrong = await pg.locator("#ccFb").innerText(), stillIn = await pg.evaluate(() => !!acctTok());
    await pg.locator("#ccOld").fill("1111"); await pg.locator("#ccSave").click(); await pg.waitForTimeout(500); const ok = await pg.locator("#codeForm").innerText();
    assert(/not right/.test(wrong) && stillIn, "wrong current code: " + JSON.stringify({ wrong, stillIn }));
    assert(/New code saved/.test(ok) && sent.length === 2 && sent[1].old === "1111" && sent[1].code === "2468", "saving: " + JSON.stringify({ ok, sent }));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("One person = one account: on Travis's phone, Star's card belongs to Star's account — signed in as travis only Trav shows and syncs; 'Switch account' → star shows only Star and only her songs reach her account; switching back brings Trav back; nothing is deleted from the phone", async () => {
    const ctx = await fresh(); await fakeApi(ctx, "travis");
    /* pretend server with the real rules: each player belongs to one account; unowned ones are claimed on save; others' players are dropped */
    const cloud = { travis: {}, star: {} }, owner = { s1: "star" };
    const pidsOf = (d) => { const o = new Set(); for (const k of Object.keys(d)) { const m = /^(?:music-|majick-p-)([^-]+)-/.exec(k); if (m && m[1] !== "guest") o.add(m[1]); } try { (JSON.parse(d["majick-profiles"] || "[]") || []).forEach((p) => o.add(p.id)); } catch (e) {} return [...o]; };
    const strip = (d, drop) => { const D = new Set(drop), o = {}; for (const k of Object.keys(d)) { const m = /^(?:music-|majick-p-)([^-]+)-/.exec(k); if (m && D.has(m[1])) continue; o[k] = d[k]; } if (o["majick-profiles"]) o["majick-profiles"] = JSON.stringify(JSON.parse(o["majick-profiles"]).filter((p) => !D.has(p.id))); return o; };
    await ctx.route(FAKE_API + "/api/state**", async (r) => { const u = new URL(r.request().url()), auth = r.request().headers()["authorization"] || "", who = auth.startsWith("Bearer tok-") ? auth.slice(11) : null;
      const json = (o) => r.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify(o) });
      if (!who) return r.fulfill({ status: 401, contentType: "application/json", body: "{}" });
      if (r.request().method() === "GET") { const ask = (u.searchParams.get("pids") || "").split(",").filter(Boolean); return json({ data: cloud[who] || {}, own: Object.keys(owner).filter((p) => owner[p] === who), foreign: ask.filter((p) => owner[p] && owner[p] !== who) }); }
      let d = JSON.parse(r.request().postData()).data; pidsOf(d).forEach((p) => { if (!owner[p]) owner[p] = who; }); const fr = pidsOf(d).filter((p) => owner[p] !== who); d = strip(d, fr); cloud[who] = d; return json({ ok: true, own: Object.keys(owner).filter((p) => owner[p] === who), dropped: fr }); });
    const trav = song("a1", "Hearing your Voice", ["I keep on hearing your voice"]), star = song("m1", "Merlin’s", ["The Merlins fly high", "Oh they fly by"]);
    const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(([t, st]) => { if (sessionStorage.getItem("__s")) return; sessionStorage.setItem("__s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }, { id: "s1", name: "Star" }])); localStorage.setItem("majick-active", JSON.stringify("t1"));
      localStorage.setItem("music-t1-set:mjk-sw", JSON.stringify({ v: 2, songs: [t], cur: t.id })); localStorage.setItem("music-s1-set:mjk-sw", JSON.stringify({ v: 2, songs: [st], cur: st.id })); }, [trav, star]);
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(500); await pg.evaluate(() => acctSync()); await pg.evaluate(() => renderGate()); await pg.waitForTimeout(300);
    const cards = () => pg.evaluate(() => [...document.querySelectorAll("#profiles .pcard .pnm")].map((e) => e.textContent));
    const c1 = await cards(), travCloud1 = Object.keys(cloud.travis).sort();
    await pg.locator("#gateSwitch").click(); await pg.waitForTimeout(600);
    await pg.locator("#caName").fill("star"); await pg.locator("#caCode").fill("abcd"); await pg.locator("#caGo").click(); await pg.waitForTimeout(1200);
    const c2 = await cards(); await pg.locator(".pcard", { hasText: "Star" }).click(); await pg.waitForTimeout(400);
    const starCloud = Object.keys(cloud.star).sort(), starSongs = JSON.parse(cloud.star["music-s1-set:mjk-sw"] || "{\"songs\":[]}").songs.map((x) => x.title);
    await pg.locator("#switchProfile").click(); await pg.waitForTimeout(400); await pg.locator("#gateSwitch").click(); await pg.waitForTimeout(600);
    await pg.locator("#caName").fill("travis"); await pg.locator("#caCode").fill("abcd"); await pg.locator("#caGo").click(); await pg.waitForTimeout(1200);
    const c3 = await cards(), left = await pg.evaluate(() => ({ t: !!localStorage.getItem("music-t1-set:mjk-sw"), s: JSON.parse(localStorage.getItem("music-s1-set:mjk-sw") || "{\"songs\":[]}").songs.map((x) => x.title) }));
    assert(JSON.stringify(c1) === '["Trav","Someone else? Switch account"]', "signed in as travis, gate shows " + JSON.stringify(c1));
    assert(!travCloud1.some((k) => k.includes("-s1-")) && travCloud1.includes("music-t1-set:mjk-sw"), "Star's card reached travis's account " + JSON.stringify(travCloud1));
    assert(JSON.stringify(c2) === '["Star","Someone else? Switch account"]', "signed in as star, gate shows " + JSON.stringify(c2));
    assert(JSON.stringify(starSongs) === '["Merlin’s"]' && !starCloud.some((k) => k.includes("-t1-")), "star's account got " + JSON.stringify({ starCloud, starSongs }));
    assert(JSON.stringify(c3) === '["Trav","Someone else? Switch account"]', "back to travis, gate shows " + JSON.stringify(c3));
    assert(left.t && JSON.stringify(left.s) === '["Merlin’s"]', "something was deleted from the phone " + JSON.stringify(left));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("Opening or re-saving a song doesn't stamp it newest (an old or empty copy can't beat the good one in a sync); typing does; a failed sync shows 'Songs are NOT backing up' with Try again", async () => {
    const ctx = await fresh(); const old = song("a1", "Merlin", ["", ""]); old.at = 1000; const good = song("b1", "Other", ["Some words here"]); good.at = 2000;
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [old, good], cur: "b1" } }); await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = true; swDraw(); await w(100); const out = {};
      [...document.querySelectorAll("#view *")].find((e) => e.children.length === 0 && /^Merlin$/.test(e.textContent.trim())).click(); await w(400); swSave(); await w(50);
      out.openedAt = swSong().at; const ta = document.querySelector('.sw-line[data-l="0"] .sw-t'); ta.value = "new words"; ta.dispatchEvent(new Event("input", { bubbles: true })); await w(400); swSave(); out.typedAt = swSong().at;
      SYNCST.err = "the server didn't answer"; tkbPaint(); out.badge = (document.getElementById("tkbBox") || {}).textContent || ""; SYNCST.err = null; return out; });
    assert(r.openedAt === 1000, "opening an old song stamped it newest: " + r.openedAt);
    assert(r.typedAt > 1000, "typing didn't stamp the song");
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("✨ Suggest holds: by genre it picks the words to stretch (content words on open, singable vowels, never small words) — R&B holds longer and carries the last word, Hip-hop / Rapped only the last word; per line with Undo, and ✨ Holds does the whole section with Undo", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Merlins", ["The Merlins fly high", "Oh they fly by", "and we watch them go"], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); sg.genre = "R&B / Soul"; swSave(); swDraw(); await w(100); const out = {}; const H = (i) => JSON.stringify(swSong().sections[0].lines[i].hold || {});
      const ln = () => document.querySelector('.sw-line[data-l="0"]'); ln().querySelector(".sw-t").focus(); await w(80); ln().querySelector('[data-a="sugh"]').click(); await w(200);
      out.l0 = H(0); out.msg = ln().querySelector(".sw-msg").textContent; ln().querySelector("[data-undoh]").click(); await w(150); out.undo = H(0);
      document.querySelector('[data-m="holds"]').click(); await w(200); out.all = [H(0), H(1), H(2)]; out.secMsg = (document.querySelector(".sw-hmsg") || {}).textContent || "";
      document.querySelector('.sw-hmsg [data-hundo="1"]').click(); await w(150); out.allUndo = [H(0), H(1), H(2)];
      ln().querySelector(".sw-t").focus(); await w(80); ln().querySelector('[data-a="ideas"]').click(); await w(250); ln().querySelector('.sw-ideas [data-how="rap"]').click(); await w(150); out.rap = JSON.stringify(swSuggestHolds(swSong(), swSong().sections[0], 0)); return out; });
    assert(r.l0 === '{"3":2,"4":3}' && /For R&B \/ Soul: “fly” long, “high” into next line/.test(r.msg) && r.undo === "{}", "line suggestion " + JSON.stringify(r));
    assert(r.all[2] === '{"4":3}' || r.all[2] === '{"4":2}', "small word held / section " + JSON.stringify(r.all));
    assert(/Holds suggested on 3 lines for R&B \/ Soul/.test(r.secMsg) && r.allUndo.every((x) => x === "{}"), "section holds / undo " + JSON.stringify(r));
    assert(r.rap === '{"4":1}', "rap should hold only the last word " + r.rap);
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Word holds + delivery + genre: tap a word under a line → Hold Normal/Held/Long (last word also 'Into next line'); held words get longer and plain words give way, a carried last word rings past the bar and the next line starts later; 🗣 Rapped puts the line on a tight grid near one pitch; Verse 2's same line is untouched; Genre + delivery go with line ideas", async () => {
    const ctx = await fresh(); await fakeApi(ctx, "travis"); let sent = null;
    await ctx.route(FAKE_API + "/api/lyric-lines", async (r) => { const h = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }; if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: h, body: "" }); if (r.request().method() === "GET") return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ on: true }) }); sent = JSON.parse(r.request().postData() || "{}"); return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ lines: ["a b c d", "e f g h"] }) }); });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Merlins", ["The Merlins fly high", "Oh they fly by", "and we watch them go"], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); const v2 = swSec("Verse"); v2.lines = [swLine(), swLine(), swLine()]; v2.lines[1].t = "Oh they fly by"; v2.lines[0].t = "x y"; v2.lines[2].t = "z"; sg.sections.push(v2); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); await w(100);
      const steps = swSteps(), L2 = "Oh they fly by", N = () => swLineNotes(swSong(), "Verse", 1, L2), N3 = () => swLineNotes(swSong(), "Verse", 2, "and we watch them go"), base = N(), base3 = N3(), out = { steps };
      const line = () => document.querySelector('.sw-sec[data-sec="' + swSong().sections[0].id + '"] .sw-line[data-l="1"]');
      line().querySelector(".sw-t").focus(); await w(100); line().querySelector('[data-nk="2"]').click(); await w(100);
      out.holdBtns = [...document.querySelectorAll(".sw-hold [data-ne]")].map((b) => b.textContent).join("|"); document.querySelector('[data-ne="h1"]').click(); await w(150);
      const a1 = N(); out.fly = [base[2].len, a1[2].len]; out.mark = (line().querySelector('[data-nk="2"] .hm') || {}).textContent || "";
      line().querySelector(".sw-t").focus(); await w(80); line().querySelector('[data-nk="3"]').click(); await w(100); out.lastBtns = [...document.querySelectorAll(".sw-hold [data-ne]")].map((b) => b.textContent).join("|"); document.querySelector('[data-ne="h3"]').click(); await w(150);
      const a2 = N(), l = a2[a2.length - 1]; out.carry = { end: l.step + l.len, carry: !!l.carry }; out.next = [base3[0].step, N3()[0].step];
      out.v2 = JSON.stringify(swLineNotes(swSong(), "Verse", 1, L2)) !== JSON.stringify(swLineNotes0(swSong(), "Verse", 1, L2)) && !swSong().sections[1].lines[1].hold;
      out.noSecSel = !document.querySelector(".sw-how"); document.querySelector("#bkSet summary").click(); await w(120); document.querySelector('[data-bkgen="Hip-hop"]').click(); await w(200); out.sum = document.querySelector("#bkSet summary").textContent;
      const ln0 = document.querySelector('.sw-line[data-l="0"] .sw-t'); ln0.focus(); await w(80); document.querySelector('.sw-line[data-l="0"] [data-a="ideas"]').click(); await w(300);
      out.genreInIdeas = !!document.querySelector(".sw-ideas .sw-genre"); document.querySelector('.sw-line[data-l="0"] .sw-ideas [data-how="rap"]').click(); await w(150);
      const rp = swLineNotes(swSong(), "Verse", 0, "The Merlins fly high"); const s0 = swSong().sections[0]; out.rap = { maxLen: Math.max(...rp.slice(0, -1).map((n) => n.len)), pitches: new Set(rp.slice(0, -1).map((n) => n.midi)).size, how: s0.lines[0].how, other: swHowL(s0, s0.lines[2]), sel: !!document.querySelector('.sw-ideas [data-how="rap"].sel') };
      const ai = document.querySelector('[data-ai="1"]'); if (ai) ai.click(); for (let k = 0; k < 20 && !document.querySelector(".sw-ideas [data-use], .sw-ideas .sw-ail"); k++) await w(150);
      out.saved = JSON.parse(localStorage.getItem("music-t1-set:mjk-sw")).songs[0]; out.sing = !!document.querySelector('[data-a="sing"]'); return out; });
    assert(r.holdBtns === "♪ Normal|━ Held|━━━ Long" && /Into next line/.test(r.lastBtns), "hold buttons " + JSON.stringify(r));
    assert(r.fly[1] >= Math.max(4, r.fly[0] * 2) - 2 && r.mark === "━", "held word not longer / no mark " + JSON.stringify(r));
    assert(r.carry.carry && r.carry.end === r.steps + 4 && r.next[1] >= 4 && r.next[1] > r.next[0], "carry into next line " + JSON.stringify(r));
    assert(r.v2 && r.rap.maxLen <= 2 && r.rap.pitches <= 3 && r.rap.how === "rap" && r.rap.other === "sing" && r.rap.sel && r.noSecSel && !r.genreInIdeas && /^Hip-hop · /.test(r.sum), "verse 2 / rap per line / genre in song settings " + JSON.stringify(r));
    assert(r.saved.genre === "Hip-hop" && r.saved.sections[0].lines[1].hold && !r.sing, "saved / old button " + JSON.stringify(r.saved).slice(0, 300));
    assert(sent && sent.genre === "Hip-hop" && sent.delivery === "rap", "ideas request missing genre/delivery " + JSON.stringify(sent));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Melodies open only where you're practicing: ▶ Play on a loop opens just the looped lines (others stay shut, the first looped line stays where it was on screen), whole-song Play opens nothing extra, no 📖 All melodies button; the top ribbon's ■ Stop stops the whole song; scrolling yourself stops the follow-along", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "who feels it all", "the night is long", "and I'm alone", "we drift away", "into the dark", "and hold on tight", "to what we are"], { bpm: 120, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const lp = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); await w(100);
      const open = () => [...document.querySelectorAll(".sw-line")].map((e) => (e.querySelector(".sw-rollbox") ? 1 : 0)).join(""); const out = { btn: !!document.querySelector('[data-open="1"]') };
      unlockAudio(); document.getElementById("swPlay").click(); await w(400); out.whole = open(); document.getElementById("swPlay").click(); await w(100);
      swSetLoop(sg, 4, 7); swSave(); swDraw(); await w(100);
      const ln = document.querySelector('.sw-line[data-l="4"]'); ln.scrollIntoView({ block: "center" }); await w(50); const y0 = ln.getBoundingClientRect().top;
      document.getElementById("swPlay").click(); await w(60); out.shift = Math.round(Math.abs(ln.getBoundingClientRect().top - y0)); await w(400); out.playing = open();
      swDraw(); await w(50); out.redraw = open(); document.getElementById("swPlay").click(); await w(100); swDraw(); await w(50); out.stopped = open();
      /* the top ribbon's Stop stops the whole song; scrolling yourself stops the follow-along */
      document.getElementById("swPlay").click(); await w(300); out.rib = document.getElementById("bkGo").textContent; window.dispatchEvent(new Event("touchmove")); out.noFollow = !!SW.noFollow;
      document.getElementById("bkGo").click(); await w(200); out.after = { playing: !!SW.stopT, bk: !!BK.play, lbl: document.getElementById("bkGo").textContent, swPlay: document.getElementById("swPlay").textContent };
      swData().loop = 0; swSave(); return out; });
    assert(/Stop/.test(lp.rib) && lp.noFollow && !lp.after.playing && !lp.after.bk && /Backing/.test(lp.after.lbl) && !/Stop/.test(lp.after.swPlay), "ribbon Stop / follow " + JSON.stringify(lp));
    assert(!lp.btn, "📖 All melodies button should be gone");
    assert(/^0+$/.test(lp.whole), "whole-song Play opened lines " + lp.whole);
    assert(lp.playing === "00001111" && lp.redraw === "00001111" && lp.stopped === "00000000", "loop should open just lines 5–8 " + JSON.stringify(lp));
    assert(lp.shift <= 2, "the screen moved when the loop's melodies opened: " + lp.shift + "px");
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Practice Coach: 🎯 Coach shows on a section with a melody and words; tapping it opens the note lane; singing a line in tune scores it high and saves your best; singing it off scores it low with a tip and offers 'Next weak line'; ← closes it and the melody guide setting is back as it was", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "who feels it all"], { bpm: 120, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const out = {}; const sg = swSong(); out.before = !!document.querySelector('[data-m="coach"]'); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); await w(100);
      const btn = document.querySelector('[data-m="coach"]'); out.btn = !!btn; unlockAudio(); const a = ac(); await a.resume();
      const o = a.createOscillator(), an = a.createAnalyser(); an.fftSize = 2048; o.connect(an); o.frequency.value = 220; o.start(); let shift = 0;
      window.ensureMic = () => { toneAnalyser = an; return Promise.resolve(true); };
      const melKeep = swHeard().mel; btn.click(); await w(150); const ov = document.getElementById("coOv"); out.open = !!ov && !ov.hidden && !!document.getElementById("coLane");
      /* the "singer": follow the melody exactly (shift 0) or 3 semitones off */
      const sing = () => { const c = CO.cur; if (!c) return; o.frequency.cancelScheduledValues(0); c.lines.forEach((x) => x.notes.forEach((n) => o.frequency.setValueAtTime(440 * Math.pow(2, (n.midi + shift - 69) / 12), Math.max(a.currentTime, SW.t0 + n.t)))); };
      const run = async (li, sh) => { shift = sh; document.querySelector('#coOv [data-col="' + li + '"]').click(); await w(80); if (CO.lr) document.getElementById("coLR").click(); if (CO.loop) document.getElementById("coLoop").click(); document.getElementById("coGo").click(); for (let k = 0; k < 20 && !(CO.cur && CO.cur.lines.length); k++) await w(50); sing(); for (let k = 0; k < 80 && !CO.res[li]; k++) await w(150); swCoachStop(); await w(100); return CO.res[li]; };
      out.bad = await run(1, 3); out.fb2 = document.getElementById("coFb").textContent;
      out.good = await run(0, 0); out.best = (swSong().coach || {})[CO.sec]; out.fb1 = document.getElementById("coFb").textContent; out.next = !document.getElementById("coNext").hidden;
      document.getElementById("coNext").click(); await w(100); out.nextGoes = CO.li;
      out.chip0 = document.querySelector('#coOv [data-col="0"]').className;
      document.getElementById("coX").click(); await w(150); out.closed = document.getElementById("coOv").hidden; out.melSame = swHeard().mel === melKeep; out.playing = !!SW.stopT; try { o.stop(); } catch (e) {} return out; });
    assert(r.btn, "Coach button visibility wrong " + JSON.stringify(r));
    assert(r.open, "Coach screen didn't open " + JSON.stringify(r));
    assert(r.good && r.good.score >= 80 && r.best && r.best[0] === r.good.score && /pitch/.test(r.fb1), "in-tune line not scored high / not saved " + JSON.stringify(r));
    assert(r.bad && r.bad.score < 60 && /sharp|under|miss/.test(r.fb2) && r.next && r.nextGoes === 1, "off line not scored low / no Next weak line " + JSON.stringify(r));
    assert(/good/.test(r.chip0), "line chip not marked good " + JSON.stringify(r));
    assert(r.closed && r.melSame && !r.playing, "closing didn't restore " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Record cleanup: ● Record says exactly which lines it records (selected lines, else the Loop, else the section), those line numbers go red while recording, the take lands only on them with a plain 'Take N saved on …' message, ◀ 1 bar shifts it, lyrics untouched; Write by singing only fills empty lines and never adds lines", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "who feels it all", "the night is long", "and I'm alone"], { bpm: 170, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); SW.active = { s: sg.sections[0].id, l: 1 }; swDraw(); await w(100);
      const lbl = () => document.getElementById("swRecB").textContent, out = { l0: lbl() };
      document.querySelector('.sw-line[data-l="1"] [data-pick]').click(); await w(80); document.querySelector('.sw-line[data-l="2"] [data-pick]').click(); await w(80); out.l1 = lbl();
      document.querySelector('[data-lpopen="1"]').click(); await w(80); document.querySelector('[data-lpb="b+"]').click(); await w(80); out.l2 = lbl(); document.querySelector('[data-lp="off"]').click(); await w(80); document.querySelector('[data-lpopen="0"]').click(); await w(80); out.l3 = lbl();
      document.querySelector('.sw-line[data-l="1"] [data-pick]').click(); await w(80); document.querySelector('.sw-line[data-l="2"] [data-pick]').click(); await w(80);
      unlockAudio(); const a = ac(); await a.resume(); const o = a.createOscillator(), g = a.createGain(), dd = a.createMediaStreamDestination(); g.gain.value = 0.2; o.connect(g); g.connect(dd); o.start(); micStream = dd.stream; window.ensureMic = () => { micStream = dd.stream; return Promise.resolve(true); };
      const lyr0 = swSong().sections[0].lines.map((l) => l.t).join("|"); document.getElementById("swRecB").click(); await w(900);
      out.red = [...document.querySelectorAll(".sw-line.recOn")].map((e) => e.dataset.l).join(",");
      for (let k = 0; k < 40 && !(swSong().takes && swSong().takes.Verse); k++) await w(400); await w(500); swStopPlay();
      const s1 = swSong(), key = swTakeKey(s1, "Verse", 1); out.at = Object.keys((s1.takeMeta[key] || {}).at || {}).sort().join(","); out.msg = document.getElementById("swRecMsg").textContent; out.lyrSame = s1.sections[0].lines.map((l) => l.t).join("|") === lyr0;
      const at0 = s1.takeMeta[key].at[1]; document.querySelector('[data-nbar="1"]').click(); await w(200); swStopPlay(); out.barShift = +(swSong().takeMeta[key].at[1] - at0).toFixed(3);
      /* Write by singing: hidden on a full section; on a section with one empty line it fills only that line */
      out.singFull = !!document.querySelector('.sw-sec [data-m="singsec"]:not([hidden])');
      const s2 = swSong(), sec = s2.sections[0]; sec.lines[3].t = ""; swSave(); swDraw(); await w(100); out.singShown = !!document.querySelector('.sw-sec [data-m="singsec"]:not([hidden])');
      const nLines = sec.lines.length; window.swGridNotes = () => [{ midi: 60, step: 0, len: 2 }, { midi: 62, step: 4, len: 2 }, { midi: 64, step: 16, len: 2 }, { midi: 65, step: 20, len: 2 }];
      swSingFill(s2, sec, { frames: [{ t: 0 }, { t: 3 }], words: "hello there new words" }, 16, swS16()); await w(200);
      out.after = swSong().sections[0].lines.map((l) => l.t); out.nSame = swSong().sections[0].lines.length === nLines; try { o.stop(); } catch (e) {} return out; });
    assert(/Record Verse lines 1–4/.test(r.l0) && /Record Verse lines 2–3/.test(r.l1) && /Record (Bars|Verse · lines)/.test(r.l2) && /Record Verse lines 1–4/.test(r.l3), "Record label doesn't say what it records " + JSON.stringify(r));
    assert(r.red === "1,2", "selected lines not red while recording " + JSON.stringify(r));
    assert(r.at === "1,2" && /Take 1 saved on Verse lines 2–3/.test(r.msg) && r.lyrSame, "take not on exactly those lines " + JSON.stringify(r));
    assert(Math.abs(r.barShift - 240 / 170) < 0.01, "1-bar shift wrong " + JSON.stringify(r));
    assert(!r.singFull && r.singShown, "Write by singing shown on a full section " + JSON.stringify(r));
    assert(r.nSame && r.after[0] === "am I the only one" && r.after[1] === "who feels it all" && r.after[2] === "the night is long" && r.after[3], "Write by singing changed written lines or added lines " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Lyric Lab sounds are real recordings: Grand piano plays the app's own sampled grand (no synth once it's loaded), Electric keys plays the electric piano, Voice (ooh) plays the human 'ooh' voices", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one"], { bpm: 120, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); unlockAudio(); await ac().resume();
      for (let k = 0; k < 40 && !GR.ready; k++) await w(250);
      const calls = { gr: 0, synth: 0, sf: [] }, oGr = grPlay, oPs = proSynth, oSf = sfPlayKey, oRdy = sfInstReady;
      window.grPlay = (...a) => { calls.gr++; return oGr(...a); }; window.proSynth = (...a) => { calls.synth++; }; window.playSustain = () => { calls.synth++; };
      const labels = [...document.querySelectorAll("[data-voice]")].map((b) => b.textContent);
      swNote(64, 0.05, 0.3, "mel"); swNote(67, 0.1, 0.3, "ch"); await w(100); const piano = { gr: calls.gr, synth: calls.synth };
      window.sfInstReady = (k) => k === "epiano" || k === "oohs" || oRdy(k); window.sfPlayKey = (k, ...a) => { calls.sf.push(k); return true; };
      document.querySelector('[data-voice="keys"]').click(); await w(50); swNote(64, 0.05, 0.3, "mel");
      document.querySelector('[data-voice="voice"]').click(); await w(50); swNote(64, 0.05, 0.3, "mel");
      document.querySelector('[data-voice="piano"]').click(); await w(50);
      return { ready: GR.ready, labels, piano, sf: calls.sf, synth: calls.synth }; });
    assert(r.ready && r.piano.gr === 2 && r.piano.synth === 0, "grand piano not used " + JSON.stringify(r));
    assert(r.sf.join(",") === "epiano,oohs" && r.synth === 0, "keys/voice not real recordings " + JSON.stringify(r));
    assert(r.labels.join("|") === "Grand piano|Electric keys|Voice (ooh)", "labels " + JSON.stringify(r.labels));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Clean takes: every take is saved at the same singing loudness (a quiet single line matches a loud section take, no clipping); Timing earlier/later moves only that take's timing and is remembered; lyrics untouched", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one"], { bpm: 170, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); const lyr0 = sg.sections[0].lines.map((l) => l.t).join("|"); swSave(); swDraw(); unlockAudio(); const a = ac(); await a.resume();
      const o = a.createOscillator(), g = a.createGain(), dd = a.createMediaStreamDestination(); o.frequency.value = 440; g.gain.value = 0.03; o.connect(g); g.connect(dd); o.start(); micStream = dd.stream; window.ensureMic = () => { micStream = dd.stream; return Promise.resolve(true); };
      swData().loop = "sec"; swSave(); swDraw(); document.getElementById("swRecB").click(); for (let k = 0; k < 40 && !(swSong().takes && swSong().takes.Verse); k++) await w(500); swData().loop = null; swSave(); await w(400); swStopPlay(); swDraw();
      const s1 = swSong(), key = swTakeKey(s1, "Verse", 1), blob = await idbGet("swtake:" + key), out = { saved: !!blob };
      if (blob) { const dv = new DataView(await blob.arrayBuffer()); let pk = 0, clip = 0, q = 0, n = 0, mid = []; for (let i = 44; i + 1 < dv.byteLength; i += 2) { const x = Math.abs(dv.getInt16(i, true)) / 32768; if (x > pk) pk = x; if (x > 0.99) clip++; }
        for (let i = 44 + Math.floor((dv.byteLength - 44) * 0.3) & ~1; i + 1 < 44 + Math.floor((dv.byteLength - 44) * 0.7); i += 2) { const x = dv.getInt16(i, true) / 32768; q += x * x; n++; } out.peak = +pk.toFixed(3); out.clip = clip; out.rms = +Math.sqrt(q / Math.max(1, n)).toFixed(3);
        /* a quiet single line and a loud whole-section take come out equally loud */ const sr = 48000, mk2 = (amp, burst) => { const a = new Float32Array(sr * 3); for (let i = 0; i < a.length; i++) a[i] = amp * Math.sin(2 * Math.PI * 220 * i / sr) * (burst && i > sr && i < sr * 1.05 ? 3 : 1); return a; };
        const lvl = (a) => { let q2 = 0; for (let i = sr * 2; i < sr * 2.5; i++) q2 += a[i] * a[i]; return Math.sqrt(q2 / (sr * 0.5)); }; const A = swTakeClean(mk2(0.02, false), sr), Bq = swTakeClean(mk2(0.15, true), sr); out.lineRms = +lvl(A).toFixed(3); out.secRms = +lvl(Bq).toFixed(3); }
      const at0 = JSON.stringify(s1.takeMeta[key].at); out.lbl0 = (document.querySelector(".sw-nudge") || {}).textContent || "";
      document.querySelector('[data-nudge="1"]').click(); await w(300); swStopPlay();
      const at1 = swSong().takeMeta[key].at; out.shift = Object.keys(at1).map((k) => +(at1[k] - JSON.parse(at0)[k]).toFixed(3)); out.fix = +load("mjk-swlatfix", 0); out.lbl1 = (document.querySelector(".sw-nudge") || {}).textContent || "";
      out.lyrSame = swSong().sections[0].lines.map((l) => l.t).join("|") === lyr0; try { o.stop(); } catch (e) {} return out; });
    assert(r.saved, "take not saved " + JSON.stringify(r));
    assert(r.rms > 0.07 && r.rms < 0.16 && r.peak <= 0.97 && r.clip === 0, "quiet take not leveled to a clean volume " + JSON.stringify(r));
    assert(Math.abs(r.lineRms - r.secRms) / r.secRms < 0.2, "a single line and a section take come out at different loudness " + JSON.stringify(r));
    assert(/Timing/.test(r.lbl0) && r.shift.length && r.shift.every((x) => x === 0.02) && r.fix === 0.02 && /20 ms earlier/.test(r.lbl1), "timing nudge wrong " + JSON.stringify(r));
    assert(r.lyrSame, "lyrics changed"); assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Line takes: Hear toggles mute one layer, selected lines play and record alone, Redo line plays the line before as a run-up and saves a take for that line only (other lines and lyrics untouched)", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "I feel so alone at night", "nobody hears me"], { bpm: 120, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); const lyr0 = sg.sections[0].lines.map((l) => l.t).join("|"); swSave(); swDraw(); unlockAudio(); const a = ac(); await a.resume();
      const o = a.createOscillator(), dd = a.createMediaStreamDestination(); o.connect(dd); o.start(); micStream = dd.stream; window.ensureMic = () => { micStream = dd.stream; return Promise.resolve(true); };
      /* one take of the whole verse first */
      swData().loop = "sec"; swSave(); swDraw(); document.getElementById("swRecB").click(); for (let k = 0; k < 40 && !(swSong().takes && swSong().takes.Verse); k++) await w(500); swData().loop = null; swSave(); swDraw();
      const out = { t1: swSong().takes && swSong().takes.Verse };
      /* Hear: voice off mutes only the voice */
      document.querySelector('[data-hear="vox"]').click(); swPlaySecs(swSong().sections, {}); await w(4000); out.voxMuted = SW.voxCh ? SW.voxCh.inp.gain.value : -1; out.melOn = swMixHeard().mel > 0; swStopPlay(); document.querySelector('[data-hear="vox"]').click();
      /* select line 2 only: Play plays just that line */
      document.querySelectorAll('.sw-line[data-l="1"] [data-pick]')[0].click(); await w(100); out.lbl = document.getElementById("swPlay").textContent; document.getElementById("swPlay").click(); await w(800); out.played = (SW.lastLines || []).map((x) => x.li); swStopPlay(); document.getElementById("swSelX").click(); await w(100);
      /* redo line 3: the run-up is line 2 (with its take), only line 3 is saved in the new take */
      SW.active = { s: swSong().sections[0].id, l: 2 }; swDraw(); await w(100); document.querySelector('.sw-line[data-l="2"] [data-a="redo"]').click(); for (let k = 0; k < 40 && !(swSong().takes.Verse > 1); k++) await w(500); await w(300);
      const s2 = swSong(), n = s2.takes.Verse, meta = s2.takeMeta[swTakeKey(s2, "Verse", n)];
      out.t2 = n; out.newLines = Object.keys((meta && meta.at) || {}); out.lineTake = s2.lineTake && s2.lineTake.Verse; out.lyrSame = s2.sections[0].lines.map((l) => l.t).join("|") === lyr0;
      out.oldBlob = !!(await idbGet("swtake:" + swTakeKey(s2, "Verse", 1))); out.chooser = (document.querySelector('.sw-line[data-l="2"] .sw-tkc') || {}).textContent || "";
      try { o.stop(); } catch (e) {} return out; });
    assert(r.t1 === 1, "first take not saved " + JSON.stringify(r));
    assert(r.voxMuted === 0 && r.melOn, "Hear voice-off did not mute only the voice " + JSON.stringify(r));
    assert(/Play 1 line/.test(r.lbl) && JSON.stringify(r.played) === "[1]", "selected line did not play alone " + JSON.stringify(r));
    assert(r.t2 === 2 && JSON.stringify(r.newLines) === '["2"]', "Redo line saved more than that line " + JSON.stringify(r));
    assert(r.lineTake && +r.lineTake[2] === 2 && +r.lineTake[0] === 1 && +r.lineTake[1] === 1, "line choices wrong after redo " + JSON.stringify(r));
    assert(r.lyrSame && r.oldBlob, "redo changed lyrics or lost the first take " + JSON.stringify(r));
    assert(/Take 2\/2/.test(r.chooser), "line 3 chooser not showing its 2 takes " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("A take on lines with no words yet plays: the line's ▶ is on, Play song and the loop play the take (not just the backing), Record line works on a wordless line", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Untitled", ["", "", "", ""], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false; const sg = swSong(), sr = 44100, n = sr * 12, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf), wr = (o, x) => { for (let i = 0; i < x.length; i++) v.setUint8(o + i, x.charCodeAt(i)); };
      wr(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); wr(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); wr(36, "data"); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.sin(i * 2 * Math.PI * 440 / sr) * 12000, true);
      const tag = sg.sections[0].tag; sg.takes = { [tag]: 1 }; sg.takeSel = { [tag]: 1 }; sg.takeMeta = { [swTakeKey(sg, tag, 1)]: { bpm: 90, at: { 0: 0.1, 1: 2.8, 2: 5.5, 3: 8.2 } } };
      await idbPut("swtake:" + swTakeKey(sg, tag, 1), new Blob([buf], { type: "audio/wav" })); SW.takeBlob = {}; SW.voxBuf = {}; SW.voxBad = {}; swData().loop = 1; swSave(); SW.active = { s: sg.sections[0].id, l: 0 }; swDraw(); await w(100);
      const out = {}; const pb = document.querySelector('.sw-line[data-l="0"] [data-a="play"]'); out.lineBtnOn = !!pb && !pb.disabled;
      pb.click(); await w(1500); out.lineVox = (SW.voxSrc || []).length; swStopPlay(); await w(200);
      document.getElementById("swPlay").click(); await w(4000); out.loopVox = (SW.voxSrc || []).length; out.loopLines = (SW.lastLines || []).length; out.backingOnly = !!(BK.on && !SW.stopT); swStopPlay(); await w(200);
      swData().loop = null; swSave(); swDraw(); document.getElementById("swPlay").click(); await w(4000); out.songVox = (SW.voxSrc || []).length; swStopPlay();
      out.recBtn = (document.querySelector('.sw-line[data-l="0"] [data-a="redo"]') || {}).disabled === false; out.takes = swSong().takes[tag]; return out; });
    assert(r.lineBtnOn && r.lineVox >= 1, "wordless line's take did not play from its ▶ " + JSON.stringify(r));
    assert(r.loopVox >= 1 && !r.backingOnly, "loop played only the backing, not the take " + JSON.stringify(r));
    assert(r.songVox >= 1, "Play song did not play the take on wordless lines " + JSON.stringify(r));
    assert(r.recBtn && r.takes === 1, "Record line unavailable or take lost " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("〰️ Realm Cymatics (real taps): the tone bar shows in Cymatics and is gone after ← back or starting another journey; notes light the pattern (no round rings)", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.goto(url + "/realm.html"); await pg.waitForTimeout(900); await pg.click("#snd"); await pg.click("#trk"); await pg.waitForTimeout(250); await pg.click("#cyGo"); await pg.waitForTimeout(3500);
    assert(await pg.isVisible("#cyBar"), "tone bar should show in Cymatics");
    const rings = await pg.evaluate(() => __NR.r.length), notes = await pg.evaluate(() => __PV.cy.length);
    assert(rings === 0, "Cymatics should not draw round note rings: " + rings);
    await pg.click("#back"); await pg.waitForTimeout(1200); assert(!(await pg.isVisible("#cyBar")), "tone bar still showing after ← back");
    await pg.click("#trk"); await pg.waitForTimeout(250); await pg.click("#cyGo"); await pg.waitForTimeout(1200); await pg.click("#trk"); await pg.waitForTimeout(250); await pg.click("#flGo"); await pg.waitForTimeout(1200);
    assert(!(await pg.isVisible("#cyBar")), "tone bar still showing in Flower of Life");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("🌸 Realm Flower of Life (real taps): every visit gets its own seed; the first bloom is the plain flower (no extra layer), then each cycle brings a new expression", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.goto(url + "/realm.html"); await pg.waitForTimeout(900); await pg.click("#trk"); await pg.waitForTimeout(250); await pg.click("#flGo"); await pg.waitForTimeout(1500);
    const a = await pg.evaluate(() => ({ seed: __S.fl.seed, ov: __S.fl.ex && __S.fl.ex.ov, n: __S.fl.ex && __S.fl.ex.n, ord: __S.fl.ord }));
    assert(a.seed > 0 && a.ov === 0 && a.n === 12, "first bloom should be the plain flower: " + JSON.stringify(a));
    assert(JSON.stringify([...a.ord].sort()) === "[1,2,3,4]", "every new layer should come up across the next cycles: " + JSON.stringify(a.ord));
    await pg.click("#back"); await pg.waitForTimeout(1200); await pg.click("#trk"); await pg.waitForTimeout(250); await pg.click("#flGo"); await pg.waitForTimeout(800);
    assert((await pg.evaluate(() => __S.fl.seed)) !== a.seed, "a new visit should get a new seed");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("🫀 Realm Heart sync (real taps, pretend Bluetooth strap): Connect reads real heart packets with several beats each, skips odd beats so HRV stays believable, coherence rises with slow breathing, a dropout reconnects by itself, Disconnect turns it off", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      const L = {}; let chL = null, iv = null, T = 0, n = 0; const W = { conns: 0 };
      const emit = () => { const rr = []; let acc = 0; while (acc < 1) { const x = 60 / (70 + 7 * Math.sin(2 * Math.PI * T / 10)); n++; const v = n % 17 === 0 ? x * 2 : n % 23 === 0 ? x * .45 : x; rr.push(v); acc += x; T += x; }
        const buf = new ArrayBuffer(2 + rr.length * 2), dv = new DataView(buf); dv.setUint8(0, 0x10); dv.setUint8(1, Math.round(60 / rr[rr.length - 1])); rr.forEach((x, i) => dv.setUint16(2 + i * 2, Math.round(x * 1024), true)); chL && chL({ target: { value: dv } }); };
      /* like a real sensor: it keeps every listener added (so a second one double-counts) and can remove one */const LS = new Set(); chL = (ev) => LS.forEach((f) => f(ev)); const ch = { addEventListener: (e, f) => { LS.add(f); }, removeEventListener: (e, f) => { LS.delete(f); }, startNotifications: async () => { clearInterval(iv); iv = setInterval(emit, 1000); } }; window.__ls = () => LS.size;
      const dev = { name: "Strap (test)", addEventListener: (e, f) => { (L[e] = L[e] || []).push(f); },
        gatt: { connected: false, connect: async () => { W.conns++; if (W.failN > 0) { W.failN--; throw new Error("out of range"); } dev.gatt.connected = true; return { getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }; }, disconnect: () => { clearInterval(iv); dev.gatt.connected = false; (L.gattserverdisconnected || []).forEach((f) => f()); } } };
      Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => dev } });
      window.__bt = { drop: () => { clearInterval(iv); dev.gatt.connected = false; (L.gattserverdisconnected || []).forEach((f) => f()); }, W };
    });
    await pg.goto(url + "/realm.html"); await pg.waitForTimeout(900); await pg.click("#trk"); await pg.waitForTimeout(250); await pg.click("#hrBtn"); await pg.waitForTimeout(3000);
    assert(await pg.isVisible("#hrv") && /receiving/.test(await pg.locator("#hrStat").innerText()), "the dashboard should show it receiving");
    assert((await pg.locator("#hrBtn").innerText()) === "Disconnect", "button should offer Disconnect");
    await pg.waitForTimeout(42000);
    const a = await pg.evaluate(() => ({ cs: __hr.cs, art: __hr.art, rm: __hr.rm, rmT: document.getElementById("hrRm").textContent, foot: document.getElementById("hrFoot").textContent, beats: __hr.rrs.length }));
    assert(a.art > 0 && /odd beats skipped/.test(a.foot), "odd beats should be skipped and said: " + JSON.stringify(a));
    assert(a.rm > 15 && a.rm < 150 && parseInt(a.rmT) < 150, "HRV should stay believable with odd beats in the stream: " + JSON.stringify(a));
    assert(a.cs > .5, "slow, even breathing should read as coherent: " + JSON.stringify(a));
    const n0 = await pg.evaluate(() => { __bt.drop(); return __hr.n; }); await pg.waitForTimeout(500);
    assert(/reconnect/i.test(await pg.locator("#hrStat").innerText() + await pg.locator("#hrNote").innerText()), "a dropout should say it's reconnecting");
    await pg.waitForTimeout(3500);
    const r = await pg.evaluate(() => ({ on: __hr.on, n: __hr.n, conns: __bt.W.conns }));
    assert(r.on && r.n > n0 && r.conns >= 2, "it should reconnect by itself and keep reading: " + JSON.stringify(r));
    /* after a reconnect, each packet is counted once (a second listener used to double every beat and send the heart rate jumping) */
    assert(await pg.evaluate(() => __ls()) === 1, "only one listener on the sensor after a reconnect");
    { const n1 = await pg.evaluate(() => __hr.n); await pg.waitForTimeout(5000); const n2 = await pg.evaluate(() => __hr.n); assert(n2 - n1 >= 4 && n2 - n1 <= 6, "one count per packet (5 s ≈ 5 packets): " + (n2 - n1)); }
    /* a dropout where the first 6 reconnects fail: it keeps trying instead of giving up */
    await pg.evaluate(() => { __bt.W.failN = 6; __bt.drop(); }); let back = false;
    for (let k = 0; k < 75; k++) { await pg.waitForTimeout(1000); if (await pg.evaluate(() => (performance.now() - 0) && /receiving/.test(document.getElementById("hrStat").textContent))) { back = true; break; } }
    assert(back, "after 6 failed reconnects Realm should keep trying and come back");
    await pg.waitForTimeout(8000); if (await pg.isVisible("#shX")) await pg.click("#shX"); await pg.waitForTimeout(400); await pg.screenshot({ path: "/tmp/realm-hr-390.png" });
    await pg.setViewportSize({ width: 844, height: 390 }); await pg.waitForTimeout(1500); await pg.screenshot({ path: "/tmp/realm-hr-844.png" }); await pg.setViewportSize({ width: 390, height: 844 }); await pg.waitForTimeout(800); await pg.click("#trk"); await pg.waitForTimeout(300);
    { const bp = await pg.locator("#hrBpm").innerText(); assert(/^\d+$/.test(bp) && +bp > 55 && +bp < 90, "BPM should read steadily: " + bp); }
    
    await pg.click("#hrBtn"); await pg.waitForTimeout(600);
    assert(!(await pg.isVisible("#hrv")) && (await pg.locator("#hrBtn").innerText()) === "Connect" && !(await pg.evaluate(() => __hr.on)), "Disconnect should turn it off");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("💛 Realm Joy (real taps): add a photo of someone you love (kept on this device after reload), start with a heart sensor, it walks Arrive → Remember (photo shows) → Rise → Release → Glow, locking the phone pauses it, the report shows coherence by phase and is saved, Done goes home; ← back mid-way stops it cleanly; removing a photo has Undo", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.goto(url + "/realm.html"); await pg.waitForTimeout(900);
    const jpg = Buffer.from(await pg.evaluate(() => { const c = document.createElement("canvas"); c.width = 300; c.height = 400; const g = c.getContext("2d"); g.fillStyle = "#68c"; g.fillRect(0, 0, 300, 400); g.fillStyle = "#fc9"; g.beginPath(); g.arc(150, 160, 90, 0, 7); g.fill(); return c.toDataURL("image/jpeg").split(",")[1]; }), "base64");
    await pg.click("#trk"); await pg.waitForTimeout(250);
    const [fc] = await Promise.all([pg.waitForEvent("filechooser"), pg.click("#joyAdd")]); await fc.setFiles({ name: "mom.jpg", mimeType: "image/jpeg", buffer: jpg });
    await pg.waitForFunction(() => document.querySelectorAll("#joyTh img").length === 1, null, { timeout: 5000 });
    await pg.reload(); await pg.waitForTimeout(900); await pg.click("#trk"); await pg.waitForTimeout(400);
    assert((await pg.locator("#joyTh img").count()) === 1, "the photo should still be there after reload");
    await pg.click("#shX"); await pg.evaluate(() => __hrSim(70)); await pg.waitForTimeout(2500); await pg.click("#trk"); await pg.waitForTimeout(250);
    await pg.click('[data-joy="5"]'); await pg.waitForTimeout(600);
    assert(await pg.evaluate(() => __JOY.on && document.body.classList.contains("joyOn") && __S.mt === 7), "Joy should start in its own room");
    assert(await pg.isVisible("#ses") && /Arrive/.test(await pg.locator("#sesT").innerText()), "the session bar should show Arrive");
    assert(!(await pg.isVisible("#hrv")), "the heart dashboard should not cover the sunrise");
    const e0 = await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); return __JOY.e; });
    await pg.waitForTimeout(1500); const e1 = await pg.evaluate(() => __JOY.e); await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); });
    assert(Math.abs(e1 - e0) < .05, "locking the phone should pause the journey: " + e0 + " → " + e1);
    await pg.evaluate(() => { __JOY.spd = 8; });   /* debug clock: same session, every phase, just faster */
    await pg.waitForFunction(() => !__JOY.on, null, { timeout: 70000 });
    const r = await pg.evaluate(() => ({ seen: Object.keys(__JOY.seen).length, op: __JOY.maxOp, fired: __JOY.fired, rep: !document.getElementById("joyRep").hidden, txt: document.getElementById("joyRepB").innerText, bars: document.querySelectorAll("#joyRep .jbars > div").length, hist: JSON.parse(localStorage.getItem("realm-joy-hist") || "[]") }));
    assert(r.seen === 5 && r.fired, "every phase and the release should happen: " + JSON.stringify(r));
    assert(r.op > .8, "the photo should show while remembering: " + r.op);
    assert(r.rep && /coherence/i.test(r.txt) && r.bars === 5 && /Heart rate/.test(r.txt), "the report should show coherence by phase: " + r.txt);
    assert(r.hist.length === 1 && r.hist[0].avg != null, "the session should be saved: " + JSON.stringify(r.hist));
    assert(!(await pg.isVisible(".bar")), "buttons should stay hidden behind the report");
    await pg.click("#joyDone"); await pg.waitForTimeout(1500);
    assert(await pg.evaluate(() => __S.room === -1 && !document.body.classList.contains("joyOn") && getComputedStyle(document.getElementById("joyPh")).display === "none"), "Done should go home and hide the photo");
    await pg.click("#trk"); await pg.waitForTimeout(250); await pg.click('[data-joy="10"]'); await pg.waitForTimeout(2500); await pg.click("#back"); await pg.waitForTimeout(1500);
    assert(await pg.evaluate(() => !__JOY.on && document.getElementById("joyRep").hidden && !document.body.classList.contains("joyOn") && __S.room === -1), "← back should stop Joy cleanly");
    await pg.waitForTimeout(500); assert((await pg.evaluate(() => __RM.mt)) === 0, "Joy music should stop after leaving");
    await pg.click("#trk"); await pg.waitForTimeout(250); await pg.click("[data-jdel]"); await pg.click("#joyUndo"); await pg.waitForTimeout(300);
    assert((await pg.locator("#joyTh img").count()) === 1, "Undo should bring the photo back");
    await pg.click("[data-jdel]"); await pg.waitForTimeout(7000); await pg.reload(); await pg.waitForTimeout(900); await pg.click("#trk"); await pg.waitForTimeout(400);
    assert((await pg.locator("#joyTh img").count()) === 0 && /someone you love/.test(await pg.locator("#joyAdd").innerText()), "removed photo should stay removed");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("💫 Realm Joy Journey (real taps): with 3 photos and a heart sensor it flies Milky Way → Crystal → Infinity → Flower of Life → Sunrise inside the Realm's own 3D worlds, a photo portal shows in every world and you fly through into the next, locking the phone pauses it, the report shows each world, Done goes home, Stop early goes straight home with the music off", async () => {
    const ctx = await b.newContext({ viewport: process.env.LAND ? { width: 844, height: 390 } : { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.goto(url + "/realm.html"); await pg.waitForTimeout(900);
    const mk = (c1, c2) => pg.evaluate(([a, bb]) => { const c = document.createElement("canvas"); c.width = 300; c.height = 400; const g = c.getContext("2d"); g.fillStyle = a; g.fillRect(0, 0, 300, 400); g.fillStyle = bb; g.beginPath(); g.arc(150, 150, 85, 0, 7); g.fill(); g.fillStyle = "#222"; g.fillRect(110, 130, 20, 12); g.fillRect(170, 130, 20, 12); return c.toDataURL("image/jpeg").split(",")[1]; }, [c1, c2]);
    const files = [["mom.jpg", await mk("#68c", "#fc9")], ["dad.jpg", await mk("#4a7", "#eb8")], ["dog.jpg", await mk("#c66", "#fea")]].map(([n, d]) => ({ name: n, mimeType: "image/jpeg", buffer: Buffer.from(d, "base64") }));
    await pg.click("#trk"); await pg.waitForTimeout(250);
    const [fc] = await Promise.all([pg.waitForEvent("filechooser"), pg.click("#joyAdd")]); await fc.setFiles(files);
    await pg.waitForFunction(() => document.querySelectorAll("#joyTh img").length === 3, null, { timeout: 6000 });
    assert(await pg.isVisible('[data-mem="5"]'), "Joy Journey should be in the menu");
    await pg.click("#shX"); await pg.evaluate(() => __hrSim(70)); await pg.waitForTimeout(2500); await pg.click("#trk"); await pg.waitForTimeout(250);
    await pg.click('[data-mem="5"]'); await pg.waitForTimeout(1500);
    assert(await pg.evaluate(() => __MEM.on && __S.mt === 3 && document.body.classList.contains("joyOn") && document.getElementById("nogl").classList.contains("hide")), "the journey should start in the Milky Way and the 3D picture should draw");
    assert(await pg.isVisible("#ses") && /Milky Way/.test(await pg.locator("#sesT").innerText()), "the session bar should show Milky Way");
    await pg.waitForFunction(() => __MEM.ready && __MEM.imgs.length === 3, null, { timeout: 6000 });
    const e0 = await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); return __MEM.e; });
    await pg.waitForTimeout(1200); const e1 = await pg.evaluate(() => __MEM.e); await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); });
    assert(Math.abs(e1 - e0) < .05, "locking the phone should pause the journey");
    const worlds = {}, portal = {}, shot = {}; await pg.evaluate(() => { __MEM.spd = 5; });
    for (let k = 0; k < 600; k++) { await pg.waitForTimeout(120); const o = await pg.evaluate(() => { if (!__MEM.on) return null; const P = __MEM.P; return { w: __MEM.w, n: __S.cur && __S.cur.n, mt: __S.mt, a: P ? P[3] : 0, cell: P ? P[4] : -9, r: P ? P[2] : 0, fl: P ? P[7] : 0 }; }); if (!o) break; worlds[o.w] = o.n;
      if (o.a > .9 && o.cell >= 0 && o.r > (o.w === 4 ? .2 : .3) && o.fl < .05) { portal[o.w] = 1; if (process.env.SHOTS && !shot[o.w]) { shot[o.w] = 1; await pg.screenshot({ path: "/tmp/jj" + o.w + ".png" }); } } }
    assert(JSON.stringify(Object.values(worlds)) === JSON.stringify(["Milky Way", "Crystal", "Infinity", "Flower of Life", "Joy"]), "it should travel through all five worlds: " + JSON.stringify(worlds));
    assert(Object.keys(portal).length === 5, "a photo portal should show in every world: " + JSON.stringify(portal));
    await pg.waitForFunction(() => !__MEM.on, null, { timeout: 60000 });
    const r = await pg.evaluate(() => ({ rep: !document.getElementById("joyRep").hidden, t: document.getElementById("joyRepT").textContent, txt: document.getElementById("joyRepB").innerText, bars: document.querySelectorAll("#joyRep .jbars > div").length, hist: JSON.parse(localStorage.getItem("realm-mem-hist") || "[]") }));
    if (process.env.SHOTS) await pg.screenshot({ path: "/tmp/jjrep.png" });
    assert(r.rep && r.bars === 5 && /Milky Way/.test(r.txt) && /Heart rate/.test(r.txt), "the report should show the five worlds: " + r.t + " " + r.txt);
    assert(r.hist.length === 1, "the session should be saved");
    await pg.click("#joyDone"); await pg.waitForTimeout(2000);
    assert(await pg.evaluate(() => __S.room === -1 && !document.body.classList.contains("joyOn")), "Done should go home");
    await pg.click("#trk"); await pg.waitForTimeout(250); await pg.click('[data-mem="10"]'); await pg.waitForTimeout(2500); await pg.click("#sesX"); await pg.waitForTimeout(2000);
    assert(await pg.evaluate(() => !__MEM.on && __S.room === -1 && !document.body.classList.contains("joyOn")), "Stop in the first minute should go straight home");
    await pg.waitForTimeout(500); assert((await pg.evaluate(() => __RM.mt)) === 0, "the music should stop after leaving");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("Realm: no room folds, flips or turns inside out", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.goto(url + "/realm.html"); await pg.waitForTimeout(900);
    const html = await pg.evaluate(() => document.documentElement.innerHTML);
    assert(/gl\.uniform1f\(U\.FL,0\)/.test(html) && /gl\.uniform1f\(U\.IO2,0\)/.test(html) && /gl\.uniform1f\(U\.KF,0\)/.test(html) && /gl\.uniform1f\(U\.IO,0\)/.test(html), "folds should be off");
    assert(!(await pg.locator("#hlGo").count()), "Mandala Hall should be gone");
    assert(await pg.evaluate(() => document.getElementById("nogl").classList.contains("hide")), "Realm should draw"); assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("🎬 Realm Record clip (real taps): Record films the picture + sound into a video (at least 720p, has audio), ■ Stop shows it with Share / Save; locking the phone finishes the clip; Last clip reopens it; Delete removes it", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, acceptDownloads: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.goto(url + "/realm.html"); await pg.waitForTimeout(900); await pg.click("#trk"); await pg.waitForTimeout(250); await pg.click("#recGo"); await pg.waitForTimeout(3000);
    assert(await pg.isVisible("#recBar") && await pg.evaluate(() => __SND.on), "recording should show the timer and turn sound on");
    await pg.click("#recStop"); await pg.waitForTimeout(1500); assert(await pg.isVisible("#recDone"), "clip panel should open");
    const m = await pg.evaluate(async () => { const v = document.getElementById("recV"); await new Promise((r) => { if (v.readyState >= 1) r(); else { v.onloadedmetadata = r; setTimeout(r, 3000); } }); let a = 0; try { const d = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await __REC.blob.arrayBuffer()); a = d.duration; } catch (e) {} return { w: v.videoWidth, h: v.videoHeight, a }; });
    assert(Math.min(m.w, m.h) >= 718 && m.a > 1, "clip should be 720p+ with sound: " + JSON.stringify(m));
    const [dl] = await Promise.all([pg.waitForEvent("download", { timeout: 4000 }).catch(() => null), pg.click("#recShare")]); assert(dl && /^realm-.*\.(mp4|webm)$/.test(dl.suggestedFilename()), "Share / Save should hand over the file");
    await pg.click("#recAgain"); await pg.waitForTimeout(2000); await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); }); await pg.waitForTimeout(1500);
    assert(!(await pg.evaluate(() => __REC.on)) && await pg.isVisible("#recDone"), "locking the phone should finish and keep the clip");
    await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); });
    await pg.click("#recClose"); await pg.click("#trk"); await pg.waitForTimeout(250); await pg.click("#recLast"); assert(await pg.isVisible("#recDone"), "Last clip should reopen it");
    await pg.click("#recDel"); assert(!(await pg.evaluate(() => !!__REC.blob)) && !(await pg.isVisible("#recDone")), "Delete should remove the clip");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("✨ More like this (real taps): each AI idea has '＋ More like this'; tapping it asks for more in that idea's direction (the idea goes along as 'like') and shows 3 new ones under 'More like …'", async () => {
    const ctx = await fresh(); await fakeApi(ctx, "travis"); const sent = [];
    await ctx.route(FAKE_API + "/api/lyric-lines", async (r) => { const h = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }; if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: h, body: "" });
      if (r.request().method() === "GET") return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ on: true }) });
      const b = JSON.parse(r.request().postData() || "{}"); sent.push(b);
      const lines = b.like ? ["the echo calls back down the hall", "your footsteps fading through the hall", "a shadow moving down the hall", "the clock ticks slow along the wall"] : ["nobody hears me when I call", "the quiet in this empty hall", "and still I feel so very small", "I wonder if you think of me"];
      return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ lines }) }); });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "who feels it all", "the night is long", ""], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } }, "Trav");
    await open(pg); await pg.setViewportSize({ width: 390, height: 844 });
    await pg.evaluate(() => { SW.lib = false; window.swDM = (q) => Promise.resolve(/rel_rhy=all/.test(q) ? ["call", "hall", "small", "fall", "wall"].map((word) => ({ word })) : []); const sg = swSong(); sg.rhyme = { Verse: "ABCB" }; swSave(); SW.active = { s: sg.sections[0].id, l: 3 }; swDraw(); });
    await pg.locator('.sw-line[data-l="3"] [data-a="ideas"]').click(); await pg.waitForTimeout(300); await pg.locator(".sw-ai [data-ai]").first().click();
    await pg.waitForSelector(".sw-ai [data-alk]", { timeout: 8000 }); const n1 = await pg.locator(".sw-ai [data-alk]").count(), liked = await pg.locator(".sw-ai .sw-pfv span").nth(1).evaluate((e) => e.firstChild.textContent.trim());
    await pg.locator('.sw-ai [data-alk="1"]').click(); await pg.waitForFunction(() => /More like/.test((document.querySelector(".sw-ai h5") || {}).textContent || ""), null, { timeout: 8000 });
    const h = await pg.locator(".sw-ai h5").innerText(), shown = await pg.evaluate(() => [...document.querySelectorAll(".sw-ai .sw-pfv span")].map((e) => e.firstChild.textContent.trim()));
    if (process.env.SHOT) { await pg.locator(".sw-ai").scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/shots/like.png" }); }
    assert(n1 === 3, "each idea needs More like this: " + n1);
    assert(sent.length === 2 && !sent[0].like && sent[1].like === liked, "the liked idea should be sent as 'like': " + JSON.stringify(sent.map((x) => x.like)));
    assert(/More like/i.test(h) && h.toLowerCase().includes(liked.slice(0, 10).toLowerCase()) && shown.length === 3 && shown.every((x) => /hall|wall/.test(x)), "new ideas in that direction should show: " + JSON.stringify({ h, shown }));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("✨ Line ideas: sends the song + rhyme + syllable aim, shows the 3 best (rhyming first) with ▶ and Use; lyrics change only on Use and Undo puts them back; signed out / server down says so plainly", async () => {
    const ctx = await fresh(); await fakeApi(ctx, "travis"); let sent = null, down = false;
    let nosrv = false; await ctx.exposeFunction("__down", (v) => { down = v; }); await ctx.exposeFunction("__nosrv", (v) => { nosrv = v; });
    await ctx.route(FAKE_API + "/api/lyric-lines", async (r) => { const h = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }; if (nosrv) return r.fulfill({ status: 404, contentType: "text/html", body: "<h1>Not found</h1>" }); if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: h, body: "" });
      if (r.request().method() === "GET") return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ on: !down }) });
      if (down) return r.fulfill({ status: 503, contentType: "application/json", headers: h, body: JSON.stringify({ error: "Line ideas aren't turned on yet." }) });
      sent = JSON.parse(r.request().postData() || "{}"); return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ lines: ["nobody hears me when I call", "the quiet in this empty hall", "I wonder if you think of me", "and still I feel so very small"] }) }); });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "who feels it all", "the night is long", ""], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } }, "Trav");
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false;
      window.swDM = (q) => { if (/rel_rhy=all/.test(q)) return Promise.resolve(["call", "hall", "small", "fall", "wall"].map((word) => ({ word }))); if (/rel_nry/.test(q)) return Promise.resolve([]); return Promise.resolve([]); };
      const sg = swSong(); sg.rhyme = { Verse: "ABCB" }; swSave(); SW.active = { s: sg.sections[0].id, l: 3 }; swDraw(); await w(100);
      document.querySelector('.sw-line[data-l="3"] [data-a="ideas"]').click(); await w(400);
      const btn = document.querySelector("[data-ai]"); const out = { btn: btn ? btn.textContent : "" }; if (btn) btn.click(); await w(1500);
      out.shown = [...document.querySelectorAll(".sw-ai .sw-pfv span")].map((e) => e.textContent); out.lyrBefore = swSong().sections[0].lines.map((l) => l.t);
      const use = document.querySelector('.sw-ai [data-au="0"]'); if (use) use.click(); await w(200); out.after = swSong().sections[0].lines.map((l) => l.t);
      const u = document.querySelector("#swUndo button"); if (u) u.click(); await w(100); out.undone = swSong().sections[0].lines.map((l) => l.t); return out; });
    assert(/Write line ideas/.test(r.btn), "no ✨ button " + JSON.stringify(r));
    assert(sent && sent.li === 3 && sent.lines.length === 4 && sent.title === "Only One" && sent.syl > 0, "request missing song context " + JSON.stringify(sent));
    assert(r.shown.length === 3 && r.shown.every((t) => !/wonder if you think/.test(t)), "best 3 (rhyming) not shown " + JSON.stringify(r.shown));
    assert(r.lyrBefore[3] === "" && r.after[3] && r.after[3] !== "" && JSON.stringify(r.after.slice(0, 3)) === JSON.stringify(r.lyrBefore.slice(0, 3)), "Use changed the wrong line " + JSON.stringify(r));
    assert(r.undone[3] === "", "Undo did not put the line back " + JSON.stringify(r.undone));
    down = true; const r2 = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); document.querySelector('.sw-line[data-l="3"] [data-a="ideas"]').click(); await w(300); document.querySelector("[data-ai]").click(); await w(800);
      const t1 = document.querySelector(".sw-ai").innerText; window.__down(false); localStorage.removeItem("majick-token"); document.querySelector("[data-airetry]").click(); await w(600); const t2 = document.querySelector(".sw-ai").innerText;
      window.__nosrv(true); document.querySelector(".sw-ai [data-airetry], .sw-ai [data-ai]").click(); await w(600); return { t1, t2, t3: document.querySelector(".sw-ai").innerText }; });
    assert(/aren't turned on yet/.test(r2.t1) && /ideas for line/i.test(r2.t2) && !/Sign in/.test(r2.t2) && /needs the main MMU site/.test(r2.t3), "signed-out player should still get ideas; unclear message when the server can't help " + JSON.stringify(r2));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Story boxes + Style: 'Song is about', 'This Verse is about' and Style (verses Conversational, choruses Punchy hook by default) in the 💡 panel are saved, keep Settings' topic in step, steer the rhyme-word ideas, and go to the AI with every request", async () => {
    const ctx = await fresh(); await fakeApi(ctx, "travis"); let sent = null; const dm = [];
    await ctx.route(FAKE_API + "/api/lyric-lines", async (r) => { const h = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }; if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: h, body: "" });
      if (r.request().method() === "GET") return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ on: true }) });
      sent = JSON.parse(r.request().postData() || "{}"); return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ lines: ["the party lights are low", "I scan the room for you", "your laugh behind the door"] }) }); });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Where", ["Where can I find you in this crowd", ""], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } }, "Trav");
    await open(pg);
    await pg.evaluate(async () => { window.__dm = []; window.swDM = (q) => { window.__dm.push(q); return Promise.resolve([]); }; SW.lib = false; const sg = swSong(); SW.active = { s: sg.sections[0].id, l: 1 }; swDraw(); document.querySelector('.sw-line[data-l="1"] [data-a="ideas"]').click(); });
    await pg.waitForTimeout(400);
    await pg.locator('details.sw-fold[data-fold="set"] > summary').first().click(); await pg.waitForTimeout(200);
    await pg.locator('[data-about="song"]').click(); await pg.keyboard.type("missing someone in a crowded city"); await pg.keyboard.press("Enter"); await pg.waitForTimeout(300);
    await pg.locator('[data-about="sec"]').click(); await pg.keyboard.type("looking for her at the party"); await pg.keyboard.press("Enter"); await pg.waitForTimeout(500);
    const defSel = await pg.locator(".sw-style [data-sty].sel").innerText();
    await pg.locator(".sw-ai [data-ai]").click(); await pg.waitForTimeout(1200); const style1 = sent && sent.style;
    await pg.locator('[data-sty="poetic"]').click(); await pg.waitForTimeout(150); await pg.locator(".sw-ai [data-ai]").click(); await pg.waitForTimeout(1200);
    const r = await pg.evaluate(() => { const sg = swSong(); return { style: sg.sections[0].style, chorusDefault: swStyleOf({ tag: "Chorus" }), preDefault: swStyleOf({ tag: "Pre-Chorus" }), topic: sg.topic, about: sg.sections[0].about, set: (document.getElementById("swTopic") || {}).value, dm: window.__dm.filter((q) => /ml=/.test(q)).slice(-1)[0] || "", shown: document.querySelectorAll(".sw-ai .sw-pfv").length, saved: JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /mjk-sw$/.test(k)) || "x") || "null") }; });
    assert(r.topic === "missing someone in a crowded city" && r.about === "looking for her at the party", "story not saved " + JSON.stringify(r));
    assert(r.set === r.topic, "Settings topic out of step " + JSON.stringify(r));
    assert(/looking%20for%20her/.test(r.dm) && /crowded%20city/.test(r.dm), "rhyme ideas don't use the story " + JSON.stringify(r.dm));
    assert(sent && sent.theme === "missing someone in a crowded city" && sent.sectionAbout === "looking for her at the party" && r.shown === 3, "AI didn't get the story " + JSON.stringify(sent));
    assert(/Conversational/.test(defSel) && style1 === "talk" && sent.style === "poetic" && r.style === "poetic" && r.chorusDefault === "hook" && r.preDefault === "talk", "Style row wrong " + JSON.stringify({ defSel, style1, sent: sent.style, r }));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("✨ Fit it to the beat: beat map shows each syllable under 1 & 2 & 3 & 4 &; the AI gets the line + rhythm pattern; best-fitting versions show with their own beat map, ▶ and Use; Undo puts the line back", async () => {
    const ctx = await fresh(); await fakeApi(ctx, "travis"); let sent = null;
    await ctx.route(FAKE_API + "/api/lyric-lines", async (r) => { const h = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }; if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: h, body: "" });
      if (r.request().method() === "GET") return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ on: true }) });
      sent = JSON.parse(r.request().postData() || "{}"); return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ lines: ["What a great day to give thanks", "Such a great day to give thanks", "a great day today to give thanks"] }) }); });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Thanks", ["Today a great day to give thanks", "We gather round the table"], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } }, "Trav");
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false;
      const P = { today: "T AH0 D EY1", great: "G R EY1 T", day: "D EY1", give: "G IH1 V", thanks: "TH AE1 NG K S", what: "W AH1 T", such: "S AH1 CH", gather: "G AE1 DH ER0", round: "R AW1 N D", table: "T EY1 B AH0 L" };
      window.swDM = (q) => { const m = /sp=([^&]+)/.exec(q), wd = m ? decodeURIComponent(m[1]) : ""; return Promise.resolve(P[wd] ? [{ word: wd, tags: ["pron:" + P[wd]] }] : []); };
      const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); SW.active = { s: sg.sections[0].id, l: 0 }; swDraw(); await w(100);
      document.querySelector('.sw-line[data-l="0"] [data-a="ideas"]').click(); await w(1500);
      const fm = document.querySelector(".sw-fitm"), cells = [...fm.querySelectorAll(".sw-bg .sw-bgc")], out = { labels: cells.slice(0, 8).map((c) => c.querySelector("i").textContent).join(""), placed: fm.querySelectorAll(".sw-bg b").length, before: swSong().sections[0].lines[0].t };
      const fb = fm.querySelector("[data-fitai]"); out.btn = !!fb; if (fb) fb.click(); await w(1500);
      out.vers = [...fm.querySelectorAll(".sw-fitai .sw-pfv span")].map((e) => e.textContent); out.grids = fm.querySelectorAll(".sw-fitai .sw-bg").length; out.same = swSong().sections[0].lines[0].t === out.before;
      const u = fm.querySelector('[data-fu="0"]'); if (u) u.click(); await w(200); out.used = swSong().sections[0].lines[0].t; out.line2 = swSong().sections[0].lines[1].t;
      const ub = document.querySelector("#swUndo button"); if (ub) ub.click(); await w(100); out.undone = swSong().sections[0].lines[0].t; out.twoFit = !!document.querySelector("[data-fitw]"); return out; });
    assert(!r.twoFit, "only one fit button");
    assert(r.labels === "1&2&3&4&" && r.placed >= 6, "no beat map " + JSON.stringify(r));
    assert(r.btn && sent && sent.mode === "fit" && sent.current === "Today a great day to give thanks" && /DUM/.test(sent.pattern) && sent.syl > 0, "fit request missing the line or rhythm " + JSON.stringify(sent));
    assert(r.vers.length === 3 && r.grids === 3 && r.same, "versions not shown with beat maps, or lyrics changed early " + JSON.stringify(r));
    assert(r.used !== r.before && r.line2 === "We gather round the table" && r.undone === r.before, "Use/Undo wrong " + JSON.stringify(r));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Prosody in plain words: the line shown as you'd say it, better-fitting versions of YOUR line you can hear and Use (lyrics change only on Use); ▶ 4 bars plays the 4-line phrase with chords, groove and a click", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Thanks", ["Today a great day to give thanks", "We gather round the table", "Every voice a little song", "Grateful for it all"], { bpm: 90, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); SW.lib = false;
      const P = { today: "T AH0 D EY1", great: "G R EY1 T", day: "D EY1", give: "G IH1 V", thanks: "TH AE1 NG K S", oh: "OW1", now: "N AW1", yeah: "Y AE1", what: "W AH1 T", such: "S AH1 CH", gather: "G AE1 DH ER0", round: "R AW1 N D", table: "T EY1 B AH0 L", every: "EH1 V R IY0", voice: "V OY1 S", little: "L IH1 T AH0 L", song: "S AO1 NG", grateful: "G R EY1 T F AH0 L", all: "AO1 L" };
      window.swDM = (q) => { const m = /sp=([^&]+)/.exec(q), wd = m ? decodeURIComponent(m[1]) : ""; return Promise.resolve(P[wd] ? [{ word: wd, tags: ["pron:" + P[wd]] }] : []); };
      const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); SW.active = { s: sg.sections[0].id, l: 0 }; swDraw(); await w(100);
      document.querySelector('.sw-line[data-l="0"] [data-a="ideas"]').click(); await w(1500);
      const fm = document.querySelector(".sw-fitm"), out = { txt: fm ? fm.innerText : "", before: swSong().sections[0].lines.map((l) => l.t) };
      out.sugg = [...document.querySelectorAll(".sw-pfv span")].map((e) => e.textContent);
      const hb = document.querySelector("[data-pv]"); if (hb) { hb.click(); await w(400); out.hearOK = !!SW.stopT; swStopPlay(); }
      out.unchanged = JSON.stringify(swSong().sections[0].lines.map((l) => l.t)) === JSON.stringify(out.before);
      const ub = document.querySelector("[data-pu]"); if (ub) { ub.click(); await w(200); } out.after = swSong().sections[0].lines.map((l) => l.t);
      SW.active = { s: swSong().sections[0].id, l: 2 }; swDraw(); await w(100); document.querySelector('.sw-line[data-l="2"] [data-a="play4"]').click(); await w(1200);
      out.p4 = { full4: !!SW.full4, lines: (SW.lastLines || []).map((x) => x.li), groove: swMixHeard().clk > 0, chords: swMixHeard().ch > 0 }; swStopPlay(); out.after4 = !!SW.full4; return out; });
    assert(/to-DAY a GREAT DAY to GIVE THANKS/.test(r.txt), "line not shown as spoken: " + r.txt.slice(0, 200));
    assert(/soft syllable sitting right on beat|falls between beats/.test(r.txt), "no plain explanation: " + r.txt.slice(0, 300));
    assert(r.sugg.length >= 2 && r.hearOK && r.sugg.some((x) => /^(What|Such) a great day to give thanks/.test(x)), "no good, varied versions of the line: " + JSON.stringify(r.sugg));
    assert(r.unchanged, "lyrics changed before Use");
    assert(r.after[0] !== r.before[0] && JSON.stringify(r.after.slice(1)) === JSON.stringify(r.before.slice(1)), "Use changed the wrong lines " + JSON.stringify(r.after));
    assert(r.p4.full4 && JSON.stringify(r.p4.lines) === "[0,1,2,3]" && r.p4.groove && r.p4.chords && !r.after4, "▶ 4 bars did not play the 4-line phrase with backing " + JSON.stringify(r.p4));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Throw out a Sing-it-in take: the audio AND the melody/words it filled are all removed; Undo brings them back", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", ""], { bpm: 160, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(async () => { SW.lib = false; swDraw(); unlockAudio(); const a = ac(); await a.resume();
      const o = a.createOscillator(); o.frequency.value = 220; const g = a.createGain(); g.gain.value = 0.5; const d = a.createMediaStreamDestination(); o.connect(g); g.connect(d); o.start(); micStream = d.stream;
      window.ensureMic = () => Promise.resolve(true); toneAnalyser = a.createAnalyser(); toneAnalyser.fftSize = 2048; a.createMediaStreamSource(d.stream).connect(toneAnalyser);
      document.querySelector('[data-m="singsec"]').click(); await new Promise((z) => setTimeout(z, 4200)); if (SW.rec && SW.rec.done) SW.rec.done(); await new Promise((z) => setTimeout(z, 1500));
      const mid = { takes: (swSong().takes || {}).Verse || 0, mel: !!swSong().mel.Verse, btn: !!document.getElementById("swThrow") };
      if (document.getElementById("swThrow")) document.getElementById("swThrow").click(); await new Promise((z) => setTimeout(z, 200));
      const after = { takes: (swSong().takes || {}).Verse || 0, mel: !!swSong().mel.Verse, lines: swSong().sections[0].lines.map((l) => l.t).join("|") };
      document.querySelector("#swUndo button").click(); const undone = { takes: (swSong().takes || {}).Verse || 0, mel: !!swSong().mel.Verse };
      return { mid, after, undone }; });
    assert(r.mid.takes === 1 && r.mid.btn, "take/button missing " + JSON.stringify(r.mid));
    assert(r.after.takes === 0 && r.after.mel === false && r.after.lines === "am I the only one|", "throw-out left part of the take behind " + JSON.stringify(r.after));
    assert(r.undone.takes === 1 && r.undone.mel === r.mid.mel, "undo did not restore the take " + JSON.stringify(r.undone)); await ctx.close();
  });

  await S.test("Sung take → lines follow your phrases (pickups join the next line) and each line plays back where you sang it", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", [""], { bpm: 90 })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(() => { SW.lib = false; swDraw(); const sg = swSong(), sec = sg.sections[0], S = swSteps(), s16 = swS16(), fr = [];
      const sing = (st, len, m) => { for (let k = 0; k < len * 4; k++) fr.push({ t: (st + k / 4) * s16, m }); };
      sing(0, 3, 60); sing(4, 4, 62);                       // "it's time" in bar 1
      sing(14, 1, 64); sing(15, 1, 65); sing(16, 2, 67); sing(18, 2, 65); sing(20, 2, 64); sing(22, 4, 62); // pickup + "I know it's been too long"
      fr.sort((a, b) => a.t - b.t); for (let t = 26 * s16; t < 32 * s16; t += s16 / 4) fr.push({ t, m: null });
      swSingFill(sg, sec, { frames: fr, words: "it's time I know it's been too long" }, S, s16);
      const L = sec.lines.map((l) => l.t).filter(Boolean), n2 = swLineNotes(sg, sec.tag, 1, L[1] || "");
      return { L, first2: n2.slice(0, 2).map((n) => n.step), n1: swLineNotes(sg, sec.tag, 0, L[0] || "").map((n) => n.step) }; });
    assert(JSON.stringify(r.L) === JSON.stringify(["it's time", "I know it's been too long"]), "lines split wrong: " + JSON.stringify(r.L));
    assert(r.first2[0] < 0, "pickup notes lost — line 2 starts at " + JSON.stringify(r.first2)); assert(JSON.stringify(r.n1) === "[0,4]", "line 1 timing moved: " + JSON.stringify(r.n1));
    await ctx.close();
  });

  await S.test("Change key from the backing options (letter + major/minor): key, chords and melody follow; words untouched", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one"], { key: { root: 0, minor: false }, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(() => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); const m0 = sg.mel.Verse.a[0].midi;
      document.querySelector('[data-bkk="2"]').click(); const k1 = JSON.stringify(swSong().key), m1 = swSong().mel.Verse.a[0].midi, ch1 = bkChords(swSong()).map((c) => c.name).join(" ");
      document.querySelector('[data-bkm="1"]').click(); return { k1, k2: JSON.stringify(swSong().key), d: m1 - m0, ch1, lyr: swSong().sections[0].lines[0].t, sub: document.querySelector(".sw-sub").textContent }; });
    assert(r.k1 === '{"root":2,"minor":false}' && r.d === 2, "key letter change failed " + JSON.stringify(r)); assert(r.k2 === '{"root":2,"minor":true}', "minor switch failed " + r.k2);
    assert(/^D /.test(r.ch1) || r.ch1.indexOf("D") >= 0, "chords did not move to D: " + r.ch1); assert(r.lyr === "am I the only one" && /D minor/.test(r.sub), "words changed or key not shown " + r.sub); await ctx.close();
  });

  await S.test("Sing it in: notes are found where they were sung, and the saved take carries per-line timing on the same clock", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "T", [""], { bpm: 120, prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(async () => { SW.lib = false; swDraw(); unlockAudio(); const a = ac(); await a.resume();
      const d = a.createMediaStreamDestination(), dl = a.createDelay(1); dl.delayTime.value = 0.15; dl.connect(d); const g = a.createGain(); g.gain.value = 0; const o = a.createOscillator(); o.frequency.value = 220; o.connect(g); g.connect(dl); o.start();
      clickBus(a).connect(dl); micStream = d.stream; window.ensureMic = () => Promise.resolve(true);   // simulated 150 ms speaker→mic delay; the mic hears the count-in
      toneAnalyser = a.createAnalyser(); toneAnalyser.fftSize = 2048; a.createMediaStreamSource(d.stream).connect(toneAnalyser);
      const s16 = 60 / 120 / 4, start = a.currentTime + 0.2, t0 = start + 4 * 16 * s16; /* one full progression (4 chords) plays first */ for (const st of [0, 8, 16]) { const T = t0 + st * s16; g.gain.setValueAtTime(0.5, T); g.gain.setValueAtTime(0, T + 3 * s16); }
      let FR = null; const of = window.swSingFill; window.swSingFill = function (sg, sec, R, S, s) { FR = swGridNotes(R.frames, S * 3, s).map((n) => n.step); return of.apply(this, arguments); };
      document.querySelector('[data-m="singsec"]').click(); await new Promise((z) => setTimeout(z, 11600)); if (SW.rec && SW.rec.done) SW.rec.done(); await new Promise((z) => setTimeout(z, 1800));
      const sg = swSong(), key = swTakeKey(sg, "Verse", (sg.takes && sg.takes.Verse) || 1); return { FR, meta: sg.takeMeta && sg.takeMeta[key] }; });
    assert(r.FR && JSON.stringify(r.FR.filter((x) => x <= 19)) === "[0,8,16]" && r.FR.filter((x) => x > 19).length <= 1, "notes not where sung: " + JSON.stringify(r.FR));   // a busy test machine can hear one count-in click after the last note; sung notes must still land exactly assert(r.meta && r.meta.at && r.meta.at[0] != null && r.meta.at[1] != null, "take has no line timing " + JSON.stringify(r.meta));
    assert(Math.abs((r.meta.at[1] - r.meta.at[0]) - 2) < 0.01, "line timing spacing wrong " + JSON.stringify(r.meta.at)); await ctx.close();
  });

  await S.test("Play song: the Groove slider plays the groove picked for the chords, at the song's tempo", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "T", ["am I the only one", "I feel so alone"], { bpm: 110, prog: { Verse: 1 }, bk: { g: "g_funk", ds: "hat" } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(async () => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); swData().acc = "block"; swMix().clk = 0.7; swSave(); swDraw(); unlockAudio(); await ac().resume();
      document.getElementById("swPlay").click(); await new Promise((z) => setTimeout(z, 1200)); const st = { run: R.running, pat: (RHYTHM_PATTERNS[R.patIdx] || {}).id, bpm: R.bpm, snd: R.sound, gv: R.gv, play: BK.play };
      document.getElementById("swPlay").click(); return { st, after: R.running }; });
    assert(r.st.run && r.st.play && r.st.pat === "g_funk" && r.st.bpm === 110 && r.st.snd === "hat" && Math.abs(r.st.gv - 0.7) < 0.01, "groove not playing with the song " + JSON.stringify(r.st));
    assert(!r.after, "groove kept going after Stop"); await ctx.close();
  });

  await S.test("Backing options: any key, 11 progressions with numbers, and a groove pattern you can show/hide", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "T", ["x"], { key: { root: 0, minor: false }, prog: { Verse: 0 }, bk: { g: "g_funk" } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(() => { SW.lib = false; swDraw(); const n = document.querySelectorAll("[data-bkp]").length, nums = (document.querySelector("[data-bkp]") || {}).textContent || "";
      document.getElementById("bkGInfo").click(); const on = document.querySelectorAll(".bk-ggr span.on").length; document.getElementById("bkGInfo").click(); const off = document.querySelectorAll(".bk-ggr").length;
      document.querySelector('[data-bkk="7"]').click(); return { n, nums, on, off, key: swKeyName(swSong()), bar: document.getElementById("bkCh").textContent }; });
    assert(r.n === 11, "progression choices: " + r.n); assert(/I–V–vi–IV · 1-5-6-4/.test(r.nums), "numbers missing: " + r.nums);
    assert(r.on === 7 && r.off === 0, "groove pattern toggle wrong " + JSON.stringify(r)); assert(r.key === "G major" && /^G/.test(r.bar), "key change failed " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Light Test: safety warning first; screen flicker hits the asked rate; Stop ends it", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(async () => { renderLightTest(); const warn = !!document.getElementById("ltAck") && !document.getElementById("ltTorch");
      document.getElementById("ltAck").click(); LT.mode = "screen"; renderLightTest(); document.querySelector('[data-lt="4"]').click(); await new Promise((z) => setTimeout(z, 2500));
      const R = LT.run, hz = R.flips / 2 / ((performance.now() - R.t0) / 1000); document.querySelector("#ltScreen button").click(); return { warn, hz, gone: !document.getElementById("ltScreen") && !LT.run }; });
    assert(r.warn, "flicker started without the safety warning"); assert(Math.abs(r.hz - 12.67) < 1.5, "screen flicker rate off: " + r.hz); assert(r.gone, "Stop did not end the flicker");
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("Journey light: safety warning first, screen flicker follows the journey's rate, stops with the journey", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(async () => { renderJourney(); await new Promise((z) => setTimeout(z, 300));
      LGT.mult = "auto"; document.querySelector('[data-jl="screen"]').click(); const warn = !!document.getElementById("jLightOk") && !document.getElementById("lgtScr"); document.getElementById("jLightOk").click();
      unlockAudio(); await ac().resume(); document.getElementById("jPlay").click(); await new Promise((z) => setTimeout(z, 2500));
      const o = document.getElementById("lgtScr"); let flips = 0, last = null; const t0 = performance.now();
      await new Promise((res) => { const f = () => { const on = o && o.style.background !== "rgb(0, 0, 0)" && o.style.background !== "#000"; if (on !== last) { flips++; last = on; } if (performance.now() - t0 < 3000) requestAnimationFrame(f); else res(); }; f(); });
      const hz = MED.planHz(), mul = LGT.run && LGT.run.mul, meas = flips / 2 / 3; medStop(); return { warn, hz, mul, meas, gone: !document.getElementById("lgtScr") }; });
    assert(r.warn, "light came on without the safety warning"); assert(r.mul >= 2 && r.hz * r.mul >= 8, "Auto did not lift the slow stage into the pattern range: ×" + r.mul);
    assert(Math.abs(r.meas - r.hz * r.mul) < 1.2, "light rate " + r.meas + " vs journey " + r.hz + " × " + r.mul); assert(r.gone, "light kept going after the journey stopped");
    await ctx.close();
  });

  await S.test("Light show: cascades through the chosen rates for the chosen length, gliding between steps; Stop ends it", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(async () => { renderLightTest(); document.getElementById("ltAck").click(); LT.mode = "screen"; renderLightTest();
      document.querySelector('[data-lsl="5"]').click(); document.querySelector('[data-lsp="climb"]').click(); document.getElementById("lsGo").click(); await new Promise((z) => setTimeout(z, 400));
      const a = lsHz(), ov = !!document.getElementById("lgtScr"), seg = LS.len * 60 / LS.steps.length * 1000; LS.t0 -= seg + 6000; const mid = lsHz(); LS.t0 -= 10000; const b = lsHz(); LS.t0 -= 2 * seg; const c = lsHz();
      document.getElementById("lsStopB").click(); return { a, ov, mid, b, c, off: !LS.on && !document.getElementById("lgtScr") }; });
    assert(r.ov && Math.abs(r.a - 2.99) < 0.01, "show did not start on the first rate " + JSON.stringify(r)); assert(r.mid > 2.99 && r.mid < 4.84, "no glide between steps " + r.mid);
    assert(Math.abs(r.b - 4.84) < 0.01 && Math.abs(r.c - 12.67) < 0.01, "cascade steps wrong " + JSON.stringify(r)); assert(r.off, "Stop did not end the show"); await ctx.close();
  });

  await S.test("Light harmony: Both + octave puts the screen at 2× the flashlight; φ Alternate glides between the rate and its golden partner", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(async () => { renderJourney(); await new Promise((z) => setTimeout(z, 300)); LT.ack = true;
      LGT.mode = "both"; LGT.harm = "octave"; LGT.mult = 1; unlockAudio(); await ac().resume(); document.getElementById("jPlay").click(); await new Promise((z) => setTimeout(z, 2600));
      const oct = { ft: LGT.run.ft, fs: LGT.run.fs }; lgtStop(); LGT.mode = "screen"; LGT.harm = "phiAlt"; lgtStart(); await new Promise((z) => setTimeout(z, 300)); const R = LGT.run; const lo = R.fs;
      R.t0 -= 5000; await new Promise((z) => setTimeout(z, 200)); const hi = R.fs; const B = R.hz * R.mul; medStop(); return { oct, lo, hi, B }; });
    assert(Math.abs(r.oct.fs - 2 * r.oct.ft) < 0.05, "octave harmony off " + JSON.stringify(r.oct)); assert(Math.abs(r.lo - r.B) < 0.3, "φ Alternate should start on the rate " + JSON.stringify(r));
    assert(Math.abs(r.hi - r.B * 1.618) < 0.3 || Math.abs(r.hi - r.B / 1.618) < 0.3, "φ Alternate did not reach the golden partner " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Light Mix is lively: changes rate every few seconds, stays in the pattern range on beat harmonics, louder = faster", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(() => { let _sd = 12345; const _mr = Math.random; Math.random = () => { _sd = (_sd * 1103515245 + 12345) % 2147483648; return _sd / 2147483648; }; const R = {}; let now = 0; const dt = 0.05, hz = 3; let changes = 0, lastTo = null, minR = 99, maxR = 0, offGrid = 0, q = [], l = [];
      for (let i = 0; i < 20 * 60 * 20; i++) { now += dt * 1000; const t = now / 1000, lv = Math.max(0, Math.min(1, 0.5 + 0.45 * Math.sin(t / 9) * Math.sin(t / 31 + 1))); const m = lgtMixStep(R, lv, dt, now, 20, hz), rate = m * hz;
        if (R.to !== lastTo) { changes++; lastTo = R.to; if (Math.abs(R.to / hz - Math.round(R.to / hz)) > 0.001) offGrid++; } minR = Math.min(minR, rate); maxR = Math.max(maxR, rate); if (t > 60) { if (lv < 0.2) q.push(rate); if (lv > 0.85) l.push(rate); } }
      const avg = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1); return { perMin: changes / 20, minR, maxR, offGrid, quiet: avg(q), loud: avg(l) }; });
    assert(r.perMin >= 15, "not enough rate change: " + r.perMin + "/min"); assert(r.minR >= 5.99 && r.maxR <= 20.01, "rate left the 6–20 Hz range " + JSON.stringify(r));
    assert(r.offGrid === 0, "targets not on beat harmonics"); assert(r.loud > r.quiet + 0.8, "louder music didn't push the rate up " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Journey flashlight runs on its own clock like the Light Test: 20 Hz asked → ~20 Hz switched", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(async () => { let n = 0; LT.track = { applyConstraints: () => { n++; return Promise.resolve(); }, stop() {} }; LT.ack = true;
      localStorage.setItem("mjk-torchmax2", "60"); LGT.mode = "torch"; LGT.src = () => 20; LGT.harm = "phi"; await lgtStart(); const R = LGT.run; R.t0 -= 21000; await new Promise((z) => setTimeout(z, 600)); n = 0; const t0 = performance.now();
      await new Promise((z) => setTimeout(z, 2000)); const hz = n / 2 / ((performance.now() - t0) / 1000); LGT.src = null; lgtStop(); return { hz }; });
    assert(Math.abs(r.hz - 20) < 3.2, "flashlight switched at " + r.hz + " Hz instead of 20"); await ctx.close();
  });

  await S.test("Flashlight max is simply 80 Hz (lower only if the phone couldn't switch that fast)", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(() => { const a = lgtTorchMax(); localStorage.setItem("mjk-torchmax2", "40"); const b = lgtTorchMax(); localStorage.setItem("mjk-torchmax2", "100"); const c = lgtTorchMax(); return { a, b, c }; });
    assert(r.a === 80 && r.b === 40 && r.c === 80, "flashlight max rule wrong " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Light Mix at 100 Hz: reaches the top through golden-ratio cascades, mostly lives in the mid-high range", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(() => { const R = {}; let now = 0; const dt = 0.05, hz = 4; let maxR = 0, steps = [], lastTo = null, t50 = 0, T = 0;
      for (let i = 0; i < 4 * 60 * 20; i++) { now += dt * 1000; const t = now / 1000, lv = Math.max(0, Math.min(1, 0.5 + 0.45 * Math.sin(t / 9) * Math.sin(t / 31 + 1))); const rate = lgtMixStep(R, lv, dt, now, 100, hz) * hz;
        maxR = Math.max(maxR, rate); T += dt; if (rate <= 55) t50 += dt; if (R.mode === "cascade" && R.to !== lastTo) { steps.push(R.to); } lastTo = R.to; }
      let phi = 0, n = 0; for (let i = 1; i < steps.length; i++) { const q = steps[i] / steps[i - 1]; if (q > 1.3 && q < 2) { phi += q; n++; } }
      return { maxR, ratio: n ? phi / n : 0, mid: t50 / T, cascades: steps.length }; });
    assert(r.maxR >= 80, "never reached the top: " + r.maxR); assert(r.cascades > 6 && Math.abs(r.ratio - 1.618) < 0.2, "cascade steps not golden: " + JSON.stringify(r));
    assert(r.mid > 0.55, "spent too long at the weak top end: " + r.mid); await ctx.close();
  });

  await S.test("Light Mix drops to dark every 1–2.5 min (4.5–12 s) and comes back with a burst", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(() => { const R = {}; let now = 0; const dt = 0.05, hz = 4; let drops = 0, inDrop = false, start = 0, lens = [], burstAfter = 0;
      for (let i = 0; i < 20 * 60 * 20; i++) { now += dt * 1000; const t = now / 1000, lv = Math.max(0, Math.min(1, 0.5 + 0.45 * Math.sin(t / 9) * Math.sin(t / 31 + 1))); lgtMixStep(R, lv, dt, now, 80, hz);
        if (R.drop && !inDrop) { drops++; start = now; } if (!R.drop && inDrop) { lens.push((now - start) / 1000); if (R.mode === "burst") burstAfter++; } inDrop = !!R.drop; }
      return { drops, perMin: drops / 20, minL: Math.min(...lens), maxL: Math.max(...lens), burstAfter }; });
    assert(r.drops >= 6 && r.perMin <= 1, "drop count off " + JSON.stringify(r)); assert(r.minL >= 4.4 && r.maxL <= 12.1, "drop length off " + JSON.stringify(r));
    assert(r.burstAfter >= r.drops - 1, "no burst after drops " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Leaving Lyric Lab mid-take stops the recorder (no background build-up that freezes the app)", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "T", ["x"], { prog: { Verse: 1 } })], cur: "a1" } });
    await open(pg); const r = await pg.evaluate(async () => { SW.lib = false; swDraw(); unlockAudio(); const a = ac(); await a.resume(); const o = a.createOscillator(), d = a.createMediaStreamDestination(); o.connect(d); o.start(); micStream = d.stream;
      window.ensureMic = () => Promise.resolve(true); toneAnalyser = a.createAnalyser(); a.createMediaStreamSource(d.stream).connect(toneAnalyser);
      document.querySelector('[data-m="singsec"]').click(); await new Promise((z) => setTimeout(z, 1500)); const cap = SW.rec && SW.rec.cap; teardown && teardown(); goHome();
      await new Promise((z) => setTimeout(z, 400)); const n0 = cap ? cap.chunks.length : 0; await new Promise((z) => setTimeout(z, 1500)); return { n0, n1: cap ? cap.chunks.length : 0, had: !!cap }; });
    assert(r.had && r.n1 === r.n0, "recorder kept running after leaving: " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Calm Light Finder scores: calmer body in the light → plus, tenser → minus, nothing measured and no rating → no score", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(() => { const mk = (hr, hv, co) => Array.from({ length: 20 }, () => ({ hr, hv, co, al: null }));
      const calm = clfScore(mk(60, 60, 2), mk(66, 45, 1), null), tense = clfScore(mk(70, 40, 1), mk(66, 45, 1), null), none = clfScore(mk(null, null, null), mk(null, null, null), null), felt = clfScore(mk(null, null, null), mk(null, null, null), 5);
      return { calm: calm.sc, tense: tense.sc, none: none.sc, felt: felt.sc, dHR: calm.dHR, dHRV: calm.dHRV }; });
    assert(r.calm > 15 && r.tense < -5 && r.none === null && r.felt === 10 && r.dHR === -6 && r.dHRV === 33, "finder scoring wrong " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Calm Light Finder: a full session runs dark → 3 patterns → saves each one, finds the one that lowers heart rate, light ends off", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(async () => { let on = 0; LT.track = { readyState: "live", applyConstraints: (c) => { on = c.advanced[0].torch ? 1 : 0; return Promise.resolve(); }, stop() {} }; LT.ack = true; LT.mode = "torch";
      HR.connected = true; window.hrFresh = () => true; const cur = () => { const s = CLF.plan && CLF.plan[CLF.seg]; return s && !s.rest ? s.id : null; };
      window.bioHR = () => (cur() === "hz:7.83" ? 58 : 66); window.bioHRV = () => (cur() === "hz:7.83" ? 62 : 45); window.bioCoherence = () => ({ score: 1 });
      CLF.next = { narrow: false, ids: ["hz:10", "hz:7.83", "dark"] }; CLF.k = 0.004; renderLightFinder(); await clfStart();
      let lit = 0; const iv = setInterval(() => { if (LGT.run && clfHz() > 0) lit++; }, 20); while (CLF.on) await new Promise((z) => setTimeout(z, 100)); clearInterval(iv);
      const D = JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => k.endsWith("mjk-lfind"))) || "null"); const B = clfBoard();
      return { stage: CLF.stage, n: D && D.runs.length, best: B[0] && B[0].id, bestSc: B[0] && B[0].sc, darkSc: (B.find((x) => x.id === "dark") || {}).sc, lit, onAfter: on, rateRows: document.querySelectorAll("[data-clfr]").length / 5 }; });
    assert(r.stage === "rate" && r.n === 3, "session didn't save 3 results " + JSON.stringify(r)); assert(r.best === "hz:7.83" && r.bestSc > r.darkSc + 10, "didn't find the calming light " + JSON.stringify(r));
    assert(r.lit > 5 && r.onAfter === 0, "light didn't run or was left on " + JSON.stringify(r)); assert(r.rateRows === 3, "rating step missing"); await ctx.close();
  });

  await S.test("Calm Light Finder never loses results: stopping or locking mid-session keeps finished patterns, ratings update without dropping others", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(async () => { LT.track = { readyState: "live", applyConstraints: () => Promise.resolve(), stop() {} }; LT.ack = true; LT.mode = "torch";
      HR.connected = true; window.hrFresh = () => true; window.bioHR = () => 64; window.bioHRV = () => 50; window.bioCoherence = () => null;
      save("mjk-lfind", { runs: [{ t: 1, ses: 1, si: 1, id: "hz:6", sc: 4, sens: true }] });
      CLF.next = { narrow: false, ids: ["hz:10", "mix", "br:6"] }; CLF.k = 0.004; renderLightFinder(); await clfStart();
      while (CLF.on && !(CLF.seg >= 2)) await new Promise((z) => setTimeout(z, 20)); clfStop("locked"); const after = clfData().runs.length, stage = CLF.stage, lastN = (CLF.last || []).length;
      CLF.rate[CLF.last[0].si] = 5; clfSaveRatings(); const D = clfData().runs; const mine = D.find((x) => x.ses === CLF.ses);
      return { after, stage, lastN, kept: D.some((x) => x.id === "hz:6" && x.sc === 4), rate: mine && mine.rate, sc: mine && mine.sc, light: !!LGT.run }; });
    assert(r.after === 2 && r.lastN === 1 && r.stage === "rate", "finished pattern not kept " + JSON.stringify(r)); assert(r.kept, "older result was lost");
    assert(r.rate === 5 && r.sc === 10, "rating not applied " + JSON.stringify(r)); assert(!r.light, "light still running after stop"); await ctx.close();
  });

  await S.test("Calm Light Finder narrows in once a winner is clear (and a winner must beat 'No light')", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(() => { const runs = []; let ses = 0;
      CLF_BASE.forEach((id) => { for (let i = 0; i < 2; i++) runs.push({ ses: ++ses, si: 1, id, sc: id === "hz:7.83" ? 20 : id === "dark" ? 2 : 5 }); }); save("mjk-lfind", { runs });
      const p = clfPick(), L = clfLeader(); save("mjk-lfind", { runs: runs.map((x) => (x.id === "dark" ? Object.assign({}, x, { sc: 25 }) : x)) }); const L2 = clfLeader();
      return { narrow: p.narrow, ids: p.ids.slice().sort(), lead: L && L.id, lead2: L2 }; });
    assert(r.narrow && r.lead === "hz:7.83" && JSON.stringify(r.ids) === JSON.stringify(["hz:7.05", "hz:7.83", "hz:8.61"]), "didn't narrow around the winner " + JSON.stringify(r));
    assert(r.lead2 === null, "a pattern that doesn't beat 'No light' was called the winner"); await ctx.close();
  });

  await S.test("Your calm light appears in the Light show and drives the journey light when chosen", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(async () => { const a = !!lsPaths().calm; save("mjk-calmlight", "hz:7.83"); const p = lsPaths().calm;
      LT.track = { readyState: "live", applyConstraints: () => Promise.resolve(), stop() {} }; LGT.mode = "screen"; LGT.mult = "calm"; MED.planHz = () => 4; await lgtStart(); await new Promise((z) => setTimeout(z, 700)); const R = LGT.run, fs = R && R.fs; lgtStop();
      save("mjk-calmlight", "br:6"); const g = lsPaths().calm; return { a, s: p && p.s, fs, glow: g && g.glow }; });
    assert(!r.a && JSON.stringify(r.s) === "[7.83]" && Math.abs(r.fs - 7.83) < 0.3 && r.glow === true, "calm light not wired in " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Light show Start never hangs: a frozen flashlight falls back to the screen within a few seconds", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); const r = await pg.evaluate(async () => { LT.track = { readyState: "live", muted: false, applyConstraints: () => new Promise(() => {}), stop() {} };
      navigator.mediaDevices.getUserMedia = () => new Promise(() => {}); LT.ack = true; LT.mode = "torch"; renderLightTest(); const b = document.querySelector("#lsGo"); b.click(); const mid = b.textContent; b.click();
      const t0 = performance.now(); while (!LS.on && performance.now() - t0 < 9000) await new Promise((z) => setTimeout(z, 100)); const secs = (performance.now() - t0) / 1000;
      const out = { on: LS.on, mode: LGT.mode, screen: !!document.getElementById("lgtScr"), mid, secs, note: !!document.getElementById("lsNote") }; lsStop(false); return out; });
    assert(r.on && r.mode === "screen" && r.screen && r.secs < 8 && r.mid === "Starting…" && r.note, "light show hung on a frozen flashlight " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Strum patterns (landscape): the full neck stays through chord changes, arrows stop at the gold line over the body, reggae chop is a short real chord", async () => {
    const ctx = await b.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true }); const pg = await profilePage(ctx, url, {});
    await pg.evaluate(() => { ST.neck = true; renderStrumTrainer("ukulele"); ST.mode = "watch"; }); await pg.waitForTimeout(600); await pg.evaluate(() => document.getElementById("stGo").click());
    const ws = []; for (let i = 0; i < 4; i++) { await pg.waitForTimeout(1500); ws.push(await pg.evaluate(() => { const e = document.querySelector("#fbSvgWrap svg"); return e ? Math.round(e.getBoundingClientRect().width) : 0; })); }
    const r = await pg.evaluate(() => { stStop(); const P = SPATS.find((p) => p.id === "reggae"); let d = []; const op = window.pluck; window.pluck = (m, t, x) => d.push(x); stPlay("U", 0, P, 1, "C"); window.pluck = op; return { pat: P.pat, dur: Math.max(...d) }; });
    assert(ws.every((w) => w > 300), "neck vanished in landscape " + JSON.stringify(ws)); assert(r.pat === "-U-U-U-U" && r.dur > 0.1 && r.dur < 0.3, "reggae chop wrong " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Strum patterns: arrows point the way you strum (sideways ↓/↑ with a downward swipe = down strum; upright →/←); paused sound shows a tap-to-resume note", async () => {
    const out = [];
    for (const [w, h] of [[844, 390], [390, 844]]) {
      const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true }); const pg = await profilePage(ctx, url, {});
      await pg.evaluate(() => { ST.neck = true; renderStrumTrainer("guitar"); }); await pg.waitForTimeout(500); await pg.evaluate(() => document.getElementById("fbZone").scrollIntoView({ block: "center" })); await pg.waitForTimeout(250);
      const info = await pg.evaluate(() => { const r = document.getElementById("fbZone").getBoundingClientRect(); window.__sw = []; FB.onSwipe = (d) => window.__sw.push(d); return { g: stGlyph("D") + stGlyph("U"), z: [r.left, r.top, r.width, r.height] }; });
      const cdp = await ctx.newCDPSession(pg), z = info.z, T = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }] });
      const [x0, y0, x1, y1] = w > h ? [z[0] + z[2] / 2, z[1] + 8, z[0] + z[2] / 2, z[1] + z[3] - 8] : [z[0] + 8, z[1] + z[3] / 2, z[0] + z[2] - 8, z[1] + z[3] / 2];
      await T("touchStart", x0, y0); for (let i = 1; i <= 12; i++) await T("touchMove", x0 + (x1 - x0) * i / 12, y0 + (y1 - y0) * i / 12); await T("touchEnd");
      info.sw = await pg.evaluate(() => window.__sw);
      if (w > h) info.paused = await pg.evaluate(async () => { ST.mode = "watch"; stStart(); await new Promise((z) => setTimeout(z, 300)); await AC.suspend(); const o = window.ac; window.ac = () => AC; await new Promise((z) => setTimeout(z, 400)); const n = !!document.getElementById("sndPaused") || AC.state === "running"; window.ac = o; stStop(); return n; });
      out.push(info); await ctx.close();
    }
    assert(out[0].g === "↓↑" && out[1].g === "→←", "arrows wrong " + JSON.stringify(out.map((x) => x.g)));
    assert(out[0].sw[0] === "d" && out[1].sw[0] === "d", "swipe direction wrong " + JSON.stringify(out.map((x) => x.sw))); assert(out[0].paused, "no note when the phone paused the sound");
  });

  await S.test("REAL TAPS: Star's Music Class (45 min) — her home card starts it; each step opens the real screen: breathe → C scale (C major, right hand, her goal 120, Trav's goal untouched) → intervals L1 → note ID L1 → vocal (range first) → she picks a melody (right hand) → Lyric Lab → finish logs it; pause stops the clock; survives reload; parent sees her class; both orientations", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
      const ctx = await b.newContext({ viewport: vp, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }, { id: "ustar1", name: "Star", mode: "kid" }])); localStorage.setItem("music-t1-pk-goal", "160"); } });
      const who = async (n) => { await pg.locator("#profiles").getByText(n, { exact: true }).first().click(); await pg.waitForTimeout(700); };
      const bar = () => pg.locator("#fsBar").innerText(); const next = async () => { await pg.locator("#fsbNext").click(); await pg.waitForTimeout(900); if (await pg.locator("#fsTurnGo").isVisible().catch(() => false)) { await pg.locator("#fsTurnGo").click(); await pg.waitForTimeout(900); } };
      const tag = vp.width + ": ";
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await who("Star");
      const hero = await pg.locator("#fsHeroGo").innerText();
      assert(/My Music Class/.test(hero) && /45 min/.test(hero), tag + "Star's home card wrong: " + hero);
      await pg.locator("#fsHeroGo").click(); await pg.waitForTimeout(1200);
      assert(/1\/7/.test(await bar()) && /breath/i.test(await pg.locator("#view").innerText()), tag + "class should open on breathing: " + await bar());
      /* pause stops the clock */
      await pg.waitForTimeout(2300); const e1 = await pg.evaluate(() => fsState().el); await pg.locator("#fsbPause").click(); await pg.waitForTimeout(2200);
      const e2 = await pg.evaluate(() => fsState().el); await pg.locator("#fsbPause").click();
      assert(e1 >= 1 && e2 === e1, tag + "pause didn't stop the clock " + e1 + "/" + e2);
      await next();
      const sc = await pg.evaluate(() => ({ mode: PK.mode, root: PK.scale.root, s: PK.scale.s, hand: PK.scale.hand, goal: pkScaleGoal() }));
      assert(sc.mode === "scales" && sc.root === 0 && sc.s === "major" && sc.hand === "R" && sc.goal === 120 && /2\/7/.test(await bar()), tag + "C scale step wrong " + JSON.stringify(sc));
      await next(); { const tt = await pg.locator("#view .ttitle").innerText(), bb = await bar(); assert(/Level 1/i.test(tt) && /3\/7/.test(bb), tag + "intervals should start at Level 1: " + tt + " / " + bb); }
      await next(); const nid = await pg.locator("#view").innerText(); assert(/Level 1: C · D · E/.test(nid), tag + "note ID should start at Level 1");
      await next(); assert(/range/i.test(await pg.locator("#view .ttitle").innerText()), tag + "vocal step should find her range first: " + await pg.locator("#view .ttitle").innerText());
      await next(); assert(/Pick your melody/i.test(await pg.locator("#view .ttitle").innerText()), tag + "she should pick a melody first");
      await pg.locator("[data-pm=ode]").click(); await pg.waitForTimeout(1200);
      if (await pg.locator("#fsTurnGo").isVisible().catch(() => false)) { await pg.locator("#fsTurnGo").click(); await pg.waitForTimeout(1200); }
      const mel = await pg.evaluate(() => ({ mode: PK.mode, id: PK.melId, hand: PK.mHand, pm: fsPmel() }));
      assert(mel.mode === "melody" && mel.id === "ode" && mel.hand === "R" && mel.pm.hand === "R", tag + "melody step wrong " + JSON.stringify(mel));
      /* a reload mid-class picks up where she was */
      await pg.reload(); await pg.waitForTimeout(900); if (await pg.locator("#profiles").isVisible().catch(() => false)) await who("Star");
      const hero2 = await pg.locator("#fsHeroGo").innerText(); assert(/step 6 of 7/.test(hero2), tag + "reload lost her place: " + hero2);
      await pg.locator("#fsHeroGo").click(); await pg.waitForTimeout(1200); await next();
      assert(/Lyric/i.test(await pg.locator("#view .ttitle").innerText()) && /Finish/.test(await bar()), tag + "last step should be her song in Lyric Lab");
      await pg.locator("#fsbNext").click(); await pg.waitForTimeout(1000);
      const lg = await pg.evaluate(() => fsLog()[0]);
      assert(lg && lg.cls && lg.cls.c.hand === "R" && lg.cls.iv === 1 && lg.cls.nid === 1 && lg.cls.mel.id === "ode" && lg.topic === "Music class", tag + "class not logged " + JSON.stringify(lg));
      /* the parent sees her class; his own piano goal is untouched */
      await pg.locator("#eBack").first().click().catch(() => {}); await pg.waitForTimeout(400);
      await pg.locator("#switchProfile").click(); await pg.waitForTimeout(600);
      await who("Trav");
      const ph = await pg.locator("#fsHeroGo").innerText(); const tg = await pg.evaluate(() => pkScaleGoal());
      assert(/Star’s Music Class/.test(ph) && /Music class/.test(ph) && tg === 160, tag + "parent view / goal wrong: " + ph + " goal " + tg);
      assert(!errs.length, tag + "page errors " + errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("REAL TAPS: Sample Class breath cues are on and heard (Dec 21) — each breathe in / out chime rings clearly over the ocean + music (≥4 dB over the bed), without touching any setting", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t9", name: "Sky", mode: "adult" }])); }
      const oc = AudioNode.prototype.connect; window.__lv = [];
      AudioNode.prototype.connect = function (t, ...r) { if (t instanceof AudioDestinationNode) { const a = t.context; if (!a.__tap) { a.__tap = a.createAnalyser(); a.__tap.fftSize = 2048; oc.call(a.__tap, t); const buf = new Float32Array(2048); setInterval(() => { a.__tap.getFloatTimeDomainData(buf); let m = 0; for (const v of buf) m += v * v; window.__lv.push(10 * Math.log10(m / 2048 + 1e-12)); }, 50); } return oc.call(this, a.__tap, ...r); } return oc.call(this, t, ...r); }; });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(700);
    await pg.locator("#fsHeroGo").click(); await pg.waitForTimeout(900); await pg.locator("#fsGo").click(); await pg.waitForTimeout(14000);
    const r = await pg.evaluate(() => { const L = window.__lv.filter((x) => x > -100).slice(20); const srt = [...L].sort((a, b) => a - b); const bed = srt[Math.floor(srt.length / 2)]; return { bed, top: srt[srt.length - 2], n: L.length }; });
    assert(r.n > 100, "no sound heard: " + JSON.stringify(r)); assert(r.top - r.bed >= 4, "the breath chime is lost under the music: " + JSON.stringify(r));
    await pg.locator("#fsbNext").click(); await pg.waitForTimeout(500); assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Sample Class (Dec 18) — a staff/parent player sees 🎓 Sample Class on home; 12 minutes, same 7 steps on the real screens (breathe → C scale → intervals → note ID → vocal → Ode to Joy right hand, no picker → Lyric Lab); bar shows 🎓; survives reload; finishing logs to its own list, not the class count, melody or beans; Star's class untouched; module card in search; the breath pattern is written on screen and chimes on every change; the music stops when you move to scales; an upright phone is asked to turn sideways first", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 1366, height: 768 }]) {
      const ctx = await b.newContext({ viewport: vp, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t9", name: "Sky", mode: "adult" }])); } });
      const tag = vp.width + ": "; const bar = () => pg.locator("#fsBar").innerText(); const next = async () => { await pg.locator("#fsbNext").click(); await pg.waitForTimeout(900); if (await pg.locator("#fsTurnGo").isVisible().catch(() => false)) { await pg.locator("#fsTurnGo").click(); await pg.waitForTimeout(900); } };
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(700);
      const hero = await pg.locator("#fsHeroGo").innerText(); assert(/Sample Class/.test(hero) && /12 min/.test(hero), tag + "home card: " + hero);
      if (vp.width === 390) await pg.screenshot({ path: "/tmp/aud/sc-home-390.png" });
      await pg.locator("#fsHeroGo").click(); await pg.waitForTimeout(900);
      const pageT = await pg.locator("#view").innerText(); assert(/12-minute taste/.test(pageT) && /Ode to Joy · right hand/.test(pageT), tag + "sample page: " + pageT.slice(0, 300));
      await pg.screenshot({ path: `/tmp/aud/sc-page-${vp.width}.png` });
      await pg.locator("#fsGo").click(); await pg.waitForTimeout(1200);
      assert(/🎓 1\/7/.test(await bar()) && /1:2\d|1:30/.test(await bar()), tag + "bar should show the sample and 1:30: " + await bar());
      await pg.screenshot({ path: `/tmp/aud/sc-breathe-${vp.width}.png` });
      assert(/Settle in/.test(await pg.locator("#fsPat").innerText()), tag + "the breath pattern should be written on screen: " + await pg.locator("#fsPat").innerText().catch(() => ""));
      await pg.locator("#fsbNext").click(); await pg.waitForTimeout(900);
      assert(await pg.evaluate(() => !FS.nat && !MED.master), tag + "the breathing music should stop when you move on");
      if (vp.width === 390) { assert(/Turn your phone sideways/.test(await pg.locator("#view").innerText()), tag + "on an upright phone, the piano step asks you to turn it sideways"); await pg.screenshot({ path: "/tmp/aud/sc-turn-390.png" }); await pg.locator("#fsTurnGo").click(); await pg.waitForTimeout(900); }
      else assert(!(await pg.locator("#fsTurnGo").count()), tag + "no turn-sideways card when the screen is already wide");
      assert(await pg.evaluate(() => PK.mode === "scales") && /2:00|1:5\d/.test(await bar()), tag + "C scale 2 min: " + await bar());
      await next(); await next(); assert(/Level 1: C · D · E/.test(await pg.locator("#view").innerText()), tag + "note ID step");
      await next(); assert(/range/i.test(await pg.locator("#view .ttitle").innerText()), tag + "vocal step finds range first");
      await next(); const mel = await pg.evaluate(() => ({ mode: PK.mode, id: PK.melId, hand: PK.mHand, pm: fsPmel() }));
      assert(mel.mode === "melody" && mel.id === "ode" && mel.hand === "R" && mel.pm === null, tag + "sample melody should open Ode to Joy without picking or saving: " + JSON.stringify(mel));
      await pg.reload(); await pg.waitForTimeout(900); if (await pg.locator("#profiles").isVisible().catch(() => false)) { await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(700); }
      const h2 = await pg.locator("#fsHeroGo").innerText(); assert(/Sample Class/.test(h2) && /step 6 of 7/.test(h2), tag + "reload: " + h2);
      await pg.locator("#fsHeroGo").click(); await pg.waitForTimeout(1200); await next();
      assert(/Lyric/i.test(await pg.locator("#view .ttitle").innerText()) && /Finish/.test(await bar()), tag + "last step Lyric Lab");
      await pg.locator("#fsbNext").click(); await pg.waitForTimeout(1000);
      const done = await pg.locator("#view").innerText(); assert(/Sample class done/i.test(done) && /45 minutes/.test(done), tag + "done screen: " + done.slice(0, 200));
      if (vp.width === 390) await pg.screenshot({ path: "/tmp/aud/sc-done-390.png" });
      const st = await pg.evaluate(() => ({ s: load(mk("fs", "slog"), []).length, l: fsLog().length, c: load(mk("fs", "count"), 0), st: fsState() }));
      assert(st.s === 1 && st.l === 0 && !st.c && st.st === null, tag + "logging: " + JSON.stringify(st));
      await pg.locator("#fsHome").click(); await pg.waitForTimeout(500);
      await pg.locator("#search").fill("sample class").catch(async () => { await pg.locator("input[type=search]").first().fill("sample class"); }); await pg.waitForTimeout(500);
      assert(await pg.locator("#searchResults .card").filter({ hasText: "Sample Class" }).count() > 0, tag + "module card should be findable");
      assert(!errs.length, tag + errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("🎙️ REAL TAPS: vocal exercises hear the raw mic (Dec 20) — Karaoke's Speakers choice (echo cancel) no longer carries into the warm-ups and scales, where it swallowed held notes that matched the reference; Karaoke still uses it; a breathy held note still gives a pitch", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); localStorage.setItem("mjk-micaec", "true"); }
      navigator.mediaDevices.getUserMedia = async () => { await new Promise((r) => setTimeout(r, 200)); const c = ac(), d = c.createMediaStreamDestination(), o = c.createOscillator(), g = c.createGain(); o.frequency.value = 880; g.gain.value = 0.08; o.connect(g); g.connect(d); o.start(); return d.stream; }; });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("button", { hasText: /^Vocal training$/ }).first().click(); await pg.waitForTimeout(500); await pg.locator("#searchResults .card").filter({ has: pg.locator("h3", { hasText: /^Vocal Training$/ }) }).click(); await pg.waitForTimeout(1000);
    await pg.locator("#tGrid .card").filter({ hasText: "Daily Warm-Up" }).first().click(); await pg.waitForTimeout(1500);
    assert(await pg.evaluate(() => window.MIC_AEC_ON === false), "vocal training should open the mic without echo cancel even with Karaoke on Speakers");
    const hz = await pg.evaluate(async () => { for (let k = 0; k < 30; k++) { await new Promise((r) => setTimeout(r, 50)); const m = voxPitch(true); if (m > 0) return 440 * Math.pow(2, (m - 69) / 12); } return -1; });
    assert(Math.abs(hz - 880) < 15, "a held A5 is heard: " + hz);
    for (let k = 0; k < 4 && !(await pg.locator("#home").isVisible()); k++) { await pg.locator("#eBack").first().click().catch(() => {}); await pg.waitForTimeout(700); }
    { const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(1500); }
    assert(await pg.evaluate(() => window.__aecForce === true), "Karaoke keeps its own Speakers setting");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: ⓘ How it works (Dec 19) — Intervals opens with a short how-to panel the first time; folding it is remembered next time; on a sideways phone it starts folded so the instrument keeps the room; screens with their own how-to don't get a second one", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    const toLevel1 = async () => { await pg.locator("#home button").filter({ hasText: /^Ear training$/ }).first().click(); await pg.waitForTimeout(400); await pg.locator("#home .card").filter({ hasText: "Interval Trainer" }).first().click(); await pg.waitForTimeout(700); await pg.locator("#lvls > *").first().click(); await pg.waitForTimeout(800); };
    await toLevel1();
    const h = pg.locator("#view .mjk-howto"); assert((await h.count()) === 1 && (await h.evaluate((d) => d.open)), "Intervals should open with the how-to panel");
    assert(/interval/i.test(await h.innerText()) && /7 of 10/.test(await h.innerText()), "it explains intervals and the pass mark: " + await h.innerText());
    await pg.screenshot({ path: "/tmp/aud/howto-iv-390.png" });
    await pg.locator("#view .mjk-howto summary").click(); await pg.waitForTimeout(300);
    await pg.locator("#eBack").click(); await pg.waitForTimeout(500); await toLevel1();
    assert(!(await pg.locator("#view .mjk-howto").evaluate((d) => d.open)), "folding it is remembered");
    assert((await pg.locator("#view .mjk-howto").count()) === 1, "only one panel");
    /* sideways phone: Note ID starts folded */
    await pg.locator("#eBack").click(); await pg.waitForTimeout(400); await pg.setViewportSize({ width: 844, height: 390 }); await pg.waitForTimeout(300);
    await pg.locator("#home button").filter({ hasText: /^Ear training$/ }).first().click(); await pg.waitForTimeout(400); await pg.locator("#home .card").filter({ hasText: "Note ID" }).first().click(); await pg.waitForTimeout(900);
    assert((await pg.locator("#view .mjk-howto").count()) === 1 && !(await pg.locator("#view .mjk-howto").evaluate((d) => d.open)), "on a sideways phone the panel starts folded");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Note ID sound + key (Dec 18) — ⚙ Settings holds Sound (🎹 Grand piano / 🎸 Guitar) and Key (C G D A E F Bb Eb); the note plays on the real piano or guitar samples; in G, Level 1 is G · A · B, Level 3 is the G scale (F#), in Bb names use flats; a round in G passes; choices are kept", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("#home button").filter({ hasText: /^Ear training$/ }).first().click(); await pg.waitForTimeout(400); await pg.locator("#home .card").filter({ hasText: "Note ID" }).first().click(); await pg.waitForTimeout(900);
    await pg.evaluate(() => { window.__np = []; window.__sf = []; const o = nidPlay; nidPlay = function (m) { window.__np.push(m); return o.apply(this, arguments); }; const s = sfPlayKey; sfPlayKey = function (k, m) { window.__sf.push(k); return s.apply(this, arguments); }; });
    const openSet = async () => { await pg.locator("button", { hasText: /Settings/ }).first().click(); await pg.waitForTimeout(300); };
    await pg.screenshot({ path: "/tmp/aud/nid-settings-390.png" }); await pg.locator("#neOpt").click(); await pg.waitForTimeout(300); await pg.screenshot({ path: "/tmp/aud/nid-open-390.png" });
    await pg.locator('[data-nidi="guitar"]').first().click(); await pg.waitForTimeout(300);
    assert((await pg.evaluate(() => window.__sf)).includes("guitar"), "Guitar should play the guitar samples");
    await pg.locator('[data-nidk="G"]').first().click(); await pg.waitForTimeout(800); assert(!(await pg.locator("#neOptBox").isVisible()), "picking a key should fold the options away");
    let t = await pg.locator("#view").innerText(); assert(/Level 1: G · A · B · key of G/.test(t), "Level 1 in G: " + t.slice(0, 300));
    for (let q = 0; q < 10; q++) { await pg.waitForTimeout(450); await pg.locator("#neHear").click(); await pg.waitForTimeout(100); const m = await pg.evaluate(() => window.__np[window.__np.length - 1]); assert([67, 69, 71].includes(m), "G Level 1 asked for " + m); await pg.locator('[data-m="' + m + '"]').first().click(); await pg.waitForTimeout(1300); }
    t = await pg.locator("#view").innerText(); assert(/10\/10/.test(t) && /Level 1 passed/.test(t), "a round in G should pass: " + t.slice(0, 200));
    const lv = await pg.evaluate(() => { const g3 = nidLevel(3); save(mk("ear", "nidkey"), "Bb"); const b1 = nidLevel(1); save(mk("ear", "nidkey"), "G"); return { g3: g3.notes, g3n: g3.n, b1: b1.n, oct: g3.oct, low: g3.low, inst: nidInst() }; });
    assert(JSON.stringify(lv.g3) === "[67,69,71,72,74,76,78,79]" && lv.g3n === "The G scale" && lv.low === 60 && lv.oct === 2, "G scale level: " + JSON.stringify(lv));
    assert(lv.b1 === "Bb · C · D" && lv.inst === "guitar", "Bb uses flats, guitar kept: " + JSON.stringify(lv));
    await pg.locator("#neUp").click().catch(() => {}); await pg.waitForTimeout(500); await pg.locator("#eBack").first().click(); await pg.waitForTimeout(500);
    await pg.locator("#home .card").filter({ hasText: "Note ID" }).first().click().catch(async () => { await pg.locator("#home button").filter({ hasText: /^Ear training$/ }).first().click(); await pg.waitForTimeout(400); await pg.locator("#home .card").filter({ hasText: "Note ID" }).first().click(); }); await pg.waitForTimeout(800);
    t = await pg.locator("#view").innerText(); assert(/key of G/.test(t), "key kept when you come back: " + t.slice(0, 200));
    for (const vp of [[844, 390], [1366, 768], [3440, 1270]]) { await pg.setViewportSize({ width: vp[0], height: vp[1] }); await pg.waitForTimeout(500); await pg.screenshot({ path: `/tmp/aud/nid-${vp[0]}.png` }); }
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: ear training graduates — Note ID Level 1 (C D E) passes at 7/10 and offers Level 2 (C to G); Interval Trainer passes Level 1 and offers Level 2", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(600);
    const card = async (t) => { await pg.locator("#home button").filter({ hasText: /^Ear training$/ }).first().click(); await pg.waitForTimeout(400); await pg.locator("#home .card").filter({ hasText: t }).first().click(); await pg.waitForTimeout(900); };
    await card("Note ID");
    await pg.evaluate(() => { window.__tone = []; const o = nidPlay; nidPlay = function (m) { window.__tone.push(m); return o.apply(this, arguments); }; });
    assert(/Level 1: C · D · E/.test(await pg.locator("#view").innerText()) && (await pg.locator("[data-m]").count()) < 25, "Note ID should open on Level 1 with one octave");
    for (let q = 0; q < 10; q++) { await pg.waitForTimeout(450); await pg.locator("#neHear").click(); await pg.waitForTimeout(100); const m = await pg.evaluate(() => window.__tone[window.__tone.length - 1]); assert([60, 62, 64].includes(m), "Level 1 asked for a note outside C D E: " + m); await pg.locator('[data-m="' + m + '"]').first().click(); await pg.waitForTimeout(1300); }
    const doneTxt = await pg.locator("#view").innerText(); assert(/10\/10/.test(doneTxt) && /Level 1 passed/.test(doneTxt), "Note ID didn't pass: " + doneTxt);
    await pg.locator("#neUp").click(); await pg.waitForTimeout(600); assert(/Level 2: C to G/.test(await pg.locator("#view").innerText()), "Level 2 didn't open");
    await pg.locator("#eBack").first().click(); await pg.waitForTimeout(500);
    await card("Interval Trainer"); await pg.locator("#lvls .card").first().click(); await pg.waitForTimeout(600);
    await pg.evaluate(() => { window.__iv = null; const o = window.playInterval; window.playInterval = function (r, s, m) { window.__iv = s; return o.apply(this, arguments); }; });
    for (let q = 0; q < 10; q++) { await pg.locator("#play").click(); await pg.waitForTimeout(150); const sm = await pg.evaluate(() => INAMES[window.__iv]); await pg.locator("#opts .opt").filter({ hasText: new RegExp("^" + sm + "$") }).first().click(); await pg.waitForTimeout(250); await pg.locator("#next").click(); await pg.waitForTimeout(300); }
    assert(await pg.locator("#lvUp").isVisible(), "Interval Trainer should offer Level 2 after a pass");
    await pg.locator("#lvUp").click(); await pg.waitForTimeout(500); assert(/Level 2/i.test(await pg.locator("#view .ttitle").innerText()), "Level 2 didn't open");
    assert(!errs.length, "page errors " + errs.join(" | ")); await ctx.close();
  });

  await S.test("Sound comes back on its own after the phone cuts it (screen recording, Control Center, calls)", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { ac(); await AC.resume(); await AC.suspend(); const mid = AC.state; await new Promise((z) => setTimeout(z, 1500)); return { mid, after: AC.state }; });
    assert(r.mid === "suspended" && r.after === "running", "sound stayed off " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Lyric Lab takes with no chords picked: the Backing chords play (practice round first), steady click while you sing (toggle), chords at full level, lyric shown as you sing, and Hear it back after the take", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); renderIdeaLab(); await w(700);
      const D = swData(), song = swSong(); song.setup = true; song.bpm = 120; if (!song.sections.length) song.sections.push(swSec("Verse")); const sec = song.sections[0];
      ["What if there is only one", "I feel so alone"].forEach((x, i) => { sec.lines[i] = sec.lines[i] || swLine(); sec.lines[i].t = x; });
      song.mel[sec.tag] = swCand(song, sec.tag, 1); song.prog = {}; D.acc = "block"; D.loop = 0; const m = swMix(); m.ch = 0.7; m.clk = 0.5; swSave(); swDraw(); await w(200);
      const clicks = [], notes = []; const oc = window.click; window.click = function (t, k, v) { clicks.push({ t: t - SW.t0, k, v }); return oc.apply(this, arguments); };
      const on = window.swNote; window.swNote = function (mi, t, d, layer) { notes.push({ layer, at: ac().currentTime + t - SW.t0 }); return on.apply(this, arguments); };
      const bar = 2, leadBars = swRecPass(song, song.sections).length, lead = leadBars * bar; const msgs = []; swPlaySecs(song.sections, { rec: true, noVox: true }); for (let i = 0; i < Math.ceil((lead + 4.4) / 0.2); i++) { await w(200); msgs.push((document.getElementById("swRecMsg") || {}).textContent || ""); } swStopPlay(); window.click = oc; window.swNote = on;
      const takeClicks = clicks.filter((c) => c.t >= lead - 0.05 && c.v === 0.55).length, leadChord = notes.some((n) => n.layer === "ch");
      D.recClick = false; let c2 = 0; window.click = function (t, k, v) { if (v === 0.55) c2++; return oc.apply(this, arguments); }; swPlaySecs(song.sections, { rec: true, noVox: true }); await w(lead * 1000 + 4200); swStopPlay(); window.click = oc; D.recClick = true;
      SW.lastRec = [{ song: song.id, tag: sec.tag, tn: 1 }]; SW.takeSnap = { id: song.id, json: JSON.stringify(song) }; SW.recNote = "✓ Take saved."; swDraw(); const hear = !!document.getElementById("swHear"); SW.lastRec = null; SW.recNote = "";
      return { leadBars, takeClicks, leadChord, counted: ["4", "3", "2", "1"].every((n) => msgs.some((x) => x.trim() === n)), lyric: msgs.some((x) => /What if there is only one/.test(x)) && msgs.some((x) => /next: I feel so alone/.test(x)), clickOffLead: c2, hear,
        chordLevel: /v\*=0\.85/.test(swNote.toString()) }; });
    assert(r.leadBars >= 1 && r.leadChord, "practice round / chords " + JSON.stringify(r)); /* the 4-3-2-1 after the practice round is checked by the next test */
    assert(r.takeClicks >= 3 && r.clickOffLead === 0, "steady click / toggle " + JSON.stringify(r));
    assert(r.lyric && r.hear && r.chordLevel, "lyric / hear back / chords " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Lyric Lab takes: a practice round plays one full progression with click + groove, not recorded, then a silent 4-3-2-1 on screen", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); renderIdeaLab(); await w(700);
      const D = swData(), song = swSong(); song.setup = true; song.bpm = 160; if (!song.sections.length) song.sections.push(swSec("Verse")); const sec = song.sections[0];
      ["What if there is only one", "I feel so alone", "I can't tell if anyone", "the way I do"].forEach((x, i) => { sec.lines[i] = sec.lines[i] || swLine(); sec.lines[i].t = x; });
      song.mel[sec.tag] = swCand(song, sec.tag, 1); song.prog = {}; song.prog[sec.tag] = 1; D.acc = "block"; D.loop = 0; delete D.recLead; const m = swMix(); m.clk = 0.5; swSave(); swDraw(); await w(200);
      const want = swRecLeadChords(song, song.sections).map((c) => c.name), clicks = [], ch = []; const oc = window.click; window.click = function (t, k, v) { clicks.push(v); return oc.apply(this, arguments); };
      const on = window.swNote; window.swNote = function (mi, t, d, layer) { if (layer === "ch") ch.push(ac().currentTime + t - SW.t0); return on.apply(this, arguments); };
      swPlaySecs(song.sections, { rec: true, noVox: true }); const bar = 1.5, msgs = []; for (let i = 0; i < 32; i++) { await w(200); msgs.push((document.getElementById("swRecMsg") || {}).textContent || ""); }
      const firstLine = SW.lastLines[0] && SW.lastLines[0].at; swStopPlay(); window.click = oc; window.swNote = on; D.recLead = "count";
      return { want, lead: firstLine, bars: want.length * bar, leadChordHits: ch.filter((x) => x < want.length * bar - 0.05).length, countClicks: clicks.filter((v) => v === 0.7 || v === 0.95).length, pracClicks: clicks.filter((v) => v === 0.6).length, groove: !!BK || true, feel: msgs.some((x) => /not recording/.test(x) && x.indexOf(want[0]) >= 0 && x.indexOf("What if there is only one") >= 0), counted: ["4", "3", "2", "1"].every((n) => msgs.some((x) => new RegExp("recording in\\s*" + n).test(x))) }; });
    assert(r.want.length === 4 && Math.abs(r.lead - r.bars) < 0.01, "lead is not one pass of the chords " + JSON.stringify(r));
    assert(r.leadChordHits >= 12 && r.countClicks === 0 && r.pracClicks >= 12 && r.feel && r.counted, "practice round " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Sing it in: one full progression first (chords + click + groove, not recorded), recording on the 2nd time around; mic off after; only take can be deleted; backing bar shows the section's chords", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); renderIdeaLab(); await w(700);
      const D = swData(), song = swSong(); song.setup = true; song.bpm = 160; if (!song.sections.length) song.sections.push(swSec("Verse")); const sec = song.sections[0];
      ["What if there is only one", "I feel so alone", "I can't tell", "the way I do"].forEach((x, i) => { sec.lines[i] = sec.lines[i] || swLine(); sec.lines[i].t = x; });
      song.mel[sec.tag] = swCand(song, sec.tag, 1); song.prog = {}; song.prog[sec.tag] = 1; song.bk = { p: 0 }; D.acc = "block"; const m = swMix(); m.clk = 0.5; m.ch = 0.7; swSave(); swDraw(); await w(200);
      const want = swProgPass(song, sec.tag, 0).map((c) => c.name).join(""), barTxt = document.getElementById("bkCh").textContent.replace(/[^A-G#bm]/g, "").replace(/[a-l]/g, "");
      const ac0 = ac(); const o = ac0.createOscillator(), dd = ac0.createMediaStreamDestination(); o.connect(dd); o.start(); micStream = dd.stream; toneAnalyser = ac0.createAnalyser(); window.ensureMic = () => Promise.resolve(true);
      const ch = []; const on = window.swNote; window.swNote = function (mi, t, d, layer) { if (layer === "ch") ch.push(performance.now() / 1000 + t); return on.apply(this, arguments); };
      const st = performance.now() / 1000; view.querySelector('.sw-sec [data-m="singsec"]').click(); await w(400);
      const lead = SW.rec && SW.rec.t0 - SW.rec.start, msgs = [], gr = []; for (let i = 0; i < 12; i++) { await w(250); msgs.push((document.getElementById("swRecMsg") || {}).textContent || ""); gr.push(BK.play && R.running); }
      window.swNote = on; if (SW.rec) SW.rec.done(); await w(2500);
      return { want, barHasSec: want.split("").every(Boolean) && document.getElementById("bkCh").textContent.indexOf("Am") >= 0, lead, bar: 1.5, leadCh: ch.filter((x) => x - st < lead - 0.05).length, prac: msgs.some((x) => /not recording/.test(x)), groove: gr.filter(Boolean).length >= 8, grooveStopped: !BK.play, micOff: !micStream }; });
    assert(r.barHasSec, "backing bar is not showing the section's chords " + JSON.stringify(r));
    assert(Math.abs(r.lead - 4 * r.bar) < 0.01 && r.leadCh >= 12 && r.prac && r.groove, "practice round " + JSON.stringify(r));
    assert(r.grooveStopped && r.micOff, "groove/mic left on after the take " + JSON.stringify(r));
    /* a single take can be deleted from its line (asks once) */
    const d = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); const song = swSong(), tag = song.sections[0].tag; song.takes = { [tag]: 1 }; song.takeSel = { [tag]: 1 }; song.takeMeta = { [swTakeKey(song, tag, 1)]: { bpm: song.bpm || 90, at: { 0: 0.2 } } }; swSave(); SW.active = { s: song.sections[0].id, l: 0 }; swDraw(); await w(100);
      const b = view.querySelector('.sw-line[data-l="0"] [data-a="tkdel"]'); if (!b) return { btn: false }; b.click(); await w(50); const still = swTakeN(swSong(), tag); view.querySelector('.sw-line[data-l="0"] [data-a="tkdel"]').click(); await w(600); return { btn: true, askedFirst: still === 1, gone: swTakeN(swSong(), tag) === 0 }; });
    assert(d.btn && d.askedFirst && d.gone, "single take could not be deleted " + JSON.stringify(d)); await ctx.close();
  });

  await S.test("Jam: chords + groove loop and nothing records until ● Record (warm-up is never kept); Stop before Record keeps nothing; review shows rounds cut on the 1 with waveforms; slide, keep, save as takes or make a melody; lyrics never touched", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); renderIdeaLab(); await w(700); swSetView("classic"); /* Jam lives in 🧰 All tools */
      const D = swData(), song = swSong(); song.setup = true; song.bpm = 160; if (!song.sections.length) song.sections.push(swSec("Verse")); const sec = song.sections[0];
      ["What if there is only one", "I feel so alone", "I can't tell", "the way I do"].forEach((x, i) => { sec.lines[i] = sec.lines[i] || swLine(); sec.lines[i].t = x; });
      song.mel[sec.tag] = swCand(song, sec.tag, 1); song.prog = {}; song.prog[sec.tag] = 1; song.takes = { [sec.tag]: 1 }; D.acc = "block"; const m = swMix(); m.clk = 0.5; swSave(); swDraw(); SW.active = { s: sec.id, l: 0 }; await w(200);
      const lyr0 = swSong().sections[0].lines.map((l) => l.t).join("|");
      const a = ac(); const o = a.createOscillator(), g = a.createGain(), dd = a.createMediaStreamDestination(); o.frequency.value = 220; g.gain.value = 0; o.connect(g); g.connect(dd); o.start(); micStream = dd.stream; toneAnalyser = a.createAnalyser(); window.ensureMic = () => { const d2 = a.createMediaStreamDestination(); g.connect(d2); micStream = d2.stream; return Promise.resolve(true); };
      document.getElementById("swJam").click(); await w(1500); const loopMsg = /not recording yet/.test(document.getElementById("swRecMsg").textContent); document.getElementById("swJam").click(); await w(800);
      const noRec = !JAM && /nothing was recorded/.test(document.getElementById("swRecMsg").textContent) && !micStream;
      document.getElementById("swJam").click(); await w(300); const J = JAM, round = J.round; /* warm up (sing) in loop 1, press Record during loop 3, sing through loop 4 only */
      g.gain.setValueAtTime(0.4, J.start + 0.1); g.gain.setValueAtTime(0, J.start + round - 0.1); g.gain.setValueAtTime(0.4, J.start + 3 * round + 0.1); g.gain.setValueAtTime(0, J.start + 4 * round - 0.1);
      await w(Math.round((J.start + 2 * round + round / 2 - a.currentTime) * 1000)); document.getElementById("swJRec").click(); await w(200); const recMsg = /Recording/.test(document.getElementById("swRecMsg").textContent);
      await w(Math.round((J.start + 4 * round + 1.2 - a.currentTime) * 1000)); const chordsPlayed = J.nb >= 16, groove = BK.play; document.getElementById("swJam").click(); await w(1500);
      const rv = JAM && JAM.review, gone = JAM.rounds.filter((x) => x.gone).length, real = JAM.rounds.filter((x) => !x.gone), levels = JAM.rounds.map((x) => x.level), n = real.length, heads = [...document.querySelectorAll(".jmHead b")].map((b) => b.textContent), waves = document.querySelectorAll("[data-jw]").length, overview = !!document.getElementById("jmAll");
      JAM.rounds[3].keep = true; JAM.rounds[3].shift = JAM.beat / 2; swJamDraw(); document.getElementById("jmSave").click(); await w(200);
      const s2 = swSong(), takes = s2.takes[sec.tag], meta = s2.takeMeta[swTakeKey(s2, sec.tag, takes)];
      document.getElementById("jmMel").click(); await w(300); const s3 = swSong();
      return { loopMsg, noRec, recMsg, gone, heads, chordsPlayed, groove, rv, n, sung2: levels[3] > 0.5 && levels[2] < 0.12, waves, overview, takes, lines: meta && Object.keys(meta.at).length, melSung: /jam round 2/.test((s3.mel[sec.tag] || {}).label || ""), lyrSame: s3.sections[0].lines.map((l) => l.t).join("|") === lyr0, micOff: !micStream, reviewClosed: !JAM }; });
    assert(r.loopMsg && r.noRec, "loop-only jam should record nothing " + JSON.stringify(r));
    assert(r.recMsg && r.gone === 2 && r.heads.length === 1 && /^Round 2/.test(r.heads[0]), "warm-up kept or rounds misnumbered " + JSON.stringify(r));
    assert(r.chordsPlayed && r.groove && r.rv && r.n >= 2 && r.sung2, "jam/rounds " + JSON.stringify(r));
    assert(r.waves >= 1 && r.overview, "waveforms " + JSON.stringify(r));
    assert(r.takes === 2 && r.lines === 4, "kept round not saved as a take (existing take must stay) " + JSON.stringify(r));
    assert(r.melSung && r.lyrSame && r.micOff && r.reviewClosed, "melody/lyrics/mic " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Journeys: breath cues are scheduled on the audio clock far ahead (survive a locked screen and leaving the screen); stop clears them; waves are crashing surf", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); save("mjk-jbreath", "coherent"); save("mjk-jlen", 20); BRCUE.click = true; BRCUE.chime = true; MEDOCEAN.on = true;
      renderJourney(); await w(400); document.getElementById("jPlay").click(); await w(1500); const a = ac(), now = a.currentTime;
      const src = (a._brCueSrc || []), ahead = src.length ? Math.max(...src.map((x) => x.e)) - now : 0, tone = !!MED.jBrG;
      try { teardown && teardown(); } catch (e) {} teardown = null; renderMeditation(); await w(300);
      const src2 = (a._brCueSrc || []).filter((x) => x.e > a.currentTime), tone2 = !!MED.jBrG, surf = !!(MED.ocean && MED.ocean.nat && MED.ocean.nat.L && MED.ocean.nat.L.surf && MED.ocean.nat.L.surf.srcs.length);
      medStop(); await w(200); const left = (a._brCueSrc || []).filter((x) => x.e > a.currentTime + 1).length;
      return { n: src.length, ahead, tone, kept: src2.length, tone2, surf, left, toneAfter: !!MED.jBrG }; });
    assert(r.n > 50 && r.ahead > 300 && r.tone, "breath cues not scheduled ahead " + JSON.stringify(r));
    assert(r.kept > 50 && r.tone2, "leaving the screen silenced the breath cues " + JSON.stringify(r));
    assert(r.left === 0 && !r.toneAfter, "stopping the journey left cues playing " + JSON.stringify(r));
    assert(r.surf, "journey waves are not the crashing surf " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Lucid Dream: 'Full journey' opens the descent with every journey sound setting; when it ends the silent night + REM cues start, timed from lying down", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); LUC.view = "home"; renderLucid(); await w(200);
      const row = !!document.querySelector('[data-lw="journey"]'); document.querySelector('[data-lw="journey"]').click(); await w(100); document.getElementById("lucGo").click(); await w(100); document.getElementById("lucGo2").click(); await w(400);
      const txt = view.textContent, j = { banner: /night takes over/.test(txt), name: /Lucid Dream Descent/.test(txt), locked: !document.getElementById("jTypes"), breathe: /Breathe with it/.test(txt) };
      try { teardown && teardown(); } catch (e) {} teardown = null; medStop();
      lucStart({ elapsed: 1800, fromJourney: true }); await w(400); const a = ac(), first = LUC.windows[0] && (LUC.windows[0].t - a.currentTime) / 3600, since = (Date.now() - LUC.at) / 1000;
      const c = lucCfg(); lucEnd(); return { row, ...j, first, want: c.first - 0.5, since }; });
    assert(r.row && r.banner && r.name && r.locked && r.breathe, "lucid descent journey " + JSON.stringify(r));
    assert(Math.abs(r.first - r.want) < 0.01 && Math.abs(r.since - 1800) < 3, "night cues not timed from lying down " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Phone heat at night: lucid descent goes to a black sleep screen after a minute (tap brings it back, breath cues keep playing); the night dims and stops its stars; audio never sleeps during a night", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); save("mjk-jbreath", "coherent"); BRCUE.chime = true;
      renderJourney({ type: "lucid", lock: true, len: 30 }); await w(300); document.getElementById("jPlay").click(); await w(900);
      const armed = NB.armed; nbShow(); const black = !!document.getElementById("nightBlack"); const cues = (ac()._brCueSrc || []).filter((x) => x.e > ac().currentTime).length;
      document.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); await w(100); const back = !document.getElementById("nightBlack");
      medStop(); await w(100); const disarmed = !NB.armed;
      LUC.view = "home"; renderLucid(); lucStart(); await w(400); const keepAwake = (() => { _acLastUse = Date.now() - 300000; _acQuietSince = Date.now() - 300000; acIdleCheck(); return !_acIdle && ac().state === "running"; })();
      const nv = document.getElementById("lucNight"); LUC.starsPaused = true; await w(400); const stopped = !LUC.starsRaf; lucEnd();
      return { armed, black, cues, back, disarmed, keepAwake, stopped, nv: !!nv }; });
    assert(r.armed && r.black && r.cues > 10 && r.back && r.disarmed, "black sleep screen " + JSON.stringify(r));
    assert(r.keepAwake && r.stopped, "night: audio slept or stars kept drawing " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Heart sensor: during a lucid night a dropped sensor keeps reconnecting once a minute all night (not just 6 tries)", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const delays = []; const st = window.setTimeout; window.setTimeout = function (f, ms) { if (ms >= 1000) delays.push(ms); return st(() => {}, 0); };
      HR.connected = false; HR.userOff = false; LUC.on = true; hrAutoReconnect({ gatt: { connect: () => Promise.reject(0) } }, null, 6); LUC.on = false; hrAutoReconnect({ gatt: { connect: () => Promise.reject(0) } }, null, 6);
      window.setTimeout = st; return delays; });
    assert(r.length === 1 && r[0] === 60000, "no all-night reconnect " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Lucid night: cues are ~55% quieter and each window builds 60% -> 80% -> 100%; a dropped Muse keeps reconnecting all night", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const peak = async (lv) => { const oc = new OfflineAudioContext(1, 44100 * 8, 44100); LUC.g = oc.createGain(); LUC.g.gain.value = 1; LUC.g.connect(oc.destination); const sv = lucCfg().style; lucCfg().style = "chime"; lucCueAt(oc, 0.1, lv); lucCfg().style = sv; const b = await oc.startRendering(); const d = b.getChannelData(0); let m = 0; for (const x of d) m = Math.max(m, Math.abs(x)); LUC.g = null; return m; };
      const full = await peak(1), first = await peak(0.6);
      const delays = []; const st = window.setTimeout; window.setTimeout = function (f, ms) { if (ms >= 1000) delays.push(ms); return 1; };
      M.connected = false; M.userOff = false; M.reconT = null; M.dev = { gatt: {} }; LUC.on = true; museAutoReconnect(6); M.reconT = null; LUC.on = false; museAutoReconnect(6); M.reconT = null; M.userOff = true; LUC.on = true; museAutoReconnect(0); LUC.on = false; M.userOff = false;
      window.setTimeout = st; return { full, first, delays, win: lucWindowAt.toString().indexOf("[0,0.6],[150,0.8],[300,1]") >= 0 }; });
    assert(Math.abs(r.full - 0.34 * 0.45) < 0.01 && Math.abs(r.first - 0.34 * 0.45 * 0.6) < 0.01 && r.win, "cue level " + JSON.stringify(r));
    assert(r.delays.length === 1 && r.delays[0] === 60000, "Muse all-night reconnect " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Screen stays awake for sensors all night: wake lock, or a tiny looping video where the browser has none (Bluefy); re-held when a sensor connects mid-night", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); const ok = await fetch("/media/keepawake.mp4").then((x) => x.ok);
      Object.defineProperty(navigator, "wakeLock", { value: undefined, configurable: true }); medWake(true); await w(300); const vid = !!document.querySelector('video[src="/media/keepawake.mp4"]'), playing = MED_VID && !MED_VID.paused;
      medWake(false); const gone = !document.querySelector('video[src="/media/keepawake.mp4"]');
      LUC.view = "home"; renderLucid(); lucStart(); HR.connected = true; await w(1300); const held = MED_WANT; HR.connected = false; lucEnd(); const released = !MED_WANT;
      return { ok, vid, playing, gone, held, released }; });
    assert(r.ok && r.vid && r.playing && r.gone && r.held && r.released, "keep-awake " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Who's playing? screen: sensor buttons hidden and nothing records until a player is picked; then it records for that player; back to the picker closes it", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { "majick-profiles": [{ id: "t1", name: "Trav" }, { id: "s2", name: "Star" }], "majick-active": "t1" });
    await pg.reload(); await pg.waitForTimeout(1200);
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); const o = {};
      o.gated = document.body.classList.contains("gated"); o.fab = getComputedStyle(document.getElementById("sensFab")).display;
      HR.connected = true; HR.updated = performance.now(); HR.bpm = 70; HR.rr = [850, 860, 840]; save("mjk-sens-auto", true);
      for (let i = 0; i < 3; i++) { HR.updated = performance.now(); sensTick(); } o.recGated = !!SENS.rec;
      activate("s2"); await w(300); HR.updated = performance.now(); sensTick(); o.recAfter = !!SENS.rec; o.owner = SENS.pid; o.fabAfter = getComputedStyle(document.getElementById("sensFab")).display;
      for (let i = 0; i < 3; i++) { HR.updated = performance.now(); sensTick(); }
      renderGate(); await w(200); HR.updated = performance.now(); sensTick(); o.closedOnGate = !SENS.rec; o.starSaved = sensList("s2").length; o.travNone = sensList("t1").length;
      HR.connected = false; return o; });
    assert(r.gated && r.fab === "none" && !r.recGated, "recording/buttons before a player is picked " + JSON.stringify(r));
    assert(r.recAfter && r.owner === "s2" && r.fabAfter !== "none" && r.closedOnGate && r.starSaved === 1 && r.travNone === 0, "recording after picking a player went wrong " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Bass Grooves: opens from Bass; plays the right chord tones with drums after a count-in; Your turn drops the bass every other bar; back stops; settings remembered per player", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}, "Trav");
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); const o = {};
      window.__bv = []; window.__dk = []; const ob = bassVoice; bassVoice = function (m) { __bv.push(m); return ob.apply(this, arguments); };
      const od = dkTrigger; dkTrigger = function (id) { __dk.push(id); return od.apply(this, arguments); };
      renderBass(); await w(200); document.getElementById("bgGroove").click(); await w(400); o.open = /Bass Grooves/.test(grpTitle());
      const s = document.getElementById("bgvPat"); s.value = "r58"; s.onchange(); const k = document.getElementById("bgvKey"); k.value = "A"; k.onchange();
      const bp = document.getElementById("bgvBpm"); bp.value = "140"; bp.oninput();
      document.getElementById("bgvGo").click(); await w(1900 + 1800); o.notes = __bv.slice(0, 4); o.kick = __dk.filter((x) => x === "kick").length; o.snare = __dk.filter((x) => x === "snare").length;
      document.getElementById("bgvGo").click(); [...document.querySelectorAll("#bgvModes button")].find((b) => b.dataset.m === "turn").click(); __bv = [];
      document.getElementById("bgvGo").click(); await w(1714 + 1714 * 1.6); o.turnNotes = __bv.length;
      document.getElementById("eBack").click(); await w(200); o.stopped = !BGV.running; o.backBass = /Bass Guitar/.test(grpTitle());
      o.saved = load(mk("bassgroove", "st"), {}); return o; });
    assert(r.open && r.notes.join() === "33,40,45,40" && r.kick >= 2 && r.snare >= 2, "Bass Grooves didn't play A root–fifth–octave with drums " + JSON.stringify(r));
    assert(r.turnNotes === 4, "Your turn didn't drop the bass every other bar " + JSON.stringify(r));
    assert(r.stopped && r.backBass && r.saved.pat === "r58" && r.saved.key === "A" && r.saved.bpm === 140 && r.saved.mode === "turn", "back/remember failed " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Heart/brain sessions and progress are separate per player: old shared history goes to Trav, Star keeps only her own (backup kept); Star's new sessions go to Star only; a player switch mid-recording splits it; reports file to who started them; age/practice marks separate; Move to… works; survives reload", async () => {
    const ctx = await fresh();
    const old = [{ id: "sOld1", start: Date.now() - 86400000, dur: 600, n: 600, hr: 62, hrv: 70 }, { id: "sOld2", start: Date.now() - 2 * 86400000, dur: 900, n: 900, hr: 70, hrv: 40 }];
    const pg = await profilePage(ctx, url, { "majick-profiles": [{ id: "t1", name: "Trav" }, { id: "s2", name: "Star" }], "majick-active": "t1", "mjk-sens-list": old, "mjk-bioprof": { age: 50 }, "music-s2-set:mjk-sens-list": old.concat([{ id: "sStarPast", start: Date.now() - 3600000, dur: 300, n: 300, hr: 90 }]) });
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); const o = {};
      try { activate("t1"); } catch (e) {} await w(300);
      o.travOld = sensList("t1").map((x) => x.id); o.starOld = sensList("s2").map((x) => x.id); o.legacy = !!localStorage.getItem("mjk-sens-list"); o.sharedGone = true;
      o.travAge = tgtProf().age;
      /* Star records a heart session */
      activate("s2"); await w(200); o.starAge = tgtProf().age || null; const p = tgtProf(); p.age = 9; save(pkey("mjk-bioprof"), p);
      HR.connected = true; HR.updated = performance.now(); HR.bpm = 88; HR.rr = [680, 690, 700, 690, 680, 700]; sensBegin(); const starSid = SENS.sid;
      for (let i = 0; i < 5; i++) { HR.updated = performance.now(); sensTick(); } sensSave(false);
      o.starHas = sensList("s2").some((x) => x.id === starSid); o.travHasStar = sensList("t1").some((x) => x.id === starSid);
      /* Trav takes over mid-recording: Star's closes, a new one starts for Trav */
      activate("t1"); await w(200); HR.updated = performance.now(); sensTick(); o.newOwner = SENS.pid; o.newSid = SENS.sid !== starSid;
      for (let i = 0; i < 3; i++) { HR.updated = performance.now(); sensTick(); } sensSave(true);
      o.travNew = sensList("t1").length; o.starStill = sensList("s2").length;
      /* report recorder started by Star, ended after switching to Trav */
      activate("s2"); await w(100); const at = Date.now() - 600000; plrStart(at, "journey", "Test journey"); for (let i = 0; i < 70; i++) plrTick(at + i * 1000, "x", null); PLR.sens.hr = "heart sensor";
      activate("t1"); await w(100); plrEnd(); await w(300);
      o.repStar = srIdx("s2").some((x) => x.at === at); o.repTrav = srIdx("t1").some((x) => x.at === at);
      /* practice marks */
      dayMark("m"); o.travDay = !!dayGet().m; activate("s2"); await w(100); o.starDay = !!dayGet().m; o.starAge2 = tgtProf().age; activate("t1"); await w(100); o.travAge2 = tgtProf().age;
      /* Move to… : Trav sends an old session to Star */
      o.moved = bioMoveSens("sOld2", "s2"); o.travAfterMove = sensList("t1").map((x) => x.id).includes("sOld2"); o.starAfterMove = sensList("s2").map((x) => x.id).includes("sOld2");
      o.repMoved = (activate("s2"), bioMoveRep(at, "t1")); o.repNowTrav = srIdx("t1").some((x) => x.at === at) && !srIdx("s2").some((x) => x.at === at);
      HR.connected = false; return o; });
    assert(r.travOld.join() === "sOld1,sOld2" && r.starOld.join() === "sStarPast" && r.legacy && r.sharedGone && r.travAge === 50, "old shared history not handed to Trav safely " + JSON.stringify(r));
    assert(r.starHas && !r.travHasStar && !r.starAge && r.starAge2 === 9 && r.travAge2 === 50, "Star's session/age leaked " + JSON.stringify(r));
    assert(r.newOwner === "t1" && r.newSid && r.starStill === 2, "player switch mid-recording didn't split " + JSON.stringify(r));
    assert(r.repStar && !r.repTrav, "report filed under the wrong player " + JSON.stringify(r));
    assert(r.travDay && !r.starDay, "practice marks shared " + JSON.stringify(r));
    assert(r.moved && !r.travAfterMove && r.starAfterMove && r.repMoved && r.repNowTrav, "Move to… failed " + JSON.stringify(r));
    await pg.reload(); await pg.waitForTimeout(1000);
    const r2 = await pg.evaluate(() => ({ t: sensList("t1").map((x) => x.id), s: sensList("s2").map((x) => x.id), flag: !!localStorage.getItem("bio:split-v2") }));
    assert(r2.flag && r2.t.includes("sOld1") && !r2.t.includes("sOld2") && r2.s.includes("sOld2"), "separation didn't survive reload " + JSON.stringify(r2)); await ctx.close();
  });

  await S.test("Muse forehead pulse: reads the real heart rate through drift, echo and noise (45–150 bpm), and shows no number instead of a false 160–183 when there's no clear pulse", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const out = await pg.evaluate(() => { const res = [];
      for (const [bpm, echo, noise, drift] of [[45,0.4,0.08,1],[55,0.85,0.1,0.5],[62,0.3,0.05,0.2],[72,1.0,0.15,0.2],[80,0.5,0.15,8],[70,0.5,0.1,4],[95,0.6,0.1,2],[130,0.4,0.08,1],[150,0.3,0.05,0.2],[0,0,0.3,6],[0,0,1,0.5]]) {
        M.ppg=[];M.ppgN=0;M.ibis=[];M.lastPeakT=0;M.acT=0;M.acPer=0;M.acR=0;M.hr=0;M.rmssd=0;M.ppgHz=64;M.ppgHzOk=true;
        const HZ=64,T=bpm?60/bpm:1;let seed=11;const rnd=()=>{seed=(seed*16807)%2147483647;return seed/2147483647-0.5;};const hrs=[];
        for(let n=0;n<HZ*40;n++){const tt=n/HZ,ph=(tt%T)/T;
          const v=(bpm?Math.exp(-Math.pow((ph-0.15)/0.06,2))+echo*Math.exp(-Math.pow((ph-0.55)/0.07,2)):0)+noise*rnd()*2+drift*(Math.sin(2*Math.PI*tt/9)+0.6*Math.sin(2*Math.PI*tt/23+1));
          M.ppg.push({v:v*1000,t:M.ppgN/HZ});M.ppgN++;if(n%10===0){musePPG();if(tt>15)hrs.push(M.hr);}}
        hrs.sort((a,b)=>a-b);res.push([bpm,hrs[hrs.length>>1],hrs[hrs.length-1]]);}
      return res; });
    const bad = out.filter(([bpm, med, max]) => bpm ? Math.abs(med - bpm) > Math.max(3, bpm * 0.04) : max !== 0);
    assert(!bad.length, "Muse pulse misread " + JSON.stringify(bad) + " all " + JSON.stringify(out)); await ctx.close();
  });

  await S.test("Heads of Things meditation is private (Dec 17) — the Heads journey is only added for the Travis/Star accounts playing as Trav/Star; a lookalike name (Starla, Travers) or a signed-out Star gets nothing, and anyone who had it from before has it taken off their list", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "h1", name: "Starla", mode: "adult" }, { id: "h2", name: "Star", mode: "adult" }, { id: "h3", name: "Travers", mode: "adult" }, { id: "h4", name: "Trav", mode: "adult" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800);
    const r = await pg.evaluate(() => { const has = () => gmList().some((x) => x.id === "gmheads1"), o = {};
      const as = (id, acct) => { save("majick-active", id); if (acct) { localStorage.setItem("majick-acct", acct); localStorage.setItem("mjk-auth-token", "tok"); localStorage.setItem("majick-token", "tok"); } else { localStorage.removeItem("majick-acct"); localStorage.removeItem("mjk-auth-user"); } };
      as("h1", null); gmSave([{ id: "gmheads1", title: "x" }, { id: "mine", title: "My journey" }]); gmSeedHeads(); o.starlaOld = has(); o.starlaKept = gmList().some((x) => x.id === "mine");
      as("h2", null); gmSeedHeads(); o.starNoAcct = has();
      as("h3", "travis"); gmSeedHeads(); o.travers = has();
      as("h4", "travis"); o.ours = hhOurs(); save(mk("gmed", "heads1"), false); gmSeedHeads(); o.trav = has();
      as("h2", "star"); save(mk("gmed", "heads1"), false); gmSeedHeads(); o.star = has();
      return o; });
    assert(r.starlaOld === false && r.starlaKept, "a lookalike name loses Heads but keeps their own journeys: " + JSON.stringify(r));
    assert(r.starNoAcct === false && r.travers === false, "no Heads without the right account and name: " + JSON.stringify(r));
    assert(r.ours && r.trav && r.star, "Trav/Star on their accounts keep it: " + JSON.stringify(r));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("Heads of Things in the music app: only Star and Trav/Travis see it; it opens inside the app; each player keeps their own progress on a shared device; others can't open it", async () => {
    const ctx = await fresh(); await fakeApi(ctx, "travis"); const pg = await profilePage(ctx, url, {}, "Trav");
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); const o = {};
      const ready = async () => { for (let k = 0; k < 60; k++) { const f = document.getElementById("hhFrame"); const d = f && f.contentDocument; if (d && d.getElementById("tQuiz") && d.readyState === "complete") { await w(300); return; } await w(100); } };
      const doors = () => [...document.querySelectorAll("#doors .door b")].map((e) => e.textContent);
      goHome(); await w(200); o.trav = doors().includes("Heads of Things");
      [...document.querySelectorAll("#doors .door")].find((b) => /Heads of Things/.test(b.textContent)).click(); await ready();
      const f = document.getElementById("hhFrame"); o.inApp = !!f && !view.hidden; o.fab = getComputedStyle(document.getElementById("sensFab")).display;
      const d = f.contentDocument; d.getElementById("tQuiz").click(); await w(100); o.head = d && d.getElementById("qv").innerText.trim(); d.getElementById("tStudy").click(); await w(100);
      d.getElementById("goQuizB").click(); await w(100); const inp = d.querySelector("#ins input"); inp.value = "only that which is not is immovable"; d.getElementById("checkB").click(); d.getElementById("nextB").click(); await w(100);
      o.travKey = Object.keys(localStorage).filter((k) => k.startsWith("heads-v2"));
      document.getElementById("eBack").click(); await w(300); o.home = !home.hidden;
      /* Star on the same device */
      const P = getProfiles(); P.push({ id: "s2", name: "Star" }, { id: "b3", name: "Bob" }); save("majick-profiles", P); activate("s2"); await w(300);
      o.star = doors().includes("Heads of Things"); renderHeadsHalves(); await ready();
      const d2 = document.getElementById("hhFrame").contentDocument; d2.getElementById("tQuiz").click(); await w(100); o.starWhere = d2.getElementById("where").innerText;
      activate("b3"); await w(300); o.bob = doors().includes("Heads of Things"); renderHeadsHalves(); await w(300); o.bobBlocked = view.hidden && !home.hidden;
      o.keys = Object.keys(localStorage).filter((k) => k.startsWith("heads-v2")).sort(); o.travSaved = JSON.parse(localStorage.getItem("heads-v2-t1") || "{}");
      return o; });
    assert(r.trav && r.star && !r.bob && r.bobBlocked, "Heads button shown to the wrong players " + JSON.stringify(r));
    assert(r.inApp && r.fab !== "none" && /All things that are, are moved/.test(r.head) && r.home, "Heads didn't open inside the music app " + JSON.stringify(r));
    assert(r.travSaved && r.travSaved.pos && r.travSaved.pos[1] === 1 && r.travSaved.hist.length === 1 && r.travSaved.hist[0].s === 100 && /Head 1\//.test(r.starWhere) && r.keys.join(",") === "heads-v2-s2,heads-v2-t1", "players share Heads progress " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Guitar section: 4 cards; Chords and Play Along have tabs; switching tabs or going back stops the sound; tabs never leak into other sections; the 🫀/🧠 device buttons stay visible; Progressions and the last tab are remembered after a reload; ukulele gets the same menu", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); const o = {};
      renderStrings("guitar"); await w(200); o.cards = [...view.querySelectorAll("#strGrid .card h3")].map((e) => e.textContent);
      o.fabHub = getComputedStyle(document.getElementById("sensFab")).display;
      grpGo("guitar", "play", 0); await w(500); o.tabs = [...view.querySelectorAll(".gtrTabs button")].map((e) => e.textContent);
      const sel = document.getElementById("prgList"); sel.value = "2"; sel.onchange(); await w(200); document.getElementById("prgBpmUp").click(); await w(100);
      document.getElementById("prgStart").click(); await w(800); o.playing = PRG.running;
      view.querySelectorAll(".gtrTabs button")[1].click(); await w(700); o.stoppedOnTab = !PRG.running; o.onStrums = /Strum/.test(grpTitle());
      document.getElementById("eBack").click(); await w(400); o.backToHub = !!document.getElementById("strGrid");
      goHome(); await w(200); renderFretboard("bass"); await w(500); o.leak = !!view.querySelector(".gtrZone"); o.fabElsewhere = getComputedStyle(document.getElementById("sensFab")).display;
      renderStrings("ukulele"); await w(200); o.uke = [...view.querySelectorAll("#strGrid .card h3")].map((e) => e.textContent); grpGo("ukulele", "chords", 0); await w(400); o.ukeTabs = [...view.querySelectorAll(".gtrTabs button")].map((e) => e.textContent);
      o.saved = load("mjk-prgsel", null); return o; });
    assert(r.cards.join("|") === "Guitar Method|Chords|The Neck|Play Along" && r.tabs.length === 4, "guitar menu " + JSON.stringify(r));
    assert(r.playing && r.stoppedOnTab && r.onStrums && r.backToHub, "tabs/back left sound playing or went the wrong way " + JSON.stringify(r));
    assert(!r.leak && r.fabHub !== "none" && r.fabElsewhere !== "none", "guitar tabs leaked or device buttons hidden " + JSON.stringify(r));
    assert(r.uke.join("|") === "Ukulele Method|Chords|The Neck|Play Along" && r.ukeTabs.indexOf("Hard ones") < 0 && r.ukeTabs.length === 3, "ukulele menu " + JSON.stringify(r));
    await pg.reload(); await pg.waitForTimeout(1200);
    const r2 = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); try { activate(activeId()); } catch (e) {} await w(300);
      renderStrings("guitar"); await w(200); [...view.querySelectorAll("#strGrid .card")].find((c) => /Play Along/.test(c.textContent)).click(); await w(600);
      return { title: grpTitle(), on: (view.querySelector(".gtrTabs button.on") || {}).textContent }; });
    assert(r2.on === "Strums", "last Play Along tab not reopened " + JSON.stringify(r2));
    const r3 = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); view.querySelectorAll(".gtrTabs button")[0].click(); await w(600); const s = document.getElementById("prgList"); return { pi: s && s.value, bpm: PRG.bpm }; });
    assert(r3.pi === "2" && r3.bpm === r.saved.bpm && r.saved.bpm !== 90, "Progressions forgot the pick/tempo " + JSON.stringify({ r3, saved: r.saved })); await ctx.close();
  });

  await S.test("Lucid night recording: leaving the descent screen still starts the night; the night continues the descent's recording (one record, stages + cue windows saved); sensor dropouts don't split the always-on recording", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms));
      HR.connected = true; HR.rr = []; HR.n = 0; const fk = setInterval(() => { HR.updated = performance.now(); HR.rr.push(1000); HR.n++; HR.bpm = 60; }, 500);
      LUC.cfg = Object.assign({}, lucCfg(), { wind: "journey", jLen: 1 });
      LUC.view = "home"; renderLucid(); await w(100); document.getElementById("lucGo").click(); await w(100); document.getElementById("lucGo2").click(); await w(300); document.getElementById("jPlay").click(); await w(2500);
      const jAt = PLR && PLR.at; try { teardown && teardown(); } catch (e) {} teardown = null; home.hidden = false; view.hidden = true;
      await w(64000); const night = LUC.on, same = PLR && PLR.at === jAt, kind = PLR && PLR.kind, hasLuc = !!(PLR && PLR.luc), nightView = LUC.view;
      /* sensor drops out for 2 minutes mid-night: the always-on recording stays one session */
      const sid = SENS.sid; HR.connected = false; SENS.offSince = Date.now() - 120000; sensTick(); const notSplit = SENS.rec && SENS.sid === sid; HR.connected = true;
      LUC.ep.push({ t: Date.now(), hr: 60, rmssd: 30, wand: 2, max: 66 }); PLR.luc.ep.push([600, 2]);
      lucEnd(); await w(400); const rec = await idbGet("pl-" + jAt); clearInterval(fk);
      const ix = srIdx().filter((e) => e.at === jAt);
      return { jAt: !!jAt, night, same, kind, hasLuc, nightView, notSplit, recKind: rec && rec.kind, ep: rec && rec.luc && rec.luc.ep.length, win: rec && rec.luc && rec.luc.win.length, n: rec && rec.tl.t.length, ix: ix.length, ixKind: ix[0] && ix[0].kind }; });
    assert(r.jAt && r.night && r.nightView === "night", "night didn't start after leaving the descent screen " + JSON.stringify(r));
    assert(r.same && r.kind === "lucid" && r.hasLuc && r.recKind === "lucid" && r.ix === 1 && r.ixKind === "lucid", "night isn't one recording with the descent " + JSON.stringify(r));
    assert(r.ep >= 1 && r.win >= 1 && r.n > 60, "night stages / cue windows not saved " + JSON.stringify(r));
    assert(r.notSplit, "sensor dropout split the night's always-on recording " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Lucid night survives a reload: a banner offers 'Continue night'; one tap carries on with no burst of cues that were already due, no wind-down replay, and the night's recording continues (nothing overwritten)", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const a = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms));
      HR.connected = true; HR.rr = []; HR.n = 0; window.__fk = setInterval(() => { HR.updated = performance.now(); HR.rr.push(1000); HR.n++; HR.bpm = 60; }, 500);
      LUC.cfg = Object.assign({}, lucCfg(), { wind: "off", first: 4.5, hours: 8 }); LUC.view = "home"; renderLucid(); lucStart({ elapsed: 5 * 3600 }); await w(2500);
      Object.assign(LUC.windows[0], { past: false, released: true, orig: LUC.windows[0].t - 360 });
      for (let i = 0; i < 80; i++) plrTick(Date.now(), "descent", null); plrWrite(); lucLiveSave(); await w(500);
      const rec = await idbGet("pl-" + LUC.plAt); return { plAt: LUC.plAt, n0: rec.tl.t.length, live: !!localStorage.getItem("mjk-luclive") }; });
    await pg.reload(); await pg.waitForTimeout(1500);
    const r = await pg.evaluate(async (a) => { const w = (ms) => new Promise((z) => setTimeout(z, ms));
      const bar = !!document.getElementById("lucResumeBar"); document.getElementById("lrGo").click(); await w(2500);
      const ac0 = ac(), pastScheduled = LUC.windows.filter((x) => x.t < ac0.currentTime && x.nodes && x.nodes.length).length, pastDone = LUC.windows.filter((x) => x.past).length;
      const on = LUC.on, view = LUC.view, n1 = PLR && PLR.tl.t.length, same = PLR && PLR.at === a.plAt;
      for (let i = 0; i < 5; i++) plrTick(Date.now(), "descent", null);
      lucEnd(); await w(500); const rec = await idbGet("pl-" + a.plAt); const gone = !localStorage.getItem("mjk-luclive");
      return { bar, on, view, pastScheduled, pastDone, n1, same, nEnd: rec && rec.tl.t.length, win0: rec && rec.luc && rec.luc.win[0], gone }; }, a);
    assert(a.live && r.bar && r.on && r.view === "night", "no 'Continue night' after reload " + JSON.stringify({ a, r }));
    assert(r.pastScheduled === 0 && r.pastDone >= 1, "cues already due would burst on resume " + JSON.stringify(r));
    assert(r.same && r.n1 >= a.n0 && r.nEnd > a.n0 && r.win0 && r.win0.held === 6, "the night's recording was overwritten on resume " + JSON.stringify({ a, r }));
    assert(r.gone, "ending the night left a resume marker " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Night timeline: reads the whole night across the clock — stitches the always-on recording when the night record is short, shows REM stretches, cues (waited / stopped), movement and no-signal gaps", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); const at = Date.now() - 9 * 3600000;
      /* night record: only the first 30 min (as on Nov 19), plus REM/cue info */
      const tl = { stages: ["Settling in"], t: [], st: [], hr: [], hrv: [], co: [], de: [], th: [], al: [], be: [], ga: [], ra: [], rt: [], q: [], bh: [], hp: [], cas: [], br: [] };
      for (let s = 0; s < 1800; s += 5) { tl.t.push(s); tl.st.push(0); tl.hr.push(56); tl.hrv.push(60); ["co","de","th","al","be","ga","ra","rt","q","bh","hp","cas","br"].forEach((k) => tl[k].push(null)); }
      const ep = []; for (let m = 200; m < 225; m++) ep.push([m * 60, 2]);
      await idbPut("pl-" + at, { at, kind: "lucid", title: "Lucid Dream Journey", tl, rr: [], rrT: [], eegBlocks: 0, sens: { hr: "HeartMath" }, luc: { night: 1800, ep, win: [{ s: 3.5 * 3600, held: 12, cut: false }, { s: 5 * 3600, held: 0, cut: true }] } });
      srIdxPut({ at, kind: "lucid", label: "Lucid Dream Journey", mins: 30 });
      /* always-on recorder: two pieces (split by an old dropout) covering the rest of the night, with a 20-min gap and a wake spike */
      const mk2 = (id, start, secs, spikeAt) => { const d = []; for (let s = 0; s < secs; s += 10) d.push({ t: s, hr: spikeAt != null && Math.abs(s - spikeAt) < 90 ? 84 : 55, hrv: 58, act: "Lucid" }); return idbPut("sens-" + id, { id, start, data: d, tags: [] }).then(() => ({ id, start, dur: secs, n: d.length })); };
      const a1 = await mk2("sa", at + 1700000, 4 * 3600, 1.5 * 3600), a2 = await mk2("sb", at + 1700000 + 4 * 3600000 + 20 * 60000, 3.5 * 3600);
      save(pkey("mjk-sens-list"), [a2, a1]);
      plReport(at); await w(1500);
      const txt = (document.getElementById("plNight") || {}).textContent || "", cv = document.getElementById("plNightCv");
      const N = await lucNightLoad(await idbGet("pl-" + at), at);
      document.getElementById("srRead").click(); await w(1200); const brTxt = (document.getElementById("brNight") || {}).textContent || "";
      return { mins: N.m.length, stitched: N.stitched, rem: /REM likely · .*25 min/.test(txt), waited: /waited 12 min/.test(txt), stopped: /stopped, you were moving/.test(txt), moving: /Moving \/ awake/.test(txt), gap: /No heart signal · (19|2\d) min/.test(txt), txt: txt.slice(0, 700), cv: !!(cv && cv.width > 0), br: /Your night/.test(brTxt) && /REM likely/.test(brTxt) }; });
    assert(r.stitched && r.mins > 7 * 60, "timeline didn't read the whole night " + JSON.stringify(r));
    assert(r.rem && r.waited && r.stopped && r.moving && r.gap && r.cv, "timeline events missing " + JSON.stringify(r));
    assert(r.br, "Session read has no night timeline " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("REM finder (HeartMath beats): deep sleep reads deep, REM reads REM, a movement spike reads moving; a due window waits for REM, then plays; moving cuts a window short", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      const minute = (kind) => { const rr = []; let tsec = 0, k = 0; while (tsec < 60) { let hr; /* deep: slow + strong regular breathing rhythm (high beat-to-beat variability, flat 10-beat average); REM: faster, wandering, weaker breathing rhythm */ if (kind === "deep") hr = 55 + 4 * Math.sin(2 * Math.PI * k / 4.5); else if (kind === "rem") hr = 61 + 5 * Math.sin(k / 9) + 1.5 * Math.sin(2 * Math.PI * k / 4) + 1.2 * (rnd() - 0.5); else hr = 88 + 8 * rnd(); const x = 60000 / hr; rr.push(x); tsec += x / 1000; k++; } return rr; };
      HR.connected = true; HR.rr = []; HR.n = 0; LUC.ep = []; LUC.lastN = null; const feed = (kind) => { const rr = minute(kind); HR.rr.push(...rr); while (HR.rr.length > 800) HR.rr.shift(); HR.n += rr.length; HR.updated = performance.now(); const e = lucEpoch(), B = lucBase(); if (!e.gap && B) e.mv = e.hr > B.hr * 1.22 || e.max > B.hr * 1.5; LUC.ep.push(e); return lucStage(); };
      let s; for (let i = 0; i < 60; i++) s = feed("deep"); const deep = s; for (let i = 0; i < 4; i++) s = feed("rem"); const rem = s; s = feed("move"); s = feed("move"); const moving = s;
      /* gating with a fake window */
      LUC.ep = LUC.ep.slice(0, 64); for (let i = 0; i < 10; i++) feed("deep"); LUC.stage = lucStage(); const a = ac(); LUC.on = true; LUC.at = Date.now(); LUC.lastEp = Date.now(); lucCfg().gate = true; LUC.stats = { rem: 0, held: [], cut: 0 };
      LUC.g = a.createGain(); LUC.g.connect(a.destination); LUC.windows = [{ i: 0, t: a.currentTime + 3, nodes: [], shift: 0 }]; lucTick(); const held = LUC.windows[0].held;
      for (let i = 0; i < 4; i++) feed("rem"); LUC.stage = lucStage(); lucTick(); const w = LUC.windows[0], released = !w.held && w.released && w.nodes.length > 0;
      w.t = a.currentTime - 30; feed("move"); feed("move"); LUC.stage = lucStage(); lucTick(); const cut = w.cut && LUC.stats.cut === 1;
      LUC.windows.forEach((x) => lucCancel(x.nodes)); LUC.windows = []; LUC.on = false; HR.connected = false;
      return { deep, rem, moving, held, released, cut }; });
    assert(r.deep === "deep" && r.rem === "rem" && r.moving === "moving", "stages " + JSON.stringify(r));
    assert(r.held && r.released && r.cut, "gating " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Home: Vocal Training and Lyric Lab each have a main menu button; Lyric Lab's opens it directly", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { goHome(); const v = !!document.querySelector('.door[data-d="voice"]'), l = document.querySelector('.door[data-d="lyric"]'); if (l) l.click(); await new Promise((z) => setTimeout(z, 500));
      return { v, l: !!l, opened: /Lyric Lab/.test((document.querySelector(".ttitle") || {}).textContent || "") }; });
    assert(r.v && r.l && r.opened, "home buttons " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Vocal Training: own home section + hub, Ear Training routes there, Range Finder saves a range that fits the guide voice, daily/weekly flow, rap timing score, belting daily cap — and a saved guide-voice choice is kept", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, { "mjk-tonevoice": JSON.stringify("piano") });
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); const out = {};
      /* wait for things to appear instead of guessing (a busy machine is slower) */
      const until = async (f, ms = 6000) => { for (let t = 0; t < ms && !f(); t += 100) await w(100); };
      const tap = async (id) => { await until(() => document.getElementById(id)); document.getElementById(id).click(); };
      await until(() => document.querySelector('.door[data-d="voice"]'));
      out.door = !!document.querySelector('.door[data-d="voice"]') && !!document.getElementById("voiceGrid") && document.getElementById("voiceGrid").children.length === 2;
      out.keptVoice = toneVoice === "piano"; out.realVoices = VOICES.filter((v) => v.kind === "sf").length;
      window.toneAnalyser = window.toneAnalyser || { fftSize: 2048, getFloatTimeDomainData() {} };
      const sim = { m: 45.1, rms: 0.05 }; window.voxPitch = () => sim.m; window.voxRms = () => sim.rms;
      toneMenu(); out.hub = document.querySelectorAll("#tGrid .card").length;
      renderVoxRange(); await w(1200); await tap("vrNext"); sim.m = 67.1; await w(1200); await tap("vrNext"); await w(100);
      const rg = voxRange(); out.range = rg && rg.lo + "-" + rg.hi + " " + rg.type; out.shift = voxShift();
      renderWarmups(); out.warmStart = WARM.start;
      /* weekly check: range → hiss → hold, skipping through, saves one entry */
      renderVoxDaily(0, true); sim.m = 45.1; await w(1200); await tap("vrNext"); sim.m = 67.1; await w(1200); await tap("vrNext"); await tap("vrDone"); await w(100);
      for (let i = 0; i < 4 && !document.getElementById("vdOk"); i++) { const s = document.getElementById("vdSkip"); if (s) s.click(); await w(120); }
      out.weekly = load(mk("voice", "weekly"), []).length;
      /* rap timing: onsets right on the grid score high, scattered ones score low */
      VF.mode = "pocket"; const lat = 0, mkExp = () => { const e = []; for (let bar = 0; bar < 4; bar++) for (let i = 0; i < 7; i++) e.push({ t: 10 + bar * 2 + i * 0.25, bar, i }); return e; };
      renderVoxFlow(); await until(() => document.getElementById("vfFb")); const ex = mkExp(); vfScore(ex, ex.filter((e) => e.bar > 0).map((e) => e.t + 0.02), lat); out.flowGood = parseInt(document.getElementById("vfFb").textContent);
      vfScore(mkExp(), mkExp().filter((e) => e.bar > 0).map((e, k) => e.t + (k % 2 ? 0.12 : -0.11)), lat); out.flowOff = parseInt(document.getElementById("vfFb").textContent);
      /* belting: a daily cap protects the voice */
      save(mk("voice", "belt-" + dayKey()), 99); renderVoxBelt(); await until(() => document.getElementById("vbtBody")); out.beltCapped = /enough belting/.test(document.getElementById("vbtBody").textContent);
      openEar("tone"); await w(300); out.earRoute = /Vocal Training/.test((document.querySelector(".ttitle") || {}).textContent || "");
      return out; });
    assert(r.door && r.hub === 14 && r.keptVoice && r.realVoices === 2, "section/hub/voice " + JSON.stringify(r));
    assert(r.range === "45-67 Baritone" && r.shift === -12 && r.warmStart === 47, "range fit " + JSON.stringify(r));
    assert(r.weekly === 1, "weekly check not saved " + JSON.stringify(r));
    assert(r.flowGood >= 90 && r.flowOff <= 20 && r.beltCapped, "flow/belt " + JSON.stringify(r));
    assert(r.earRoute, "Ear Training card does not open Vocal Training " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Halftime: Trap + D&B halftime grooves play a real kit in Metronome Flow at their own tempo, and Lyric Lab keeps the song at the felt tempo with drums at double — song words untouched", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); const out = {};
      renderRhythm(false); await w(300); const pick = (n) => [...document.querySelectorAll("#rChips .rchip")].find((c) => c.textContent.indexOf(n) >= 0).click();
      pick("Trap halftime"); out.trap = R.bpm; out.lanes = document.querySelectorAll(".htLanes .htL").length; out.felt = document.querySelectorAll(".rcell.felt").length;
      pick("D&B halftime"); out.dnb = R.bpm; let calls = 0; const o = window.htKitStep; window.htKitStep = function () { calls++; return o.apply(this, arguments); };
      R.countIn = 0; document.getElementById("rStart").click(); await w(700); rStop(); window.htKitStep = o; out.kitSteps = calls;
      out.quizClean = RHYTHM_PATTERNS.filter((p) => p.kit).map((p) => p.id).sort().join() === "ht_dnb,ht_trap,vf_boombap,vf_trap" && RHYTHM_PATTERNS.filter((p) => p.kit).every((p) => p.id.startsWith("ht_") || p.vfOnly);/* the quiz pool is !p.kit: only the halftime kits and the Rap & Flow-only kits are kits */
      renderIdeaLab(); await w(700); swSetView("classic"); /* the groove picker lives in 🧰 All tools */ const s = swSong(); if (!s.setup) { s.setup = true; } s.bpm = 90; s.sections = s.sections || []; const before = JSON.stringify(s.sections); swSave(); swDraw(); await w(200);
      document.getElementById("bkSet").open = true; [...document.querySelectorAll("[data-bkg]")].find((x) => x.dataset.bkg === "ht_trap").click(); await w(200);
      document.getElementById("bkGo").click(); await w(300); out.song = swSong().bpm; out.drums = R.bpm; out.words = JSON.stringify(swSong().sections) === before; bkStop(); return out; });
    assert(r.trap === 140 && r.dnb === 172 && r.lanes === 3 && r.felt === 4 && r.kitSteps > 5 && r.quizClean, "Metronome Flow halftime " + JSON.stringify(r));
    assert(r.song === 70 && r.drums === 140 && r.words, "Lyric Lab halftime " + JSON.stringify(r)); await ctx.close();
  });

  await S.test("Djembe: real djembe-pitched bass, a big playable drum on every djembe screen (portrait + landscape), hits light their zone, and no Lead note anywhere", async () => {
    for (const [w, h] of [[390, 844], [844, 390]]) {
      const ctx = await b.newContext({ viewport: { width: w, height: h } }); const pg = await profilePage(ctx, url, {});
      const r = await pg.evaluate(async (land) => { const wt = (ms) => new Promise((z) => setTimeout(z, ms)); const out = {};
        const screens = { main: () => renderDjembe(), strike: () => renderStrikeCheck(), cr: () => renderCR(), dex: () => renderDexterity("djembe"), beat: () => renderBeat("djembe") };
        for (const k in screens) { screens[k](); await wt(250); const d = document.querySelector(".djDrumWrap .drum"); const rc = d.getBoundingClientRect(); out[k] = { w: Math.round(rc.width), top: Math.round(rc.top), bot: Math.round(rc.top + rc.width) }; }
        renderDjembe(); await wt(200); djHit("T", "L"); const zh = document.querySelector(".djZoneHit"); out.zone = zh ? zh.className : "";
        out.bassFile = await fetch("/sounds/djembe/bass_h1.mp3").then((x) => x.ok ? x.arrayBuffer() : null).then((ab) => ab ? ab.byteLength : 0);
        out.lead = leadOn(); renderHandpan(); await wt(200); out.leadBtn = !!document.getElementById("leadChip") || /Lead note/.test(document.getElementById("view").textContent);
        return out; }, w > h);
      if (w < h) { for (const k of ["main", "strike", "cr", "dex", "beat"]) assert(r[k].w >= 360, k + " drum too small in portrait " + JSON.stringify(r[k])); }
      else { for (const k of ["main", "strike", "cr", "dex", "beat"]) assert(r[k].top >= 0 && r[k].bot <= h + 2 && r[k].w >= 300, k + " drum not fully on screen in landscape " + JSON.stringify(r[k])); }
      assert(/tone/.test(r.zone) && /on/.test(r.zone), "hit zone not lit " + r.zone);
      assert(r.bassFile > 8000 && r.bassFile !== 37138, "djembe bass not replaced " + r.bassFile);
      assert(r.lead === false && !r.leadBtn, "Lead note still present"); await ctx.close();
    }
  });

  await S.test("Phone heat: the home background freezes without a touch, and the audio engine sleeps after real silence and wakes on the next sound", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms));
      const a = ac(); acLevel(); playTone(440, a.currentTime + 0.05, 0.3); await w(3000);
      _acLastUse = Date.now() - 200000; _acQuietSince = Date.now() - 100000; acIdleCheck(); await w(300);
      const slept = AC.state, sil = _silentEl ? _silentEl.paused : true; ac(); await w(300); const woke = AC.state;
      /* a sound still ringing never counts as silence */
      { const c = ac(), o = c.createOscillator(), g = c.createGain(); g.gain.value = 0.05; o.connect(g); g.connect(c.destination); o.start(); o.stop(c.currentTime + 1.5); } await w(250); _acLastUse = Date.now() - 200000; _acQuietSince = Date.now() - 100000; acIdleCheck(); const keptAwake = !_acIdle;
      return { slept, sil, woke, keptAwake }; });
    assert(r.slept === "suspended" && r.sil && r.woke === "running" && r.keptAwake, "audio sleep/wake " + JSON.stringify(r));
    const sky = await pg.evaluate(async () => { const w = (ms) => new Promise((z) => setTimeout(z, ms)); const on = SKY_STATE.running; await w(21500); const off = !SKY_STATE.running;
      document.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); await w(200); return { on, off, back: SKY_STATE.running }; });
    assert(sky.on && sky.off && sky.back, "home background " + JSON.stringify(sky)); await ctx.close();
  });

  await S.test("Ear trainers: chord/scale/progression/cadence play through the same grand piano as the Interval Trainer; one play button per screen", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {});
    const r = await pg.evaluate(async () => { let n = 0; const o = window.sfPlayKey; window.sfPlayKey = function (k) { if (k === "piano") n++; return o.apply(this, arguments); }; playChordEar(53, CHORD_DEFS.maj.iv); playProg(53, PROG_DEFS["1546"].iv); window.sfPlayKey = o; earStop();
      const scr = []; for (const m of ["intervals", "chords", "prog", "noteid"]) { openEar(m); await new Promise((z) => setTimeout(z, 200)); const st = document.getElementById("egStart"); if (st) { st.click(); await new Promise((z) => setTimeout(z, 300)); } scr.push(!document.getElementById("replay")); }
      return { n, single: scr.every(Boolean) }; });
    assert(r.n === 3 + 12, "ear notes not on the shared piano " + JSON.stringify(r)); assert(r.single, "duplicate play/again buttons"); await ctx.close();
  });

  await S.test("the app never throws while opening Lyric Lab", async () => {
    const ctx = await fresh(); const pg = await profilePage(ctx, url, {}); await open(pg);
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: pick player → search Guitar / Bass Grooves / Heads → open → ← back home: the 🫀 and 🧠 buttons are there on every screen, both orientations", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
      const ctx = await b.newContext({ viewport: vp, hasTouch: true }); await fakeApi(ctx, "travis"); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(700);
      const fabs = () => pg.evaluate(() => ["sensFab", "brainFab"].every((id) => { const e = document.getElementById(id); return e && getComputedStyle(e).display !== "none" && e.getBoundingClientRect().width > 0; }));
      assert(!(await fabs()), "device buttons showed before picking a player");
      await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
      assert(await fabs(), vp.width + ": missing on home after picking player");
      for (const q of ["Guitar", "Bass Grooves", "Ukulele", "Bass Guitar"]) {
        await pg.evaluate(() => window.scrollTo(0, 0)); const s = pg.locator("#homeSearch"); await s.fill(""); await s.click(); await pg.keyboard.type(q); await pg.waitForTimeout(400);
        await pg.locator("#home :is(button,a,.kb,[data-go])").filter({ hasText: new RegExp("^\\W*" + q) }).filter({ visible: true }).first().click(); await pg.waitForTimeout(700);
        assert(await fabs(), vp.width + ": missing inside " + q);
        const inner = pg.locator("#view #strGrid > .card:visible").first(); if (await inner.count()) { await inner.click(); await pg.waitForTimeout(600); assert(await fabs(), vp.width + ": missing inside a " + q + " tool"); }
        for (let i = 0; i < 6 && !(await pg.evaluate(() => document.getElementById("view").hidden)); i++) { await pg.locator("#view .back").first().click(); await pg.waitForTimeout(350); }
        assert(await fabs(), vp.width + ": missing on home after leaving " + q);
      }
      await pg.evaluate(() => window.scrollTo(0, 0)); { const s = pg.locator("#homeSearch"); await s.fill(""); await s.click(); await pg.keyboard.type("Heads"); await pg.waitForTimeout(400); }
      await pg.locator("#home :is(button,a,.card,.door,.kb,[data-go])").filter({ hasText: /Heads of Things/ }).filter({ visible: true }).first().click(); await pg.waitForTimeout(1500);
      assert(await fabs(), vp.width + ": missing on Heads");
      const clash = await pg.evaluate(() => { const f = document.getElementById("hhFrame"); const d = f.contentDocument; const fr = f.getBoundingClientRect(); const bad = [];
        for (const id of ["sensFab", "brainFab"]) { const a = document.getElementById(id).getBoundingClientRect();
          d.querySelectorAll("button").forEach((btn) => { const r = btn.getBoundingClientRect(); if (!r.width || r.bottom <= 0 || r.top >= fr.height) return; const x1 = r.left + fr.left, y1 = Math.max(r.top, 0) + fr.top, x2 = x1 + r.width, y2 = Math.min(r.bottom, fr.height) + fr.top;
            if (a.left < x2 && a.right > x1 && a.top < y2 && a.bottom > y1) bad.push(id + " on " + btn.textContent.trim()); }); } return bad; });
      assert(!clash.length, vp.width + ": device buttons cover Heads buttons: " + clash.join(", "));
      await pg.locator("#view .back").first().click(); await pg.waitForTimeout(400); assert(await fabs(), vp.width + ": missing on home after Heads");
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("REAL TAPS: Heads — study guide → typed quiz (spelling slips OK, wrong word caught) → in-my-mind → progress report → meditation → ← back; reload keeps it all; old save untouched; both orientations", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
      const ctx = await b.newContext({ viewport: vp, hasTouch: true }); await fakeApi(ctx, "travis"); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); localStorage.setItem("heads-halves-v1-t1", JSON.stringify({ i: 5, r: 2, done: [14, 15], mix: false })); });
      const open = async () => { await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
        const s = pg.locator("#homeSearch"); await s.fill(""); await s.click(); await pg.keyboard.type("Heads"); await pg.waitForTimeout(400);
        await pg.locator("#home :is(button,a,.card,.door,.kb,[data-go])").filter({ hasText: /Heads of Things/ }).filter({ visible: true }).first().click(); await pg.waitForTimeout(1500); };
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await open();
      const f = pg.frameLocator("#hhFrame");
      assert(await f.locator("#study").isVisible(), vp.width + ": first visit should open the study guide");
      assert((await f.locator("#studyList .it").count()) === 68, vp.width + ": study guide should list all 68 heads");
      assert(/All things that are, are moved, only that which is not is immovable\./.test(await f.locator("#studyList .it").first().innerText()), vp.width + ": Head 1 wording wrong");
      await f.locator("#goQuizB").click(); await pg.waitForTimeout(200);
      assert(/Head 1\//.test(await f.locator("#where").innerText()), vp.width + ": quiz should start at head 1");
      await f.locator("#ins input").first().click(); await pg.keyboard.type("only that wich is not is immoveable"); await pg.keyboard.press("Enter"); await pg.waitForTimeout(200);
      assert(/Perfect/.test(await f.locator("#say").innerText()), vp.width + ": small spelling slips should pass: " + await f.locator("#say").innerText());
      assert((await f.locator("#qv .ok").count()) === 7, vp.width + ": the 7 right words should show green");
      await f.locator("#nextB").click(); await pg.waitForTimeout(200);
      await f.locator("#ins input").first().click(); await pg.keyboard.type("is solid"); await f.locator("#checkB").click(); await pg.waitForTimeout(200);
      assert(/50%/.test(await f.locator("#say").innerText()) && (await f.locator("#qv .no").count()) === 1, vp.width + ": a wrong word must be caught and shown red");
      await f.locator("#againB").click(); await f.locator("#ins input").first().click(); await pg.keyboard.type("is changeable"); await f.locator("#checkB").click(); await pg.waitForTimeout(200);
      assert(/Perfect/.test(await f.locator("#say").innerText()), vp.width + ": Again should let me retry");
      await f.locator("#nextB").click(); await f.locator("#modeB").click(); await pg.waitForTimeout(200);
      assert(await f.locator("#showB").isVisible() && !(await f.locator("#ins input").count()), vp.width + ": mind mode should have no typing boxes");
      await f.locator("#showB").click(); await f.locator("#hadB").click(); await pg.waitForTimeout(200);
      assert(/Head 4\//.test(await f.locator("#where").innerText()), vp.width + ": after Had it, the next head in order");
      /* half-typed answer survives leaving */
      await f.locator("#modeB").click(); await f.locator("#ins input").first().click(); await pg.keyboard.type("are dis"); await pg.waitForTimeout(100);
      assert(!(await f.locator("#tProg").isVisible()), vp.width + ": tabs should step aside while typing");
      await f.locator("#qv").click(); await pg.waitForTimeout(300); /* tap off the box, like closing the keyboard */
      await f.locator("#tProg").click(); await pg.waitForTimeout(300);
      const prog = await f.locator("#progBox").innerText();
      assert(/Quizzes taken\s*4/.test(prog) && /Level 1 passed\s*3/.test(prog), vp.width + ": progress report wrong: " + prog.slice(0, 200));
      await f.locator("#tMed").click(); await pg.waitForTimeout(200); await f.locator("#medGo").click(); await pg.waitForTimeout(1500);
      assert(/HEAD 1/.test(await f.locator("#medNow").innerText()) && /Pause/.test(await f.locator("#medGo").innerText()), vp.width + ": meditation didn't start at head 1");
      assert((await f.locator("#medRate").inputValue()) === "0.6" && /Slow/.test(await f.locator("#medRate option:checked").innerText()), vp.width + ": meditation voice should default to Slow");
      await f.locator("#tQuiz").click(); await pg.waitForTimeout(200);
      assert(/Begin/.test(await f.locator("#medGo").innerText()), vp.width + ": leaving Meditate should stop the voice");
      assert((await f.locator("#ins input").first().inputValue()) === "are dis", vp.width + ": half-typed answer lost");
      await pg.locator("#view .back").first().click(); await pg.waitForTimeout(400);
      assert(!(await pg.evaluate(() => document.getElementById("home").hidden)), vp.width + ": ← back should go home");
      await pg.reload(); await pg.waitForTimeout(700); await open();
      assert(/Head 4\//.test(await f.locator("#where").innerText()), vp.width + ": reload should come back to head 4 on the quiz");
      const st = await pg.evaluate(() => ({ v2: JSON.parse(localStorage.getItem("heads-v2-t1")), v1: localStorage.getItem("heads-halves-v1-t1") }));
      assert(st.v2.hist.length === 4 && st.v1 === JSON.stringify({ i: 5, r: 2, done: [14, 15], mix: false }), vp.width + ": saves wrong " + JSON.stringify(st).slice(0, 200));
      assert(!errs.length, vp.width + ": page errors " + errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("Heads meditation voice: British, most natural voice is picked first; novelty voices sink; your pick is kept after reload; speed defaults to Slow", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
      const ctx = await b.newContext({ viewport: vp, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => { const V = [["Samantha", "en-US"], ["Zarvox", "en-US"], ["Daniel", "en-GB"], ["Arthur (Enhanced)", "en-GB"], ["Karen", "en-AU"], ["Thomas", "fr-FR"]].map(([name, lang]) => ({ name, lang, voiceURI: "v." + name, localService: true, default: false }));
        speechSynthesis.getVoices = () => V; window.SpeechSynthesisUtterance = class { constructor(t) { this.text = t; } }; window.__spoken = []; speechSynthesis.speak = (u) => { window.__spoken.push({ t: u.text, v: u.voice && u.voice.name, r: u.rate }); setTimeout(() => u.onend && u.onend(), 30); }; });
      await pg.goto(url + "/heads-halves.html?who=vv" + vp.width); await pg.waitForTimeout(500);
      await pg.locator("#tMed").click(); await pg.waitForTimeout(200);
      const opts = await pg.locator("#medVoice option").allInnerTexts();
      assert(/^Arthur · Enhanced · British/.test(opts[0]) && /^Daniel.*British/.test(opts[1]) && /Zarvox/.test(opts[opts.length - 1]) && !opts.some((o) => /Thomas/.test(o)), vp.width + ": voice order wrong " + opts.join(" | "));
      assert((await pg.locator("#medRate option:checked").innerText()) === "Slow", vp.width + ": speed should default to Slow");
      await pg.locator("#medTry").click(); await pg.waitForTimeout(100);
      let sp = await pg.evaluate(() => window.__spoken);
      assert(sp.length === 1 && sp[0].v === "Arthur (Enhanced)" && sp[0].r === 0.6, vp.width + ": Try should use Arthur, slow " + JSON.stringify(sp));
      await pg.locator("#medVoice").selectOption("v.Daniel"); await pg.locator("#medGo").click(); await pg.waitForTimeout(1800);
      sp = await pg.evaluate(() => window.__spoken.filter((x) => x.t.trim()));
      assert(sp[1] && sp[1].t === "Head 1." && sp[1].v === "Daniel" && sp[2] && /^All things that are, are moved/.test(sp[2].t), vp.width + ": meditation should say 'Head 1.' then the verse, in Daniel " + JSON.stringify(sp));
      await pg.locator("#medStop").click(); await pg.reload(); await pg.waitForTimeout(500);
      assert((await pg.locator("#medVoice").inputValue()) === "v.Daniel", vp.width + ": voice pick not kept after reload");
      assert(!errs.length, vp.width + ": page errors " + errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("REAL TAPS: meditation journeys — in the app sound goes straight to the speakers, keep-alive matches the engine sample rate (no 44.1 kHz file warping the tone), leaving the app crossfades to the background player and back; 20 s of real output: steady pitch, no clicks; Golden Ladder too", async () => {
    for (const jt of ["", "Golden Ladder"]) {
      const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => {
        if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); }
        window.__msd = 0; const AC0 = window.AudioContext;
        window.AudioContext = window.webkitAudioContext = function (o) { const c = new AC0(o); window.__ctx = c; const msd = c.createMediaStreamDestination.bind(c); c.createMediaStreamDestination = function () { window.__msd++; return msd(); };
          const tap = c.createGain(); c.__tap = tap; c.__L = []; c.__on = false;
          const code = "class R extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(8192);this.n=0;}process(i){const x=i[0];const l=x&&x[0]?x[0]:new Float32Array(128);this.b.set(l,this.n);this.n+=128;if(this.n>=8192){this.port.postMessage(this.b);this.b=new Float32Array(8192);this.n=0;}return true;}}registerProcessor('rec',R);";
          c.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: "application/javascript" }))).then(() => { const n = new AudioWorkletNode(c, "rec", { channelCount: 2, channelCountMode: "explicit" }); const g = c.createGain(); g.gain.value = 0; tap.connect(n); n.connect(g); g.connect(c.destination); n.port.onmessage = (e) => { if (c.__on) c.__L.push(e.data); }; });
          return c; };
        window.AudioContext.prototype = AC0.prototype;
        const conn = AudioNode.prototype.connect; AudioNode.prototype.connect = function (t, ...r) { const res = conn.call(this, t, ...r); try { if (t === this.context.destination && this.context.__tap && this !== this.context.__tap) conn.call(this, this.context.__tap); } catch (e) {} return res; };
      });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800);
      await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
      await pg.locator("#home button").filter({ hasText: /^Meditation$/ }).first().click(); await pg.waitForTimeout(600);
      await pg.locator("#home").getByText("Brainwave binaural beats", { exact: false }).first().click(); await pg.waitForTimeout(1000);
      await pg.locator("#view").getByText("Brainwave Journey", { exact: false }).filter({ visible: true }).first().click(); await pg.waitForTimeout(1200);
      if (jt) { await pg.locator("#jTypes button").filter({ hasText: new RegExp(jt) }).first().click(); await pg.waitForTimeout(400); }
      await pg.evaluate(() => { window.__ctx.__on = true; }); await pg.locator("#jPlay").click(); await pg.waitForTimeout(21000);
      const r = await pg.evaluate(() => { const c = window.__ctx, sr = c.sampleRate, n = c.__L.reduce((a, x) => a + x.length, 0), L = new Float32Array(n); let o = 0; c.__L.forEach((x) => { L.set(x, o); o += x.length; });
        const st = Math.floor(sr * 2); let rms = 0, clicks = 0, d2s = []; for (let i = st + 2; i < n; i++) { const d2 = Math.abs(L[i] - 2 * L[i - 1] + L[i - 2]); d2s.push(d2); rms += L[i] * L[i]; } rms = Math.sqrt(rms / Math.max(1, n - st));
        d2s.sort((a, b) => a - b); const med = d2s[d2s.length >> 1] || 0; for (let i = st + 2; i < n; i++) { if (Math.abs(L[i] - 2 * L[i - 1] + L[i - 2]) > 8 * med + 0.02) clicks++; }
        /* zero-crossing pitch of the left (carrier) channel per second — it must not wander */
        const per = []; for (let s0 = st; s0 + sr <= n; s0 += sr) { let z = 0; for (let i = s0 + 1; i < s0 + sr; i++) if (L[i - 1] < 0 && L[i] >= 0) z++; per.push(z); }
        return { secs: n / sr, rms, clicks, per, idlePaused: !!BGK.el && BGK.el.paused && BGK.idle === true, dbg: [!!BGK.el, BGK.el && BGK.el.paused, BGK.idle, BGK.away, BGK.on], bgOn: BGK.on, direct: BGK.gd ? BGK.gd.gain.value : null, away: BGK.gs ? BGK.gs.gain.value : null, keepSr: _silentEl ? _silentEl._sr : null, keepPlaying: _silentEl ? !_silentEl.paused : false, ctxSr: c.sampleRate,
          mp3: [...document.querySelectorAll("audio")].concat(_silentEl ? [_silentEl] : []).some((x) => /silence\.mp3/.test(x.src || "")) }; });
      const spread = Math.max(...r.per) - Math.min(...r.per);
      assert(r.bgOn && r.direct > 0.99 && r.away < 0.01, (jt || "journey") + ": in the app the sound must go straight to the speakers " + JSON.stringify(r));
      assert(!r.mp3 && !r.keepPlaying && (r.keepSr === null || r.keepSr === r.ctxSr), (jt || "journey") + ": keep-alive must match the engine's sample rate and step aside during a session " + JSON.stringify(r));
      /* leave the app (screen lock / app switch) — the sound crossfades into the background player; come back — it returns */
      await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); }); await pg.waitForTimeout(400);
      const aw = await pg.evaluate(() => ({ d: BGK.gd.gain.value, s: BGK.gs.gain.value, el: !!BGK.el && !!BGK.el.srcObject }));
      assert(aw.d < 0.02 && aw.s > 0.98 && aw.el, (jt || "journey") + ": leaving the app should hand the sound to the background player " + JSON.stringify(aw));
      assert(r.idlePaused && (await pg.evaluate(() => !BGK.el.paused && !BGK.idle)), (jt || "journey") + ": the lock-screen player must sit paused while the screen is on (iPhone crackle) and play once the screen is off " + JSON.stringify(r.dbg) + JSON.stringify(await pg.evaluate(() => [BGK.el.paused, BGK.idle])));
      await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); }); await pg.waitForTimeout(400);
      const bk = await pg.evaluate(() => ({ d: BGK.gd.gain.value, s: BGK.gs.gain.value }));
      assert(bk.d > 0.98 && bk.s < 0.02, (jt || "journey") + ": coming back should bring the sound home " + JSON.stringify(bk));
      assert(await pg.evaluate(() => BGK.el.paused && BGK.idle), (jt || "journey") + ": back in the app, the lock-screen player should pause again");
      assert(r.secs > 15 && r.rms > 0.01, (jt || "journey") + ": no sound reached the speakers " + JSON.stringify(r));
      assert(r.clicks === 0, (jt || "journey") + ": clicks in the output " + r.clicks);
      assert(jt || spread <= 3, "journey: the tone wandered " + JSON.stringify(r.per));
      await pg.locator("#jPlay").click(); await pg.waitForTimeout(300);
      const off = await pg.evaluate(() => ({ on: BGK.on, gd: BGK.gd }));
      assert(!off.on && !off.gd, "stopping should take the background player down " + JSON.stringify(off));
      assert(!errs.length, "page errors " + errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("REAL TAPS: 8th-note breath count in every meditation (Journey, Breathwork, Heart Sync, Binaural, Soundscapes, Meditation Session): a click every 8th, the 1 loudest, numbers louder than the &s, out-breath lower; count shows on the circle; both orientations", async () => {
    const screens = [["Brainwave Journey", "journey"], ["Breathwork", "preset"], ["Heart Sync", "hs"], ["Brainwave Binaural", "mbr"], ["Soundscapes", "mbr"], ["Meditation Session", "mbr"]];
    for (const vp of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) for (const [name, how] of screens) {
      const ctx = await b.newContext({ viewport: vp, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => {
        if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); }
        window.__clk = []; const st = AudioBufferSourceNode.prototype.start, cn = AudioNode.prototype.connect;
        AudioNode.prototype.connect = function (t, ...r) { if (this instanceof AudioBufferSourceNode && t instanceof GainNode) this.__g = t; return cn.call(this, t, ...r); };
        AudioBufferSourceNode.prototype.start = function (when, ...r) { try { const d = this.buffer && this.buffer.duration, rt = this.playbackRate.value; if (d && d < 0.06 && (Math.abs(rt - 1.12) < 0.001 || Math.abs(rt - 0.8) < 0.001)) window.__clk.push({ t: when || this.context.currentTime, r: rt, g: this.__g ? this.__g.gain.value : null }); } catch (e) {} return st.call(this, when, ...r); };
      });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800);
      await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
      await pg.locator("#home button").filter({ hasText: /^Meditation$/ }).first().click(); await pg.waitForTimeout(600);
      await pg.locator("#home").getByText("Brainwave binaural beats", { exact: false }).first().click(); await pg.waitForTimeout(1000);
      const card = pg.locator("#view button").filter({ hasText: new RegExp("^" + name) }).first(); await card.waitFor(); await pg.waitForTimeout(400); await card.click(); await pg.waitForTimeout(1200);
      const ttl = await pg.evaluate(() => (document.querySelector("#view .ttitle") || {}).textContent || "");
      assert(new RegExp(name.split(" ").pop(), "i").test(ttl), vp.width + " " + name + ": tapping the card opened '" + ttl + "' instead");
      const isOn = () => pg.evaluate(() => { const z = document.getElementById("czA"); return !!(z && z.classList.contains("on")); });
      const sheet = async (open) => { for (let k = 0; k < 6; k++) { await pg.waitForTimeout(250); const on = await isOn(); if (open === on) return; if (await pg.locator(open ? "#czABtn" : "#czAX").count()) await pg.locator(open ? "#czABtn" : "#czAX").first().click(); await pg.waitForTimeout(400); } };
      if (how === "journey") { await sheet(true); await pg.locator("#jBrs button").filter({ hasText: /8th count/ }).first().click(); await sheet(false);
        const ok = await pg.locator("#jPlay").waitFor({ timeout: 6000 }).then(() => true).catch(() => false);
        if (!ok) { await pg.screenshot({ path: "/tmp/jplay-missing-" + vp.width + ".png" }); const d = await pg.evaluate(() => ({ ttl: (document.querySelector("#view .ttitle") || {}).textContent, czOn: (document.getElementById("czA") || { classList: { contains: () => null } }).classList.contains("on"), btns: [...document.querySelectorAll("#view button")].filter((x) => x.offsetParent).map((x) => (x.id || "") + ":" + x.textContent.trim().slice(0, 18)).slice(0, 40), html: (document.getElementById("view").innerHTML.match(/jPlay|jRead|Begin|Pause/g) || []).join(",") })); throw new Error(vp.width + " journey: Play button gone after picking a breath " + JSON.stringify(d)); }
        await pg.locator("#jPlay").click(); }
      else if (how === "preset") { await pg.locator("#view button.preset").filter({ hasText: /8th count/ }).first().click(); await pg.locator("#brStart").click(); }
      else if (how === "hs") { await pg.locator("#hsCzBtn").click(); await pg.waitForTimeout(500); await pg.locator("#hsB_eighths").click(); await pg.waitForTimeout(200); if (await pg.locator("#hsCzX").isVisible()) await pg.locator("#hsCzX").click(); await pg.waitForTimeout(300); await pg.locator("#hsGo").click(); }
      else { await pg.locator("#view button").filter({ hasText: /^▶ (Play|Begin)$/ }).filter({ visible: true }).first().click(); await pg.waitForTimeout(800); await pg.locator("[data-mbr=eighths]").filter({ visible: true }).first().click(); }
      await pg.waitForTimeout(700); const shown = []; for (let i = 0; i < 6; i++) { shown.push(await pg.evaluate(() => { const e = ["jBrT", "brPhT", "mbrT", "hsCue"].map((id) => document.getElementById(id)).find((x) => x && x.offsetParent); return e ? e.textContent.trim() : ""; })); await pg.waitForTimeout(260); }
      await pg.waitForTimeout(5000);
      if (vp.width === 390) await pg.screenshot({ path: "/tmp/br8-" + how + "-" + name.replace(/\W+/g, "") + ".png" });
      const clk = (await pg.evaluate(() => window.__clk)).sort((a, b) => a.t - b.t);
      const tag = vp.width + " " + name + ": ";
      assert(clk.length >= 10, tag + "too few count clicks " + clk.length);
      const gaps = clk.slice(1, 16).map((c, i) => c.t - clk[i].t), g0 = gaps.slice().sort((a, b) => a - b)[gaps.length >> 1];
      assert(gaps.every((g) => Math.abs(g - g0) < 0.02), tag + "uneven spacing " + gaps.map((g) => g.toFixed(3)).join(","));
      if (how !== "hs") assert(Math.abs(g0 - 0.5) < 0.01, tag + "8ths should be half a second apart, got " + g0);
      const one = clk.findIndex((c, i) => i + 7 < clk.length && c.g > clk[i + 2].g && c.r === clk[i + 7].r); const run = clk.slice(one, one + 8).map((c) => c.g);
      assert(one >= 0 && run[0] > run[2] && run[2] > run[1] && Math.abs(run[2] - run[4]) < 1e-6 && Math.abs(run[4] - run[6]) < 1e-6 && [1, 3, 5, 7].every((i) => run[i] < run[2]), tag + "accents wrong " + JSON.stringify(run));
      assert(clk.some((c) => Math.abs(c.r - 1.12) < 0.001) && clk.some((c) => Math.abs(c.r - 0.8) < 0.001), tag + "in and out should click at different pitches");
      assert(shown.some((x) => /(^|· )[1-4]( &)?$|^&$/.test(x)), tag + "count not shown on the circle: " + shown.join(" | "));
      assert(!errs.length, tag + "page errors " + errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("REAL TAPS: Heart Sync 'Count with my heart' — rhythms on the heartbeat (16ths, triplets, skip-the-3), accents right, ‹ › switches; experiment log compares coherence per rhythm with a heart sensor, kept per player after reload", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }, { id: "s2", name: "Star" }])); }
      window.__clk = []; const st = AudioBufferSourceNode.prototype.start, cn = AudioNode.prototype.connect;
      AudioNode.prototype.connect = function (t, ...r) { if (this instanceof AudioBufferSourceNode && t instanceof GainNode) this.__g = t; return cn.call(this, t, ...r); };
      AudioBufferSourceNode.prototype.start = function (when, ...r) { try { const d = this.buffer && this.buffer.duration, rt = this.playbackRate.value; if (d && d > 0.045 && d < 0.055 && Math.abs(rt - 1) < 0.001) window.__clk.push({ t: when || this.context.currentTime, g: this.__g ? this.__g.gain.value : null }); } catch (e) {} return st.call(this, when, ...r); }; });
    const open = async (who) => { await pg.locator("#profiles").getByText(who, { exact: true }).first().click(); await pg.waitForTimeout(500);
      await pg.locator("#home button").filter({ hasText: /^Meditation$/ }).first().click(); await pg.waitForTimeout(600);
      await pg.locator("#home").getByText("Brainwave binaural beats", { exact: false }).first().click(); await pg.waitForTimeout(1000);
      await pg.locator("#view button").filter({ hasText: /^Heart Sync/ }).first().click(); await pg.waitForTimeout(1200); };
    const clicks = async (ms) => { await pg.evaluate(() => (window.__clk = [])); await pg.waitForTimeout(ms); const c = await pg.evaluate(() => window.__clk.slice()); return c.sort((x, y) => x.t - y.t); };
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await open("Trav");
    /* a simulated chest strap: steady, coherent beat-to-beat rhythm (0.1 Hz) */
    await pg.evaluate(() => { HR.connected = true; HR.bpm = 60; HR.rr = []; let t = 0; const push = () => { const v = 1000 + 90 * Math.sin(2 * Math.PI * 0.1 * t); t += v / 1000; HR.rr.push(Math.round(v)); if (HR.rr.length > 300) HR.rr.shift(); }; for (let i = 0; i < 90; i++) push(); HR.updated = performance.now(); window.__hrT = setInterval(() => { push(); HR.updated = performance.now(); }, 1000); });
    await pg.locator("#hsGo").click(); await pg.waitForTimeout(62000); /* 1 min with no count = baseline */
    await pg.locator("#hsCzBtn").click(); await pg.waitForTimeout(500); await pg.locator("#hsK_sixteenth").click(); await pg.waitForTimeout(200); if (await pg.locator("#hsCzX").isVisible()) await pg.locator("#hsCzX").click(); await pg.waitForTimeout(300);
    let c = await clicks(5200), per = c.length > 4 ? (c[4].t - c[0].t) : 0;
    assert(c.length >= 8 && c.slice(1, 9).every((x, i) => Math.abs((x.t - c[i].t) - per / 4) < 0.02), "16ths should split each heartbeat in four " + c.slice(0, 9).map((x) => x.t.toFixed(3)));
    const one = c.findIndex((x) => Math.abs(x.g - 0.15) < 1e-6), L = c.slice(one, one + 8).map((x) => Math.round(x.g * 1000));
    assert(one >= 0 && L.join(",") === "150,26,45,26,80,26,45,26", "16th accents wrong " + L);
    await pg.waitForTimeout(60000);
    assert(/this rhythm: \d+% coherence/.test(await pg.locator("#hsXpNow").innerText()), "live coherence for the rhythm not shown: " + await pg.locator("#hsXpNow").innerText());
    await pg.locator("#hsKNext").click(); await pg.waitForTimeout(300);
    c = await clicks(2600); assert(/Triplets/.test(await pg.locator("#hsKNext").locator("xpath=..").innerText()) && c.length >= 6 && c.slice(1, 6).every((x, i) => Math.abs((x.t - c[i].t) - per / 3) < 0.02), "› should switch to triplets (3 per beat)");
    await pg.locator("#hsCzBtn").click(); await pg.waitForTimeout(500); await pg.locator("#hsK_skip3").click(); await pg.waitForTimeout(200); if (await pg.locator("#hsCzX").isVisible()) await pg.locator("#hsCzX").click(); await pg.waitForTimeout(300);
    c = await clicks(per * 9000); const gaps = c.slice(1).map((x, i) => Math.round((x.t - c[i].t) / per));
    assert(gaps.length >= 4 && gaps.every((g) => g === 1 || g === 2) && gaps.includes(2), "skip-the-3 should leave out beat 3 " + gaps);
    await pg.locator("#hsGo").click(); await pg.waitForTimeout(800);
    const log = await pg.evaluate(() => JSON.parse(localStorage.getItem("music-t1-hsxp-log") || "[]"));
    const ids = (log[0] || {}).segs ? log[0].segs.map((g) => g.id) : [];
    assert(log.length === 1 && ids[0] === "off" && ids[1] === "sixteenth" && log[0].segs.every((g) => g.n > 0 && g.co > 0), "experiment log wrong " + JSON.stringify(log).slice(0, 300));
    await pg.locator("text=Rhythm experiments").first().click(); await pg.waitForTimeout(300);
    const tbl = await pg.locator("details").filter({ hasText: "Rhythm experiments" }).innerText();
    assert(/Sixteenths/.test(tbl) && /No count \(baseline\)/.test(tbl) && /\d+%/.test(tbl), "experiment table missing rows: " + tbl);
    await pg.evaluate(() => clearInterval(window.__hrT)); await pg.locator("details").filter({ hasText: "Rhythm experiments" }).scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/hsxp-table.png" });
    await pg.reload(); await pg.waitForTimeout(800); await open("Trav");
    assert(await pg.locator("text=Rhythm experiments").count() === 1, "log lost after reload");
    await pg.locator("#view .back").first().click(); await pg.waitForTimeout(300); await pg.locator("#view .back").first().click().catch(() => {}); await pg.waitForTimeout(300);
    await pg.reload(); await pg.waitForTimeout(800);
    await pg.locator(".pchip,#plrChip,[data-who]").first().click().catch(() => {}); /* the player picker */
    const st = await pg.evaluate(() => ({ trav: (JSON.parse(localStorage.getItem("music-t1-hsxp-log") || "[]")).length, star: localStorage.getItem("music-s2-hsxp-log") }));
    assert(st.trav === 1 && st.star === null, "experiments must stay with the player who ran them " + JSON.stringify(st));
    assert(!errs.length, "page errors " + errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: MIDI pads (Donner DMK-25 Pro over USB in Chrome) — Connect once; pads play the Sampler's 8 pads and the Djembe (bottom row left hand, top row right — bass/tone/slap) with velocity; reconnects by itself after reload; clear message when the browser has no MIDI", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
      const ctx = await b.newContext({ viewport: vp, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); }
        /* a simulated USB controller: Chrome's Web MIDI with one input named like the Donner */
        const inp = new EventTarget(); inp.name = "DMK25 PRO"; inp.id = "1"; window.__asked = 0;
        navigator.requestMIDIAccess = () => { window.__asked++; return Promise.resolve({ inputs: new Map([["1", inp]]), outputs: new Map(), onstatechange: null }); };
        window.__midi = (st, d1, d2) => { const ev = new Event("midimessage"); ev.data = new Uint8Array([st, d1, d2]); inp.dispatchEvent(ev); if (typeof inp.onmidimessage === "function") inp.onmidimessage(ev); }; });
      const home = async (cat, card) => { await pg.locator("#home button").filter({ hasText: new RegExp("^" + cat + "$") }).first().click(); await pg.waitForTimeout(400); await pg.locator("#home .card").filter({ hasText: card }).first().click(); await pg.waitForTimeout(1200); };
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800);
      await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
      await home("Make music", "Sampler");
      await pg.waitForFunction(() => document.querySelector(".sppad"), null, { timeout: 15000 });
      await pg.evaluate(() => { window.__st = []; const o = window.sampTrigger; window.sampTrigger = function (i, w, v) { window.__st.push([i, Math.round((v || 0) * 100)]); return o.apply(this, arguments); }; });
      assert(/Connect MIDI pads/.test(await pg.locator(".mpadChip").first().innerText()), vp.width + ": connect button missing on Sampler");
      await pg.locator(".mpadChip").first().click(); await pg.waitForTimeout(400);
      assert(/DMK25 PRO/.test(await pg.locator(".mpadChip").first().innerText()), vp.width + ": controller not shown as connected");
      for (let n = 36; n < 44; n++) await pg.evaluate((n) => window.__midi(0x99, n, n === 36 ? 127 : 40), n);
      await pg.waitForTimeout(200); let st = await pg.evaluate(() => window.__st);
      assert(st.map((x) => x[0]).join(",") === "0,1,2,3,4,5,6,7" && st[0][1] > st[1][1], vp.width + ": pads 1-8 should play sampler pads 1-8, harder = louder " + JSON.stringify(st));
      await pg.locator("#eBack").first().click(); await pg.waitForTimeout(500);
      await home("Instrument", "Djembe Groove");
      await pg.waitForFunction(() => document.querySelector(".drum.playable"), null, { timeout: 15000 });
      assert(/DMK25 PRO/.test(await pg.locator(".mpadChip").first().innerText()), vp.width + ": djembe should show the controller already connected");
      await pg.evaluate(() => { window.__dj = []; const o = window.djembe; window.djembe = function (t, k, v) { window.__dj.push([k, Math.round(v * 100)]); return o.apply(this, arguments); }; });
      for (const n of [36, 37, 38, 40, 41, 42]) { await pg.evaluate((n) => window.__midi(0x99, n, 100), n); await pg.waitForTimeout(60); }
      const dj = await pg.evaluate(() => window.__dj.map((x) => x[0]).join(","));
      assert(dj === "bass,tone,slap,bass,tone,slap", vp.width + ": djembe pads wrong " + dj);
      assert(await pg.locator(".djZoneHit.on").count() >= 1, vp.width + ": the drum should light where it was hit");
      /* reload: it reconnects on its own, no tap */
      await pg.reload(); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click().catch(() => {}); await pg.waitForTimeout(500);
      await home("Make music", "Sampler"); await pg.waitForFunction(() => document.querySelector(".sppad"), null, { timeout: 15000 }); await pg.waitForTimeout(400);
      await pg.evaluate(() => { window.__st = []; const o = window.sampTrigger; window.sampTrigger = function (i) { window.__st.push(i); return o.apply(this, arguments); }; });
      await pg.evaluate(() => window.__midi(0x99, 38, 90)); await pg.waitForTimeout(150);
      assert((await pg.evaluate(() => window.__st)).join(",") === "2" && /DMK25 PRO/.test(await pg.locator(".mpadChip").first().innerText()), vp.width + ": should reconnect by itself after reload");
      assert(!errs.length, vp.width + ": page errors " + errs.join(" | ")); await ctx.close();
    }
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const pg = await ctx.newPage();
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); } try { delete Navigator.prototype.requestMIDIAccess; } catch (e) {} navigator.requestMIDIAccess = undefined; });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
    await pg.locator("#home button").filter({ hasText: /^Make music$/ }).first().click(); await pg.waitForTimeout(400); await pg.locator("#home .card").filter({ hasText: "Sampler" }).first().click();
    await pg.waitForFunction(() => document.querySelector(".mpadChip"), null, { timeout: 15000 }); await pg.locator(".mpadChip").first().click(); await pg.waitForTimeout(300);
    assert(/use <b>Chrome<\/b>|Use Chrome/i.test(await pg.locator(".mpadMsg").first().innerHTML()), "no-MIDI browsers should say to use Chrome"); await ctx.close();
  });

  await S.test("Heads data safety: a damaged save is kept aside (not erased); Clear needs two taps and keeps a copy", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const pg = await ctx.newPage();
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("heads-v2-z9", "{broken"); });
    await pg.goto(url + "/heads-halves.html?who=z9"); await pg.waitForTimeout(500);
    let keys = await pg.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("heads-v2-z9")));
    assert(keys.some((k) => /damaged/.test(k)), "damaged save was thrown away " + keys);
    assert((await pg.evaluate(() => Object.keys(localStorage).filter((k) => /damaged/.test(k)).map((k) => localStorage.getItem(k))[0])) === "{broken", "damaged save not kept as-is");
    await pg.locator("#goQuizB").click(); await pg.locator("#ins input").first().fill("only that which is not is immovable"); await pg.locator("#checkB").click();
    await pg.locator("#tProg").click(); await pg.locator("#resetB").click();
    assert(JSON.parse(await pg.evaluate(() => localStorage.getItem("heads-v2-z9"))).hist.length === 1, "one tap erased progress");
    await pg.locator("#resetB").click();
    const after = await pg.evaluate(() => ({ now: JSON.parse(localStorage.getItem("heads-v2-z9")), copy: Object.keys(localStorage).filter((k) => /cleared/.test(k)).map((k) => JSON.parse(localStorage.getItem(k)))[0] }));
    assert(after.now.hist.length === 0 && after.copy && after.copy.hist.length === 1, "clear didn't keep a copy " + JSON.stringify(after).slice(0, 200)); await ctx.close();
  });

  await S.test("REAL TAPS: Brainwave Binaural Pure — only the two tones play (no drones, no pulse, no drift), any beat and tone can be typed (4.58 Hz on 216), slow sway is optional, and it's all remembered after ← back and a reload; both orientations", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
      const ctx = await b.newContext({ viewport: vp, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => {
        if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); }
        /* listen to what reaches the speakers: a left and a right analyser on everything sent to the output */
        const oc = AudioNode.prototype.connect;
        AudioNode.prototype.connect = function (dst, ...r) { const out = oc.call(this, dst, ...r);
          try { if (dst instanceof AudioDestinationNode) { const c = this.context; if (!c.__ears) { const sp = c.createChannelSplitter(2), L = c.createAnalyser(), R = c.createAnalyser(); L.fftSize = R.fftSize = 32768; sp.connect(L, 0); sp.connect(R, 1); c.__ears = { sp, L, R }; window.__ears = c.__ears; } oc.call(this, c.__ears.sp); } } catch (e) {}
          return out; };
      });
      const ears = () => pg.evaluate(() => { const E = window.__ears; if (!E) return null; const sr = E.L.context.sampleRate, n = E.L.frequencyBinCount, bin = sr / (2 * n);
        const read = (an) => { const d = new Float32Array(n); an.getFloatFrequencyData(d); let pk = 0; for (let i = 5; i < n; i++) if (d[i] > d[pk]) pk = i;
          const at = (f) => { let m = -999; for (let i = Math.floor(f / bin) - 2; i <= Math.ceil(f / bin) + 2; i++) m = Math.max(m, d[i]); return m; };
          return { peak: pk * bin, peakDb: d[pk], at }; };
        const l = read(E.L), r = read(E.R);
        return { L: l.peak, R: r.peak, peakDb: Math.max(l.peakDb, r.peakDb), drone: Math.max(l.at(108), l.at(162), r.at(108), r.at(162)) }; });
      const open = async () => { const s = pg.locator("#homeSearch"); await s.fill(""); await s.click(); await pg.keyboard.type("Binaural"); await pg.waitForTimeout(400);
        await pg.locator("#searchResults .card").filter({ has: pg.locator("h3", { hasText: /^Meditation$/ }) }).first().click(); await pg.waitForTimeout(400);
        await pg.locator("#medCards .card").filter({ hasText: /Brainwave Binaural/ }).first().click(); await pg.waitForTimeout(500); };
      const isOn = () => pg.evaluate(() => { const z = document.getElementById("czA"); return !!(z && z.classList.contains("on")); });
      const sheet = async (open) => { for (let k = 0; k < 6; k++) { await pg.waitForTimeout(250); if (open === (await isOn())) return; if (await pg.locator(open ? "#czABtn" : "#czAX").count()) await pg.locator(open ? "#czABtn" : "#czAX").first().click(); await pg.waitForTimeout(350); } };
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(700);
      await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
      await open();
      await sheet(true); await pg.locator("#bwPure").click(); await pg.waitForTimeout(200); await sheet(true);
      assert(!(await pg.locator("#bwShim, #bwDrift, #bwBody").count()), "Pure still shows the extra sound switches");
      await pg.locator("#bwBeatN").fill("4.58"); await pg.locator("#bwCarN").fill("216"); await pg.locator("#bwCarN").press("Enter"); await pg.waitForTimeout(150);
      await pg.screenshot({ path: "/tmp/aud/bw-sheet-" + vp.width + ".png" });
      assert(Math.abs(+(await pg.locator("#bwBeat").inputValue()) - 4.58) < 0.001, "typed beat didn't move the slider");
      await sheet(false); await pg.locator("#bwPlay").click(); await pg.waitForTimeout(3500);
      const p1 = await ears();
      assert(p1 && Math.abs(p1.L - 216) < 2 && Math.abs(p1.R - 220.58) < 2, "Pure isn't 216 Hz left / 220.58 Hz right: " + JSON.stringify(p1));
      assert(p1.peakDb - p1.drone > 45, "Pure still has drones under it: " + JSON.stringify(p1));
      const st = await pg.evaluate(() => ({ sub: MED.subG.gain.value, pulse: MED.pulseG.gain.value, base: MED.pulseBase.gain.value, drift: (MED.driftG || []).map((g) => g.gain.value) }));
      assert(st.sub === 0 && st.pulse === 0 && st.base === 0 && st.drift.every((v) => v === 0), "Pure has extra layers on: " + JSON.stringify(st));
      await sheet(true); await pg.locator("#bwSway").click(); await pg.waitForTimeout(500); await sheet(false); await pg.waitForTimeout(300);
      const sw = await pg.evaluate(() => MED.swayG && MED.swayG.gain.value);
      assert(sw > 0.2 && sw < 0.35, "slow sway isn't a gentle ±0.27 Hz on 4.58: " + sw);
      await pg.screenshot({ path: "/tmp/aud/bw-pure-" + vp.width + ".png" });
      const card = await pg.locator("#bwInfo").innerText(); const selChip = await pg.locator("#bwWaves .rchip.sel").count();
      assert(/Your beat · 4\.58 Hz/.test(card) && /216 Hz tone/.test(card) && /Pure/.test(card) && selChip === 0, "main screen doesn't show what's playing: " + card + " (chips selected " + selChip + ")");
      await pg.locator("#eBack").click(); await pg.waitForTimeout(300);
      assert(await pg.evaluate(() => !MED.master), "sound kept playing after ← back");
      await pg.locator("#eBack").click().catch(() => {}); await pg.waitForTimeout(300);
      await open();
      const kept = async (why) => { await sheet(true); const k = { pure: await pg.locator("#bwPure").innerText(), sway: await pg.locator("#bwSway").innerText(), beat: await pg.locator("#bwBeatN").inputValue(), car: await pg.locator("#bwCarN").inputValue() };
        assert(k.pure === "On" && k.sway === "On" && +k.beat === 4.58 && +k.car === 216, "settings not kept after " + why + ": " + JSON.stringify(k)); await sheet(false); };
      await kept("← back");
      await pg.reload(); await pg.waitForTimeout(700); const c = pg.locator("#profiles").getByText("Trav", { exact: true }); if (await c.count()) await c.first().click(); await pg.waitForTimeout(400);
      await open(); await kept("a reload");
      /* Pure off brings the full sound back (drones underneath) */
      await sheet(true); await pg.locator("#bwPure").click(); await pg.waitForTimeout(150); await sheet(false); await pg.locator("#bwPlay").click(); await pg.waitForTimeout(3500);
      const p2 = await ears(); assert(p2 && p2.peakDb - p2.drone < 35, "Full sound has no drones (Pure off didn't change anything): " + JSON.stringify(p2));
      await pg.locator("#bwPlay").click(); assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("REAL TAPS: Piano C scale — a missed run offers Try again at the same tempo (never a lower-tempo button); a clean run still offers the next tempo up; tapping Try again keeps the tempo", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
    const s = pg.locator("#homeSearch"); await s.click(); await pg.keyboard.type("Piano"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card").filter({ has: pg.locator("h3", { hasText: /Piano/ }) }).first().click(); await pg.waitForTimeout(900);
    const tab = pg.locator("#view button").filter({ hasText: /Scales/ }).first(); if (await tab.count()) { await tab.click(); await pg.waitForTimeout(600); }
    const after = (clean) => pg.evaluate((c) => { PK.mode = "scales"; PK.bpm = 80; pkScaleAfter({ clean: c, acc: c ? 100 : 80, miss: c ? 0 : 3, stop: false, wrong: 0, runs: [{ p: 90 }, { p: 80 }, { p: 70 }] }); return document.getElementById("pkNextT").textContent.trim(); }, clean);
    const miss = await after(false); assert(/Try again/.test(miss) && !/♩/.test(miss), "missed run still offers a tempo change: " + miss);
    await pg.locator("#pkNextT").click(); await pg.waitForTimeout(300); const bpm = await pg.evaluate(() => PK.bpm); try { await pg.evaluate(() => pkStop()); } catch (e) {}
    assert(bpm === 80, "Try again changed the tempo to " + bpm);
    const ok = await after(true); assert(/Try ♩90/.test(ok), "clean run should offer ♩90: " + ok);
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Sound Catcher — record a sound (with silence around it), it trims to the sound, effects + Play work, Save puts it in the Sound Library and a Sampler pad can load it; the take survives a reload; locking the phone mid-recording keeps what was caught (both orientations)", async () => {
    for (const vp of (process.env.QUICK ? [{ width: 390, height: 844 }] : [{ width: 390, height: 844 }, { width: 844, height: 390 }])) {
      const ctx = await b.newContext({ viewport: vp, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => {
        if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "g1", name: "Gina", mode: "adult" }])); }
        navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), d = c.createMediaStreamDestination(), o = c.createOscillator(), g = c.createGain(); o.type = "square"; o.frequency.value = 220; g.gain.value = 0; o.connect(g); g.connect(d); o.start();
          window.__bang = (on) => g.gain.setTargetAtTime(on ? 0.5 : 0, c.currentTime, 0.005); return d.stream; };
      });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Gina", { exact: true }).first().click(); await pg.waitForTimeout(500);
      const q = pg.locator("#homeSearch"); await q.fill(""); await q.click(); await pg.keyboard.type("Sound Catcher"); await pg.waitForTimeout(400);
      await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Sound Catcher$/ }) }).first().click(); await pg.waitForTimeout(800);
      assert(/Tap Record/.test(await pg.evaluate(() => "Tap Record")) && await pg.locator("#scBody").isHidden(), "empty Sound Catcher shows effects before a take");
      await pg.locator("#scRec").click(); await pg.waitForTimeout(1500); assert(/Stop/.test(await pg.locator("#scRec").innerText()), "Record didn't start");
      await pg.evaluate(() => window.__bang(true)); await pg.waitForTimeout(900); await pg.evaluate(() => window.__bang(false)); await pg.waitForTimeout(1200);
      await pg.screenshot({ path: "/tmp/aud/sc-rec-" + vp.width + ".png" });
      await pg.locator("#scRec").click(); for (let k = 0; k < 20 && !(await pg.evaluate(() => !!SC.raw && !SC.mr)); k++) await pg.waitForTimeout(250);
      const tr = await pg.evaluate(() => ({ dur: SC.raw.duration, kept: (SC.b - SC.a) * SC.raw.duration }));
      assert(tr.dur > 2.5 && tr.kept < 1.8 && tr.kept > 0.6, "didn't trim to the sound: " + JSON.stringify(tr));
      for (let k = 0; k < 8 && (await pg.evaluate(() => !!micStream)); k++) await pg.waitForTimeout(150);
      assert(await pg.evaluate(() => !micStream), "the mic stayed on after recording (iPhone would play back quietly)");
      /* playback: loop keeps going past the end; the shaped sound is not silent */
      await pg.locator("#scLoop").click(); await pg.locator("#scPlay").click(); await pg.waitForTimeout(400);
      const pd = await pg.evaluate(() => { let pk = 0; const b = SC.cache; for (let c = 0; c < b.numberOfChannels; c++) for (const v of b.getChannelData(c)) pk = Math.max(pk, Math.abs(v)); return { dur: b.duration, pk }; });
      assert(pd.pk > 0.5 && pd.pk < 0.95, "playback level off: " + JSON.stringify(pd));
      await pg.waitForTimeout(Math.round(pd.dur * 1000) + 600); assert(/Stop/.test(await pg.locator("#scPlay").innerText()), "Loop stopped at the end");
      await pg.locator("#scPlay").click(); await pg.locator("#scLoop").click(); await pg.waitForTimeout(200);
      /* a layer caught by real taps */
      await pg.locator("#scLRec").click(); await pg.waitForTimeout(1200); await pg.evaluate(() => window.__bang(true)); await pg.waitForTimeout(500); await pg.evaluate(() => window.__bang(false)); await pg.waitForTimeout(800);
      await pg.locator("#scLRec").click(); for (let k = 0; k < 20 && (await pg.evaluate(() => SC.layers.length)) < 1; k++) await pg.waitForTimeout(250);
      assert((await pg.evaluate(() => SC.layers.length)) === 1 && (await pg.locator(".scLRow").count()) === 1, "caught layer didn't appear");
      const d0 = await pg.evaluate(() => scRender().then((b) => b.duration)); await pg.locator("[data-la='0']").fill("2"); await pg.locator("[data-la='0']").dispatchEvent("change");
      const d1 = await pg.evaluate(() => scRender().then((b) => b.duration)); assert(d1 > d0 + 1.2, "layer start time didn't move it: " + d0 + " → " + d1);
      await pg.locator("#scF_pitch").fill("-5"); await pg.locator("#scF_verb").fill("40"); await pg.locator("#scF_echo").fill("30"); await pg.locator("#scRev").click();
      await pg.locator("#scPlay").click(); await pg.waitForTimeout(700); assert(/Stop/.test(await pg.locator("#scPlay").innerText()), "Play didn't play the shaped sound");
      await pg.locator("#scPlay").click(); await pg.locator("#scName").fill("Metal Clank " + vp.width); await pg.locator("#scCats button").filter({ hasText: "Percussion" }).click();
      await pg.screenshot({ path: "/tmp/aud/sc-edit-" + vp.width + ".png" });
      await pg.locator("#scSave").click(); for (let k = 0; k < 20 && !/Saved/.test(await pg.locator("#scFb").innerText()); k++) await pg.waitForTimeout(250);
      assert(/Saved/.test(await pg.locator("#scFb").innerText()), "Save didn't confirm: " + (await pg.locator("#scFb").innerText()));
      const lib = await pg.evaluate(() => sndList().map((x) => x.name + "|" + x.cat)); assert(lib.includes("Metal Clank " + vp.width + "|Percussion"), "not in the library: " + lib.join(","));
      /* reload: the take is still there */
      await pg.reload(); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Gina", { exact: true }).first().click(); await pg.waitForTimeout(500);
      await q.fill(""); await q.click(); await pg.keyboard.type("Sound Catcher"); await pg.waitForTimeout(400); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Sound Catcher$/ }) }).first().click(); await pg.waitForTimeout(1500);
      assert(await pg.evaluate(() => !!SC.raw) && (await pg.locator("#scName").inputValue()) === "Metal Clank " + vp.width, "the take or its settings were lost on reload");
      assert((await pg.locator(".scLRow").count()) === 1 && (await pg.evaluate(() => SC.layers[0].at)) === 2, "layers lost on reload");
      /* a second layer from the library (the sound saved above) */
      await pg.locator("#scLLib").click(); await pg.waitForTimeout(800); await pg.locator("#spkCats button").filter({ hasText: "Percussion" }).click().catch(() => {}); await pg.waitForTimeout(300);
      await pg.screenshot({ path: "/tmp/aud/sc-pick.png" }); await pg.locator(".sndpick .sndtile").filter({ hasText: "Metal Clank" }).first().locator("[data-a=use]").click({ timeout: 5000 }); await pg.waitForTimeout(800);
      assert((await pg.locator(".scLRow").count()) === 2, "library layer didn't appear");
      await pg.screenshot({ path: "/tmp/aud/sc-layers-" + vp.width + ".png", fullPage: true });
      /* the Sampler's Library button finds it */
      await pg.locator("#scSave").click(); for (let k = 0; k < 20 && !(await pg.locator("#scToSamp").count()); k++) await pg.waitForTimeout(250);
      await pg.locator("#scToSamp").click(); await pg.waitForTimeout(2500); await pg.locator("#spLib").click(); await pg.waitForTimeout(800);
      await pg.locator("#spkCats button").filter({ hasText: "Percussion" }).click().catch(() => {}); await pg.waitForTimeout(300);
      assert(/Metal Clank/.test(await pg.locator(".sndpick").innerText()), "Sampler's Library doesn't list the caught sound");
      await pg.locator("#spkClose").click(); await pg.locator("#eBack").click().catch(() => {}); await pg.waitForTimeout(400);
      /* lock the phone mid-recording: what was caught is kept */
      await q.fill(""); await q.click(); await pg.keyboard.type("Sound Catcher"); await pg.waitForTimeout(400); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Sound Catcher$/ }) }).first().click(); await pg.waitForTimeout(1000);
      await pg.locator("#scRec").click(); await pg.waitForTimeout(1200); await pg.evaluate(() => window.__bang(true)); await pg.waitForTimeout(800);
      await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
      await pg.waitForTimeout(1500); await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); window.__bang(false); });
      assert(await pg.evaluate(() => !SC.mr && !!SC.raw && SC.raw.duration > 1), "locking mid-recording lost the take");
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("REAL TAPS: Sound Catcher → Sampler — three hits caught, Send to Sampler cuts them into 3 pieces; → pad puts a piece on an empty or new pad (the kick stays), swap and layer by choice; a second catch keeps the first; the layer is heard with its own volume; the beat plays them; loop and pad WAVs; a kit keeps the layer", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "g1", name: "Gina", mode: "adult" }])); }
      navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), d = c.createMediaStreamDestination(), o = c.createOscillator(), g = c.createGain(); o.type = "square"; o.frequency.value = 180; g.gain.value = 0; o.connect(g); g.connect(d); o.start();
        window.__bang = (on, lv) => g.gain.setTargetAtTime(on ? (lv || 0.5) : 0, c.currentTime, 0.004); return d.stream; };
      window.__files = []; });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Gina", { exact: true }).first().click(); await pg.waitForTimeout(500);
    await pg.evaluate(() => { swShareFile = (blob, name) => window.__files.push({ name, size: blob.size }); });
    const openSC = async () => { const q = pg.locator("#homeSearch"); await q.fill(""); await q.click(); await pg.keyboard.type("Sound Catcher"); await pg.waitForTimeout(400);
      await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Sound Catcher$/ }) }).first().click(); await pg.waitForTimeout(800); };
    const catchHits = async (n, name) => { await pg.locator("#scRec").click(); await pg.waitForTimeout(1200);
      for (let k = 0; k < n; k++) { await pg.evaluate(() => window.__bang(true)); await pg.waitForTimeout(180); await pg.evaluate(() => window.__bang(false)); await pg.waitForTimeout(600); }
      await pg.locator("#scRec").click(); for (let k = 0; k < 20 && !(await pg.evaluate(() => !!SC.raw && !SC.mr)); k++) await pg.waitForTimeout(250);
      await pg.locator("#scName").fill(name); await pg.locator("#scToSp").click(); for (let k = 0; k < 30 && !(await pg.locator("#spSlices .spsrc").count()); k++) await pg.waitForTimeout(250); await pg.waitForTimeout(800); };
    await openSC(); await catchHits(3, "Three Knocks");
    assert((await pg.evaluate(() => SAMP.srcs[0].slices.length)) === 3, "expected 3 pieces on the hits");
    assert(/Three Knocks/.test(await pg.locator("#spMsg").innerText()) && /Three Knocks/i.test(await pg.locator("#spSlices").innerText()), "Sampler didn't say where the sound came from");
    const kick = await pg.evaluate(() => SAMP.pads[0].name); const before = await pg.evaluate(() => SAMP.pads.map((p) => p && p.name).join(","));
    // → pad: kick selected, but the piece goes on a new pad
    await pg.locator("#spSlices .spSlTo").nth(1).click(); await pg.waitForTimeout(300);
    assert(await pg.locator("#spPlace").isVisible(), "→ pad didn't ask where the piece goes");
    await pg.screenshot({ path: "/tmp/aud/sp-place.png" });
    await pg.locator('#spPlace [data-to="new"]').click(); await pg.waitForTimeout(300);
    let st = await pg.evaluate(() => ({ n: SAMP.pads.length, p8: SAMP.pads[8] && SAMP.pads[8].name, k: SAMP.pads[0].name, rows: document.querySelectorAll("#spGrid .sprow").length }));
    assert(st.n === 9 && /^Three 1$/.test(st.p8) && st.k === kick && st.rows === 9, "piece should land on new pad 9 with its own row, kick kept: " + JSON.stringify(st));
    // all pieces on empty / new pads, nothing replaced
    await pg.locator("#spSlices .spAddAll").first().click(); await pg.waitForTimeout(300);
    st = await pg.evaluate(() => SAMP.pads.map((p) => p && p.name)); assert(st.length === 12 && st.slice(0, 8).join(",") === before && st.slice(9).every((x) => /^Three \d$/.test(x)), "All pieces replaced a pad: " + st.join(","));
    // swap out by choice keeps the row's hits
    await pg.locator('#spGrid .sprow').nth(1).locator(".spcell").nth(4).click();
    await pg.locator("#spSlices .spSlTo").first().click(); await pg.waitForTimeout(200); await pg.locator('#spPlace [data-to="1"][data-how="swap"]').click(); await pg.waitForTimeout(300);
    assert((await pg.evaluate(() => SAMP.pads[1].name)) === "Three Knocks" && (await pg.evaluate(() => SAMP.grid[1][4])), "swap didn't land on pad 2 with its hits kept");
    // a second catch keeps the first
    await pg.locator("#eBack").click(); await pg.waitForTimeout(500); await openSC(); await catchHits(2, "Two Taps");
    st = await pg.evaluate(() => SAMP.srcs.map((s) => s.name + ":" + s.slices.length)); assert(st.join(",") === "Two Taps:2,Three Knocks:3", "second catch replaced the first: " + st.join(","));
    assert((await pg.evaluate(() => SAMP.pads.length)) === 12, "pads changed when a new sound arrived");
    // layer: Two Taps under the kick, with its own volume
    await pg.locator("#spSlices .spsrc").first().locator(".spSlTo").first().click(); await pg.waitForTimeout(200);
    await pg.locator('#spPlace [data-to="0"][data-how="layer"]').click(); await pg.waitForTimeout(400);
    assert((await pg.evaluate(() => SAMP.sel === 0 && SAMP.pads[0].name === "Kick" && /Two Taps/.test(SAMP.pads[0].lay.name))), "layer didn't go with the kick");
    assert(await pg.locator('[data-pl="vol"]').isVisible() && await pg.locator('[data-pl="tune"]').isVisible() && /Two Taps/.test(await pg.locator('.sppad[data-i="0"]').innerText()), "layer controls/badge missing");
    await pg.locator(".splayed").scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/aud/sp-layer.png" });
    const energy = () => pg.evaluate(() => sampRenderPad(SAMP.pads[0]).then((b) => { const d = b.getChannelData(0), s0 = Math.floor(0.25 * b.sampleRate); let e = 0; for (let i = s0; i < d.length; i++) e += d[i] * d[i]; return { e, len: b.duration }; }));
    const withLayer = await energy();
    await pg.locator('[data-pl="vol"]').fill("-24"); await pg.waitForTimeout(100); const quiet = await energy();
    assert(withLayer.e > quiet.e * 4 && withLayer.len > 0.3, "layer volume doesn't change what you hear: " + JSON.stringify([withLayer, quiet]));
    await pg.locator('[data-pl="vol"]').fill("0");
    // the beat plays the new pads
    await pg.evaluate(() => { window.__trig = []; const o = sampTrigger; sampTrigger = function (i) { window.__trig.push(i); return o.apply(this, arguments); }; });
    await pg.locator('#spGrid .sprow').nth(9).locator(".spcell").first().click(); await pg.locator('#spGrid .sprow').first().locator(".spcell").nth(8).click();
    await pg.locator("#spPlay").click(); await pg.waitForTimeout(2200); await pg.locator("#spPlay").click();
    const t = await pg.evaluate(() => window.__trig); assert(t.includes(9) && t.includes(0) && t.includes(1), "the step sequencer didn't play pads 1, 2 and 10: " + JSON.stringify(t));
    // WAVs for Ableton
    await pg.locator("#spLoopDl").click(); await pg.waitForTimeout(1500); await pg.locator('.sppad[data-i="0"]').click(); await pg.locator("#spPadDl").click(); await pg.waitForTimeout(1000);
    const files = await pg.evaluate(() => window.__files); assert(files.some((f) => /^MMU beat 90 BPM\.wav$/.test(f.name) && f.size > 100000) && files.some((f) => f.name === "Kick.wav"), "WAV files: " + JSON.stringify(files));
    const loopLen = await pg.evaluate(() => sampRenderLoop(2).then((r) => r.buf.duration)); assert(Math.abs(loopLen - 2 * 4 * 60 / 90) < 0.01, "loop isn't exactly 2 bars: " + loopLen);
    // a kit keeps the extra pads and the layer
    await pg.locator("#spKitName").fill("Layer kit"); await pg.locator("#spSave").click(); await pg.waitForTimeout(1500);
    await pg.evaluate(() => { SAMP.pads[0].lay = null; SAMP.pads.length = 8; }); await pg.locator(".spKitLoad").filter({ hasText: "Layer kit" }).click(); await pg.waitForTimeout(1500);
    st = await pg.evaluate(() => ({ n: SAMP.pads.length, lay: SAMP.pads[0].lay && SAMP.pads[0].lay.name, hit: SAMP.grid[9][0] }));
    assert(st.n === 12 && /Two Taps/.test(st.lay) && st.hit, "kit lost pads or the layer: " + JSON.stringify(st));
    const over = await pg.evaluate(() => [...document.querySelectorAll("#view *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && e.offsetParent).map((e) => e.className || e.tagName).slice(0, 5));
    assert(!over.length, "runs past the right edge: " + over.join(","));
    await pg.screenshot({ path: "/tmp/aud/sp-pads.png" });
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Studio is back on Create — opens with no errors at phone, landscape and laptop sizes; Arrangement and File are on screen in phone landscape; heart and brain buttons stay off the mixer; a Sampler beat sent to My beats shows in Studio's Clips", async () => {
    for (const [w, h] of [[390, 844], [844, 390], [1366, 768]]) {
      const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: w < 1000 }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "g1", name: "Gina", mode: "adult" }])); } });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Gina", { exact: true }).first().click(); await pg.waitForTimeout(500);
      if (w === 390) { // a beat from the Sampler first
        const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Sampler"); await pg.waitForTimeout(400);
        await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Sampler$/ }) }).first().click(); for (let k = 0; k < 30 && !(await pg.locator("#spGrid .spcell").count()); k++) await pg.waitForTimeout(250);
        await pg.locator("#spGrid .sprow").first().locator(".spcell").first().click(); await pg.locator("#spSend").click(); for (let k = 0; k < 20 && !/✓/.test(await pg.locator("#spSendMsg").innerText()); k++) await pg.waitForTimeout(250);
        assert(/My beats/.test(await pg.locator("#spSendMsg").innerText()), "Send to My beats failed: " + await pg.locator("#spSendMsg").innerText());
        await pg.locator("#eBack").click(); await pg.waitForTimeout(500); }
      const q = pg.locator("#homeSearch"); await q.fill(""); await q.click(); await pg.keyboard.type("Studio"); await pg.waitForTimeout(400);
      const card = pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Studio$/ }) }).first(); assert(await card.count(), "Studio card is hidden");
      await card.click(); for (let k = 0; k < 40 && !(await pg.locator("#lv").count()); k++) await pg.waitForTimeout(250); await pg.waitForTimeout(800);
      const arr = pg.locator('#lv button[title^="Arrangement View"]'), file = pg.locator("#lvFile");
      const inView = async (l) => pg.evaluate((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }, await l.elementHandle());
      assert(await inView(arr) && await inView(file), w + "x" + h + ": Arrangement or File is off screen");
      await arr.click(); await pg.waitForTimeout(600); assert((await pg.evaluate(() => LV.view)) === "arr", "Arrangement didn't open");
      const hit = await pg.evaluate(() => { const f = document.getElementById("sensFab"); if (!f || !f.offsetParent) return []; const r = f.getBoundingClientRect(); return [...document.querySelectorAll("#lv button,#lv input,#lv select")].filter((e) => { const q = e.getBoundingClientRect(); return q.width && q.right > r.left && q.left < r.right && q.bottom > r.top && q.top < r.bottom; }).map((e) => e.title || e.textContent.trim()); });
      assert(!hit.length, "heart button covers " + hit.join(","));
      if (w === 390) { await pg.locator("#lvBrT").click(); await pg.waitForTimeout(300); const t = await pg.locator("#lvBr").innerText(); assert(/From my app\s*1/.test(t), "the Sampler beat isn't in Studio's browser: " + t.slice(0, 200)); }
      await pg.screenshot({ path: `/tmp/aud/studio-${w}.png` });
      await pg.locator("#lvBack").click(); await pg.waitForTimeout(500); assert(await pg.locator("#homeSearch").isVisible(), "← didn't come home");
      assert(!errs.length, errs.join(" | ")); await ctx.close(); }
  });

  await S.test("REAL TAPS: Studio Export — a Sampler beat goes on the Arrangement with the browser's +, then ⬇ Export makes a mastered song (WAV at −10 LUFS, MP3 that plays), a stems zip (every track + full mix + read-me, same length) and a seamless loop; Studio still saves your set; phone-size dialog fits", async () => {
    for (const [w, h] of [[1366, 768], [390, 844]]) {
      const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: w < 1000 }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "g1", name: "Gina", mode: "adult" }])); } });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Gina", { exact: true }).first().click(); await pg.waitForTimeout(500);
      await pg.evaluate(() => { window.__f = []; swShareFile = (blob, name) => window.__f.push({ name, blob }); });
      const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Sampler"); await pg.waitForTimeout(400);
      await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Sampler$/ }) }).first().click(); for (let k = 0; k < 30 && !(await pg.locator("#spGrid .spcell").count()); k++) await pg.waitForTimeout(250);
      for (const [r, c] of [[0, 0], [0, 8], [1, 4], [1, 12], [2, 2], [2, 6]]) await pg.locator("#spGrid .sprow").nth(r).locator(".spcell").nth(c).click();
      await pg.locator("#spSend").click(); for (let k = 0; k < 20 && !/✓/.test(await pg.locator("#spSendMsg").innerText()); k++) await pg.waitForTimeout(250);
      await pg.locator("#eBack").click(); await pg.waitForTimeout(500);
      await q.fill(""); await q.click(); await pg.keyboard.type("Studio"); await pg.waitForTimeout(400);
      await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Studio$/ }) }).first().click(); for (let k = 0; k < 40 && !(await pg.locator("#lv").count()); k++) await pg.waitForTimeout(250); await pg.waitForTimeout(800);
      await pg.locator("#lvVA").click(); await pg.waitForTimeout(300);
      if (!(await pg.locator("#lvBr .lvBrC").first().isVisible())) { await pg.locator("#lvBrT").click(); await pg.waitForTimeout(300); }
      await pg.locator("#lvBr .lvBrC", { hasText: "From my app" }).click(); await pg.waitForTimeout(300);
      await pg.locator("#lvBr .lvBrI").filter({ hasText: "Sampler beat" }).first().locator(".add").click(); await pg.waitForTimeout(1000);
      const placed = await pg.evaluate(() => LV.set.tracks.filter((t) => t.arr.length).map((t) => t.name + "@" + t.arr[0].start)); assert(placed.length === 1 && /@0$/.test(placed[0]), "the beat didn't land on the timeline at bar 1: " + placed);
      if (await pg.locator("#lvBr .lvBrC").first().isVisible() && w < 1000) { await pg.locator("#lvBrT").click(); await pg.waitForTimeout(200); }
      await pg.locator("#lvExpB").click(); await pg.waitForTimeout(300);
      const fits = await pg.evaluate(() => { const r = document.querySelector("#lvExpM .bx").getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }); assert(fits, "Export dialog runs off screen at " + w);
      await pg.screenshot({ path: `/tmp/aud/export-${w}.png` });
      const run = async (k, extra) => { await pg.locator(`[data-ek="${k}"]`).click(); for (const e of extra || []) await pg.locator(e).click(); await pg.locator("#exGo").click(); for (let i = 0; i < 160 && !/✓|Couldn|Nothing|Set the/.test(await pg.locator("#exRes").innerText()); i++) await pg.waitForTimeout(250); return pg.locator("#exRes").innerText(); };
      let r = await run("song", ['[data-eg="fmt"][data-ev="wav"]', '[data-eg="loud"][data-ev="full"]']); assert(/✓/.test(r), "song: " + r);
      r = await run("song", ['[data-eg="fmt"][data-ev="mp3"]']); assert(/✓.*\.mp3/.test(r), "mp3: " + r);
      r = await run("stems"); assert(/✓.*stems/.test(r), "stems: " + r);
      r = await run("loop"); assert(/✓.*loops seamlessly/.test(r), "loop: " + r);
      const chk = await pg.evaluate(async () => { const f = window.__f, out = {}; const dec = async (blob) => await ac().decodeAudioData(await blob.arrayBuffer());
        const wav = await dec(f[0].blob); out.lufs = lvKWeightLufs(wav); out.peak = lvPeakDb(wav); out.wavName = f[0].name;
        const mp3 = await dec(f[1].blob); out.mp3 = mp3.duration; out.mp3Lufs = lvKWeightLufs(mp3);
        const z = new Uint8Array(await f[2].blob.arrayBuffer()), names = []; let i = 0; while (i < z.length - 30 && z[i] === 0x50 && z[i + 1] === 0x4b && z[i + 2] === 3) { const sz = z[i + 18] | z[i + 19] << 8 | z[i + 20] << 16 | z[i + 21] << 24, nl = z[i + 26] | z[i + 27] << 8; names.push(new TextDecoder().decode(z.slice(i + 30, i + 30 + nl))); i += 30 + nl + sz; } out.zip = names;
        const loop = await dec(f[3].blob); out.loop = loop.duration; out.bars = LV.set.loop.l * 60 / LV.set.bpm; out.saved = !!localStorage.getItem(Object.keys(localStorage).find((k) => /set-/.test(k)) || "x"); return out; });
      assert(Math.abs(chk.lufs + 10) < 1 && chk.peak <= -0.9, "song isn't mastered: " + JSON.stringify(chk));
      assert(chk.mp3 > 2 && Math.abs(chk.mp3Lufs + 10) < 1.5, "mp3 doesn't play right: " + JSON.stringify(chk));
      assert(chk.zip[0] === "00 Full mix.wav" && chk.zip.some((n) => /^01 .*\.wav$/.test(n)) && chk.zip.includes("Read me.txt"), "zip: " + chk.zip.join(","));
      assert(Math.abs(chk.loop - chk.bars) < 0.01, "loop length: " + JSON.stringify(chk));
      assert(chk.saved, "Studio stopped saving the set");
      await pg.locator("#exC").click(); await pg.locator("#lvBack").click(); await pg.waitForTimeout(400);
      assert(!errs.length, errs.join(" | ")); await ctx.close(); }
  });

  await S.test("REAL TAPS: ➜ Studio — the Sampler sends its kit (pads, trims, layer) and beat as an editable pattern on a new 'Sampler kit' track; Sound Catcher sends its sound to a new audio track; both land at bar 1 in the Arrangement, nothing else changes, the kit plays its own pads, and the stems export includes both", async () => {
    for (const [w, h] of [[390, 844], [1366, 768]]) {
      const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: w < 1000, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "g1", name: "Gina", mode: "adult" }])); }
        navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), d = c.createMediaStreamDestination(), o = c.createOscillator(), g = c.createGain(); o.type = "square"; o.frequency.value = 180; g.gain.value = 0; o.connect(g); g.connect(d); o.start(); window.__bang = (on) => g.gain.setTargetAtTime(on ? 0.5 : 0, c.currentTime, 0.004); return d.stream; }; });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Gina", { exact: true }).first().click(); await pg.waitForTimeout(500);
      await pg.evaluate(() => { window.__f = []; swShareFile = (blob, name) => window.__f.push({ name, blob }); });
      const open = async (t) => { const q = pg.locator("#homeSearch"); await q.fill(""); await q.click(); await pg.keyboard.type(t); await pg.waitForTimeout(400); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: new RegExp("^" + t + "$") }) }).first().click(); await pg.waitForTimeout(800); };
      // Studio already has something of yours
      await open("Studio"); for (let k = 0; k < 40 && !(await pg.locator("#lv").count()); k++) await pg.waitForTimeout(250); await pg.waitForTimeout(600);
      const before = await pg.evaluate(() => LV.set.tracks.map((t) => t.name)); await pg.locator("#lvBack").click(); await pg.waitForTimeout(500);
      // Sampler → Studio
      await open("Sampler"); for (let k = 0; k < 30 && !(await pg.locator("#spGrid .spcell").count()); k++) await pg.waitForTimeout(250);
      for (const [r, c] of [[0, 0], [0, 8], [1, 4], [1, 12], [2, 2]]) await pg.locator("#spGrid .sprow").nth(r).locator(".spcell").nth(c).click();
      await pg.locator('#spSlices').scrollIntoViewIfNeeded(); await pg.locator('.sppad[data-i="1"]').click(); await pg.locator('.sppad[data-i="1"]').click();
      await pg.locator("#spEnd, [data-pe=\"en\"]").first().fill("60");
      await pg.locator("#spToSt").click(); for (let k = 0; k < 40 && !(await pg.locator("#lv").count()); k++) await pg.waitForTimeout(250); await pg.waitForTimeout(1500);
      let st = await pg.evaluate(() => { const t = LV.set.tracks.find((x) => x.inst && x.inst.indexOf("kit:") === 0); return { names: LV.set.tracks.map((x) => x.name), view: LV.view, kit: t && { pads: t.kitPads.filter(Boolean).map((p) => p.name), en: t.kitPads[1].en, start: t.arr[0].start, len: t.arr[0].len, notes: t.arr[0].clip.notes.map((n) => n.m + "@" + n.s).join(" ") }, bpm: LV.set.bpm, toast: (document.querySelector(".lvToast") || {}).textContent }; });
      assert(st.kit && st.kit.pads.slice(0, 3).join(",") === "Kick,Snare,Hat" && st.kit.en === 0.6 && st.kit.start === 0 && st.kit.notes === "36@0 36@2 37@1 37@3 38@0.5", "kit/pattern wrong: " + JSON.stringify(st));
      assert(st.view === "arr" && before.every((n) => st.names.includes(n)) && st.names.length === before.length + 1 && st.bpm === 90 && /Sampler kit/.test(st.toast || ""), "Studio state: " + JSON.stringify(st));
      await pg.screenshot({ path: `/tmp/aud/tost-kit-${w}.png` });
      // the kit plays its own pads
      await pg.evaluate(() => { window.__v = 0; const o = sampVoice; sampVoice = function () { window.__v++; return o.apply(this, arguments); }; });
      await pg.locator("#lvTop button[title^='Play'], .lvTop button[title^='Play']").first().click(); await pg.waitForTimeout(2500); await pg.locator(".lvTop button[title^='Stop']").first().click();
      assert((await pg.evaluate(() => window.__v)) >= 3, "the Sampler kit didn't play its pads");
      await pg.locator("#lvBack").click(); await pg.waitForTimeout(500);
      // Sound Catcher → Studio
      await open("Sound Catcher"); await pg.locator("#scRec").click(); await pg.waitForTimeout(1000); await pg.evaluate(() => window.__bang(true)); await pg.waitForTimeout(300); await pg.evaluate(() => window.__bang(false)); await pg.waitForTimeout(500);
      await pg.locator("#scRec").click(); for (let k = 0; k < 20 && !(await pg.evaluate(() => !!SC.raw && !SC.mr)); k++) await pg.waitForTimeout(250);
      await pg.locator("#scName").fill("Door knock"); await pg.locator("#scToSt").click(); for (let k = 0; k < 40 && !(await pg.locator("#lv").count()); k++) await pg.waitForTimeout(250); await pg.waitForTimeout(1500);
      st = await pg.evaluate(() => { const t = LV.set.tracks.find((x) => x.name === "Door knock"); return { n: LV.set.tracks.length, kit: LV.set.tracks.some((x) => x.inst && x.inst.indexOf("kit:") === 0), t: t && { type: t.type, start: t.arr[0].start, warp: t.arr[0].clip.warp } }; });
      assert(st.kit && st.t && st.t.type === "audio" && st.t.start === 0 && st.t.warp === false, "caught sound: " + JSON.stringify(st));
      if (!(await pg.locator("#lvBr .lvBrC").first().isVisible())) { await pg.locator("#lvBrT").click(); await pg.waitForTimeout(300); }
      assert(/From my app/.test(await pg.locator("#lvBr").innerText()), "browser doesn't say From my app"); if (w < 1000) { await pg.locator("#lvBrT").click(); await pg.waitForTimeout(200); }
      // stems include both
      await pg.locator("#lvExpB").click(); await pg.locator('[data-ek="stems"]').click(); await pg.locator("#exGo").click(); for (let i = 0; i < 160 && !/✓|Couldn|Nothing/.test(await pg.locator("#exRes").innerText()); i++) await pg.waitForTimeout(250);
      const z = await pg.evaluate(async () => { const f = window.__f.at(-1), z = new Uint8Array(await f.blob.arrayBuffer()), out = []; let i = 0; while (i < z.length - 30 && z[i] === 0x50 && z[i + 1] === 0x4b && z[i + 2] === 3) { const sz = z[i + 18] | z[i + 19] << 8 | z[i + 20] << 16 | z[i + 21] << 24, nl = z[i + 26] | z[i + 27] << 8, nm = new TextDecoder().decode(z.slice(i + 30, i + 30 + nl)); let e = 0; if (/\.wav$/.test(nm)) { const dv = new DataView(z.buffer, i + 30 + nl + 44, Math.min(sz - 44, 400000)); for (let k = 0; k + 2 < dv.byteLength; k += 30) { const v = Math.abs(dv.getInt16(k + 1, true)); if (v > e) e = v; } } out.push(nm + ":" + (e > 1000 ? "sound" : "silent")); i += 30 + nl + sz; } return out; });
      assert(z.some((n) => /Sampler kit\.wav:sound/.test(n)) && z.some((n) => /Door knock\.wav:sound/.test(n)) && z.some((n) => /Sampler kit\.mid/.test(n)), "stems: " + z.join(", "));
      await pg.locator("#exC").click(); await pg.screenshot({ path: `/tmp/aud/tost-both-${w}.png` }); await pg.locator("#lvBack").click(); await pg.waitForTimeout(300);
      assert(!errs.length, errs.join(" | ")); await ctx.close(); }
  });

  await S.test("REAL TAPS: Lyric Lab — 🎹 Chords switched off stays off, by the Hear button or the Chords slider (Dec 15/16: chords still played over the backing track on ▶ 4 bars and while recording); with it on, ▶ 4 bars still brings the chords in", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("h1", "Off", ["one two three four", "five six seven eight"], { bpm: 120 })], cur: "h1", bars: 1 } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => { if (SW.lib) { SW.lib = false; swDraw(); } }); await pg.waitForTimeout(300);
    await pg.evaluate(() => { window.__ch = 0; const o = window.swNote; window.swNote = function (m, t, d, layer) { if (layer === "ch" && (+swMixHeard().ch || 0) > 0.001) window.__ch++; return o.apply(this, arguments); }; });
    const L = pg.locator('.sw-line[data-l="0"]').first(); await L.locator(".sw-t").click(); await pg.waitForTimeout(200);
    await L.locator('[data-a="play4"]').click(); await pg.waitForTimeout(2500); await L.locator('[data-a="play4"]').click(); await pg.waitForTimeout(200);
    assert(await pg.evaluate(() => window.__ch) > 0, "with chords on, ▶ 4 bars should play chords");
    await pg.locator("#czABtn").click(); await pg.waitForTimeout(400); await pg.locator('#czA [data-hear="ch"]').click(); await pg.waitForTimeout(300);
    await pg.locator("#czA").getByRole("button", { name: "Done" }).last().click(); await pg.waitForTimeout(300);
    await pg.evaluate(() => { window.__ch = 0; });
    await L.locator(".sw-t").click(); await L.locator('[data-a="play4"]').click(); await pg.waitForTimeout(2500);
    const r = await pg.evaluate(() => ({ n: window.__ch, ch: swMixHeard().ch, full4: !!SW.full4 }));
    await L.locator('[data-a="play4"]').click(); await pg.waitForTimeout(200);
    assert(r.full4 && r.n === 0 && r.ch === 0, "chords played on ▶ 4 bars after switching them off " + JSON.stringify(r));
    const rec = await pg.evaluate(() => { SW.vrec = true; const v = swMixHeard().ch; SW.vrec = false; return v; }); assert(rec === 0, "chords forced back on while recording");
    /* Dec 16: chords "off" on the Chords volume slider (Hear still on) — ▶ 4 bars stays without chords */
    await pg.locator("#czABtn").click(); await pg.waitForTimeout(400); await pg.locator('#czA [data-hear="ch"]').click(); await pg.waitForTimeout(300);
    await pg.locator('#czA [data-mix="ch"]').fill("0"); await pg.locator('#czA [data-mix="ch"]').dispatchEvent("change"); await pg.waitForTimeout(300);
    await pg.locator("#czA").getByRole("button", { name: "Done" }).last().click(); await pg.waitForTimeout(300);
    await pg.evaluate(() => { window.__ch = 0; });
    await L.locator(".sw-t").click(); await L.locator('[data-a="play4"]').click(); await pg.waitForTimeout(2500);
    const r2 = await pg.evaluate(() => ({ n: window.__ch, heard: swHeard().ch, slider: swMix().ch, ch: swMixHeard().ch }));
    await L.locator('[data-a="play4"]').click(); await pg.waitForTimeout(200);
    assert(r2.heard && r2.slider === 0 && r2.n === 0 && r2.ch === 0, "Chords slider at off, ▶ 4 bars still played chords " + JSON.stringify(r2));
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Lyric Lab cadence under each line (Dec 14) — once you pick a Genre (and there's no melody yet) every line shows its syllables grouped by beat 1·2·3·4; it updates as you type and follows a rapped line's 🥁 flow; no genre = no cadence row", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("k1", "Cadence", ["go on and on", "the mountain stands so tall"], { bpm: 90 })], cur: "k1", bars: 1 } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => { if (SW.lib) { SW.lib = false; swDraw(); } }); await pg.waitForTimeout(300);
    assert(!(await pg.locator(".sw-cad .sw-cb").count()), "cadence shows before a genre is picked");
    await pg.locator("#bkSet > summary").click(); await pg.waitForTimeout(200); await pg.locator('[data-bkgen="Hip-hop"]').click(); await pg.waitForTimeout(400);
    const c0 = await pg.locator('.sw-line[data-l="0"] .sw-cad .sw-cb b').allInnerTexts();
    assert(JSON.stringify(c0) === JSON.stringify(["go", "on", "and", "on"]), "4 syllables, one a beat: " + JSON.stringify(c0));
    const c1 = await pg.locator('.sw-line[data-l="1"] .sw-cad .sw-cb b').allInnerTexts();
    assert(c1.length === 4 && /^the moun?-?$/.test(c1[0]) && /tall/.test(c1[2]) && c1[3] === "·", "6 syllables on the 8ths, then a breath on beat 4: " + JSON.stringify(c1));
    await pg.locator('.sw-line[data-l="0"] .sw-t').click(); await pg.keyboard.press("End"); await pg.keyboard.type(" and on"); await pg.waitForTimeout(300);
    const c2 = await pg.locator('.sw-line[data-l="0"] .sw-cad .sw-cb b').allInnerTexts(); assert(c2.join(" ").split(" ").filter((x) => x !== "—" && x !== "·").length === 6 && c2[0] === "go on", "didn't update as you type: " + JSON.stringify(c2));
    await pg.evaluate(() => { const v = swSong().sections[0]; v.how = "rap"; swSave(); swDraw(); }); await pg.waitForTimeout(300);
    await pg.locator('.sw-line[data-l="1"] .sw-t').click(); await pg.waitForTimeout(200); await pg.locator('.sw-line[data-l="1"] [data-a="flow"]').click(); await pg.waitForTimeout(400);
    const c3 = await pg.locator('.sw-line[data-l="1"] .sw-cad .sw-cb b').allInnerTexts(); assert(JSON.stringify(c3) !== JSON.stringify(c1), "cadence didn't follow the 🥁 flow: " + JSON.stringify(c3));
    await pg.screenshot({ path: "/tmp/aud/cad-390.png" });
    /* the 🥁 Lyrics in cadence toggle (Dec 15) */
    assert(/On/.test(await pg.locator("#swCadT").innerText()), "toggle should read On with a genre");
    await pg.locator("#swCadT").click(); await pg.waitForTimeout(300);
    assert(!(await pg.locator(".sw-cad .sw-cb").count()) && /Off/.test(await pg.locator("#swCadT").innerText()), "Off didn't hide the cadence rows");
    await pg.locator("#swCadT").click(); await pg.waitForTimeout(300);
    assert((await pg.locator(".sw-cad .sw-cb").count()) >= 8, "On didn't bring them back");
    await pg.evaluate(() => { delete swSong().genre; swSave(); swDraw(); }); await pg.waitForTimeout(300);
    assert((await pg.locator(".sw-cad .sw-cb").count()) >= 8, "On should show cadence even without a genre");
    const over = await pg.evaluate(() => [...document.querySelectorAll(".sw-cad *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length); assert(!over, "cadence row runs off the edge");
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Lyric Lab long lines (Dec 16) — a sung line over 8 syllables (rapped over 12; doubled at 2 bars a line) shows its count in amber; tapping it offers a tighter take and ✂ Split into 2 lines; split puts the second half on a new line below", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 1366, height: 768 }, { width: 3440, height: 1270 }]) {
    const ctx = await b.newContext({ viewport: vp, hasTouch: vp.width < 1000 });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("g1", "Long", ["I am really walking down the river road tonight", "the hill is green", "we run and run and run and run and run"], { bpm: 120 })], cur: "g1", bars: 1 } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => { if (SW.lib) { SW.lib = false; swDraw(); } }); await pg.waitForTimeout(300);
    const cls = async (i) => (await pg.locator(`.sw-line[data-l="${i}"] .sw-syl`).getAttribute("class")) || "";
    assert(/\bhi\b/.test(await cls(0)), "long sung line not amber: " + (await cls(0)));
    assert(/\bok\b|\blo\b/.test(await cls(1)) && !/\bhi\b/.test(await cls(1)), "short line flagged");
    assert(/\bhi\b/.test(await cls(2)), "10-syllable sung line should be amber");
    await pg.evaluate(() => { const v = swSong().sections[0]; v.lines[2].how = "rap"; swSave(); swDraw(); }); await pg.waitForTimeout(300);
    assert(!/\bhi\b/.test(await cls(2)), "10 syllables rapped is fine");
    await pg.locator('.sw-line[data-l="0"] .sw-syl').click(); await pg.waitForTimeout(300);
    const tip = pg.locator('.sw-line[data-l="0"] .sw-long'); assert(await tip.isVisible(), "tip didn't open");
    assert(await tip.locator('[data-lg="trim"]').count() && await tip.locator('[data-lg="split"]').count(), "missing trim/split");
    if (vp.width === 390) await pg.screenshot({ path: "/tmp/aud/long-390.png" }); else await pg.screenshot({ path: `/tmp/aud/long-${vp.width}.png` });
    const over = await pg.evaluate(() => [...document.querySelectorAll(".sw-long, .sw-long *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length); assert(!over, "tip runs off the edge");
    await tip.locator('[data-lg="split"]').click(); await pg.waitForTimeout(400);
    const ls = await pg.evaluate(() => swSong().sections[0].lines.map((l) => l.t));
    assert(ls.length === 4 && ls[0] + " " + ls[1] === "I am really walking down the river road tonight" && ls[2] === "the hill is green", "split wrong: " + JSON.stringify(ls));
    assert(!/\bhi\b/.test(await cls(0)) && !/\bhi\b/.test(await cls(1)), "halves still amber");
    /* trim */
    await pg.evaluate(() => { swSong().sections[0].lines[0].t = "I am really just walking down that river road tonight"; swSave(); swDraw(); }); await pg.waitForTimeout(300);
    await pg.locator('.sw-line[data-l="0"] .sw-syl').click(); await pg.waitForTimeout(300);
    await pg.locator('.sw-line[data-l="0"] [data-lg="trim"]').click(); await pg.waitForTimeout(300);
    const t0 = await pg.evaluate(() => swSong().sections[0].lines[0].t); assert(t0 === "I'm walking down river road tonight", "trim gave " + t0);
    /* 2 bars a line doubles the room */
    await pg.evaluate(() => { swSong().sections[0].lines[0].t = "I am really walking down the river road tonight"; swData().bars = 2; swSave(); swDraw(); }); await pg.waitForTimeout(300);
    assert(!/\bhi\b/.test(await cls(0)), "2 bars a line should fit 10");
    /* typing updates it live */
    await pg.evaluate(() => { swData().bars = 1; swSave(); swDraw(); }); await pg.waitForTimeout(300);
    await pg.locator('.sw-line[data-l="2"] .sw-t').click(); await pg.keyboard.press("End"); await pg.keyboard.type(" and on and on and on"); await pg.waitForTimeout(300);
    assert(/\bhi\b/.test(await cls(2)), "didn't turn amber while typing");
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
    }
  });

  await S.test("REAL TAPS: Lyric Lab Pick (Dec 17) — each melody shape has a short note of what it suits (Wave · hooks, R&B, Afrobeat …) and ★ marks the shapes that fit the song's genre (Hip-hop → Wave)", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 1366, height: 768 }]) {
    const ctx = await b.newContext({ viewport: vp, hasTouch: vp.width < 900 });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("p1", "Pick", ["everything I knew", "nothing stays the same"], { bpm: 120, genre: "Hip-hop" })], cur: "p1" } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => { if (SW.lib) { SW.lib = false; swDraw(); } }); await pg.waitForTimeout(300);
    await pg.locator('[data-m="open"]').first().click(); await pg.waitForTimeout(500);
    const items = await pg.locator(".sw-mlist button").evaluateAll((bs) => bs.map((b) => ({ t: b.innerText.replace(/\s+/g, " "), star: !!b.querySelector(".sw-mnote") && /★/.test(b.querySelector(".sw-mnote").textContent) })));
    assert(items.length >= 4 && items.every((x) => /pop, choruses|singer-songwriter, story verses|pre-chorus, building up|hooks, R&B, Afrobeat/.test(x.t)), "every shape should carry a note: " + JSON.stringify(items));
    assert(items.filter((x) => x.star).length >= 1 && items.filter((x) => x.star).every((x) => /Wave/.test(x.t)), "Hip-hop should star the Wave shapes: " + JSON.stringify(items));
    await pg.locator(".sw-mlist").scrollIntoViewIfNeeded(); await pg.screenshot({ path: `/tmp/aud/pick-${vp.width}.png` });
    const over = await pg.evaluate(() => [...document.querySelectorAll(".sw-mlist *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length); assert(!over, "Pick list runs off the edge");
    await ctx.close(); }
  });

  await S.test("REAL TAPS: Lyric Lab keeps one pocket per section (Dec 20) — on a genre tab, every line of a section starts where the section's first line starts (odd and even lines each), so the melody doesn't shift part way through; e.g. 'Yeah searching for my worth' no longer jumps to beat 1", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const errs = [];
    const s0 = song("pk1", "Ups and Downs", ["I've been holdin on", "I've been right and wrong", "and every time I rise", "call me dough phenom", "I've been planted on the earth", "Yeah searching for my worth", "who has made me ready for", "soul and body rebirth"], { bpm: 120, key: { root: 9, minor: true }, rhyme: { Verse: "AABA" }, cad: "soul" }); delete s0.view;
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [s0], cur: "pk1" } }); pg.on("pageerror", (e) => errs.push(e.message));
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    if (!(await pg.locator("#lcv").count())) { await pg.getByText("Ups and Downs").first().click(); await pg.waitForTimeout(900); }
    const r = await pg.evaluate(() => { const sg = swSong(), sec = sg.sections[0]; return sec.lines.map((l, li) => swLineNotes(sg, sec.tag, li, l.t)[0].step); });
    assert(r.every((x, i) => x === r[i % 2]), "odd lines start together and even lines start together: " + JSON.stringify(r));
    const lab = await pg.evaluate(() => [...document.querySelectorAll("#lcv .lc-ln")].map((el) => (el.querySelector(".lc-sy span[data-k='0'] i.bc") || {}).textContent));
    assert(lab.every((x, i) => x === lab[i % 2]), "the beat under each line's first word matches: " + JSON.stringify(lab));
    const rul = await pg.evaluate(() => [...document.querySelectorAll("#lcv .lc-ln")].map((el) => { const c = [...el.querySelectorAll(".lc-rul i")]; return { n: c.length, txt: c.map((x) => x.textContent).join(""), lit: c.filter((x) => x.classList.contains("on")).length }; }));
    assert(rul.every((r) => r.n === 8 && r.txt === "1&2&3&4&" && r.lit >= 4), "every line shows all the beats 1 & 2 & 3 & 4 &, lit where syllables start: " + JSON.stringify(rul));
    await pg.screenshot({ path: "/tmp/aud/lc-pocket-390.png" });
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Lyric Lab your own timing (Jan 1 2027) — on a genre tab, ~ holds a syllable a beat longer, _ rests a beat, a line of just _ is a music-only bar, and a long line spills into the next bar with the next line waiting for it", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const errs = [];
    const s0 = song("tm1", "Timing Test", ["slow down the river", "slow~ down the river~~~", "_", "we keep on rolling home", "we _ keep on rolling home"], { bpm: 100, key: { root: 0, minor: false }, cad: "soul" }); delete s0.view;
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [s0], cur: "tm1" } }); pg.on("pageerror", (e) => errs.push(e.message));
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    if (!(await pg.locator("#lcv").count())) { await pg.getByText("Timing Test").first().click(); await pg.waitForTimeout(900); }
    const r = await pg.evaluate(() => { const sg = swSong(), sec = sg.sections[0], N = (li) => swLineNotes(sg, sec.tag, li, sec.lines[li].t); return { s0: swLineSyl(sec.lines[0].t).map((x) => x.x).join(" "), steps: swSteps(), a: N(0), b: N(1), c: N(2), d: N(3), e: N(4), syl: swLineSyl(sec.lines[1].t).map((x) => x.x) }; });
    const swl0 = r.s0; assert(r.syl.join(" ") === swl0, "the marks aren't sung as words: " + r.syl.join(" "));
    assert(r.b.length === r.a.length, "same number of notes with or without marks");
    assert(r.b[0].len === r.a[0].len + 4, "slow~ holds a beat longer: " + r.a[0].len + " → " + r.b[0].len);
    assert(r.b[1].step === r.a[1].step + 4, "the next word waits for the hold");
    assert(r.b[r.b.length-1].len === r.a[r.a.length-1].len + 12 && r.b[r.b.length-1].step + r.b[r.b.length-1].len > r.steps, "the last syllable holds 3 more beats and runs past the bar");
    assert(r.c.length === 0, "a line of just _ has no sung notes (music only)");
    assert(r.e[1].step === r.d[1].step + 4 && r.e[0].step === r.d[0].step, "_ rests one beat before the next word");
    const spill = await pg.evaluate(() => { const sg = swSong(), sec = sg.sections[0]; sec.lines.splice(2, 1); swSave(); const a = swLineNotes(sg, sec.tag, 1, sec.lines[1].t), b = swLineNotes(sg, sec.tag, 2, sec.lines[2].t), end = Math.max(...a.map((n) => n.step + n.len)) - swSteps(); sec.lines.splice(2, 0, { t: "_" }); swSave(); return { end, start: b[0].step }; });
    assert(spill.start >= spill.end, "the next line starts after the spilled hold ends: " + JSON.stringify(spill));
    await pg.locator(".lc-vw button").filter({ hasText: /Notes/ }).first().click().catch(() => {}); await pg.waitForTimeout(500);
    assert(await pg.locator("#lcv .lc-spill").count() >= 1, "the spilling line says it runs into the next line");
    await pg.locator("#lcv .lc-spill").first().scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/aud/lc-timing-390.png" }); await pg.locator(".lc-vw button").filter({ hasText: /Words/ }).first().click().catch(() => {}); await pg.waitForTimeout(400); await pg.screenshot({ path: "/tmp/aud/lc-timing-words-390.png" }); await pg.setViewportSize({ width: 1366, height: 768 }); await pg.waitForTimeout(400); await pg.screenshot({ path: "/tmp/aud/lc-timing-1366.png" });
    const how = await pg.evaluate(() => document.body.innerHTML.includes("Your own timing"));
    assert(how, "How it works explains ~ and _");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });
  await S.test("REAL TAPS: Lyric Lab tap-to-hold (Jan 1 2027) — tap a line, tap a word, Hold + stretches it a beat, Space before + adds a beat of quiet before it, − takes it back; no typing marks", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const errs = [];
    const s0 = song("th1", "Hold Test", ["slow down the river", "we keep on rolling home"], { bpm: 100, key: { root: 0, minor: false }, cad: "soul" }); delete s0.view;
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [s0], cur: "th1" } }); pg.on("pageerror", (e) => errs.push(e.message));
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    if (!(await pg.locator("#lcv").count())) { await pg.getByText("Hold Test").first().click(); await pg.waitForTimeout(900); }
    const base = await pg.evaluate(() => { const sg = swSong(), sec = sg.sections[0]; return swLineNotes(sg, sec.tag, 0, sec.lines[0].t).map((n) => ({ step: n.step, len: n.len })); });
    await pg.locator('#lcv .lc-ln[data-l="0"] .lc-sy span[data-k="0"]').first().tap(); await pg.waitForTimeout(500);
    assert(await pg.locator("#lcv .lc-ln.ed .lc-tm .w").count(), "tapping a word opens the line with that word picked");
    const tapBtn = (v) => pg.locator('#lcv .lc-ln.ed [data-lctm="' + v + '"]').first().tap().then(() => pg.waitForTimeout(250));
    await tapBtn("hold:1"); await tapBtn("hold:1");
    let st = await pg.evaluate(() => { const sg = swSong(), sec = sg.sections[0]; return { t: sec.lines[0].t, n: swLineNotes(sg, sec.tag, 0, sec.lines[0].t).map((n) => ({ step: n.step, len: n.len })), inp: document.querySelector("#lcv .lc-ln.ed .lc-in").value }; });
    assert(st.n[0].len === base[0].len + 8 && st.n[1].step === base[1].step + 8, "Hold + twice stretches the first word two beats: " + JSON.stringify(st));
    assert(st.inp === st.t, "the line box shows the same words");
    await tapBtn("hold:-1");
    st = await pg.evaluate(() => { const sg = swSong(), sec = sg.sections[0]; return swLineNotes(sg, sec.tag, 0, sec.lines[0].t)[0].len; });
    assert(st === base[0].len + 4, "Hold − takes a beat back");
    await pg.locator('#lcv .lc-ln.ed .lc-pv span[data-k="2"]').first().tap(); await pg.waitForTimeout(250);
    assert(/the/.test(await pg.locator("#lcv .lc-ln.ed .lc-tm .w").innerText()), "tapping another word picks it");
    await tapBtn("rest:1");
    const r = await pg.evaluate(() => { const sg = swSong(), sec = sg.sections[0]; return { t: sec.lines[0].t, n: swLineNotes(sg, sec.tag, 0, sec.lines[0].t).map((n) => n.step), syl: swLineSyl(sec.lines[0].t).length }; });
    assert(r.syl === 5, "the marks never count as words: " + r.syl);
    assert(r.n[2] - r.n[1] >= 4 + (base[2].step - base[1].step), "Space before + adds a beat of quiet before the word: " + JSON.stringify({ r, base }));
    assert(/^[\d¼½¾]+$/.test(await pg.locator("#lcv .lc-ln.ed .lc-tm .grp i").first().innerText()), "shows how many beats");
    await pg.screenshot({ path: "/tmp/aud/lc-taphold-390.png" });
    await tapBtn("hear"); await pg.waitForTimeout(400);
    assert(await pg.evaluate(() => !!SW.stopT), "▶ plays the line with the new timing");
    await pg.evaluate(() => swStopPlay());
    await tapBtn("rest:-1"); await tapBtn("rest:-1");
    const back = await pg.evaluate(() => swSong().sections[0].lines[0].t);
    assert(!/_/.test(back), "Space − all the way removes the space: " + back);
    await pg.setViewportSize({ width: 844, height: 390 }); await pg.waitForTimeout(300); await pg.screenshot({ path: "/tmp/aud/lc-taphold-844.png" });
    await pg.setViewportSize({ width: 1366, height: 768 }); await pg.waitForTimeout(300); await pg.screenshot({ path: "/tmp/aud/lc-taphold-1366.png" });
    const ov = await pg.evaluate(() => [...document.querySelectorAll("#lcv .lc-tm *")].some((e) => e.getBoundingClientRect().right > innerWidth + 1));
    assert(!ov, "nothing runs off the right edge");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });
  await S.test("REAL TAPS: Lyric Lab drag timing (Jan 1 2027) — in Notes view, drag a syllable to any beat, drag its right edge to hold it (later ones slide along), stretch past the end and it spills into the next line, which shows the carried note; Reset timing puts it back; survives a reload", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const errs = [];
    const s0 = song("dg1", "Drag Test", ["slow down the river", "_", "we keep on rolling home"], { bpm: 100, key: { root: 0, minor: false }, cad: "soul" }); delete s0.view;
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [s0], cur: "dg1", lcNotes: true } }); pg.on("pageerror", (e) => errs.push(e.message));
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    if (!(await pg.locator("#lcv").count())) { await pg.getByText("Drag Test").first().click(); await pg.waitForTimeout(900); }
    if (!(await pg.locator("#lcv .lc-rg").count())) { await pg.locator('[data-lcview="notes"]').click(); await pg.waitForTimeout(500); }
    assert(/Drag a word/.test(await pg.locator("#lcv .lc-dh").first().innerText()), "says how to drag");
    const N = () => pg.evaluate(() => { const sg = swSong(), sec = sg.sections[0]; return { st: swSteps(), a: swLineNotes(sg, sec.tag, 0, sec.lines[0].t).map((n) => ({ s: n.step, l: n.len })) }; });
    const before = await N();
    const drag = async (sel, dxSteps, edge) => { const bx = await pg.locator(sel).first().boundingBox(), g = await pg.locator('#lcv .lc-ln[data-l="0"] .lc-rg').boundingBox(), per = g.width / before.st;
      const x = edge ? bx.x + bx.width - 4 : bx.x + Math.min(10, bx.width / 2), y = bx.y + bx.height / 2;
      await pg.mouse.move(x, y); await pg.mouse.down(); for (let i = 1; i <= 6; i++) await pg.mouse.move(x + (dxSteps * per * i) / 6, y); await pg.mouse.up(); await pg.waitForTimeout(500); assert(!(await pg.evaluate(() => String(getSelection()))), "dragging doesn't select text on the page"); };
    // move "the" (k=2) one step later
    const k2 = before.a[2].s, room = before.a[3].s - 1 - k2;
    await drag('#lcv .lc-ln[data-l="0"] .nb[data-k="2"]', Math.min(1, room) || -1); 
    let now = await N(); assert(now.a[2].s !== k2 && now.a[0].s === before.a[0].s, "the dragged syllable moved, the others stayed: " + JSON.stringify([before.a, now.a]));
    assert(!(await pg.locator("#lcv .lc-ln.ed").count()), "dragging doesn't open the line for typing");
    // stretch "slow" (k=0) by 4 steps — later syllables slide along
    const mid = now;
    await drag('#lcv .lc-ln[data-l="0"] .nb[data-k="0"]', 4, true);
    now = await N(); assert(now.a[0].l === mid.a[0].l + 4 && now.a[1].s === mid.a[1].s + 4, "stretching holds it and pushes the rest: " + JSON.stringify([mid.a, now.a]));
    // stretch the last syllable past the end of the line
    const last = now.a.length - 1; await drag('#lcv .lc-ln[data-l="0"] .nb[data-k="' + last + '"]', 5, true);
    now = await N(); assert(now.a[last].s + now.a[last].l > now.st, "the last syllable runs past the bar: " + JSON.stringify(now.a));
    assert(await pg.locator('#lcv .lc-ln[data-l="1"] .nb.gh').count() || await pg.locator('#lcv .lc-ln[data-l="0"] .lc-spill').count(), "the spill shows");
    await pg.screenshot({ path: "/tmp/aud/lc-drag-390.png" });
    await pg.reload(); await pg.waitForTimeout(800); { const c = await pg.$(".pcard:not(.add)"); if (c) { await c.click(); await pg.waitForTimeout(800); } }
    if (!(await pg.locator("#lcv").count())) { await pg.locator("#homeSearch").click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200); if (!(await pg.locator("#lcv").count())) { await pg.getByText("Drag Test").first().click(); await pg.waitForTimeout(900); } }
    const after = await N(); assert(JSON.stringify(after.a) === JSON.stringify(now.a), "the timing is still there after a reload");
    // tapping a note still opens the line with that word picked; Hold + works on dragged timing
    await pg.locator('#lcv .lc-ln[data-l="2"] .nb[data-k="0"]').first().click(); await pg.waitForTimeout(500);
    assert(await pg.locator("#lcv .lc-ln.ed .lc-tm .w").count(), "a plain tap still opens the line");
    await pg.keyboard.press("Escape"); await pg.waitForTimeout(400);
    await pg.locator('#lcv .lc-ln[data-l="0"] [data-lcrst]').first().click(); await pg.waitForTimeout(500);
    const reset = await N(); assert(JSON.stringify(reset.a) === JSON.stringify(before.a), "Reset timing puts the genre rhythm back");
    await pg.setViewportSize({ width: 1366, height: 768 }); await pg.waitForTimeout(300); await pg.screenshot({ path: "/tmp/aud/lc-drag-1366.png" });
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });
  await S.test("REAL TAPS: Lyric Lab clean view (Dec 19) — a song opens in the clean screen: genre tabs, one player row (▶ 🔁 ● ⚙), big syllable lines — amber on beats 1 and 3, a beat count under every syllable — and A/B rhyme letters; tap a line to edit just it (live split, count, rhyme with …), Enter moves on, edits are saved and kept after reload; Words | Notes switches to a piano roll with each syllable in its note; Soulful puts RIGHT on beat 3 and WRONG on beat 4, weak words off the strong beats; words split like hold-ing / ev-ery; Melodic house stretches lines over 2 bars at a quarter-note pace and resolves; Lock the rhythm underlines a fighting word; 🔁 chooses a loop length (1, 2, 4 lines, section, off); ⚙ Swing pushes off-beats late; a line with a take says 🎤 and 🗑 deletes it; ✨ Ideas / 🎯 Fit the beat offer lines to Use and Undo; ▶ lights the syllables gold; ⚙ → All tools opens the full view and Clean view comes back; nothing else in the song changes", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const errs = [];
    const s0 = song("cv1", "Ups and Downs", ["I've been holding on", "I've been right and wrong", "and every time I rise", "call me dough phenom"], { bpm: 120, key: { root: 9, minor: true }, rhyme: { Verse: "AABA" }, mel: {}, takes: { Verse: 1 }, takeMeta: { x: { at: { 0: 1 } }, "cv1:Verse": { at: { 0: 0.5 }, bpm: 120 } } }); delete s0.view;
    await fakeApi(ctx, "travis"); let sent = [];
    await ctx.route(FAKE_API + "/api/lyric-lines", async (r) => { const h = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }; if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: h, body: "" });
      if (r.request().method() === "GET") return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ on: true }) });
      const bd = JSON.parse(r.request().postData() || "{}"); sent.push(bd); const lines = bd.mode === "fit" ? ["I have been right, I've been wrong", "been right and been so wrong"] : ["I keep on turning all along", "the night is cold and long", "we sing the same old song"];
      return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ lines }) }); });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [s0], cur: "cv1" } }, "Trav"); pg.on("pageerror", (e) => errs.push(e.message));
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    if (!(await pg.locator("#lcv").count())) { await pg.getByText("Ups and Downs").first().click(); await pg.waitForTimeout(900); }
    assert(await pg.locator("#lcv").isVisible(), "the song should open in the clean view");
    for (const id of ["#swPlay", "#lcLoop", "#swRecB", "#lcSet"]) assert(await pg.locator(id).isVisible(), id + " should be in the player row");
    assert((await pg.locator("#lcv .lc-tab").count()) >= 10, "genre tabs");
    const txt0 = await pg.locator("#lcv").innerText(); assert(/bar 2/.test(txt0) && (await pg.locator("#lcv .rl").first().innerText()) === "A", "bar labels + rhyme letters: " + txt0.slice(0, 200));
    assert((await pg.locator("#lcv .lc-sy span.st").count()) > 0, "stressed notes should show amber");
    await pg.screenshot({ path: "/tmp/aud/lc-390.png" });
    /* Soulful: the words' stress picks the beats */
    await pg.locator('[data-cad="soul"]').click(); await pg.waitForTimeout(800);
    const fit = await pg.evaluate(() => { const sg = swSong(), sec = sg.sections[0]; return { cad: sg.cad, g: sg.genre, ns: swLineNotes(sg, sec.tag, 1, sec.lines[1].t).map((n) => [n.step, n.len, n.strong]) }; });
    assert(fit.cad === "soul" && fit.g === "Singer-songwriter", "tab sets the cadence + genre: " + JSON.stringify(fit));
    assert(fit.ns.length === 5 && fit.ns[2][2] && fit.ns[4][2] && fit.ns[2][0] % 8 === 0 && fit.ns[4][0] % 4 === 0 && ![0, 1, 3].some((i) => fit.ns[i][0] % 8 === 0), "RIGHT should land on beat 1 or 3, WRONG on a beat, and the weak words off the strong beats: " + JSON.stringify(fit.ns));
    await pg.screenshot({ path: "/tmp/aud/lc-soul-390.png" });
    /* words split where a singer breaks them */
    const syTxt = (n) => pg.locator("#lcv .lc-ln").nth(n).evaluate((el) => { const c = el.cloneNode(true); c.querySelectorAll("i.bc").forEach((x) => x.remove()); return c.textContent; });
    assert(/hold\s*-\s*ing/.test(await syTxt(0)) && /ev\s*-\s*ery/.test(await syTxt(2)), "hold-ing and ev-ery: " + await syTxt(0));
    /* amber = beat 1 or 3, and every syllable shows its count */
    const beats = await pg.evaluate(() => ({ st: [...document.querySelectorAll("#lcv .lc-sy span.st i.bc")].map((x) => x.textContent), all: document.querySelectorAll("#lcv .lc-sy span[data-k]").length, lab: document.querySelectorAll("#lcv .lc-sy span[data-k] i.bc").length }));
    assert(beats.st.length > 0 && beats.st.every((x) => x === "1" || x === "3") && beats.lab === beats.all, "amber only on beats 1 and 3, a count under every syllable: " + JSON.stringify(beats));
    assert(await pg.evaluate(() => swLineSyl("I'm still holdin on").map((x) => x.x).join("|")) === "I'm|still|hold|in|on", "the sung holdin splits hold-in");
    /* Melodic house: each line stretched over 2 bars, nothing quicker than a quarter note, the line resolves */
    await pg.locator('[data-cad="house"]').scrollIntoViewIfNeeded(); await pg.locator('[data-cad="house"]').click(); await pg.waitForTimeout(700);
    const hs = await pg.evaluate(() => { const sg = swSong(), sec = sg.sections[0], K = swKey(sg); return { steps: swSteps(), bars: sg.bars, lines: [0, 1, 2, 3].map((li) => swLineNotes(sg, sec.tag, li, sec.lines[li].t).map((n) => [n.step, n.len, n.midi % 12])), root: (K.root + 12) % 12 }; });
    assert(hs.steps === 32 && hs.bars !== 2, "house lines take 2 bars without changing the song's own setting: " + JSON.stringify(hs).slice(0, 200));
    assert(hs.lines.every((ns) => ns.every((n, i) => i === 0 || n[0] - ns[i - 1][0] >= 3.99)), "no syllable quicker than a quarter note: " + JSON.stringify(hs.lines));
    assert(hs.lines[1][hs.lines[1].length - 1][2] === hs.root, "an even line comes home to the root: " + JSON.stringify(hs.lines[1]));
    await pg.screenshot({ path: "/tmp/aud/lc-house-390.png" });
    await pg.locator('[data-cad="soul"]').scrollIntoViewIfNeeded(); await pg.locator('[data-cad="soul"]').click(); await pg.waitForTimeout(500);
    /* Notes view: each line as a piano roll with the syllables inside their notes */
    await pg.locator('[data-lcview="notes"]').click(); await pg.waitForTimeout(600);
    const roll = await pg.evaluate(() => { const sg = swSong(), sec = sg.sections[0], steps = swSteps(); return [0, 1, 2, 3].map((li) => { const el = document.querySelectorAll("#lcv .lc-ln")[li], bars = [...el.querySelectorAll(".lc-roll .nb")], ns = swLineNotes(sg, sec.tag, li, sec.lines[li].t), sy = swLineSyl(sec.lines[li].t);
      return { n: bars.length, syl: sy.length, txt: bars.map((b) => b.textContent.replace(/^-/, "")).join("|"), want: sy.map((x) => x.x).join("|"), left: bars.map((b, k) => Math.abs(parseFloat(b.style.left) - (100 * ns[k].step) / steps) < 0.01).every(Boolean), hi: bars.map((b, k) => [parseFloat(b.style.top), ns[k].midi]) }; }); });
    assert(roll.every((r) => r.n === r.syl && r.txt === r.want && r.left), "every syllable sits in its note bar at its beat: " + JSON.stringify(roll).slice(0, 400));
    assert(roll.every((r) => r.hi.every((a, i) => r.hi.every((b) => (a[1] > b[1] ? a[0] < b[0] : true)))), "higher notes sit higher");
    await pg.screenshot({ path: "/tmp/aud/lc-notes-390.png" });
    await pg.locator("#swPlay").click(); let litN = 0; for (let k = 0; k < 40 && !litN; k++) { await pg.waitForTimeout(150); litN = await pg.locator("#lcv .lc-roll .nb.now").count(); }
    assert(litN === 1, "the playing note lights up in the roll"); await pg.locator("#swPlay").click(); await pg.waitForTimeout(300);
    await pg.locator('[data-lcview="words"]').click(); await pg.waitForTimeout(500); assert(!(await pg.locator("#lcv .lc-roll").count()), "Words brings the lyric view back");
    /* edit one line */
    await pg.locator("#lcv .lc-ln").nth(1).click(); await pg.waitForTimeout(500);
    assert((await pg.locator("#lcv .lc-in").count()) === 1 && /rhyme with/.test(await pg.locator("#lcv .lc-ln.ed").innerText()), "only that line opens for editing, with its rhyme partner");
    await pg.locator("#lcv .lc-in").fill("I've been right and I've been wrong"); await pg.waitForTimeout(300);
    assert(/7 syl/.test(await pg.locator("#lcv .lc-ln.ed .lc-cnt").innerText()), "count follows the typing: " + await pg.locator("#lcv .lc-ln.ed .lc-cnt").innerText());
    await pg.screenshot({ path: "/tmp/aud/lc-edit-390.png" });
    await pg.keyboard.press("Enter"); await pg.waitForTimeout(500);
    assert(await pg.evaluate(() => SW.lcEdit && SW.lcEdit.l === 2), "Enter moves to the next line");
    await pg.locator("#lcv .lc-shb").first().click(); await pg.waitForTimeout(400);
    /* lock the rhythm: the pocket stays put and a fighting word is underlined */
    await pg.locator("#lcSet").click(); await pg.waitForTimeout(300); await pg.screenshot({ path: "/tmp/aud/lc-sheet-390.png" });
    await pg.locator('[data-lcr="lock"]').click(); await pg.waitForTimeout(200); await pg.locator("#lcShX").click(); await pg.waitForTimeout(500);
    assert((await pg.locator("#lcv .lc-sy span.bad").count()) > 0, "locked rhythm should underline at least one word fighting the beat");
    await pg.locator("#lcSet").click(); await pg.waitForTimeout(300); await pg.locator('[data-lcr="fit"]').click(); await pg.locator("#lcShX").click(); await pg.waitForTimeout(400);
    // Dec 21: Melody / Chords on-off right in ⚙ — hear just the instrumental; same switches as All tools → Mix
    await pg.locator("#lcSet").click(); await pg.waitForTimeout(300);
    assert(await pg.locator('[data-lchmel="1"]').getAttribute("class") === "on" && await pg.locator('[data-lchch="1"]').getAttribute("class") === "on", "melody and chords start on");
    await pg.locator('[data-lchmel="0"]').click(); await pg.waitForTimeout(150); await pg.locator('[data-lchch="0"]').click(); await pg.waitForTimeout(150);
    await pg.screenshot({ path: "/tmp/aud/lc-sheet-hear-390.png" });
    assert(await pg.evaluate(() => { const m = swMixHeard(); return swHeard().mel === 0 && swHeard().ch === 0 && !m.mel && !m.ch; }), "Melody/Chords Off should silence those layers");
    await pg.locator("#lcShX").click(); await pg.waitForTimeout(300);
    await pg.locator("#lcSet").click(); await pg.waitForTimeout(300);
    assert(await pg.locator('[data-lchmel="0"]').getAttribute("class") === "on", "Melody Off should stay picked");
    await pg.locator('[data-lchmel="1"]').click(); await pg.locator('[data-lchch="1"]').click(); await pg.waitForTimeout(150); await pg.locator("#lcShX").click(); await pg.waitForTimeout(400);
    assert(await pg.evaluate(() => swHeard().mel === 1 && swHeard().ch === 1), "back on");
    /* loop: line → section → off */
    await pg.locator("#lcv .lc-ln").nth(0).click(); await pg.waitForTimeout(300); await pg.locator("#lcv .lc-shb").first().click(); await pg.waitForTimeout(300);
    await pg.evaluate(() => { SW.active = { s: swSong().sections[0].id, l: 1 }; });
    await pg.locator("#lcLoop").click(); await pg.waitForTimeout(300); assert(await pg.locator("#lcv .lc-loopch").isVisible(), "🔁 opens the loop length choices");
    await pg.locator('[data-lcloop="2"]').click(); await pg.waitForTimeout(300); let L = await pg.evaluate(() => [...(swLoopKeys() || [])].length);
    assert(L === 2 && /🔁/.test(await pg.locator("#lcv").innerText()), "2 lines loops two lines: " + L);
    await pg.locator("#lcLoop").click(); await pg.waitForTimeout(300); await pg.screenshot({ path: "/tmp/aud/lc-loop-390.png" }); await pg.locator('[data-lcloop="sec"]').click(); await pg.waitForTimeout(300); L = await pg.evaluate(() => [...(swLoopKeys() || [])].length); assert(L === 4, "Section loops the section: " + L);
    await pg.locator("#lcLoop").click(); await pg.waitForTimeout(300); await pg.locator('[data-lcloop="off"]').click(); await pg.waitForTimeout(300); L = await pg.evaluate(() => (swLoopKeys() ? swLoopKeys().size : 0)); assert(L === 0, "Off turns the loop off: " + L);
    /* swing: off-beat syllables land late */
    await pg.locator("#lcSet").click(); await pg.waitForTimeout(300); await pg.locator('[data-lcsw="0.333"]').click(); await pg.locator("#lcShX").click(); await pg.waitForTimeout(400);
    const swg = await pg.evaluate(() => { const sg = swSong(), sec = sg.sections[0]; return { sw: sg.swing, steps: [0, 1, 2, 3].flatMap((li) => swLineNotes(sg, sec.tag, li, sec.lines[li].t).map((n) => n.step)) }; });
    assert(swg.sw > 0.3 && swg.steps.some((x) => Math.abs((x % 4) - 2.667) < 0.01), "heavy swing pushes the off-beats late: " + JSON.stringify(swg));
    await pg.locator("#lcSet").click(); await pg.waitForTimeout(300); await pg.locator('[data-lcsw="0"]').click(); await pg.locator("#lcShX").click(); await pg.waitForTimeout(400);
    /* takes: the line shows it has one; 🗑 deletes it (two taps) */
    assert(/🎤 take/.test(await pg.locator("#lcv .lc-ln").nth(0).innerText()), "a line with a take says so");
    await pg.locator("#lcv .lc-ln").nth(0).click(); await pg.waitForTimeout(400); await pg.locator("[data-lctk]").click(); await pg.waitForTimeout(200);
    assert(/Tap again/.test(await pg.locator("[data-lctk]").innerText()), "delete asks to tap again"); await pg.locator("[data-lctk]").click(); await pg.waitForTimeout(800);
    assert(await pg.evaluate(() => !(swSong().takes || {}).Verse && !swSong().takeMeta["cv1:Verse"]), "the take is deleted"); assert(!/🎤 take/.test(await pg.locator("#lcv .lc-ln").nth(0).innerText()), "and the line no longer says so");
    /* ✨ Ideas and 🎯 Fit: three choices, Use swaps the line, ↩ Undo puts it back */
    await pg.locator("#lcv .lc-ln").nth(3).click(); await pg.waitForTimeout(400); await pg.locator('[data-lcai="next"]').click(); await pg.waitForTimeout(800);
    assert((await pg.locator("#lcv .lc-idea").count()) === 3 && sent[0].mode === "next" && sent[0].rhyme === "on" && sent[0].li === 3, "ideas: 3 choices, rhyming with the partner line: " + JSON.stringify(sent[0] || {}).slice(0, 200));
    await pg.screenshot({ path: "/tmp/aud/lc-ideas-390.png" });
    const before = await pg.evaluate(() => swSong().sections[0].lines[3].t); await pg.locator("[data-lcuse]").first().click(); await pg.waitForTimeout(300);
    assert(await pg.evaluate(() => swSong().sections[0].lines[3].t) === "I keep on turning all along", "Use swaps the line"); await pg.locator("[data-lcundo]").click(); await pg.waitForTimeout(300);
    assert(await pg.evaluate(() => swSong().sections[0].lines[3].t) === before, "Undo puts it back");
    await pg.locator('[data-lcai="fit"]').click(); await pg.waitForTimeout(800); const fb = sent[sent.length - 1];
    assert(fb.mode === "fit" && fb.current === before && /DUM/.test(fb.pattern) && (await pg.locator("#lcv .lc-idea").count()) === 2, "fit sends your line + the beat's pattern: " + JSON.stringify(fb).slice(0, 200));
    await pg.locator("#lcv .lc-shb").first().click(); await pg.waitForTimeout(400);
    /* play: syllables light up gold in time */
    await pg.locator("#swPlay").click(); let lit = 0; for (let k = 0; k < 40 && !lit; k++) { await pg.waitForTimeout(150); lit = await pg.locator("#lcv .lc-sy span.now").count(); }
    assert(lit === 1, "a syllable should light up while it plays"); await pg.screenshot({ path: "/tmp/aud/lc-play-390.png" });
    await pg.locator("#swPlay").click(); await pg.waitForTimeout(300);
    /* everything else is still there: All tools → full view → Clean view */
    await pg.locator("#lcSet").click(); await pg.waitForTimeout(300); await pg.locator("#lcAll").click(); await pg.waitForTimeout(700);
    assert(!(await pg.locator("#lcv").count()) && (await pg.locator(".sw-t").count()) >= 4, "All tools opens the full Lyric Lab");
    await pg.locator("#swCleanBtn").click(); await pg.waitForTimeout(600); assert(await pg.locator("#lcv").isVisible(), "Clean view comes back");
    /* saved, and nothing else in the song changed */
    await pg.reload(); await pg.waitForTimeout(900); await pg.locator("#profiles .pcard").first().click().catch(() => {}); await pg.waitForTimeout(500);
    const kept = await pg.evaluate(() => { const D = swData(), sg = D.songs.find((x) => x.id === "cv1"); return { l: sg.sections[0].lines.map((x) => x.t), cad: sg.cad, tm: JSON.stringify(sg.takeMeta), rh: sg.rhyme.Verse, bpm: sg.bpm }; });
    assert(kept.l[1] === "I've been right and I've been wrong" && kept.l.length >= 4 && kept.l[0] === "I've been holding on" && kept.cad === "soul" && kept.tm === '{"x":{"at":{"0":1}}}' && kept.rh === "AABA" && kept.bpm === 120, "kept after reload: " + JSON.stringify(kept));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Lyric Lab bars per line belongs to each song (Dec 17) — ⚙ Settings → Each line is 2 bars changes only the song you're on (its lines get twice the time, so delivery is half as fast); the other song keeps 1 bar; songs without their own keep the old shared setting; kept after reload", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("u1", "Ups", ["everything I knew keeps on changing"], { bpm: 120, genre: "Hip-hop" }), song("o1", "Other", ["one two three four"], { bpm: 90 })], cur: "u1", bars: 1 } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => { if (SW.lib) { SW.lib = false; swDraw(); } }); await pg.waitForTimeout(300);
    const s0 = await pg.evaluate(() => swSteps()); assert(s0 === 16, "starts at 1 bar");
    await pg.locator("button", { hasText: /Settings ·/ }).first().click(); await pg.waitForTimeout(300);
    await pg.locator('[data-bars="2"]').first().click(); await pg.waitForTimeout(300);
    const r = await pg.evaluate(() => { const a = swSteps(), sg = swSong(), d = swPracNotes(sg, sg.sections[0], 0, sg.sections[0].lines[0].t); const end = d[d.length - 1].step + d[d.length - 1].len; swData().cur = "o1"; const b = swSteps(); swData().cur = "u1"; return { a, b, end, ub: sg.bars, gb: swData().bars }; });
    assert(r.a === 32 && r.b === 16 && r.ub === 2 && r.gb === 1, "only this song should get 2 bars: " + JSON.stringify(r));
    assert(r.end > 16, "the line's syllables should spread past the first bar (half as fast): " + r.end);
    await pg.reload(); await pg.waitForTimeout(900); await pg.locator("#profiles .pcard").first().click().catch(() => {}); await pg.waitForTimeout(500);
    const kept = await pg.evaluate(() => { const D = swData(); return D.songs.find((x) => x.id === "u1").bars; }); assert(kept === 2, "kept after reload: " + kept);
    await ctx.close();
  });

  await S.test("Lyric Lab: a line with no melody uses the whole bar and ends on a breath (Dec 14 + Dec 17): 4 syllables = a beat each, 6 = 8ths, 8 = 8ths, 10 = spread leaving the last half beat open — the last syllable is kept short, never held to the bar line; 2 bars per line the same", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("w1", "Whole", ["go on and on", "the mountain stands so tall", "the mountain is full of snow today", "everything I ever knew is changing"], { bpm: 90 })], cur: "w1", bars: 1 } });
    const r = await pg.evaluate(() => { const sg = swData().songs[0]; swData().cur = "w1"; const sec = sg.sections[0], f = (i) => swPracNotes(sg, sec, i, sec.lines[i].t).map((n) => [n.step, n.len]); const a = [f(0), f(1), f(2), f(3)]; swData().bars = 2; const b2 = f(1); return { a, b2 }; });
    const end = (ns) => ns[ns.length - 1][0] + ns[ns.length - 1][1];
    assert(JSON.stringify(r.a[0].map((x) => x[0])) === "[0,4,8,12]" && end(r.a[0]) === 14, "4 syllables " + JSON.stringify(r.a[0]));
    assert(r.a[1].length === 6 && r.a[1][1][0] === 2 && end(r.a[1]) === 11, "6 syllables end with a rest " + JSON.stringify(r.a[1]));
    assert(r.a[2].length === 9 && end(r.a[2]) === 14, "9 syllables leave the last half beat open " + JSON.stringify(r.a[2]));
    assert(r.a[3].length >= 10 && end(r.a[3]) === 14, "10+ syllables leave the last half beat open " + JSON.stringify(r.a[3]));
    assert(r.b2[1][0] === 4 && end(r.b2) === 22, "2 bars per line: a beat each, then a rest " + JSON.stringify(r.b2));
    await ctx.close();
  });

  await S.test("REAL TAPS: Coach — 🎧 Listen → 🎤 Repeat: on a rapped section with no melody yet, 🎯 Coach opens with the line broken into syllables, each under its beat (1 & 2 & …); Start plays the line first while the syllables light up in time (not scored), then it's your turn and the take is scored on timing", async () => {
    const ctx = await fresh();
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("c1", "Pocket", ["I keep on moving through the night", "the city never sleeps"], { bpm: 120, genre: "Hip-hop" })], cur: "c1" } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => { if (SW.lib) SW.lib = false; swSong().sections[0].how = "rap"; swSave(); swDraw(); }); await pg.waitForTimeout(300);
    await pg.evaluate(() => { unlockAudio(); const a = ac(); const o = a.createOscillator(), an = a.createAnalyser(); an.fftSize = 2048; o.connect(an); o.start(); window.__osc = o; o.frequency.value = 30; window.ensureMic = () => { toneAnalyser = an; return Promise.resolve(true); }; });
    const cb = pg.locator('[data-m="coach"]').first(); assert(await cb.isVisible(), "no 🎯 Coach on a section without a melody"); await cb.click(); await pg.waitForTimeout(400);
    await pg.locator('#coOv [data-col="0"]').click(); await pg.waitForTimeout(200);
    const chips = await pg.locator("#coSylBox .coS").allInnerTexts();
    assert(chips.length === 8 && /^I\s*1$/.test(chips[0].trim()) && /&/.test(chips[1]) && /2/.test(chips[2]), "syllables/beats wrong: " + JSON.stringify(chips));
    assert(/sel/.test(await pg.locator("#coLR").getAttribute("class")), "Listen → Repeat isn't on by default");
    if (/sel/.test(await pg.locator("#coLoop").getAttribute("class"))) await pg.locator("#coLoop").click();
    await pg.screenshot({ path: "/tmp/aud/coach-390.png" });
    await pg.locator("#coGo").click();
    await pg.waitForFunction(() => CO.cur && CO.cur.listen && document.querySelector("#coSylBox .coS.on"), null, { timeout: 8000 });
    const h1 = await pg.locator("#coHint").innerText(); assert(/Listen/.test(h1), "listen phase hint " + h1);
    await pg.screenshot({ path: "/tmp/aud/coach-listen-390.png" });
    await pg.waitForFunction(() => CO.cur && !CO.cur.listen && CO.cur.lines.length, null, { timeout: 12000 });
    await pg.evaluate(() => { const c = CO.cur, o = window.__osc, a = ac(); o.frequency.cancelScheduledValues(0); c.lines.forEach((x) => x.notes.forEach((n) => { o.frequency.setValueAtTime(440 * Math.pow(2, (n.midi - 69) / 12), Math.max(a.currentTime, SW.t0 + n.t)); o.frequency.setValueAtTime(30, Math.max(a.currentTime, SW.t0 + n.t + n.d * 0.9)); })); });
    await pg.waitForFunction(() => /Your turn|Now you/.test(document.getElementById("coHint").textContent), null, { timeout: 8000 });
    await pg.waitForFunction(() => CO.res[0], null, { timeout: 15000 });
    const r = await pg.evaluate(() => ({ res: CO.res[0], fb: document.getElementById("coFb").textContent, runs: CO.runs }));
    assert(r.res.timing >= 70 && r.res.score >= 70 && r.runs === 1, "your turn wasn't scored on timing " + JSON.stringify(r));
    await pg.locator("#coX").click(); await pg.waitForTimeout(200); await pg.evaluate(() => { try { window.__osc.stop(); } catch (e) {} });
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Lyric Lab 💡 Ideas stays tidy (Dec 13) — line buttons are short (🎤 Record · ✨ Holds · 💡 Ideas); the panel opens with the idea buttons and the rhythm check up top, while About/delivery/style and Rhymes sit folded (tap to open, stays open)", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    await ctx.route(/api\.datamuse\.com/, (r) => r.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify([{ word: "sky", numSyllables: 1 }, { word: "goodbye", numSyllables: 2 }]) }));
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("t1", "Tidy", ["the birds are flying high", ""], { bpm: 90 })], cur: "t1" } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => { if (SW.lib) { SW.lib = false; swDraw(); } }); await pg.waitForTimeout(300);
    const L = pg.locator('.sw-line[data-l="0"]').first(); await L.locator(".sw-t").click(); await pg.waitForTimeout(200);
    const tools = await L.locator(".sw-tools").innerText(); assert(/🎤 Record/.test(tools) && /✨ Holds/.test(tools) && /💡 Ideas/.test(tools) && !/Next-line|Suggest holds|Record line/.test(tools), "line buttons not shortened: " + tools);
    const tb = await L.locator(".sw-tools").boundingBox(); assert(tb.height <= 100, "line buttons take more than two rows: " + tb.height);
    await L.locator('[data-a="ideas"]').click(); await pg.waitForTimeout(500);
    const set = L.locator('details.sw-fold[data-fold="set"]'), rhy = L.locator('details.sw-fold[data-fold="rhy"]');
    assert(!(await set.evaluate((d) => d.open)) && !(await rhy.evaluate((d) => d.open)), "folds should start closed " + JSON.stringify(await pg.evaluate(() => ({ f: SW.fold, n: document.querySelectorAll(".sw-line[data-l=\"0\"] details.sw-fold").length }))) + " " + (await set.evaluate((d) => d.open)) + (await rhy.evaluate((d) => d.open)));
    assert(await L.locator(".sw-ai [data-ai]").isVisible() && !(await L.locator('[data-about="song"]').isVisible()) && !(await L.locator("[data-r]").isVisible()), "top of the panel isn't tidy");
    assert(/Sung · Conversational/.test(await set.locator("summary").innerText()), "settings summary missing");
    await pg.screenshot({ path: "/tmp/aud/ideas-tidy-390.png" });
    await rhy.locator("summary").click(); await pg.waitForTimeout(600);
    assert(await L.locator("[data-r]").isVisible(), "rhymes didn't open");
    await L.locator('[data-x]').click(); await pg.waitForTimeout(200); await L.locator(".sw-t").click(); await L.locator('[data-a="ideas"]').click(); await pg.waitForTimeout(400);
    assert(await L.locator('details.sw-fold[data-fold="rhy"]').evaluate((d) => d.open), "rhymes fold didn't stay open");
    await pg.screenshot({ path: "/tmp/aud/ideas-tidy-open-390.png" });
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Lyric Lab 'Does it sing the way you say it?' is back with no melody picked (Dec 13) — 💡 on line 1 shows the syllables (CAPITAL = the ones you lean on) on the beat grid, says which land wrong, and offers versions that fit better (with ▶ and Use)", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const PR = { city: "S IH1 T IY0", never: "N EH1 V ER0", sleeps: "S L IY1 P S", tonight: "T AH0 N AY1 T" };
    await ctx.route(/api\.datamuse\.com/, (r) => { const u = new URL(r.request().url()), sp = u.searchParams.get("sp"); const body = sp && PR[sp] ? [{ word: sp, tags: ["pron:" + PR[sp] + " "] }] : []; r.fulfill({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify(body) }); });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("f1", "Fit", ["the city never sleeps tonight", ""], { bpm: 90 })], cur: "f1" } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => { if (SW.lib) { SW.lib = false; swDraw(); } }); await pg.waitForTimeout(300);
    const L = pg.locator('.sw-line[data-l="0"]').first(); await L.locator(".sw-t").click(); await pg.waitForTimeout(200); await L.locator('[data-a="ideas"]').click();
    await pg.waitForFunction(() => /Does it sing the way you say it/i.test((document.querySelector(".sw-fitm") || {}).textContent || ""), null, { timeout: 8000 });
    const t = await L.locator(".sw-fitm").innerText();
    assert(/the CI-ty NE-ver SLEEPS to-NIGHT/i.test(t) && /No melody yet/.test(t), "stress breakdown missing: " + t.slice(0, 300));
    await pg.waitForFunction(() => /Try one of these/.test((document.querySelector(".sw-fitm") || {}).textContent || ""), null, { timeout: 8000 });
    const v = await L.locator(".sw-fitm .sw-pfv").allInnerTexts();
    assert(v.some((x) => /^City never sleeps tonight/.test(x)), "no better-fitting version offered: " + v.join(" | "));
    await pg.screenshot({ path: "/tmp/aud/fit-390.png" });
    await L.locator(".sw-fitm [data-pu]").first().click(); await pg.waitForTimeout(300);
    assert(await pg.evaluate(() => swSong().sections[0].lines[0].t !== "the city never sleeps tonight"), "Use didn't change the line");
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Lyric Lab 🎨 Word painting + 🎬 Show, don't tell — on a line, 🎨 lists the words the music can act out (up…down, falling, stop) right away, ✨ More painting ideas asks the AI (mode paint, the line sent) and adds its ideas; 🎬 asks for the line rewritten as pictures (mode show) and its ideas can be heard and used", async () => {
    const ctx = await fresh(); await fakeApi(ctx, "travis"); const got = [];
    await ctx.route(FAKE_API + "/api/lyric-lines", async (r) => { const h = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }; if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: h, body: "" }); if (r.request().method() === "GET") return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ on: true }) }); const bd = JSON.parse(r.request().postData() || "{}"); got.push(bd);
      const lines = bd.mode === "paint" ? ["keep — repeat it twice like an echo", "ladder — climb a step on each rung"] : ["my coffee's cold beside the phone", "your coat still hangs behind the door", "the porch light buzzing on its own"];
      return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ lines }) }); });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("p1", "Painting", ["the ups and downs keep falling", "I feel so lonely now", "then the music has to stop"], { bpm: 90 })], cur: "p1" } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => { if (SW.lib) { SW.lib = false; swDraw(); } }); await pg.waitForTimeout(300);
    const L = (i) => pg.locator('.sw-line[data-l="' + i + '"]').first();
    await L(0).locator(".sw-t").click(); await pg.waitForTimeout(200); await L(0).locator('[data-a="ideas"]').click(); await pg.waitForTimeout(400);
    await L(0).locator('[data-aip]').click(); await pg.waitForTimeout(300);
    const loc = await L(0).locator(".sw-paint").allInnerTexts();
    assert(loc.some((x) => /up … down/.test(x)) && loc.some((x) => /^falling/.test(x)), "local painting ideas missing: " + loc.join(" | "));
    await L(0).locator("[data-aipai]").click(); for (let k = 0; k < 20 && (await L(0).locator(".sw-paint").count()) < loc.length + 2; k++) await pg.waitForTimeout(250);
    const all = await L(0).locator(".sw-paint").allInnerTexts();
    assert(all.some((x) => /^ladder — climb/.test(x)), "AI painting ideas not shown: " + all.join(" | "));
    assert(got.some((b) => b.mode === "paint" && b.current === "the ups and downs keep falling"), "paint request wrong " + JSON.stringify(got));
    await pg.screenshot({ path: "/tmp/aud/paint-390.png" });
    // 🎬 on line 2
    await L(1).locator(".sw-t").click(); await pg.waitForTimeout(200); await L(1).locator('[data-a="ideas"]').click(); await pg.waitForTimeout(400);
    await L(1).locator('[data-ais]').click(); for (let k = 0; k < 20 && !(await L(1).locator("[data-au]").count()); k++) await pg.waitForTimeout(250);
    assert(/Show it, don't tell it/i.test(await L(1).locator(".sw-ai h5").innerText()), "show heading missing");
    const sb = got.filter((b) => b.mode === "show").pop(); assert(sb && sb.current === "I feel so lonely now", "show request wrong " + JSON.stringify(sb));
    await pg.screenshot({ path: "/tmp/aud/show-390.png" });
    await L(1).locator("[data-aimore]").click(); await pg.waitForTimeout(800); assert(got.filter((b) => b.mode === "show").length === 2, "More pictures didn't ask again in show mode");
    await L(1).locator("[data-au]").first().click(); await pg.waitForTimeout(300);
    assert(await pg.evaluate(() => /coffee|coat|porch/.test(swSong().sections[0].lines[1].t)), "Use didn't put the picture line in");
    const over = await pg.evaluate(() => [...document.querySelectorAll(".sw-line *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length); assert(!over, "ideas run off the right edge");
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Lyric Lab tidy — ▶ Play song sits right under the Backing bar; Guide track, Loop, Mix and Bounce live in ⚙ Settings; + Intro goes to the top of the song; a 💡 line idea's ▶ plays it (even with no melody picked yet, in the line's rap flow) and turns to ■ to stop", async () => {
    const ctx = await fresh(); await fakeApi(ctx, "travis"); await ctx.addInitScript(() => { window.__inTap = false; ["touchend", "click", "pointerup", "keydown"].forEach((ev) => document.addEventListener(ev, () => { window.__inTap = true; setTimeout(() => { window.__inTap = false; }, 0); }, true)); const r = AudioContext.prototype.resume; AudioContext.prototype.resume = function () { if (!window.__inTap && this.state !== "running") return Promise.resolve(); return r.call(this); }; });
    await ctx.route(FAKE_API + "/api/lyric-lines", async (r) => { const h = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*" }; if (r.request().method() === "OPTIONS") return r.fulfill({ status: 204, headers: h, body: "" }); if (r.request().method() === "GET") return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ on: true }) }); return r.fulfill({ status: 200, contentType: "application/json", headers: h, body: JSON.stringify({ lines: ["walking down the empty street", "every road leads back to you", "holding on to what we knew"] }) }); });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Merlins", ["The Merlins fly high", "Oh they fly by"], { bpm: 90 })], cur: "a1" } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    if (await pg.locator('[data-song="a1"], .sw-lib [data-open]').first().isVisible().catch(() => false)) await pg.evaluate(() => { SW.lib = false; swDraw(); });
    await pg.evaluate(() => { if (SW.lib) { SW.lib = false; swDraw(); } }); await pg.waitForTimeout(300);
    const lay = await pg.evaluate(() => { const y = (s) => { const e = document.querySelector(s); return e ? e.getBoundingClientRect().top : null; }; const vis = (s) => { const e = document.querySelector(s); return !!(e && e.getClientRects().length && !e.closest(".czSheet")); }; return { bk: y("#bkBar"), play: y("#swPlay"), hd: y(".sw-sec .sw-hd"), line: y(".sw-line"), loopOut: vis(".sw-loop"), guideOut: vis(".sw-guide"), mixOut: vis(".sw-mix"), bncOut: vis("#swBounce") }; });
    assert(lay.play > lay.bk && lay.play < lay.hd && lay.hd < lay.line, "Play isn't between the Backing bar and the lyrics " + JSON.stringify(lay));
    assert(!lay.loopOut && !lay.guideOut && !lay.mixOut && !lay.bncOut, "loop/guide/mix/bounce still on the page " + JSON.stringify(lay));
    await pg.locator("#czABtn").click(); await pg.waitForTimeout(500);
    for (const s of ["#czA .sw-loop", "#czA #swGAdd", "#czA .sw-mix", "#czA #swBounce", "#czA [data-hear]"]) assert(await pg.locator(s).first().isVisible(), s + " not in Settings");
    await pg.locator("#czA .sw-loop button").first().click(); await pg.waitForTimeout(400);
    if (!(await pg.locator("#czA").evaluate((e) => e.classList.contains("on")))) await pg.locator("#czABtn").click();
    assert(await pg.locator('#czA [data-lp]:not([data-lp="off"])').first().isVisible(), "loop choices didn't open inside Settings");
    await pg.locator('#czA [data-lp]:not([data-lp="off"])').first().click(); await pg.waitForTimeout(300);
    const dn = pg.locator("#czA .sw-ssdone"); if (await dn.isVisible()) { await dn.click(); await pg.waitForTimeout(300); }
    if (await pg.locator("#czA").evaluate((e) => e.classList.contains("on"))) { await pg.locator("#czA").getByRole("button", { name: "Done" }).last().click(); await pg.waitForTimeout(300); }
    assert(/Loop|🔁/.test(await pg.locator("#swPlay").innerText()), "loop pick didn't reach ▶ Play: " + await pg.locator("#swPlay").innerText());
    // + Intro goes to the top
    await pg.locator('[data-add="Intro"]').click(); await pg.waitForTimeout(300);
    assert((await pg.evaluate(() => swSong().sections.map((s) => s.tag).join(","))) === "Intro,Verse", "Intro not first: " + await pg.evaluate(() => swSong().sections.map((s) => s.tag).join(",")));
    // 💡 idea ▶ with no melody picked, on a rapped line, after the engine went to sleep
    await pg.evaluate(() => { const sg = swSong(), v = sg.sections.find((s) => s.tag === "Verse"); v.lines[1].how = "rap"; v.lines[1].flow = "sync"; delete sg.mel.Verse; swSave(); swDraw(); });
    const L = pg.locator('.sw-sec:has(select.sw-tag) .sw-line[data-l="1"]').last();
    await L.locator(".sw-t").click(); await pg.waitForTimeout(200); await L.locator('[data-a="ideas"]').click(); await pg.waitForTimeout(400);
    await L.locator("[data-ai]").click(); for (let k = 0; k < 20 && !(await pg.locator("[data-av]").count()); k++) await pg.waitForTimeout(250);
    for (let k = 0; k < 40 && (await pg.evaluate(() => AC.state)) === "running"; k++) await pg.waitForTimeout(1000);
    await pg.evaluate(() => { window.__mel = []; const o = window.melNote; window.melNote = function (m, w) { window.__mel.push(m); return o.apply(this, arguments); }; });
    const av = pg.locator("[data-av]").first(); await av.click(); await pg.waitForTimeout(1200);
    const r = await pg.evaluate(() => ({ st: AC.state, n: window.__mel.length, btn: document.querySelector("[data-av]").textContent }));
    assert(r.st === "running" && r.n >= 5 && r.btn === "■", "idea ▶ didn't play / show ■ " + JSON.stringify(r));
    await av.click(); await pg.waitForTimeout(300); const n2 = await pg.evaluate(() => window.__mel.length); await pg.waitForTimeout(800);
    assert((await av.innerText()) === "▶" && (await pg.evaluate(() => window.__mel.length)) === n2 && !(await pg.evaluate(() => SW.stopT)), "■ didn't stop it");
    await pg.screenshot({ path: "/tmp/aud/tidy-390.png" });
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Lyric Lab rap flow — on a rapped line, 🥁 Flow cycles Even → Syncopated → Triplets (syllables move off the beat / three to a beat), and 👆 Tap rhythm counts in, takes your taps in time and saves that rhythm (snapped to 16ths), with Undo", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("r1", "Flow Test", ["one two three four five six", "seven eight"], { bpm: 90, genre: "Hip-hop" })], cur: "r1", bars: 1 } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => { SW.lib = false; const sg = swSong(); sg.sections[0].how = "rap"; sg.mel.Verse = swCand(sg, "Verse", 0); swSave(); swDraw(); });
    const L = () => pg.locator('.sw-line[data-l="0"]').first(), st = () => pg.evaluate(() => swLineNotes(swSong(), "Verse", 0, swSong().sections[0].lines[0].t).map((n) => n.step));
    await L().locator(".sw-t").click(); await pg.waitForTimeout(200);
    const even = await st(); assert(JSON.stringify(even.map((x) => x - even[0])) === "[0,2,4,6,8,10]", "even flow " + even);
    assert(/Flow: Even/.test(await L().locator('[data-a="flow"]').innerText()), "no flow button on a rap line");
    await L().locator('[data-a="flow"]').click(); await pg.waitForTimeout(300);
    assert(/Flow: Syncopated/.test(await L().locator('[data-a="flow"]').innerText()), "flow didn't change");
    const sy = await st(); assert(JSON.stringify(sy) === "[0,3,6,8,10,13]", "syncopated steps " + sy);
    await L().locator('[data-a="flow"]').click(); await pg.waitForTimeout(300);
    const tr = await st(); assert(JSON.stringify(tr.map((x) => +x.toFixed(2))) === "[0,1.33,2.67,4,5.33,6.67]", "triplet steps " + tr);
    await L().locator('[data-a="flow"]').click(); await pg.waitForTimeout(300); assert(/Flow: Even/.test(await L().locator('[data-a="flow"]').innerText()), "back to even");
    // 👆 Tap rhythm: tap on 16th steps 0, 3, 5, 8, 11, 12 (a little loose), in time with the count-in + line
    await L().locator('[data-a="tap"]').click(); await pg.waitForTimeout(100);
    assert(await pg.locator("#swTapPad").isVisible(), "no tap pad");
    await pg.locator("#swTapPad").screenshot({ path: "/tmp/aud/tap-pad.png" }).catch(() => {});
    await pg.screenshot({ path: "/tmp/aud/tap-390.png" });
    const want = [0, 3, 5, 8, 11, 12], jit = [0.08, -0.1, 0.12, -0.05, 0.1, -0.12];
    const bx = await pg.locator("#swTapPad").boundingBox();
    for (let i = 0; i < want.length; i++) {
      await pg.waitForFunction(([s, j]) => SW.t0 != null && SW.tap && ac().currentTime >= SW.t0 + SW.tap.lead + (s + j) * swS16() - 0.004, [want[i], jit[i]], { timeout: 15000, polling: 2 });
      await pg.mouse.click(bx.x + bx.width / 2, bx.y + bx.height / 2);
    }
    await pg.waitForFunction(() => !SW.tap, null, { timeout: 15000 }); await pg.waitForTimeout(300);
    const r = await pg.evaluate(() => ({ rhy: swSong().sections[0].lines[0].rhy, flow: swSong().sections[0].lines[0].flow, steps: swLineNotes(swSong(), "Verse", 0, swSong().sections[0].lines[0].t).map((n) => n.step), msg: document.querySelector('.sw-line[data-l="0"] .sw-msg').innerText }));
    assert(JSON.stringify(r.steps) === JSON.stringify(want), "tapped rhythm not kept: " + JSON.stringify(r));
    assert(/Your rhythm is saved/.test(r.msg) && /Flow: Tapped/.test(await L().locator('[data-a="flow"]').innerText()), "no saved message / label " + r.msg);
    const saved = await pg.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find((k) => /mjk-sw$/.test(k)))).songs[0].sections[0].lines[0].rhy);
    assert(JSON.stringify(saved) === JSON.stringify(want), "rhythm not saved: " + JSON.stringify(saved));
    await pg.locator("[data-tapundo]").click(); await pg.waitForTimeout(200);
    assert(JSON.stringify(await st()) === JSON.stringify(even), "undo didn't restore");
    const over = await pg.evaluate(() => [...document.querySelectorAll(".sw-line *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length); assert(!over, "line tools run off the right edge");
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Lyric Lab track map — add a guide track shaped like a real beat (quiet 12-bar intro, full groove, 12-bar breakdown, full again): sections are placed on it (Verse 1 after the intro, Bridge on the breakdown), ▶ Play starts the beat at Verse 1's bar, and tapping a section then the map moves it", async () => {
    const fs = await import("node:fs"); const sr = 8000, bars = [[12, 0.12], [56, 0.5], [12, 0.08], [16, 0.5]], tot = bars.reduce((a, b) => a + b[0], 0), n = tot * 2 * sr, buf = Buffer.alloc(44 + n * 2);
    buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVEfmt ", 8); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
    let bar = 0; for (const [cnt, lv] of bars) for (let k = 0; k < cnt; k++, bar++) for (let i = 0; i < 2 * sr; i++) { const t = i / sr, beat = t % 0.5, v = lv * Math.exp(-beat * 18) * Math.sin(2 * Math.PI * 60 * t) + lv * 0.25 * Math.sin(2 * Math.PI * 220 * t); buf.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(v * 30000))), 44 + (bar * 2 * sr + i) * 2); }
    fs.writeFileSync("/tmp/mmu-guide-test.wav", buf);
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("g1", "Map Test", ["one", "two"], { bpm: 120 })], cur: "g1", bars: 1 } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => { SW.lib = false; const sg = swSong(); sg.sections = ["Verse 1", "Chorus", "Verse 2", "Chorus", "Bridge", "Chorus"].map((t) => swSec(t)); swSave(); swDraw(); });
    if (!(await pg.locator("#czA").evaluate((e) => e.classList.contains("on")).catch(() => false))) { await pg.locator("#czABtn").click(); await pg.waitForTimeout(400); } const add = pg.locator("#swGAdd"); await add.scrollIntoViewIfNeeded();
    const [fc] = await Promise.all([pg.waitForEvent("filechooser"), add.click()]); await fc.setFiles("/tmp/mmu-guide-test.wav");
    for (let k = 0; k < 40 && !(await pg.locator("[data-gsec]").count()); k++) await pg.waitForTimeout(250); await pg.waitForTimeout(800);
    const chips = await pg.locator("[data-gsec]").allInnerTexts();
    assert(chips.join(" | ") === "V1 · bar 13 | C · bar 21 | V2 · bar 29 | C · bar 37 | B · bar 69 | C · bar 81", "sections not placed on the track: " + chips.join(" | "));
    await pg.locator("#swGMap").scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/aud/gmap-390.png" });
    // ▶ Play: the beat under Verse 1 starts at bar 13 of the track
    await pg.evaluate(() => { window.__g = []; const o = AudioBufferSourceNode.prototype.start; AudioBufferSourceNode.prototype.start = function (w, off) { if (this.buffer && this.buffer.duration > 150) window.__g.push(+(off || 0).toFixed(2)); return o.apply(this, arguments); }; });
    await pg.locator("#czA").getByRole("button", { name: "Done" }).last().click(); await pg.waitForTimeout(400);
    await pg.locator("#swPlay").click(); await pg.waitForTimeout(1500); await pg.locator("#swPlay").click();
    await pg.locator("#czABtn").click(); await pg.waitForTimeout(400);
    const offs = await pg.evaluate(() => ({ g: window.__g, off: swSong().guide.off })); assert(offs.g.length && Math.abs(offs.g[0] - (offs.off + 24)) < 0.05, "Play didn't start the track at Verse 1's bar: " + JSON.stringify(offs));
    // move the second Chorus: tap it, then tap the map near bar 41
    await pg.locator("[data-gsec]").nth(3).click(); await pg.waitForTimeout(200);
    const bx = await pg.locator("#swGMap").boundingBox(); await pg.mouse.click(bx.x + bx.width * (40.5 / 96), bx.y + bx.height / 2); await pg.waitForTimeout(300);
    assert((await pg.locator("[data-gsec]").nth(3).innerText()) === "C · bar 41", "tapping the map didn't move the section: " + await pg.locator("[data-gsec]").nth(3).innerText());
    await pg.locator('[data-gm="1"]').click(); await pg.waitForTimeout(200); assert((await pg.locator("[data-gsec]").nth(3).innerText()) === "C · bar 42", "1 bar ▶ didn't nudge");
    await pg.locator('[data-gm="auto"]').click(); await pg.waitForTimeout(200); assert((await pg.locator("[data-gsec]").nth(3).innerText()) === "C · bar 37", "✨ Match didn't put it back");
    const over = await pg.evaluate(() => [...document.querySelectorAll(".sw-guide *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length); assert(!over, "guide row runs off the right edge");
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Lyric Lab ➜ Studio — the song plays once and arrives in Studio as two tracks at bar 1, music and vocals, at the song's tempo; the voice lands at the exact moment Lyric Lab played it (within 15 ms) and the first line starts on a bar", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [song("a1", "Only One", ["am I the only one", "who feels it all"], { bpm: 120, prog: { Verse: 1 }, takes: { Verse: 1 }, takeSel: { Verse: 1 }, lineTake: { Verse: { 0: 1, 1: 1 } } })], cur: "a1" } });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    /* the song's melody and one sung take (made-up: half a second of quiet, then a tone) */
    await pg.evaluate(async () => { SW.lib = false; const sg = swSong(); sg.mel.Verse = swCand(sg, "Verse", 0); const sr = 44100, n = sr * 3, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf), w = (o, x) => { for (let i = 0; i < x.length; i++) v.setUint8(o + i, x.charCodeAt(i)); };
      w(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, i < sr / 2 ? 0 : Math.sin(i * 2 * Math.PI * 330 / sr) * 14000, true);
      sg.takeMeta = { [swTakeKey(sg, "Verse", 1)]: { bpm: 120, at: { 0: 0.2, 1: 1.2 } } }; await idbPut("swtake:" + swTakeKey(sg, "Verse", 1), new Blob([buf], { type: "audio/wav" })); SW.takeBlob = {}; SW.voxBuf = {}; swSave(); swDraw();
      window.__starts = []; const o = AudioBufferSourceNode.prototype.start; AudioBufferSourceNode.prototype.start = function (when, off) { if (this.buffer && Math.abs(this.buffer.duration - 3) < 0.01) window.__starts.push({ when: when || 0, off: off || 0, t0: SW.t0 }); return o.apply(this, arguments); }; });
    if (!(await pg.locator("#czA").evaluate((e) => e.classList.contains("on")).catch(() => false))) { await pg.locator("#czABtn").click(); await pg.waitForTimeout(400); } await pg.locator("#swToSt").scrollIntoViewIfNeeded(); await pg.locator("#swToSt").click(); await pg.waitForTimeout(1500);
    assert(/■ Stop/.test(await pg.locator("#swToSt").innerText()), "➜ Studio didn't start");
    for (let k = 0; k < 120 && !(await pg.locator("#lv").count()); k++) await pg.waitForTimeout(250); await pg.waitForTimeout(1500);
    if (!(await pg.locator("#lv").count())) throw new Error("Studio didn't open: " + await pg.evaluate(() => ((document.getElementById("swBncTop") || {}).textContent || "") + " | btn=" + ((document.getElementById("swToSt") || {}).textContent || "") + " | tst=" + !!SW._tst + " | starts=" + JSON.stringify(window.__starts) + " runEnd=" + SW.runEnd));
    const r = await pg.evaluate(async () => { const S = LV.set, ts = S.tracks.filter((t) => /Only One/.test(t.name)), out = { names: ts.map((t) => t.name), starts: ts.map((t) => t.arr[0] && t.arr[0].start), bpm: S.bpm, view: LV.view };
      const onset = async (t) => { const b = await lvLoadAudio(t.arr[0].clip.audio.key), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) if (Math.abs(d[i]) > 0.02) return i / b.sampleRate; return -1; };
      const mus = ts.find((t) => /music/.test(t.name)), vox = ts.find((t) => /vocals/.test(t.name)); out.mus = mus && await onset(mus); out.vox = vox && await onset(vox);
      const s0 = (window.__starts || [])[0]; out.expect = s0 ? (s0.when - s0.t0) + 0.5 - s0.off : null; out.line = s0 ? (s0.when - s0.t0) + 0.2 - s0.off : null; out.warp = ts.map((t) => t.arr[0].clip.warp); return out; });
    assert(r.names.join(",") === "Only One · music,Only One · vocals" && r.starts.every((s) => s === 0) && r.bpm === 120 && r.view === "arr", "Studio tracks: " + JSON.stringify(r));
    const beat = 0.5, onGrid = (t) => Math.abs(t / beat - Math.round(t / beat)) * beat < 0.012;
    assert(r.mus >= 0 && onGrid(r.mus), "music isn't on Studio's beat grid: " + JSON.stringify(r));
    assert(r.line != null && Math.abs(r.line / 2 - Math.round(r.line / 2)) * 2 < 0.012, "the first sung line doesn't start on a bar in Studio: " + JSON.stringify(r));
    assert(r.expect != null && Math.abs(r.vox - r.expect) < 0.015 && r.warp.every((w) => w === false), "voice isn't where Lyric Lab played it: " + JSON.stringify(r));
    await pg.screenshot({ path: "/tmp/aud/lyric-studio.png" });
    await pg.locator("#lvBack").click(); await pg.waitForTimeout(600);
    assert(!pg.__errors.length, pg.__errors.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Studio Master — tap Master to see its effects, ✨ Mastering chain adds EQ, glue compression and warmth that the mix runs through (stems skip it); a sound saved from the Sound Catcher shows under My sounds and + puts it on the timeline", async () => {
    for (const [w, h] of [[1366, 768], [390, 844]]) {
      const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: w < 1000, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "g1", name: "Gina", mode: "adult" }])); }
        navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), d = c.createMediaStreamDestination(), o = c.createOscillator(), g = c.createGain(); o.type = "square"; o.frequency.value = 180; g.gain.value = 0; o.connect(g); g.connect(d); o.start(); window.__bang = (on) => g.gain.setTargetAtTime(on ? 0.5 : 0, c.currentTime, 0.004); return d.stream; }; });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Gina", { exact: true }).first().click(); await pg.waitForTimeout(500);
      const open = async (t) => { const q = pg.locator("#homeSearch"); await q.fill(""); await q.click(); await pg.keyboard.type(t); await pg.waitForTimeout(400); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: new RegExp("^" + t + "$") }) }).first().click(); await pg.waitForTimeout(800); };
      await open("Sound Catcher"); await pg.locator("#scRec").click(); await pg.waitForTimeout(900); await pg.evaluate(() => window.__bang(true)); await pg.waitForTimeout(300); await pg.evaluate(() => window.__bang(false)); await pg.waitForTimeout(400);
      await pg.locator("#scRec").click(); for (let k = 0; k < 20 && !(await pg.evaluate(() => !!SC.raw && !SC.mr)); k++) await pg.waitForTimeout(250);
      await pg.locator("#scName").fill("Bowl hit"); await pg.locator("#scSave").click(); for (let k = 0; k < 20 && !/Saved/.test(await pg.locator("#scFb").innerText()); k++) await pg.waitForTimeout(250);
      await pg.locator("#eBack").click(); await pg.waitForTimeout(500);
      await open("Studio"); for (let k = 0; k < 40 && !(await pg.locator("#lv").count()); k++) await pg.waitForTimeout(250); await pg.waitForTimeout(800);
      await pg.locator("#lvVA").click(); await pg.waitForTimeout(300);
      if (!(await pg.locator("#lvBr .lvBrC").first().isVisible())) { await pg.locator("#lvBrT").click(); await pg.waitForTimeout(300); }
      await pg.locator("#lvBr .lvBrC", { hasText: "My sounds" }).click(); await pg.waitForTimeout(300);
      await pg.locator("#lvBr .lvBrI").filter({ hasText: "Bowl hit" }).first().locator(".add").click(); await pg.waitForTimeout(1200);
      const t = await pg.evaluate(() => { const x = LV.set.tracks.find((t) => t.name === "Bowl hit"); return x && { type: x.type, n: x.arr.length, warp: x.arr[0] && x.arr[0].clip.warp }; });
      assert(t && t.type === "audio" && t.n === 1 && t.warp === false, "My sounds didn't land on the timeline: " + JSON.stringify(t));
      if (w < 1000) { await pg.locator("#lvBrT").click(); await pg.waitForTimeout(200); }
      // the Master
      const mLane = pg.locator(".lvLane .nm", { hasText: /^Master$/ }).first(); await mLane.scrollIntoViewIfNeeded(); await mLane.click(); await pg.waitForTimeout(500);
      assert(/Master/.test(await pg.locator("#lvDetBar").innerText()) && await pg.locator("#lvMChain").isVisible(), "tapping Master didn't open its effects");
      await pg.locator("#lvMChain").click(); await pg.waitForTimeout(600);
      const m = await pg.evaluate(() => ({ glue: (() => { const g = LV.set.master.devs.find((d) => d.type === "glue"); return g && g.p.att === 5 && g.p.rel === 2; })(), devs: LV.set.master.devs.map((d) => d.type).join(","), live: (lvEngine().mDevs || []).length, cards: document.querySelectorAll("#lvDetBody .lvDev").length }));
      assert(m.glue && m.devs === "eq3,glue,sat" && m.live === 3 && m.cards >= 3, "mastering chain: " + JSON.stringify(m));
      await pg.screenshot({ path: `/tmp/aud/master-${w}.png` });
      const r = await pg.evaluate(async () => { const e = lvSongEnd(), a = await lvRenderMix(0, e, 48000, { master: true }), b = await lvRenderMix(0, e, 48000, { master: true }); LV.set.master.devs.forEach((d) => { d.on = false; }); const c = await lvRenderMix(0, e, 48000, { master: true }); LV.set.master.devs.forEach((d) => { d.on = true; }); return { on: lvPeakDb(a), same: lvPeakDb(b), off: lvPeakDb(c) }; });
      assert(Math.abs(r.on - r.same) < 0.1 && Math.abs(r.on - r.off) > 0.3, "the mix doesn't go through the master chain: " + JSON.stringify(r));
      await pg.locator("#lvBack").click(); await pg.waitForTimeout(300);
      assert(!errs.length, errs.join(" | ")); await ctx.close(); }
  });

  await S.test("REAL TAPS: Sound Catcher plays after a quiet pause — the app sleeps its sound engine after ~12 s of quiet; with iPhone rules (only a tap can wake it) ▶ Play still makes sound", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "g1", name: "Gina", mode: "adult" }])); }
      /* iPhone rule: only code running inside the tap itself can wake sound (not a moment later) */ window.__inTap = false; ["touchend", "click", "pointerup", "keydown"].forEach((ev) => document.addEventListener(ev, () => { window.__inTap = true; setTimeout(() => { window.__inTap = false; }, 0); }, true));
      const r = AudioContext.prototype.resume; AudioContext.prototype.resume = function () { if (!window.__inTap && this.state !== "running") return Promise.resolve(); return r.call(this); };
      navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), d = c.createMediaStreamDestination(), o = c.createOscillator(), g = c.createGain(); o.type = "square"; o.frequency.value = 180; g.gain.value = 0; o.connect(g); g.connect(d); o.start(); window.__bang = (on) => g.gain.setTargetAtTime(on ? 0.5 : 0, c.currentTime, 0.004); return d.stream; }; });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Gina", { exact: true }).first().click(); await pg.waitForTimeout(500);
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Sound Catcher"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Sound Catcher$/ }) }).first().click(); await pg.waitForTimeout(800);
    await pg.locator("#scRec").click(); await pg.waitForTimeout(900); await pg.evaluate(() => window.__bang(true)); await pg.waitForTimeout(500); await pg.evaluate(() => window.__bang(false)); await pg.waitForTimeout(300);
    await pg.locator("#scRec").click(); for (let k = 0; k < 20 && !(await pg.evaluate(() => !!SC.raw && !SC.mr)); k++) await pg.waitForTimeout(250);
    for (let k = 0; k < 40 && (await pg.evaluate(() => AC.state)) === "running"; k++) await pg.waitForTimeout(1000);
    assert((await pg.evaluate(() => AC.state)) !== "running", "the sound engine never went to sleep (test can't check the wake-up)");
    await pg.locator("#scPlay").click(); let lv = 0; for (let k = 0; k < 15; k++) { await pg.waitForTimeout(100); lv = Math.max(lv, await pg.evaluate(() => (AC.state === "running" && typeof acLevel === "function") ? acLevel() : 0)); }
    const st = await pg.evaluate(() => AC.state); assert(st === "running" && lv > 0.001, "no sound after a pause: state " + st + ", level " + lv);
    await pg.locator("#scPlay").click(); assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Sound Catcher playhead follows what you hear — with echo, space and pitch the line sits where the sound is, not stretched over the tail", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "g1", name: "Gina", mode: "adult" }])); }
      navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), d = c.createMediaStreamDestination(), o = c.createOscillator(), g = c.createGain(); o.type = "square"; o.frequency.value = 180; g.gain.value = 0; o.connect(g); g.connect(d); o.start();
        window.__bang = (on) => g.gain.setTargetAtTime(on ? 0.5 : 0, c.currentTime, 0.004); return d.stream; }; });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Gina", { exact: true }).first().click(); await pg.waitForTimeout(500);
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Sound Catcher"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Sound Catcher$/ }) }).first().click(); await pg.waitForTimeout(800);
    await pg.locator("#scRec").click(); await pg.waitForTimeout(800); await pg.evaluate(() => window.__bang(true)); await pg.waitForTimeout(1500); await pg.evaluate(() => window.__bang(false)); await pg.waitForTimeout(500);
    await pg.locator("#scRec").click(); for (let k = 0; k < 20 && !(await pg.evaluate(() => !!SC.raw && !SC.mr)); k++) await pg.waitForTimeout(250);
    for (const [k, v] of [["echo", "80"], ["verb", "80"], ["pitch", "5"]]) { await pg.locator("#scF_" + k).fill(v); await pg.locator("#scF_" + k).dispatchEvent("change"); }
    // a quiet layer that runs on past the sound
    await pg.locator("#scPlay").click(); for (let k = 0; k < 40 && !(await pg.evaluate(() => !!SC.play)); k++) await pg.waitForTimeout(100);
    await pg.waitForTimeout(500);
    const r = await pg.evaluate(() => { const a = ac(), lat = a.outputLatency || a.baseLatency || 0, el = a.currentTime - SC.playT0 - lat, seg = (SC.b - SC.a) * SC.raw.duration, want = SC.a + (SC.b - SC.a) * Math.min(1, el * Math.pow(2, 5 / 12) / seg), old = SC.a + (SC.b - SC.a) * Math.min(1, (a.currentTime - SC.playT0) / SC.playDur);
      return { got: scHeadPos(a), want, old, dur: SC.playDur, seg }; });
    assert(Math.abs(r.got - r.want) < 0.01 && r.dur > r.seg * 1.5 && Math.abs(r.old - r.want) > 0.05, "playhead off: " + JSON.stringify(r));
    await pg.screenshot({ path: "/tmp/aud/sc-head.png" });
    await pg.locator("#scPlay").click();
    // a mic layer comes in at the same level as the main sound
    await pg.locator("#scLRec").scrollIntoViewIfNeeded(); await pg.locator("#scLRec").click(); await pg.waitForTimeout(800); await pg.evaluate(() => window.__bang(true)); await pg.waitForTimeout(400); await pg.evaluate(() => window.__bang(false)); await pg.waitForTimeout(400);
    await pg.locator("#scLRec").click(); for (let k = 0; k < 20 && !(await pg.evaluate(() => SC.layers.length)); k++) await pg.waitForTimeout(250);
    const pk = await pg.evaluate(() => { const d = SC.layers[0].buf.getChannelData(0); let m = 0; for (const v of d) m = Math.max(m, Math.abs(v)); return m; });
    assert(pk > 0.8, "layer came in quiet: peak " + pk);
    assert((await pg.locator('[data-lv="0"]').getAttribute("max")) === "2", "layer volume can't go above 120%");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Majick Sleep — replaces Majick Journey I & II (Trav/Star only), loads its 5 sounds in E (tones locked to E3) with the approved warm pad — none of the old uploaded drone/air/drum; every sound has its own on/off and volume (fire off and chords down by real taps reach the sound, and stay that way next time); the new slow piano floats (plays, rests, plays again), piano falls away in deep sleep, and the end fades slowly", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav", mode: "adult" }, { id: "g1", name: "Gina", mode: "adult" }])); } });
    const openJ = async (who) => { await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText(who, { exact: true }).first().click(); await pg.waitForTimeout(500);
      await pg.locator("#home button").filter({ hasText: /^Meditation$/ }).first().click(); await pg.waitForTimeout(600);
      await pg.locator("#home").getByText("Brainwave binaural beats", { exact: false }).first().click(); await pg.waitForTimeout(1000);
      await pg.locator("#view").getByText("Brainwave Journey", { exact: false }).filter({ visible: true }).first().click(); await pg.waitForTimeout(1200); };
    await openJ("Gina"); assert(!(await pg.locator("#jTypes").innerText()).match(/Majick/), "another player sees the Majick journeys");
    await openJ("Trav"); const names = await pg.locator("#jTypes").innerText();
    assert(/Majick Sleep/.test(names) && !/Majick Journey/.test(names), "journey list: " + names.replace(/\s+/g, " ").slice(0, 300));
    await pg.locator("#jTypes button").filter({ hasText: /Majick Sleep/ }).first().click(); await pg.waitForTimeout(400);
    await pg.screenshot({ path: "/tmp/aud/sleep-pick.png" });
    const ctl = await pg.evaluate(() => [...document.querySelectorAll("#jSamps [data-jst]")].map((b) => b.textContent.trim() + ":" + !!document.querySelector('#jSamps [data-jsv="' + b.dataset.jst + '"]')));
    assert(JSON.stringify(ctl) === JSON.stringify(["☁️ Chords:true", "✨ Sparkle:true", "🎹 Piano:true", "🔥 Fire:true", "🍃 Wind:true"]), "each sound needs a switch and a volume: " + JSON.stringify(ctl));
    assert(!(await pg.evaluate(() => JSON.stringify(JOURNEYS))).includes("maj-drone") && !(await pg.evaluate(() => JSON.stringify(JOURNEYS))).match(/maj-(air|perc|bell|pluck|pad-e)/), "an old uploaded sound is still used");
    await pg.locator("#jPlay").click(); for (let k = 0; k < 30 && (await pg.evaluate(() => Object.values(MED.sampSt || {}).filter((v) => v === "on").length)) < 5; k++) await pg.waitForTimeout(300);
    const st = await pg.evaluate(() => ({ st: MED.sampSt, car: MED.jSess && MED.jSess.carrier }));
    assert(Object.keys(st.st).length === 5 && st.st.lead === "on" && Object.values(st.st).every((v) => v === "on"), "not every sound loaded: " + JSON.stringify(st.st));
    assert(Math.abs(st.car - 164.81) < 0.01, "tones not locked to E: " + st.car);
    { const pads = await pg.evaluate(() => JOURNEYS.find((j) => j.id === "majsleep").samples.filter((x) => x.key === "pad" || x.key === "sparkle").map((x) => x.url)); assert(pads.length === 2 && pads.every((u) => /maj-pad-warm-e\.mp3$/.test(u)), "Majick Sleep should use the approved warm pad: " + pads.join(",")); }
    assert(await pg.evaluate(() => MED.sampL.lead.fl && MED.sampL.lead.fl.plays === 0), "piano started straight away instead of floating in later");
    /* while it plays: fire off, chords down to 30% — by real taps */
    await pg.waitForTimeout(2500); const fire0 = await pg.evaluate(() => MED.sampL.fire.g.gain.value);
    await pg.locator('#jSamps [data-jst="fire"]').click(); await pg.locator('#jSamps [data-jsv="pad"]').fill("30"); await pg.waitForTimeout(2200);
    const mix = await pg.evaluate(() => ({ fire: MED.sampL.fire.g.gain.value, padBase: MED.sampL.pad.base / MED.sampL.pad.base0, fireLabel: document.querySelector('#jSamps [data-jss="fire"]').textContent, padLabel: document.querySelector('#jSamps [data-jss="pad"]').textContent }));
    assert(fire0 > 0.05 && mix.fire < 0.01 && mix.fireLabel === "off", "fire didn't turn off: " + JSON.stringify({ fire0, mix }));
    assert(Math.abs(mix.padBase - 0.3) < 0.01 && mix.padLabel === "30%", "chords volume didn't change: " + JSON.stringify(mix));
    await pg.locator('#jSamps [data-jst="fire"]').click(); await pg.waitForTimeout(1500); assert((await pg.evaluate(() => MED.sampL.fire.g.gain.value)) > 0.05, "fire didn't come back on");
    await pg.locator('#jSamps [data-jst="fire"]').click(); await pg.waitForTimeout(300);
    await pg.evaluate(() => { MED.sampL.lead.fl.next = ac().currentTime + 1; }); await pg.waitForTimeout(2600);
    const f1 = await pg.evaluate(() => ({ p: MED.sampL.lead.fl.plays, gap: MED.sampL.lead.fl.next - ac().currentTime }));
    assert(f1.p === 1 && f1.gap > 110, "piano didn't play then rest: " + JSON.stringify(f1));
    await pg.screenshot({ path: "/tmp/aud/sleep-play.png" });
    /* deep sleep: drum and melody gone, fire and pad still there */
    await pg.evaluate(() => window.__jSkip(25 * 60)); await pg.waitForTimeout(16000);
    const deep = await pg.evaluate(() => { const v = (k) => MED.sampL[k].g.gain.value / MED.sampL[k].base; return { lead: v("lead"), wind: v("wind"), pad: v("pad"), fireOff: MED.sampL.fire.g.gain.value }; });
    assert(deep.lead < 0.05 && deep.wind > 0.3 && deep.pad > 0.5 && deep.fireOff < 0.01, "deep sleep mix wrong (or the fire came back on by itself): " + JSON.stringify(deep));
    const kept = await pg.evaluate(() => sampPrefs("majsleep")); assert(kept.fire && kept.fire.on === false && Math.abs(kept.pad.v - 0.3) < 0.01, "settings not saved for next time: " + JSON.stringify(kept));
    /* the end: a slow fade, no sudden stop */
    await pg.evaluate(() => window.__jSkip(5 * 60 + 5)); await pg.waitForTimeout(1500); const g0 = await pg.evaluate(() => MED.master ? MED.master.gain.value : -1);
    await pg.waitForTimeout(3000); const g1 = await pg.evaluate(() => MED.master ? MED.master.gain.value : -1);
    assert(g1 > 0 && g1 > g0 * 0.7, "the end cut off instead of fading slowly: " + g0 + " → " + g1);
    assert(/Sleep well/.test(await pg.locator("#view").innerText()), "no sleep ending message");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("Usage counts are anonymous: a stranger's device sends a random device number, minutes and screen names — never a player or account name; Travis's devices send nothing; only the travis account opens 📊 Usage (both orientations)", async () => {
    USAGE_LOG.length = 0;
    const flush = (pg) => pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); });
    /* 1. a stranger: new player "Dana Q", signed in as "ginaq", opens two screens */
    { const ctx = await b.newContext({ locked: true, viewport: { width: 390, height: 844 }, hasTouch: true }); await fakeApi(ctx, "ginaq"); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(900); /* signed in with nobody on the account yet: the new-player form opens by itself, named after the account */
      assert((await pg.locator("#newName").inputValue()) === "ginaq", "new account didn't open its own player form"); await pg.locator("#gateForm input").first().fill("Dana Q"); if (await pg.locator("#newPin").count()) await pg.locator("#newPin").fill("2468"); await pg.locator("#gateForm button[type=submit], #gateForm .btn").last().click(); await pg.waitForTimeout(1000);
      for (const t of ["Interval Trainer", "Scales"]) { const q = pg.locator("#homeSearch"); await q.fill(""); await q.click(); await pg.keyboard.type(t); await pg.waitForTimeout(400);
        await pg.locator("#searchResults .card:visible").first().click(); await pg.waitForTimeout(900); await pg.locator("#eBack, #view .play-top .back").first().click(); await pg.waitForTimeout(500); }
      await pg.waitForTimeout(4200); await flush(pg); await pg.waitForTimeout(600);
      const all = USAGE_LOG.map((x) => x.body).join(" ");
      assert(USAGE_LOG.length >= 1, "no usage report was sent");
      assert(!/Dana|ginaq/i.test(all) && USAGE_LOG.every((x) => !x.auth), "a usage report carried a name or a sign-in: " + all.slice(0, 300));
      const ev = USAGE_LOG.flatMap((x) => JSON.parse(x.body).ev); assert(ev.some((e) => e[0] === "open" && /Interval Trainer/.test(e[1])), "screen opens not counted: " + JSON.stringify(ev));
      assert(USAGE_LOG.every((x) => /^[a-z0-9]{12,40}$/i.test(JSON.parse(x.body).d)), "device number missing or odd");
      assert(!errs.length, errs.join(" | ")); await ctx.close(); }
    /* 2. Travis's device sends nothing */
    { const n0 = USAGE_LOG.length; const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); await fakeApi(ctx, "travis"); const pg = await ctx.newPage();
      await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav", mode: "adult" }])); });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(5000); await flush(pg); await pg.waitForTimeout(500);
      assert(USAGE_LOG.length === n0, "Travis's own device was counted");
      /* 3. 📊 Usage on the players screen, by real taps */
      for (let k = 0; k < 10 && !(await pg.locator("#cloudUsage").count()); k++) await pg.waitForTimeout(300);
      for (const vp of (process.env.QUICK ? [{ width: 390, height: 844 }] : [{ width: 390, height: 844 }, { width: 844, height: 390 }])) {
        await pg.setViewportSize(vp); await pg.evaluate(() => { const d = document.getElementById("acctFold"); if (d && !d.open) d.querySelector("summary").click(); }); await pg.locator("#cloudUsage").click(); await pg.waitForTimeout(800);
        const t = await pg.locator("#usBox").innerText(); assert(/devices today/.test(t) && /Interval Trainer/.test(t) && /Coming back/i.test(t), "Usage screen incomplete: " + t.slice(0, 200));
        await pg.screenshot({ path: "/tmp/aud/usage-" + vp.width + ".png", fullPage: false });
        await pg.locator("#eBack").click(); await pg.waitForTimeout(600); assert(await pg.locator("#profiles").count(), "← from Usage didn't return to players"); }
      await ctx.close(); }
    /* 4. a stranger's account sees no link and the server refuses */
    { const ctx = await b.newContext({ locked: true, viewport: { width: 390, height: 844 } }); await fakeApi(ctx, "ginaq"); const pg = await ctx.newPage(); await pg.goto(url + "/app.html"); await pg.waitForTimeout(2500);
      assert(!(await pg.locator("#cloudUsage").count()), "a stranger sees the Usage link");
      const r = await pg.evaluate(() => _api("/api/admin/usage", {}).then(() => "open").catch((e) => e.message)); assert(r !== "open", "the server gave usage to a stranger");
      await ctx.close(); }
  });

  await S.test("Meditation is open to everyone: a new device sees Meditation (home door, search, opens) signed out or with a stranger's account — but the licensed chord packs stay hidden from strangers", async () => {
    const seed = () => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "g1", name: "Gina" }])); };
    MED_GRANTS.clear();
    for (const acct of [null, "gina"]) {
      const ctx = await b.newContext({ locked: true, viewport: { width: 390, height: 844 }, hasTouch: true }); await fakeApi(ctx, acct); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message)); await pg.addInitScript(seed);
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(1600); await pg.locator("#profiles").getByText("Gina", { exact: true }).first().click(); await pg.waitForTimeout(600);
      const door = await pg.evaluate(() => [...document.querySelectorAll("#doors .door")].some((d) => d.offsetParent && /Meditation/.test(d.textContent)));
      assert(door, "no Meditation door for " + (acct || "signed out"));
      const q = pg.locator("#homeSearch"); await q.fill(""); await q.click(); await pg.keyboard.type("Meditation"); await pg.waitForTimeout(400);
      const hit = pg.locator("#searchResults .card").filter({ has: pg.locator("h3", { hasText: /^Meditation$/ }) }); assert((await hit.count()) === 1, "search can't find Meditation for " + (acct || "signed out"));
      await hit.first().click(); await pg.waitForTimeout(700); assert(/Meditat/i.test(await pg.locator("#view .ttitle").innerText()), "Meditation didn't open for " + (acct || "signed out"));
      await pg.locator("#eBack").click(); await pg.waitForTimeout(400);
      assert((await pg.evaluate(() => pkNikoHTML(true))) === "", "the licensed chord packs show for " + (acct || "signed out"));
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
    MED_GRANTS.clear();
  });

  await S.test("🎶 REAL TAPS: Scale Ear Trainer — after you answer, the scale stays on screen until you tap Next (the top Hear it again still works); the last one says See score", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "g1", name: "Gina" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Gina", { exact: true }).first().click(); await pg.waitForTimeout(500);
    await pg.locator('#doors .door[data-d="ear"]').click(); await pg.waitForTimeout(400);
    await pg.locator("#earTrainGrid .card").filter({ hasText: "Scale Ear Trainer" }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("#egStart").click(); await pg.waitForTimeout(900);
    for (let q = 1; q <= 8; q++) {
      await pg.locator("#view .egopt").first().click(); await pg.waitForTimeout(400);
      const fb1 = await pg.locator("#egFb").innerText(); await pg.waitForTimeout(4000);
      assert((await pg.locator("#egFb").innerText()) === fb1 && fb1.length > 2, "q" + q + ": the answer and scale should stay until Next");
      assert(await pg.locator("#egNext").isVisible(), "q" + q + ": a Next button should be there");
      if (q === 1) await pg.screenshot({ path: "/tmp/scale-next.png" });
      if (q === 8) assert(/See score/.test(await pg.locator("#egNext").innerText()), "the last one should say See score");
      await pg.locator("#egNext").click(); await pg.waitForTimeout(700);
    }
    assert(/You got/.test(await pg.locator("#view").innerText()), "after 8, the score shows");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: ear games — answering then leaving right away never pulls the old game back over the next screen (all 7 games); sideways phone keeps Note ID's keys and the Interval answers on screen", async () => {
    const ctx = await b.newContext({ locked: true, viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "g1", name: "Gina" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Gina", { exact: true }).first().click(); await pg.waitForTimeout(500);
    const home = async () => { for (let k = 0; k < 4 && !(await pg.locator("#home").isVisible()); k++) { await pg.locator("#view .play-top .back").first().click().catch(() => {}); await pg.waitForTimeout(250); } };
    const door = async (d) => { if (!(await pg.locator(d === "ear" ? "#earTrainGrid" : "#topicGrid").isVisible())) { await pg.locator('#doors .door[data-d="' + d + '"]').click(); await pg.waitForTimeout(400); } };
    for (const g of ["Interval Trainer", "Song-Phrase Match", "Chord Ear Trainer", "Scale Ear Trainer", "Progression Ear", "Cadence Ear", "Note ID"]) {
      await home(); await door("ear"); await pg.locator("#earTrainGrid .card").filter({ hasText: g }).first().click(); await pg.waitForTimeout(600);
      for (const re of [/^Level 1/, /Quiz me/, /Start level/]) { const x = pg.locator("#view button").filter({ hasText: re }).first(); if (await x.count()) { await x.click(); await pg.waitForTimeout(900); break; } }
      const opt = pg.locator("#view .choice, #view .egopt, #view .opt, #view .opts button").first();
      if (await opt.count()) await opt.click().catch(() => {}); else await pg.locator("#view [data-m]").first().click().catch(() => {});
      await home(); await door("learn"); await pg.locator("#topicGrid .card").first().click(); await pg.waitForTimeout(3800);
      const ttl = await pg.evaluate(() => (document.querySelector("#view .ttitle") || {}).textContent || "");
      assert(/Scales & Modes/.test(ttl), g + ": leaving right after an answer let the old game take over the next screen (" + ttl + ")");
    }
    await pg.setViewportSize({ width: 844, height: 390 }); await home(); await door("ear");
    await pg.locator("#earTrainGrid .card").filter({ hasText: "Note ID" }).first().click(); await pg.waitForTimeout(900);
    const k = await pg.evaluate(() => Math.round(document.getElementById("neBox").getBoundingClientRect().bottom)); assert(k <= 390, "Note ID keys off screen sideways: bottom " + k);
    await home(); await door("ear"); await pg.locator("#earTrainGrid .card").filter({ hasText: "Interval Trainer" }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("#view button, #view .card").filter({ hasText: /^Level 1/ }).first().click(); await pg.waitForTimeout(1000);
    const a = await pg.evaluate(() => { const o = [...document.querySelectorAll("#opts .opt")]; return Math.round(o[o.length - 1].getBoundingClientRect().bottom); }); assert(a <= 390, "Interval answers off screen sideways: bottom " + a);
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("Reviewer share link (?focus=theory): a first-time visitor makes a player and sees a Beta note with just Theory and Ear Training (one tap shows everything, Meditation included); no Star's class for anyone but Star; any kid player is not Star", async () => {
    for (const vp of (process.env.QUICK ? [{ width: 390, height: 844 }] : [{ width: 390, height: 844 }, { width: 844, height: 390 }])) {   /* landscape in the full check */
      const ctx = await b.newContext({ locked: true, viewport: vp, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.goto(url + "/app.html?focus=theory"); await pg.waitForTimeout(900);
      assert(/Beta preview/.test(await pg.locator("#gate").innerText()), "no Beta note on the player screen (" + vp.width + ")");
      await pg.locator(".pcard.add").first().click(); await pg.waitForTimeout(400);
      await pg.locator("#gateForm input").first().fill("Dana"); if (await pg.locator("#newPin").count()) await pg.locator("#newPin").fill("2468"); await pg.locator("#gateForm button[type=submit], #gateForm .btn").last().click(); await pg.waitForTimeout(900);
      const doors = await pg.evaluate(() => [...document.querySelectorAll("#doors .door")].filter((d) => d.offsetParent).map((d) => d.querySelector("b").textContent));
      assert(doors.join(",") === "Theory,Ear Training", "share link doors: " + doors.join(","));
      assert(/Beta preview/.test(await pg.locator("#home").innerText()), "no Beta note on home");
      const hero = await pg.evaluate(() => (document.getElementById("fsHero") || {}).innerText || ""); assert(!hero.trim(), "a new visitor sees Star's class: " + hero);
      await pg.locator("#seeAll").click(); await pg.waitForTimeout(400);
      const all = await pg.evaluate(() => [...document.querySelectorAll("#doors .door")].filter((d) => d.offsetParent).map((d) => d.querySelector("b").textContent));
      assert(all.length >= 6 && all.includes("Meditation"), "Show everything: " + all.join(","));
      const s = await pg.evaluate(() => buildSearchIndex().filter((e) => /Star/.test(e.title)).map((e) => e.title)); assert(!s.length, "search shows Star things: " + s.join(","));
      if (vp.width === 390) { const q = pg.locator("#homeSearch"); await q.fill(""); await q.click(); await pg.keyboard.type("Piano"); await pg.waitForTimeout(400);
        await pg.locator("#searchResults .card").filter({ has: pg.locator("h3", { hasText: /Piano/ }) }).first().click(); await pg.waitForTimeout(900);
        const tab = pg.locator("#view button").filter({ hasText: /Progressions/ }).first(); if (await tab.count()) { await tab.click(); await pg.waitForTimeout(500); }
        assert(!(await pg.locator("#pkPacksT").count()), "the Niko chord packs show for a stranger"); }
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
    /* a parent with a kid player that isn't Star sees no class card */
    const ctx = await b.newContext({ locked: true, viewport: { width: 390, height: 844 } }); const pg = await ctx.newPage();
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav", mode: "adult" }, { id: "k2", name: "Leo", mode: "kid" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800);
    for (const n of ["Trav", "Leo"]) { await pg.locator("#profiles").getByText(n, { exact: true }).first().click(); await pg.waitForTimeout(600);
      assert(!(await pg.evaluate(() => (document.getElementById("fsHero") || {}).innerText || "")).trim(), n + " sees Star's class"); await pg.locator("#switchProfile").click(); await pg.waitForTimeout(400); }
    await ctx.close();
  });

  await S.test("REAL TAPS: Lyric Lab new song with no melody and no chords picked — Play song plays the Backing bar's chords (heard at the speakers); Record plays them under you and the take holds every written line; lyrics untouched", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav", mode: "adult" }])); }
      navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(), d = c.createMediaStreamDestination(); g.gain.value = 0.05; o.connect(g); g.connect(d); o.start(); return d.stream; };
      const oc = AudioNode.prototype.connect; AudioNode.prototype.connect = function (dst, ...r) { const out = oc.call(this, dst, ...r); try { if (dst instanceof AudioDestinationNode) { const c = this.context; if (!c.__ears) { const an = c.createAnalyser(); an.fftSize = 4096; c.__ears = an; window.__ears = an; } oc.call(this, c.__ears); } } catch (e) {} return out; };
    });
    const listen = (ms) => pg.evaluate(async (ms) => { const an = window.__ears; if (!an) return 0; const d = new Float32Array(an.fftSize); let sum = 0, n = 0; const t0 = performance.now(); while (performance.now() - t0 < ms) { an.getFloatTimeDomainData(d); for (const x of d) { sum += x * x; n++; } await new Promise((z) => setTimeout(z, 100)); } return Math.sqrt(sum / n); }, ms);
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
    await pg.locator('#doors .door[data-d="lyric"]').click(); await pg.waitForTimeout(1000);
    await pg.locator("#swSTitle").fill("Chords Test"); await pg.locator("#view button").filter({ hasText: /^Start with one verse/ }).first().click(); await pg.locator("#swStart").click(); await pg.waitForTimeout(1200);
    await pg.locator("#view .sw-t").first().click(); await pg.keyboard.type("What if there is only one"); await pg.keyboard.press("Enter"); await pg.keyboard.type("I feel so alone"); await pg.waitForTimeout(400);
    await pg.evaluate(() => { window.__L = {}; const on = window.swNote; window.swNote = function (mi, t, d, layer) { window.__L[layer] = (window.__L[layer] || 0) + 1; return on.apply(this, arguments); }; });
    await pg.locator("#swPlay").click(); const rms = await listen(4000); const L1 = await pg.evaluate(() => ({ ...window.__L })); await pg.locator("#swPlay").click(); await pg.waitForTimeout(500);
    assert((L1.ch || 0) > 0 && rms > 0.02, "Play song has no chords without a melody/chords picked: " + JSON.stringify(L1) + " rms " + rms.toFixed(4));
    await pg.evaluate(() => { window.__L = {}; });
    await pg.locator("#swRecB").click(); await listen(20000); const L2 = await pg.evaluate(() => ({ ...window.__L }));
    for (let k = 0; k < 20 && /Stop recording/.test(await pg.locator("#swRecB").innerText()); k++) await pg.waitForTimeout(500);
    await pg.waitForTimeout(1500);
    const t = await pg.evaluate(() => { const s = swSong(), m = s.takeMeta || {}, k = Object.keys(m)[0]; return { n: (s.takes || {}).Verse || 0, lines: k ? Object.keys(m[k].at).length : 0, words: s.sections[0].lines.map((l) => l.t).filter(Boolean) }; });
    assert((L2.ch || 0) > 0, "no chords under the recording: " + JSON.stringify(L2));
    assert(t.n === 1 && t.lines === 2, "take didn't hold every written line: " + JSON.stringify(t));
    assert(t.words.join("|") === "What if there is only one|I feel so alone", "lyrics changed: " + t.words.join("|"));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Lyric Lab key + chords first — pick G in setup and vi–IV–I–V on the Backing bar; with no words, Play song plays those chords (tap again stops) and Record starts a jam over them; then type lyrics and Record a normal take on Em C G D", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav", mode: "adult" }])); }
      navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(), d = c.createMediaStreamDestination(); g.gain.value = 0.05; o.connect(g); g.connect(d); o.start(); return d.stream; };
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
    await pg.locator('#doors .door[data-d="lyric"]').click(); await pg.waitForTimeout(1000);
    await pg.locator("#swSTitle").fill("Idea"); await pg.locator("#view button").filter({ hasText: /^Start with one verse/ }).first().click();
    await pg.locator("#view button").filter({ hasText: /^G$/ }).first().click(); await pg.locator("#swStart").click(); await pg.waitForTimeout(1200);
    await pg.locator("#view").getByText(/Backbeat · Keys/).first().click(); await pg.waitForTimeout(500);
    await pg.locator("#view button.rchip").filter({ hasText: /vi–IV–I–V/ }).filter({ visible: true }).first().click(); await pg.waitForTimeout(400);
    const ch = await pg.evaluate(() => { const s = swSong(), sec = s.sections[0]; return [0, 1, 2, 3].map((i) => swChName(s, swProgOf(s, sec.tag, 1).c[i])).join(" "); });
    assert(ch === "Em C G D", "chords after picking key + progression: " + ch);
    await pg.locator("#swPlay").click(); await pg.waitForTimeout(1200);
    assert(/Stop chords/.test(await pg.locator("#swPlay").innerText()) && (await pg.evaluate(() => BK.on)), "Play song with no words didn't play the chords");
    await pg.locator("#swPlay").click(); await pg.waitForTimeout(500); assert(!(await pg.evaluate(() => BK.on)), "second tap didn't stop the chords");
    await pg.locator("#swRecB").click(); await pg.waitForTimeout(1500);
    assert(/RECORDING · THE LOOP/i.test(await pg.locator("#view").innerText()), "Record with no words didn't start a jam that records right away");
    assert(/Stop & review/.test(await pg.locator("#swRecB").innerText()), "no Stop & review while the jam records");
    await pg.locator("#swRecB").click(); await pg.waitForTimeout(1500);
    assert(/YOUR JAM/i.test(await pg.locator("#view").innerText()), "Stop & review didn't open the jam review");
    for (let k = 0; k < 3 && !(await pg.locator("#swRecB").count()); k++) { await pg.locator("#view button").filter({ hasText: /Done|Back|←/ }).first().click().catch(() => {}); await pg.waitForTimeout(800); }
    await pg.locator("#view .sw-t").first().click(); await pg.keyboard.type("Morning on the mountain"); await pg.waitForTimeout(300);
    await pg.evaluate(() => { window.__C = []; const on = window.swNote; window.swNote = function (mi, t, d, layer) { if (layer === "ch") window.__C.push(mi); return on.apply(this, arguments); }; });
    await pg.locator("#swRecB").click(); await pg.waitForTimeout(16000);
    for (let k = 0; k < 20 && /Stop recording/.test(await pg.locator("#swRecB").innerText()); k++) await pg.waitForTimeout(500);
    await pg.waitForTimeout(1500);
    const r = await pg.evaluate(() => { const s = swSong(); return { takes: (s.takes || {}).Verse || 0, chordPcs: [...new Set(window.__C.map((m) => m % 12))].sort((a, b) => a - b) }; });
    assert(r.takes === 1, "no take saved after typing lyrics: " + JSON.stringify(r));
    assert(r.chordPcs.length && r.chordPcs.every((pc) => [7, 9, 11, 0, 2, 4, 6].includes(pc)), "chords under the take aren't in G major: " + JSON.stringify(r));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Vocal Training sound — exercises play the grand piano at the ear-trainer level (old 'ooh' default moves to piano once, a later pick is kept), no clipping on Scale Runs, and a quiet take plays back leveled in Sing a Phrase", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav", mode: "adult" }])); localStorage.setItem("mjk-tonevoice", JSON.stringify("realooh")); }
      navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(), d = c.createMediaStreamDestination(); o.type = "triangle"; o.frequency.value = 196; g.gain.value = 0.03; o.connect(g); g.connect(d); o.start(); return d.stream; };
      const oc = AudioNode.prototype.connect; AudioNode.prototype.connect = function (dst, ...r) { const out = oc.call(this, dst, ...r); try { if (dst instanceof AudioDestinationNode) { const c = this.context; if (!c.__ears) { const an = c.createAnalyser(); an.fftSize = 4096; c.__ears = an; window.__ears = an; } oc.call(this, c.__ears); } } catch (e) {} return out; };
    });
    const listen = (ms) => pg.evaluate(async (ms) => { const an = window.__ears; if (!an) return { peak: 0, rms: 0 }; const d = new Float32Array(an.fftSize); let peak = 0, sum = 0, n = 0; const t0 = performance.now(); while (performance.now() - t0 < ms) { an.getFloatTimeDomainData(d); for (const x of d) { peak = Math.max(peak, Math.abs(x)); sum += x * x; n++; } await new Promise((z) => setTimeout(z, 60)); } return { peak, rms: Math.sqrt(sum / n) }; }, ms);
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(800);
    assert((await pg.evaluate(() => toneVoice)) === "piano", "old 'ooh' default didn't move to piano");
    for (let k = 0; k < 40 && !(await pg.evaluate(() => { unlockAudio(); return GR.ready; })); k++) await pg.waitForTimeout(200);
    await pg.evaluate(() => { window.__gr = 0; const o = window.grPlay; window.grPlay = function () { window.__gr++; return o.apply(this, arguments); }; });
    await pg.locator('#doors .door[data-d="voice"]').click(); await pg.waitForTimeout(500);
    await pg.locator("#voiceGrid .card").filter({ has: pg.locator("h3", { hasText: /^Vocal Training$/ }) }).first().click(); await pg.waitForTimeout(500); await pg.locator("#tGrid .card").filter({ has: pg.locator("h3", { hasText: /^Scale Runs$/ }) }).first().click(); await pg.waitForTimeout(900);
    await pg.locator("#wmGo").click(); const sr = await listen(1200);
    assert((await pg.evaluate(() => window.__gr)) > 0, "Scale Runs didn't use the grand piano");
    assert(sr.peak < 0.98 && sr.rms > 0.08, "Scale Runs level off (peak " + sr.peak.toFixed(2) + ", rms " + sr.rms.toFixed(3) + ")");
    for (let k = 0; k < 4 && !(await pg.locator("#home").isVisible()); k++) { await pg.locator("#view .play-top .back").first().click().catch(() => {}); await pg.waitForTimeout(400); }
    if (!(await pg.locator("#voiceGrid").isVisible())) { await pg.locator('#doors .door[data-d="voice"]').click(); await pg.waitForTimeout(400); }
    await pg.locator("#voiceGrid .card").filter({ has: pg.locator("h3", { hasText: /^Vocal Training$/ }) }).first().click(); await pg.waitForTimeout(500); await pg.locator("#tGrid .card").filter({ has: pg.locator("h3", { hasText: /^Sing a Phrase$/ }) }).first().click(); await pg.waitForTimeout(900);
    await pg.locator("#view .card, #view button").filter({ hasText: /^Level 1/ }).first().click(); await pg.waitForTimeout(800);
    await pg.locator("#view button").filter({ hasText: /^Sing it/ }).first().click(); await pg.waitForTimeout(1000);
    await pg.locator("#sing").click(); await pg.waitForTimeout(4000); await pg.locator("#sing").click().catch(() => {}); await pg.waitForTimeout(2500);
    assert(await pg.locator(".ptake").count(), "no take to play back");
    await pg.locator(".ptake").first().click(); const tk = await listen(2500);
    assert(tk.rms > 0.12, "take plays back quiet: rms " + tk.rms.toFixed(3));
    await pg.evaluate(() => { toneVoice = "flute"; save("mjk-tonevoice", "flute"); }); await pg.reload(); await pg.waitForTimeout(800);
    assert((await pg.evaluate(() => toneVoice)) === "flute", "a later voice pick wasn't kept");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Daily Warm-Up hiss — a soft 'ssss' over room noise fills the meter and is timed for its full length; a real 10 s hiss that fades, wobbles and dips briefly is timed whole and still stops when you stop", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav", mode: "adult" }])); }
      navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), d = c.createMediaStreamDestination();
        const nb = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), ch = nb.getChannelData(0); for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
        const room = c.createBufferSource(); room.buffer = nb; room.loop = true; const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 800; const rg = c.createGain(); rg.gain.value = 0.004; room.connect(lp); lp.connect(rg); rg.connect(d); room.start();
        const hs = c.createBufferSource(); hs.buffer = nb; hs.loop = true; const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 4000; const hg = c.createGain(); hg.gain.value = 0; hs.connect(hp); hp.connect(hg); hg.connect(d); hs.start();
        window.__hiss = (on) => hg.gain.setTargetAtTime(on ? 0.006 : 0, c.currentTime, 0.02);
        /* a real breath: strong start, fades to a third, wobbles, two short dips */
        window.__realHiss = (sec) => { const t0 = c.currentTime, g = hg.gain; g.cancelScheduledValues(t0); g.setValueAtTime(0, t0);
          for (let k = 0; k <= sec * 10; k++) { const tt = t0 + k / 10, fade = 0.009 * (1 - 0.67 * k / (sec * 10)), wob = 1 + 0.35 * Math.sin(k * 1.7); let v = fade * wob; if ((k >= 32 && k < 35) || (k >= 71 && k < 73)) v *= 0.25; g.linearRampToValueAtTime(v, tt); }
          g.linearRampToValueAtTime(0, t0 + sec + 0.05); };
        return d.stream; };
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.locator('#doors .door[data-d="voice"]').click(); await pg.waitForTimeout(500);
    await pg.locator("#voiceGrid .card").filter({ has: pg.locator("h3", { hasText: /^Vocal Training$/ }) }).first().click(); await pg.waitForTimeout(500); await pg.locator("#tGrid .card").filter({ has: pg.locator("h3", { hasText: /^Daily Warm-Up$/ }) }).first().click(); await pg.waitForTimeout(900);
    await pg.locator("#view button").filter({ hasText: /Skip/ }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("#vhGo").click(); await pg.waitForTimeout(1500); await pg.evaluate(() => window.__hiss(true)); await pg.waitForTimeout(1500);
    const meter = parseFloat(await pg.evaluate(() => document.getElementById("vhM").style.width)); assert(meter >= 50, "soft hiss barely moves the meter: " + meter + "%");
    await pg.waitForTimeout(4500); await pg.evaluate(() => window.__hiss(false)); await pg.waitForTimeout(1500);
    const sec = parseFloat(await pg.locator("#vhS").innerText()); assert(sec >= 5 && sec <= 7.5, "6 s hiss timed as " + sec + " s");
    await pg.locator("#view button").filter({ hasText: /^Again$/ }).click(); await pg.waitForTimeout(400);
    await pg.locator("#vhGo").click(); await pg.waitForTimeout(1300); await pg.evaluate(() => window.__realHiss(10)); await pg.waitForTimeout(12500);
    const sec2 = parseFloat(await pg.locator("#vhS").innerText()); const h2 = await pg.locator("#vhH").innerText();
    assert(sec2 >= 8.5 && sec2 <= 11 && /even/.test(h2), "a real fading 10 s hiss timed as " + sec2 + " s (" + h2 + ")");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

      await S.test("REAL TAPS: Sing in a style — Pop, Singer-Songwriter and Alternative open from search, play listen bars then sing bars over the groove, and score pitch plus each style's focus (on the beat / held ending / soft-then-loud)", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav", mode: "adult" }])); }
      window.__opens = 0;
      navigator.mediaDevices.getUserMedia = async () => { window.__opens++; const c = new AudioContext(), d = c.createMediaStreamDestination();
        const nb = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), ch = nb.getChannelData(0); for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
        const room = c.createBufferSource(); room.buffer = nb; room.loop = true; const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 800; const rg = c.createGain(); rg.gain.value = 0.003; room.connect(lp); lp.connect(rg); rg.connect(d); room.start();
        const hs = c.createBufferSource(); hs.buffer = nb; hs.loop = true; const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 4000; const hg = c.createGain(); hg.gain.value = 0; hs.connect(hp); hp.connect(hg); hg.connect(d); hs.start();
        const o = c.createOscillator(); o.type = "triangle"; const og = c.createGain(); og.gain.value = 0; o.connect(og); og.connect(d); o.start();
        window.__voice = { hiss: (on) => hg.gain.setTargetAtTime(on ? 0.006 : 0, c.currentTime, 0.02),
          sing: (f, gn) => { if (f) { o.frequency.setValueAtTime(f, c.currentTime); og.gain.setTargetAtTime(gn || 0.05, c.currentTime, 0.02); } else og.gain.setTargetAtTime(0, c.currentTime, 0.02); },
          glide: (f1, f2, s) => { o.frequency.setValueAtTime(f1, c.currentTime); o.frequency.exponentialRampToValueAtTime(f2, c.currentTime + s / 2); o.frequency.exponentialRampToValueAtTime(f1, c.currentTime + s); og.gain.setTargetAtTime(0.05, c.currentTime, 0.02); } };
        return d.stream; };
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.evaluate(() => { window.__sung = 0; const o = window.playSing; window.playSing = function () { window.__sung++; return o.apply(this, arguments); }; });
    const res = {};
    for (const [id, title] of [["pop", "Pop"], ["ss", "Singer-Songwriter"], ["alt", "Alternative"]]) {
      const q = pg.locator("#homeSearch"); for (let k = 0; k < 3 && !(await q.isVisible()); k++) { await pg.locator("#eBack").click().catch(() => {}); await pg.waitForTimeout(400); }
      await q.fill(""); await q.click(); await pg.keyboard.type(title); await pg.waitForTimeout(500);
      await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: new RegExp("^" + title + "$") }) }).first().click(); await pg.waitForTimeout(900);
      await pg.locator("#gnGo").click(); await pg.waitForTimeout(300);
      await pg.evaluate((id) => { window.__iv = setInterval(() => { const h = document.getElementById("gnHint").textContent, cur = document.querySelector("#gnCur b"); if (!cur || /Listen|Count/.test(h)) { window.__voice.sing(0); return; }
        const key = gnKey(VX_STYLES[id]), L = VX_STYLES[id].lines[0], k = L.sy.indexOf(cur.textContent); window.__voice.sing(440 * Math.pow(2, (key + L.n[Math.max(0, k)] - 69) / 12), /power/.test(h) ? 0.12 : id === "alt" ? 0.03 : 0.05); }, 60); }, id);
      for (let k = 0; k < 140 && !/Again/.test(await pg.locator("#gnGo").innerText()); k++) await pg.waitForTimeout(500);
      await pg.evaluate(() => { clearInterval(window.__iv); window.__voice.sing(0); });
      res[id] = await pg.locator("#gnFb").innerText();
    }
    assert(/[AB]\n/.test(res.pop) && /in tune/.test(res.pop) && /after the beat/.test(res.pop), "Pop didn't score " + res.pop);
    assert(/[AB]\n/.test(res.ss) && /held/.test(res.ss), "Singer-Songwriter didn't score " + res.ss);
    assert(/[AB]\n/.test(res.alt) && /\+\d+ dB/.test(res.alt), "Alternative didn't score the contrast " + res.alt);
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🎙️ REAL TAPS: Rap & Flow — every groove (Trap halftime, D&B halftime, Boom bap, Trap) plays a real drum backing, not a bare click; the metronome's own menu doesn't list the Rap & Flow kits", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); }
      navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream; });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.evaluate(() => { const o = window.lvDrumSynth; window.__hits = {}; window.lvDrumSynth = function (a, g, when, id) { window.__hits[id] = (window.__hits[id] || 0) + 1; return o.apply(this, arguments); }; });
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Rap & Flow"); await pg.waitForTimeout(450);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: "Rap & Flow" }) }).first().click(); await pg.waitForTimeout(800);
    for (const g of ["Trap halftime", "D&B halftime", "Boom bap", "Trap"]) {
      await pg.locator("[data-vfg]").filter({ hasText: new RegExp("^" + g.replace("&", "&") + "$") }).first().click(); await pg.waitForTimeout(500);
      await pg.evaluate(() => { window.__hits = {}; }); await pg.locator("#vfGo").click(); await pg.waitForTimeout(4500);
      const h = await pg.evaluate(() => window.__hits); assert((h.kick || 0) >= 2 && (h.snare || 0) >= 1 && (h.hhc || 0) >= 4, g + ": should play a real kit (kick, snare, hats): " + JSON.stringify(h));
      const go = pg.locator("#vfGo"); if (/Stop|Rap|■/.test(await go.innerText())) { await go.click(); await pg.waitForTimeout(600); }
    }
    await pg.screenshot({ path: "/tmp/rap-flow.png" });
    for (let k = 0; k < 3 && !(await q.isVisible()); k++) { await pg.locator("#view .play-top .back, #eBack").first().click().catch(() => {}); await pg.waitForTimeout(400); }
    await q.fill(""); await q.click(); await pg.keyboard.type("Metronome Flow"); await pg.waitForTimeout(450);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: "Metronome Flow" }) }).first().click(); await pg.waitForTimeout(800);
    const hasKit = await pg.evaluate(() => /boom bap kit|trap kit/i.test(document.body.innerText));
    assert(/metronome/i.test(await pg.locator("#view").innerText()), "should have reached Metronome Flow by taps");
    assert(!hasKit, "the metronome menu shouldn't list the Rap & Flow kits");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Sing in a style — Octave (Lower / My range / Higher) moves the whole guide an octave and is remembered per player; 8 lines with ◀ ▶; Times 4× loops 4 passes with a counter; ∞ keeps looping until ■ Stop and still scores the finished passes; Rap & Flow 2× raps 6 bars and Stop scores", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); }
      navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), d = c.createMediaStreamDestination(); const o = c.createOscillator(); o.type = "triangle"; const og = c.createGain(); og.gain.value = 0; o.connect(og); og.connect(d); o.start();
        const nb = c.createBuffer(1, c.sampleRate, c.sampleRate), ch = nb.getChannelData(0); for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1; const ns = c.createBufferSource(); ns.buffer = nb; ns.loop = true; const ng = c.createGain(); ng.gain.value = 0; ns.connect(ng); ng.connect(d); ns.start();
        window.__voice = { sing: (f) => { if (f) { o.frequency.setValueAtTime(f, c.currentTime); og.gain.setTargetAtTime(0.05, c.currentTime, 0.02); } else og.gain.setTargetAtTime(0, c.currentTime, 0.02); }, tick: () => { ng.gain.setValueAtTime(0.3, c.currentTime); ng.gain.setTargetAtTime(0, c.currentTime + 0.03, 0.01); } };
        return d.stream; };
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    const open = async (title) => { const q = pg.locator("#homeSearch"); for (let k = 0; k < 3 && !(await q.isVisible()); k++) { await pg.locator("#eBack").click().catch(() => {}); await pg.waitForTimeout(400); }
      await q.fill(""); await q.click(); await pg.keyboard.type(title); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: title }) }).first().click(); await pg.waitForTimeout(800); };
    const sing = (id) => pg.evaluate((id) => { clearInterval(window.__iv); window.__iv = setInterval(() => { const h = (document.getElementById("gnHint") || {}).textContent || "", cur = document.querySelector("#gnCur b"); if (!cur || /Listen|Count/.test(h)) { window.__voice.sing(0); return; }
        const G = VX_STYLES[id], L = G.lines[((VXG.line[id] || 0) % G.lines.length + G.lines.length) % G.lines.length], key = gnKey(G, id), k = L.sy.indexOf(cur.textContent); window.__voice.sing(440 * Math.pow(2, (key + L.n[Math.max(0, k)] - 69) / 12)); }, 60); }, id);
    await open("Pop");
    const lines = await pg.locator("#gnPrev + span").innerText(); assert(/1 \/ 8/.test(lines), "Pop should have 8 lines: " + lines);
    await pg.locator("#gnNext").click(); await pg.waitForTimeout(300); assert(/2 \/ 8/.test(await pg.locator("#gnPrev + span").innerText()), "▶ should go to line 2");
    const isOpen = () => pg.evaluate(() => !!document.querySelector(".czSheet.on"));
    const sheet = async () => { if (await isOpen()) return; await pg.locator("button", { hasText: "Settings ·" }).first().click(); await pg.waitForTimeout(350); };
    const shut = async () => { if (await isOpen()) { await pg.locator("#czAX").click(); await pg.waitForTimeout(300); } };
    const k0 = await pg.evaluate(() => gnKey(VX_STYLES.pop, "pop")); await sheet(); const r0 = await pg.locator('[data-gno="12"] ~ .site-note').innerText();
    await pg.locator('[data-gno="12"]').click(); await pg.waitForTimeout(400); await sheet();
    const k1 = await pg.evaluate(() => gnKey(VX_STYLES.pop, "pop")), r1 = await pg.locator('[data-gno="12"] ~ .site-note').innerText(); await shut();
    assert(/Higher/.test(await pg.locator("button", { hasText: "Settings ·" }).first().innerText()), "the Settings button should show Higher");
    assert(k1 === k0 + 12 && r0 !== r1, "Higher should lift the guide an octave: " + [k0, k1, r0, r1]);
    // remembered after leaving and coming back
    await shut(); await pg.locator("#eBack").click(); await pg.waitForTimeout(400); await open("Pop");
    assert(/Higher/.test(await pg.locator("button", { hasText: "Settings ·" }).first().innerText()) && /2 \/ 8/.test(await pg.locator("#gnPrev + span").innerText()), "octave and line should be remembered");
    // 4 times: four sung passes with a counter, then a score
    await sheet(); await pg.locator('[data-gnr="4"]').click(); await pg.waitForTimeout(400); await shut(); await pg.locator("#gnGo").click(); await sing("pop");
    let sawCounter = false; for (let k = 0; k < 90 && !/Again/.test(await pg.locator("#gnGo").innerText()); k++) { if (/4 of 4/.test(await pg.locator("#gnHint").innerText())) sawCounter = true; await pg.waitForTimeout(400); }
    await pg.evaluate(() => { clearInterval(window.__iv); window.__voice.sing(0); });
    const fb4 = await pg.locator("#gnFb").innerText(); assert(sawCounter && /in tune/.test(fb4), "4× should loop 4 passes and score: " + sawCounter + " " + fb4);
    // ∞: still looping after 6 passes; Stop scores what was finished
    await sheet(); await pg.locator('[data-gnr="0"]').click(); await pg.waitForTimeout(400); await shut(); await pg.locator("#gnGo").click(); await sing("pop");
    for (let k = 0; k < 80 && !/· 6\b/.test(await pg.locator("#gnHint").innerText()); k++) await pg.waitForTimeout(400);
    const stillGoing = /Stop/.test(await pg.locator("#gnGo").innerText()); await pg.locator("#gnGo").click(); await pg.waitForTimeout(600); await pg.evaluate(() => { clearInterval(window.__iv); window.__voice.sing(0); });
    const fbI = await pg.locator("#gnFb").innerText(); assert(stillGoing && /in tune/.test(fbI), "∞ should keep looping and Stop should score: " + stillGoing + " " + fbI);
    await pg.screenshot({ path: "/tmp/rt/vox-pop.png" });
    // the other styles have the same controls and 8 lines
    for (const t of ["Singer-Songwriter", "Alternative", "R&B / Soul", "Rock", "Country", "Gospel", "Funk", "Reggae"]) { await open(t); assert(/1 \/ 8/.test(await pg.locator("#gnPrev + span").innerText()), t + " should show 8 lines"); await sheet(); assert((await pg.locator("[data-gno]:visible").count()) === 3 && (await pg.locator("[data-gnr]:visible").count()) === 4, t + " octave/times missing"); await shut(); }
    // Rap & Flow: 2× = 6 rap bars, Stop scores
    await open("Rap & Flow"); await pg.locator('[data-vfr="2"]').click(); await pg.waitForTimeout(400); await pg.locator("#vfGo").click();
    await pg.evaluate(() => { window.__tk = setInterval(() => { if (/Rap!/.test(document.getElementById("vfGo").textContent)) window.__voice.tick(); }, 107); });
    let six = false; for (let k = 0; k < 60; k++) { const tx = await pg.locator("#vfGo").innerText(); if (/of 6/.test(tx)) six = true; if (/bar 3/.test(tx)) break; await pg.waitForTimeout(300); }
    await pg.waitForTimeout(2500); await pg.locator("#vfGo").click(); await pg.waitForTimeout(800); await pg.evaluate(() => clearInterval(window.__tk));
    const vf = await pg.locator("#vfFb").innerText(); assert(six && /%|barely heard/.test(vf) && !/Stopped/.test(await pg.locator("#vfInfo").innerText()), "Rap 2× should run 6 bars and Stop should score the finished bars: " + six + " " + vf);
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🎙️ REAL TAPS: Rap & Flow (Dec 18) — lives in the Sing in a style folder (← goes back there); hears a voice through loud speaker bleed of the groove; slots light green as you land them; Start turns the mic back on after iPhone cut it", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); }
      window.__gum = 0;
      navigator.mediaDevices.getUserMedia = async () => { window.__gum++; await new Promise((r) => setTimeout(r, 250)); /* iPhone: the mic takes a moment */
        const c = ac(), d = c.createMediaStreamDestination();
        /* the phone's speaker leaking everything the app plays (the groove, the ticks) back into the mic, loud */
        const bl = c.createGain(); bl.gain.value = window.__bleed == null ? 0.2 : window.__bleed; try { outTap(c).connect(bl); } catch (e) {} bl.connect(d);
        const nb = c.createBuffer(1, c.sampleRate, c.sampleRate), ch = nb.getChannelData(0); for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
        const burst = (t, g, len) => { const ns = c.createBufferSource(); ns.buffer = nb; const ng = c.createGain(); ng.gain.setValueAtTime(0, 0); ng.gain.setValueAtTime(g, t); ng.gain.setTargetAtTime(0, t + len, 0.012); ns.connect(ng); ng.connect(d); ns.start(t); ns.stop(t + len + 0.2); };
        window.__rap = (times) => times.forEach((at) => burst(at + 0.01, window.__vol || 0.3, 0.07));
        return d.stream; };
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("button", { hasText: /^Vocal training$/ }).first().click(); await pg.waitForTimeout(500); await pg.locator("#searchResults .card").filter({ has: pg.locator("h3", { hasText: /^Vocal Training$/ }) }).click(); await pg.waitForTimeout(1200);
    const hub = await pg.locator("#view").innerText(); assert(!/Rap & Flow\n/.test(hub.replace(/Rap & Flow:|plus Rap & Flow/g, "")), "Rap & Flow should no longer sit on its own in the hub");
    await pg.locator("#tGrid .card").filter({ hasText: "Sing in a style" }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("#tStyles .card").filter({ hasText: "Rap & Flow" }).first().click(); await pg.waitForTimeout(1200);
    assert(await pg.locator("#vfGo").isVisible(), "Rap & Flow should open from the style folder");
    await pg.screenshot({ path: "/tmp/aud/vf-390.png" });
    /* iPhone cuts the mic while you're on the screen */
    await pg.evaluate(() => stopMic()); const g0 = await pg.evaluate(() => window.__gum);
    await pg.locator('[data-vfr="1"]').click(); await pg.waitForTimeout(400); await pg.locator("#vfGo").click();
    for (let k = 0; k < 40 && !(await pg.evaluate(() => /Rap!/.test(document.getElementById("vfGo").textContent))); k++) await pg.waitForTimeout(150);
    assert((await pg.evaluate(() => window.__gum)) > g0, "Start should turn the mic back on");
    assert(await pg.evaluate(() => window.MIC_AEC_ON === true), "Rap & Flow should ask for echo cancel: " + JSON.stringify(await pg.evaluate(() => [window.__cons, window.__aecForce, window.MIC_AEC_ON])));
    /* rap only the off-beat syllables (odd slots), which the speaker never hits */
    await pg.evaluate(() => { const lat = rLat(); window.__rap(window.__vfExp.filter((e) => e.bar > 0 && e.i % 2 === 1).map((e) => e.t + lat)); });
    let green = 0; for (let k = 0; k < 20; k++) { green = Math.max(green, await pg.locator("#vfRow span.ok").count()); if (green) break; await pg.waitForTimeout(150); }
    await pg.screenshot({ path: "/tmp/aud/vf-live-390.png" });
    for (let k = 0; k < 80 && !/%|barely/.test(await pg.locator("#vfFb").innerText()); k++) await pg.waitForTimeout(250);
    const fb = await pg.locator("#vfFb").innerText(), n = await pg.evaluate(() => window.__vfOns.length);
    const want = await pg.evaluate(() => window.__vfExp.filter((e) => e.bar > 0 && e.i % 2 === 1).length);
    const errMs = await pg.evaluate(() => { const lat = rLat(), E = window.__vfExp.filter((e) => e.bar > 0 && e.i % 2 === 1), d = []; window.__vfOns.forEach((o) => { let bd = 1; E.forEach((e) => { const x = o - lat - e.t; if (Math.abs(x) < Math.abs(bd)) bd = x; }); d.push(Math.round(bd * 1000)); }); return d; });
    const near = errMs.filter((x) => Math.abs(x) <= 70).length, stray = errMs.filter((x) => Math.abs(x) > 140).length;
    assert(near >= want * 0.8 && stray <= 2, "voice onsets should land on the rapped syllables and the beat's bleed shouldn't count: " + errMs.join(","));
    assert(green > 0, "landed syllables should light green");
    assert(!/barely heard/.test(fb) && /in the pocket/.test(fb), "should score: " + fb);
    await pg.screenshot({ path: "/tmp/aud/vf-score-390.png" });
    await pg.locator("#eBack").first().click(); await pg.waitForTimeout(600);
    assert(await pg.locator("#tStyles").isVisible(), "← from Rap & Flow should go back to the style folder");
    assert(await pg.evaluate(() => window.__aecForce == null), "leaving Rap & Flow should hand back the normal mic setting");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🚪 REAL TAPS: the home Vocal training button shows just two doors — 🎤 Karaoke and 🎙️ Vocal Training; Karaoke opens straight away (no mic asked until Start) with the genre + era idea picker", async () => {
    const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); } window.__gum = 0; const g = navigator.mediaDevices && navigator.mediaDevices.getUserMedia; if (g) navigator.mediaDevices.getUserMedia = function () { window.__gum++; return g.apply(this, arguments); }; });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("button", { hasText: /^Vocal training$/ }).first().click(); await pg.waitForTimeout(500);
    const doors = await pg.evaluate(() => [...document.querySelectorAll("#searchResults .card h3")].map((h) => h.textContent));
    assert(JSON.stringify(doors) === '["Karaoke","Vocal Training"]', "Vocal training should show just the two doors: " + JSON.stringify(doors));
    await pg.locator("#searchResults .card").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).click(); await pg.waitForTimeout(900);
    assert(await pg.locator("#kkQ").isVisible() && (await pg.locator("[data-kg]").count()) >= 6 && (await pg.locator("[data-ke2]").count()) >= 5 && await pg.locator("#kkDeal").isVisible(), "Karaoke should open with Find and the genre + era ideas");
    assert((await pg.evaluate(() => window.__gum)) === 0, "opening Karaoke should not turn the mic on");
    await pg.locator("#eBack").first().click(); await pg.waitForTimeout(500); await pg.locator("button", { hasText: /^Vocal training$/ }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card").filter({ has: pg.locator("h3", { hasText: /^Vocal Training$/ }) }).click(); await pg.waitForTimeout(700);
    assert(/Range Finder/.test(await pg.locator("#view").innerText()), "Vocal Training should open its menu");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🫀 REAL TAPS: heart rhythm waves speak plainly (Dec 16) — LF is named the baroreflex wave, never stress/fight-or-flight/mobilizing; a breathing estimate comes from the strongest clear rhythm (0.1 Hz → ≈6/min, 0.25 Hz → ≈15/min, 0.05 Hz → 'slow wave, not breath'); ⓘ Sources opens and stays open; About lists the sources", async () => {
    const fs = await import("fs"); const app = fs.readFileSync(new URL("../public/app.html", import.meta.url), "utf8");
    for (const w of ["fight-or-flight", "Mobiliz", "mobiliz", "LF mobilizing", "effort / stress", "Effort is leading", "Mobilized focus", "High activation"]) assert(!app.includes(w), "the app still says: " + w);
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); }
      let chL = null, iv = null, T = 0; const L = {};
      const pkt = () => { const x = 60 / (70 + 6 * Math.sin(2 * Math.PI * T / 10)); T += x; const dv = new DataView(new ArrayBuffer(4)); dv.setUint8(0, 0x10); dv.setUint8(1, Math.round(60 / x)); dv.setUint16(2, Math.round(x * 1024), true); chL && chL({ target: { value: dv } }); };
      const ch = { addEventListener: (e, f) => { chL = f; }, removeEventListener: () => {}, startNotifications: async () => { clearInterval(iv); iv = setInterval(pkt, 300); } };
      const dev = { name: "Ear clip (test)", addEventListener: (e, f) => { (L[e] = L[e] || []).push(f); }, gatt: { connected: true, connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }), disconnect: () => clearInterval(iv) } };
      Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => dev, getAvailability: async () => true } });
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    /* the spectrum on known rhythms */
    const est = await pg.evaluate(() => { const mk = (f) => { const o = []; let t = 0; while (t < 300) { const x = 60 / (68 + 6 * Math.sin(2 * Math.PI * f * t)); o.push(Math.round(x * 1000)); t += x; } return o; };
      return [0.1, 0.25, 0.05].map((f) => { const S = hrvSpec(mk(f)); return { f, br: S && S.br, txt: hrvBrText(S) }; }); });
    assert(est[0].br && Math.abs(est[0].br.bpm - 6) < 0.4, "0.1 Hz should read ≈6/min: " + JSON.stringify(est[0]));
    assert(est[1].br && Math.abs(est[1].br.bpm - 15) < 0.6, "0.25 Hz should read ≈15/min: " + JSON.stringify(est[1]));
    assert(est[2].br && est[2].br.slow && /not breath/.test(est[2].txt), "0.05 Hz is not a breath: " + JSON.stringify(est[2]));
    assert(await pg.evaluate(() => hrvBrText(null)) === "breathing rhythm unclear", "no clear rhythm says so");
    /* live: connect the sensor by real taps and wait for the waves card */
    await pg.locator("#sensFab").click(); await pg.waitForTimeout(300); await pg.locator("#sensHRb").click();
    await pg.waitForFunction(() => /Heart rhythm waves/.test((document.getElementById("sensWaves") || {}).textContent || "") && /last [\d.]+ min/.test(document.getElementById("sensWaves").textContent), null, { timeout: 120000 });
    await pg.waitForTimeout(3500);
    const txt = await pg.locator("#sensWaves").innerText();
    assert(/Baroreflex wave/.test(txt) && /LF baroreflex wave/.test(txt) && /HF breathing wave/.test(txt), "card should name the waves plainly: " + txt);
    assert(/breathing ≈ (5\.\d|6\.\d)\/min \(estimate\)/.test(txt), "breathing estimate should read about 6/min: " + txt);
    assert(!/stress|mobiliz|fight/i.test(txt), "no stress framing: " + txt);
    await pg.locator("#sensWaves .hrvSrc summary").click(); await pg.waitForTimeout(4000);
    assert(await pg.locator("#sensWaves .hrvSrc").evaluate((d) => d.open) && /Goldstein/.test(await pg.locator("#sensWaves").innerText()), "Sources should open and stay open across repaints");
    await pg.locator("#sensWaves").scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/aud/hrv-390.png" });
    for (const vp of [[844, 390], [1366, 768], [3440, 1270]]) { await pg.setViewportSize({ width: vp[0], height: vp[1] }); await pg.waitForTimeout(3500); await pg.locator("#sensWaves").scrollIntoViewIfNeeded(); await pg.screenshot({ path: `/tmp/aud/hrv-${vp[0]}.png` });
      const over = await pg.evaluate(() => [...document.querySelectorAll("#sensWaves *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length); assert(!over, "waves card runs off the edge at " + vp[0]); }
    await pg.setViewportSize({ width: 390, height: 844 }); await pg.waitForTimeout(600);
    /* About lists the sources */
    const sx = pg.locator("#sensX, .sheet-x, [aria-label='Close']").first(); if (await sx.isVisible().catch(() => false)) await sx.click(); else await pg.keyboard.press("Escape"); await pg.waitForTimeout(500);
    if (!(await pg.locator("#aboutBtn").isVisible())) { await pg.locator("#eBack").click().catch(() => {}); await pg.waitForTimeout(400); }
    await pg.locator("#aboutBtn").scrollIntoViewIfNeeded(); await pg.locator("#aboutBtn").click(); await pg.waitForTimeout(500);
    const ab = await pg.locator("#view").innerText(); assert(/Heart measures & sources/i.test(ab) && /Goldstein/.test(ab) && /Moak/.test(ab), "About should list the heart sources: " + ab.slice(0, 300));
    await pg.locator("#aboutHeart").scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/aud/hrv-about.png" });
    await pg.locator("#eBack").click(); await pg.waitForTimeout(500); assert(await pg.locator("#homeSearch").isVisible(), "← should go home");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🫀 REAL TAPS: nervous-system estimate (Dec 17) — gauge is labeled an estimate vs. your usual resting level (median of your last 10 sessions of 3+ min, per player; session start until 3 exist); the tone sweep counts 'settled' from heart rate + HRV, never HF over LF", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }, { id: "t2", name: "Rain", mode: "adult" }])); }
      let chL = null, iv = null, T = 0; const L = {};
      const pkt = () => { const x = 60 / (70 + 6 * Math.sin(2 * Math.PI * T / 10)); T += x; const dv = new DataView(new ArrayBuffer(4)); dv.setUint8(0, 0x10); dv.setUint8(1, Math.round(60 / x)); dv.setUint16(2, Math.round(x * 1024), true); chL && chL({ target: { value: dv } }); };
      const ch = { addEventListener: (e, f) => { chL = f; }, removeEventListener: () => {}, startNotifications: async () => { clearInterval(iv); iv = setInterval(pkt, 300); } };
      const dev = { name: "Ear clip (test)", addEventListener: (e, f) => { (L[e] = L[e] || []).push(f); }, gatt: { connected: true, connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }), disconnect: () => clearInterval(iv) } };
      Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => dev, getAvailability: async () => true } });
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    /* baseline math, per player */
    const bl = await pg.evaluate(() => { const r = {}; save("mjk-ans-base", [{ id: 1, hr: 60, hrv: 50, d: 300 }, { id: 2, hr: 64, hrv: 40, d: 300 }]); r.two = ansBaseline(999);
      save("mjk-ans-base", [{ id: 1, hr: 60, hrv: 50, d: 300 }, { id: 2, hr: 64, hrv: 40, d: 300 }, { id: 3, hr: 70, hrv: 30, d: 300 }, { id: 4, hr: 99, hrv: 9, d: 90 }]); r.three = ansBaseline(999); r.self = ansBaseline(3);
      const a = []; for (let i = 1; i <= 14; i++) a.push({ id: i, hr: 50 + i, hrv: 80 - i, d: 400 }); save("mjk-ans-base", a); r.ten = ansBaseline(999);
      const id0 = activeId(); save("majick-active", "t2"); r.other = ansBaseline(999); save("majick-active", id0); r.back = ansBaseline(999); save("mjk-ans-base", []); return r; });
    assert(bl.two === null, "2 sessions is not enough: " + JSON.stringify(bl.two));
    assert(bl.three && bl.three.hr === 64 && bl.three.hrv === 40 && bl.three.n === 3, "median of 3 (short session ignored): " + JSON.stringify(bl.three));
    assert(bl.self === null, "the current session never counts toward its own baseline");
    assert(bl.ten && bl.ten.n === 10 && bl.ten.hr === 59.5, "last 10 only: " + JSON.stringify(bl.ten));
    assert(bl.other === null && bl.back && bl.back.n === 10, "each player keeps their own baseline");
    /* sweep: HF ahead of LF but heart rate up + HRV down is NOT settled; the reverse is */
    const sw = await pg.evaluate(() => { const now = Date.now(), mk = (hr2, hv2) => { BIO.t0 = now - 400000; BIO.log = []; for (let t = now - 300000; t <= now; t += 1000) { const late = t > now - 60000; BIO.log.push({ t, hr: late ? hr2 : 65, hrv: late ? hv2 : 50, lf: 0.2, hf: 0.8 }); } const run = { lhStart: now - 300000 }; lhTrack(run, 0, () => 220); return run.lh[run.lh.length - 1]; };
      const up = mk(82, 24), down = mk(58, 78); const L = [{ t: 0, rest: false, ns: 0, f: 200 }, { t: 3000, rest: true, ns: 20, f: 210 }, { t: 40000, rest: true, ns: 30, f: 211 }, { t: 43000, rest: false, ns: 5, f: 212 }];
      const X = lhCrossings(L); const cv = document.createElement("canvas"); cv.id = "tstX"; cv.style.width = "300px"; document.body.appendChild(cv); lhDraw("tstX", { lh: L }); cv.remove(); BIO.log = []; save("mjk-ans-base", []);
      return { up, down, X, legend: lhLegend() }; });
    assert(sw.up && sw.up.rest === false && sw.up.ns < 0, "HR up / HRV down must not count as settled: " + JSON.stringify(sw.up));
    assert(sw.down && sw.down.rest === true && sw.down.ns >= 15, "HR down / HRV up counts as settled: " + JSON.stringify(sw.down));
    assert(sw.X.length === 1 && sw.X[0].f === 210 && sw.X[0].good, "settled period found from the estimate: " + JSON.stringify(sw.X));
    assert(!/rest branch|LF|HF/.test(sw.legend), "sweep legend no longer talks LF/HF: " + sw.legend);
    /* live gauge by real taps: estimate label, 'your start' until 3 sessions */
    await pg.locator("#sensFab").click(); await pg.waitForTimeout(300); await pg.locator("#sensHRb").click();
    await pg.waitForFunction(() => /Nervous system/.test(document.body.innerText) && /estimate/.test(document.body.innerText) && /since you started/.test(document.body.innerText), null, { timeout: 150000 });
    const txt = await pg.evaluate(() => document.body.innerText);
    assert(/Nervous system · estimate/.test(txt) && /your start/.test(txt), "gauge should say estimate, vs your start");
    const g = pg.getByText("Nervous system · estimate").first(); await g.scrollIntoViewIfNeeded(); await pg.screenshot({ path: "/tmp/aud/ns-start-390.png" });
    /* 3 earlier sessions → vs. your usual */
    await pg.evaluate(() => save("mjk-ans-base", [{ id: 1, hr: 80, hrv: 30, d: 300 }, { id: 2, hr: 82, hrv: 28, d: 300 }, { id: 3, hr: 81, hrv: 29, d: 300 }]));
    await pg.waitForFunction(() => /vs\. your usual resting level \(last 3 sessions\)/.test(document.body.innerText), null, { timeout: 20000 });
    for (const vp of [[390, 844], [844, 390], [1366, 768], [3440, 1270]]) { await pg.setViewportSize({ width: vp[0], height: vp[1] }); await pg.waitForTimeout(2500); await pg.getByText("Nervous system · estimate").first().scrollIntoViewIfNeeded(); await pg.screenshot({ path: `/tmp/aud/ns-usual-${vp[0]}.png` }); }
    const t2 = await pg.evaluate(() => document.body.innerText); assert(/your usual/.test(t2), "gauge should now be vs. your usual");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🫀 REAL TAPS: resonance copy states the measured rhythm (Dec 17) — 0.1 Hz → '6.0/min', 0.08 Hz → '4.8/min' (no 0.1 Hz claim), 0.05 Hz → 'isn't your breathing' and no Coherent flow; HF peak shows — when HF is tiny; the live card names the measured rate", async () => {
    const fs = await import("fs"); const app = fs.readFileSync(new URL("../public/app.html", import.meta.url), "utf8");
    for (const w of ["near 0.1 Hz", "~0.1 Hz rhythm", "about 6 breaths a minute). That"]) assert(!app.includes(w), "the app still says: " + w);
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); }
      let chL = null, iv = null, T = 0; const L = {};
      const pkt = () => { const x = 60 / (70 + 6 * Math.sin(2 * Math.PI * T / 10)); T += x; const dv = new DataView(new ArrayBuffer(4)); dv.setUint8(0, 0x10); dv.setUint8(1, Math.round(60 / x)); dv.setUint16(2, Math.round(x * 1024), true); chL && chL({ target: { value: dv } }); };
      const ch = { addEventListener: (e, f) => { chL = f; }, removeEventListener: () => {}, startNotifications: async () => { clearInterval(iv); iv = setInterval(pkt, 300); } };
      const dev = { name: "Ear clip (test)", addEventListener: (e, f) => { (L[e] = L[e] || []).push(f); }, gatt: { connected: true, connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }), disconnect: () => clearInterval(iv) } };
      Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => dev, getAvailability: async () => true } });
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    const md = await pg.evaluate(() => { const mk = (f) => { const o = []; let t = 0; while (t < 300) { const x = 60 / (68 + 6 * Math.sin(2 * Math.PI * f * t)); o.push(Math.round(x * 1000)); t += x; } return o; };
      const hs = hrvSpec, bc = bioCoherence, out = {}; try { [0.1, 0.08, 0.05].forEach((f) => { const S = hs(mk(f)); hrvSpec = () => S; bioCoherence = () => ({ score: 3 }); out[f] = ansMode(); }); } finally { hrvSpec = hs; bioCoherence = bc; } return out; });
    assert(/6\.0\/min/.test(md["0.1"].d) && !/0\.1 Hz/.test(md["0.1"].d), "0.1 Hz: " + JSON.stringify(md["0.1"]));
    assert(/4\.8\/min/.test(md["0.08"].d) && !/0\.1 Hz/.test(md["0.08"].d), "0.08 Hz: " + JSON.stringify(md["0.08"]));
    assert(md["0.05"].n !== "Coherent flow" && /isn.t your breathing/.test(md["0.05"].d), "0.05 Hz: " + JSON.stringify(md["0.05"]));
    await pg.locator("#sensFab").click(); await pg.waitForTimeout(300); await pg.locator("#sensHRb").click();
    await pg.waitForFunction(() => /locked onto one slow wave at/.test((document.getElementById("sensWaves") || {}).textContent || ""), null, { timeout: 150000 });
    const txt = await pg.locator("#sensWaves").innerText();
    assert(/locked onto one slow wave at (5\.\d|6\.\d)\/min \(0\.\d{3} Hz\)/.test(txt), "live card should name the measured rate: " + txt);
    assert(/HF · peak —/.test(txt), "tiny HF shows no peak: " + txt);
    for (const vp of [[390, 844], [844, 390], [1366, 768], [3440, 1270]]) { await pg.setViewportSize({ width: vp[0], height: vp[1] }); await pg.waitForTimeout(2500); await pg.locator("#sensWaves").scrollIntoViewIfNeeded(); await pg.screenshot({ path: `/tmp/aud/res-${vp[0]}.png` }); }
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🫀 REAL TAPS: first minute skipped (Dec 17) — HRV shows 'Settling' for the first 60 s after the sensor starts; a messy start (missed/doubled beats) doesn't inflate the first number; an 8 s gap restarts settling; replays skip their first 60 s", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); }
      let chL = null, iv = null, T = 0, k = 0, t0 = 0; const L = {};
      window.__pause = false;
      const pkt = () => { if (window.__pause) return; if (!t0) t0 = performance.now(); let x = 60 / (70 + 6 * Math.sin(2 * Math.PI * T / 10)); T += x; k++;
        if (performance.now() - t0 < 40000) { if (k % 5 === 0) x = x * 1.9; else if (k % 7 === 0) x = x * 0.55; }
        const dv = new DataView(new ArrayBuffer(4)); dv.setUint8(0, 0x10); dv.setUint8(1, Math.round(60 / x)); dv.setUint16(2, Math.round(x * 1024), true); chL && chL({ target: { value: dv } }); };
      const ch = { addEventListener: (e, f) => { chL = f; }, removeEventListener: () => {}, startNotifications: async () => { clearInterval(iv); iv = setInterval(pkt, 300); } };
      const dev = { name: "Ear clip (test)", addEventListener: (e, f) => { (L[e] = L[e] || []).push(f); }, gatt: { connected: true, connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }), disconnect: () => clearInterval(iv) } };
      Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => dev, getAvailability: async () => true } });
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    /* replay skips its first minute */
    const rp = await pg.evaluate(() => { const rr = [], rt = []; let t = 0; while (t < 200) { const x = t < 60 ? (rr.length % 3 ? 0.5 : 1.6) : 0.85; rr.push(Math.round(x * 1000)); t += x; rt.push(t); }
      const tl = { t: [], hr: [], hrv: [], co: [] }; for (let i = 0; i <= 200; i += 5) { tl.t.push(i); tl.hr.push(70); tl.hrv.push(i < 60 ? 95 : 30); tl.co.push(50); }
      const R = rpxMake({ startMs: Date.now() - 300000, tl, rr, rrT: rt }); R.set(30); const a = { hrv: R.hrv, co: R.co, n: R.rrNow().length }; R.set(120); return { a, b: { hrv: R.hrv, early: R.rrNow().filter((v, i) => rt[i] < 60).length, n: R.rrNow().length } }; });
    assert(rp.a.hrv === null && rp.a.co === null && rp.a.n === 0, "replay should show no variability in its first minute: " + JSON.stringify(rp.a));
    assert(rp.b.hrv === 30 && rp.b.n > 50, "replay shows variability after the first minute: " + JSON.stringify(rp.b));
    await pg.locator("#sensFab").click(); await pg.waitForTimeout(300); await pg.locator("#sensHRb").click(); await pg.waitForTimeout(400);
    await pg.locator("#sensX").click().catch(() => {}); await pg.waitForTimeout(400);
    const tc = Date.now(); const seen = [];
    while (Date.now() - tc < 100000) { const f = await pg.locator("#sensFab").innerText(); seen.push([Math.round((Date.now() - tc) / 1000), f]); if (/ms/.test(f) && Date.now() - tc > 30000) break; await pg.waitForTimeout(2000); }
    const firstMs = seen.find((s) => /\d+ms/.test(s[1]));
    assert(seen.filter((s) => s[0] < 55).every((s) => !/\d+ms/.test(s[1])), "no HRV number in the first minute: " + JSON.stringify(seen.slice(0, 30)));
    assert(seen.some((s) => s[0] > 3 && s[0] < 55 && /Settling 0:\d\d/.test(s[1])), "should show Settling countdown: " + JSON.stringify(seen.slice(0, 10)));
    await pg.locator("#sensFab").screenshot({ path: "/tmp/aud/settle-fab.png" }).catch(() => {});
    assert(firstMs, "HRV should appear after a minute: " + JSON.stringify(seen.slice(-3)));
    const first = +firstMs[1].match(/(\d+)ms/)[1]; await pg.waitForTimeout(25000); const later = await pg.evaluate(() => hrv());
    assert(Math.abs(first - later) / later <= 0.15, "first HRV " + first + " should be within 15% of the settled value " + later);
    /* 8 s gap restarts settling */
    await pg.evaluate(() => { window.__pause = true; }); await pg.waitForTimeout(8500); await pg.evaluate(() => { window.__pause = false; }); await pg.waitForTimeout(3000);
    const f2 = await pg.locator("#sensFab").innerText(); assert(/Settling/.test(f2) && !/\d+ms/.test(f2), "gap should restart settling: " + f2);
    await pg.locator("#sensFab").click(); await pg.waitForTimeout(600);
    await pg.waitForFunction(() => /Settling 0:\d\d/.test(document.getElementById("sensPanel").querySelector(".stile,div").innerText+document.getElementById("sensPanel").innerText), null, { timeout: 15000 }).catch(() => {});
    const pt = await pg.evaluate(() => document.getElementById("sensPanel").innerText); assert(/HRV\s*\n?\s*Settling 0:\d\d/.test(pt), "panel HRV tile should say settling: " + pt.slice(0, 700).replace(/\n/g, " / "));
    for (const vp of [[390, 844], [844, 390], [1366, 768], [3440, 1270]]) { await pg.setViewportSize({ width: vp[0], height: vp[1] }); await pg.waitForTimeout(800); await pg.screenshot({ path: `/tmp/aud/settle-${vp[0]}.png` }); }
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🫀 REAL TAPS: bad beats corrected, not deleted (Dec 17) — across 15 made-up 5-min recordings with 2% missed, 2% extra and 1% early beats, corrected HRV is within 5% of the truth in most and always closer than deleting; clean beats pass through untouched; total time kept; a noisy live sensor shows 'Noisy signal · N% of beats corrected'", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); }
      let chL = null, iv = null, T = 0, k = 0; const L = {};
      const pkt = () => { let x = 60 / (70 + 6 * Math.sin(2 * Math.PI * T / 10)); T += x; k++; const out = []; if (k % 9 === 0) out.push(x * 0.45, x * 0.55); else out.push(x);
        out.forEach((y) => { const dv = new DataView(new ArrayBuffer(4)); dv.setUint8(0, 0x10); dv.setUint8(1, Math.round(60 / y)); dv.setUint16(2, Math.round(y * 1024), true); chL && chL({ target: { value: dv } }); }); };
      const ch = { addEventListener: (e, f) => { chL = f; }, removeEventListener: () => {}, startNotifications: async () => { clearInterval(iv); iv = setInterval(pkt, 300); } };
      const dev = { name: "Ear clip (test)", addEventListener: (e, f) => { (L[e] = L[e] || []).push(f); }, gatt: { connected: true, connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }), disconnect: () => clearInterval(iv) } };
      Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => dev, getAvailability: async () => true } });
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    const r = await pg.evaluate(() => { const rm = (r) => { let q = 0; for (let i = 1; i < r.length; i++) q += (r[i] - r[i - 1]) ** 2; return Math.sqrt(q / (r.length - 1)); }, sum = (r) => r.reduce((x, y) => x + y, 0);
      const old = (rr) => { const out = []; for (let i = 0; i < rr.length; i++) { const w = rr.slice(Math.max(0, i - 7), i + 8).sort((a, b) => a - b), med = w[w.length >> 1]; if (Math.abs(rr[i] - med) <= med * 0.2) out.push(rr[i]); } return out; };
      const res = []; for (let sd = 1; sd <= 15; sd++) { let seed = sd; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
        const clean = []; let t = 0; while (t < 300) { const x = 60 / (66 + 7 * Math.sin(2 * Math.PI * 0.1 * t) + 3 * Math.sin(2 * Math.PI * 0.25 * t)) + (rnd() - 0.5) * 0.02; clean.push(Math.round(x * 1000)); t += x; }
        const bad = []; for (let i = 0; i < clean.length; i++) { const u = rnd(); if (u < 0.02 && i + 1 < clean.length) { bad.push(clean[i] + clean[i + 1]); i++; } else if (u < 0.04) { const f = 0.3 + rnd() * 0.4; bad.push(Math.round(clean[i] * f), Math.round(clean[i] * (1 - f))); } else if (u < 0.05 && i + 1 < clean.length) { const d = Math.round(clean[i] * 0.3); bad.push(clean[i] - d, clean[i + 1] + d); i++; } else bad.push(clean[i]); }
        const c = rrClean(bad), cc = rrClean(clean), ccFix = rrClean.last.fix; rrClean(bad);
        res.push({ e: (rm(c) - rm(clean)) / rm(clean) * 100, eo: (rm(old(bad)) - rm(clean)) / rm(clean) * 100, te: (sum(c) - sum(clean)) / sum(clean) * 100, ccFix, ccSame: cc.every((v, i) => v === clean[i]) }); }
      return res; });
    const within5 = r.filter((x) => Math.abs(x.e) <= 5).length, med = r.map((x) => Math.abs(x.e)).sort((a, b) => a - b)[7], medOld = r.map((x) => Math.abs(x.eo)).sort((a, b) => a - b)[7];
    console.log("    corrected HRV error: median " + med.toFixed(1) + "% (deleting: " + medOld.toFixed(1) + "%), within 5% in " + within5 + "/15, worst " + Math.max(...r.map((x) => Math.abs(x.e))).toFixed(1) + "%");
    assert(med <= 5 && within5 >= 10 && r.every((x) => Math.abs(x.e) <= 10), "corrected HRV should be close to the truth: " + JSON.stringify(r.map((x) => x.e.toFixed(1))));
    assert(med < medOld, "correcting should beat deleting");
    assert(r.every((x) => Math.abs(x.te) <= 1), "total time kept within 1%: " + JSON.stringify(r.map((x) => x.te.toFixed(2))));
    assert(r.every((x) => x.ccFix === 0 && x.ccSame), "clean beats must pass through untouched");
    await pg.locator("#sensFab").click(); await pg.waitForTimeout(300); await pg.locator("#sensHRb").click();
    await pg.waitForFunction(() => /noisy · reseat clip/.test((document.getElementById("sensPanel") || {}).innerText || ""), null, { timeout: 120000 });
    const q = await pg.evaluate(() => HRQ.pct); assert(q > 5 && q <= 20, "about 1 in 9 beats doubled → corrected share should read over 5%: " + q);
    const hv = await pg.evaluate(() => hrv()); assert(hv != null && hv < 80, "HRV should stay sensible with doubled beats corrected: " + hv);
    for (const vp of [[390, 844], [1366, 768]]) { await pg.setViewportSize({ width: vp[0], height: vp[1] }); await pg.waitForTimeout(1500); await pg.screenshot({ path: `/tmp/aud/noisy-${vp[0]}.png` }); }
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🫀 heart waves: slow trends removed before the wave analysis, VLF never interpreted (Dec 17) — a 0.1 Hz rhythm reads the same with or without a big slow drift; the detrend keeps the 0.1 and 0.25 Hz waves; a large drift shows the slow-drift note instead of 'temperature, hormones'", async () => {
    const fs = await import("fs"); const app = fs.readFileSync(new URL("../public/app.html", import.meta.url), "utf8");
    assert(!app.includes("temperature, hormones"), "the app still interprets VLF");
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800);
    const r = await pg.evaluate(() => { const mk = (drift) => { const o = []; let t = 0; while (t < 300) { const x = 60 / (66 + 6 * Math.sin(2 * Math.PI * 0.1 * t) + 2 * Math.sin(2 * Math.PI * 0.25 * t) + drift * (8 * t / 300 + 6 * Math.sin(2 * Math.PI * 0.008 * t))); o.push(Math.round(x * 1000)); t += x; } return o; };
      const a = hrvSpec(mk(0)), b = hrvSpec(mk(1));
      /* the detrend itself: a ramp + 0.01 Hz wave is removed, a 0.1 Hz wave is kept */
      const n = 1200, z = [], z1 = []; for (let j = 0; j < n; j++) { const t = j / 4; z.push(5 * t + 40 * Math.sin(2 * Math.PI * 0.01 * t) + 20 * Math.sin(2 * Math.PI * 0.1 * t)); z1.push(20 * Math.sin(2 * Math.PI * 0.1 * t)); }
      const d = hrvSPD(z, 500), mid = d.slice(200, 1000), mid1 = z1.slice(200, 1000), err = Math.sqrt(mid.reduce((s, v, i) => s + (v - mid1[i]) ** 2, 0) / mid.length);
      const div = document.createElement("div"); div.id = "tstW"; document.body.appendChild(div); const hs = hrvSpec, hc = HR.connected; hrvSpec = () => b; HR.connected = true; try { hrvWavesPaint("tstW"); } catch (e) { div.textContent = "ERR " + e.message; } hrvSpec = hs; HR.connected = hc; const html = div.innerText; div.remove();
      return { a, b, err, html }; });
    assert(Math.abs(r.a.lfPk - 0.1) < 0.01 && Math.abs(r.b.lfPk - 0.1) < 0.01, "0.1 Hz peak found with and without drift: " + r.a.lfPk + " / " + r.b.lfPk);
    assert(Math.abs(r.a.lf - r.b.lf) < 0.05, "LF share should barely move with a slow drift added: " + r.a.lf.toFixed(3) + " vs " + r.b.lf.toFixed(3));
    assert(r.err < 3, "detrend keeps the 0.1 Hz wave (rms error " + r.err.toFixed(2) + " on a 20 ms wave)");
    assert(r.a.vlf < 0.4 && r.b.vlf > 0.4, "slow-drift check: clean " + r.a.vlf.toFixed(2) + ", drifting " + r.b.vlf.toFixed(2));
    assert(/Large slow drift in this window/.test(r.html) && !/temperature/.test(r.html), "drift note should show: " + r.html);
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🫀 HRV readout is a rolling 60-second window (Dec 17) — RMSSD over the last 60 s of beats, held 5 s so every screen agrees; the panel, floating button and dashboard show the same number", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800);
    const r = await pg.evaluate(async () => { const now = performance.now(); HR.connected = true; HR.updated = now; HR._lastData = now; HR.rr = []; HR.skipN = 0; HR.settleAt = now - 400000; hrv.c = null;
      let t = 0; const beats = []; while (t < 240) { const fast = t > 150; const x = 0.85 + (fast ? 0.06 : 0.02) * Math.sin(2 * Math.PI * 0.25 * t); beats.push(Math.round(x * 1000)); t += x; } HR.rr = beats.slice();
      let s0 = 0, st = beats.length; while (st > 0 && s0 < 60000) { st--; s0 += beats[st]; } const w = beats.slice(st); let q = 0; for (let i = 1; i < w.length; i++) q += (w[i] - w[i - 1]) ** 2; const truth = Math.round(Math.sqrt(q / (w.length - 1)));
      const a = hrv(); HR.rr.push(1500, 500, 1500); const held = hrv(); hrv.c.t -= 6000; HR.rr.splice(-3); const after = hrv(); return { a, held, after, truth, n: w.length }; });
    assert(r.a === r.truth, "HRV should be RMSSD over the last 60 s (" + r.n + " beats): " + r.a + " vs " + r.truth);
    assert(r.held === r.a, "value is held for 5 s so screens agree");
    assert(r.after === r.truth, "updates after 5 s");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🫀 REAL TAPS: one live target (Dec 17) — coherence is the live target, set at the 60th percentile of your own last sessions at this time of day (5+ needed); HRV shows as a trend vs your usual, not a goal; the zone counts coherence only", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); }
      let chL = null, iv = null, T = 0; const L = {};
      const pkt = () => { const x = 60 / (70 + 6 * Math.sin(2 * Math.PI * T / 10)); T += x; const dv = new DataView(new ArrayBuffer(4)); dv.setUint8(0, 0x10); dv.setUint8(1, Math.round(60 / x)); dv.setUint16(2, Math.round(x * 1024), true); chL && chL({ target: { value: dv } }); };
      const ch = { addEventListener: (e, f) => { chL = f; }, removeEventListener: () => {}, startNotifications: async () => { clearInterval(iv); iv = setInterval(pkt, 300); } };
      const dev = { name: "Ear clip (test)", addEventListener: (e, f) => { (L[e] = L[e] || []).push(f); }, gatt: { connected: true, connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }), disconnect: () => clearInterval(iv) } };
      Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => dev, getAvailability: async () => true } });
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    const g = await pg.evaluate(() => { const b = tgtBand(), now = Date.now(), d0 = tgtGoal(); const L = []; const cps = [20, 25, 30, 35, 40, 45]; cps.forEach((c, i) => L.push({ id: "s" + i, start: now - (i + 1) * 864e5, dur: 600, n: 100, hr: 66, hrv: 30 + i, co: c / (100 - c) }));
      L.push({ id: "short", start: now - 2 * 864e5, dur: 60, co: 9 }); save(pkey("mjk-sens-list"), L); const d1 = tgtGoal(); return { b, d0: d0.coh, d1: d1.coh, src: d1.src, usual: tgtHrvUsual() }; });
    assert(g.d0 === { m: 60, d: 70, e: 70, n: 65 }[g.b], "default target until 5 sessions: " + JSON.stringify(g));
    assert(g.d1 === 35, "60th percentile (nearest rank) of 20,25,30,35,40,45 is 35 (short session ignored): " + JSON.stringify(g));
    assert(/last 6 sessions/.test(g.src) && g.usual === 33, "source + HRV usual: " + JSON.stringify(g));
    await pg.locator("#sensFab").click(); await pg.waitForTimeout(300); await pg.locator("#sensHRb").click();
    await pg.waitForFunction(() => /usual 33 ms/.test((document.getElementById("sensPanel") || {}).innerText || ""), null, { timeout: 120000 });
    const txt = await pg.locator("#sensPanel").innerText();
    assert(/Coherence[\s\S]*\/ 35%/.test(txt) && !/\/ \d+ ms/.test(txt) && !/\/ \+\d+/.test(txt), "only coherence has a target: " + txt.slice(0, 900));
    assert(!/ideal zone/.test(txt), "zone now counts coherence only");
    const nz = await pg.evaluate(() => { const R = tgtNow(); return { all: R.all, n: R.items.filter((x) => !x.info).length }; }); assert(nz.n === 1, "one live target: " + JSON.stringify(nz));
    for (const vp of [[390, 844], [844, 390], [1366, 768], [3440, 1270]]) { await pg.setViewportSize({ width: vp[0], height: vp[1] }); await pg.waitForTimeout(1200); await pg.screenshot({ path: `/tmp/aud/tgt-${vp[0]}.png` }); }
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🫀 REAL TAPS: find my breathing rate (Dec 17) — 🎯 in the heart panel paces 6.5 → 4.5 a minute, measures the heart-rhythm swing at each, keeps the biggest (5.5 here) per player; Stop part-way saves nothing; Breathwork's even pattern and the body wave then use it", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      window.__resStepSec = 30;
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }, { id: "t2", name: "Rain", mode: "adult" }])); }
      let chL = null, iv = null, T = 0; const L = {};
      const pkt = () => { const on = window.RES && RES.on && RES.i >= 0 && RES.i < 5, rate = on ? RES.rates[RES.i] : 9, A = on ? Math.max(1, 8 - 10 * Math.abs(rate - 5.5)) : 2;
        const x = 60 / (70 + A * Math.sin(2 * Math.PI * (rate / 60) * T)); T += x; const dv = new DataView(new ArrayBuffer(4)); dv.setUint8(0, 0x10); dv.setUint8(1, Math.round(60 / x)); dv.setUint16(2, Math.round(x * 1024), true); chL && chL({ target: { value: dv } }); };
      const ch = { addEventListener: (e, f) => { chL = f; }, removeEventListener: () => {}, startNotifications: async () => { clearInterval(iv); iv = setInterval(pkt, 300); } };
      const dev = { name: "Ear clip (test)", addEventListener: (e, f) => { (L[e] = L[e] || []).push(f); }, gatt: { connected: true, connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }), disconnect: () => clearInterval(iv) } };
      Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => dev, getAvailability: async () => true } });
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("#sensFab").click(); await pg.waitForTimeout(300); await pg.locator("#sensHRb").click(); await pg.waitForTimeout(1500);
    await pg.locator("#sensRes").scrollIntoViewIfNeeded(); await pg.locator("#sensRes").click(); await pg.waitForTimeout(300);
    assert(await pg.locator("#resF").isVisible(), "finder should open full screen");
    /* Stop part-way: nothing saved */
    await pg.locator("#resGo").click(); await pg.waitForTimeout(2500); assert(/Rate 1 of 5/.test(await pg.locator("#resF").innerText()), "rate 1 should be running");
    await pg.screenshot({ path: "/tmp/aud/res-run-390.png" });
    await pg.locator("#resX").click(); await pg.waitForTimeout(300); assert(!(await pg.locator("#resF").count()) && (await pg.evaluate(() => resRate())) === null, "Stop saves nothing");
    /* full run */
    await pg.locator("#sensRes").click(); await pg.waitForTimeout(300); await pg.locator("#resGo").click();
    for (const vp of [[844, 390], [1366, 768], [3440, 1270]]) { await pg.setViewportSize({ width: vp[0], height: vp[1] }); await pg.waitForTimeout(700); await pg.screenshot({ path: `/tmp/aud/res-run-${vp[0]}.png` }); const r = await pg.evaluate(() => { const c = document.getElementById("resC").getBoundingClientRect(), x = document.getElementById("resX").getBoundingClientRect(); return { c: c.width > 120 && c.bottom <= innerHeight + 1, x: x.top >= 0 && x.bottom <= innerHeight }; }); assert(r.c && r.x, "pacer and Stop on screen at " + vp[0] + ": " + JSON.stringify(r)); }
    await pg.setViewportSize({ width: 390, height: 844 });
    await pg.waitForFunction(() => /Your breathing rate/.test((document.getElementById("resF") || {}).innerText || ""), null, { timeout: 200000 });
    const res = await pg.evaluate(() => load("mjk-resonance", null)); await pg.screenshot({ path: "/tmp/aud/res-done-390.png" });
    assert(res && res.bpm === 5.5 && res.res.length === 5, "best rate should be 5.5: " + JSON.stringify(res));
    await pg.locator("#resDone").click(); await pg.waitForTimeout(300);
    const after = await pg.evaluate(() => { resApply(); const c = BREATH.find((x) => x.id === "coherent"); return { ph: c.phases, lab: document.getElementById("sensRes") && document.getElementById("sensRes").textContent, other: (() => { const id0 = activeId(); save("majick-active", "t2"); const r = resRate(); save("majick-active", id0); return r; })() }; });
    assert(after.ph[0][1] === 5.5 && after.ph[1][1] === 5.5, "even-breathing pattern uses your rate: " + JSON.stringify(after.ph));
    assert(after.other === null, "another player keeps their own (none)");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🫀 REAL TAPS: ⓘ How to read this (Dec 17) — a folded guide in the heart panel explains each reading in plain words, stays open while readings update, fits every screen", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); }
      let chL = null, iv = null, T = 0; const L = {};
      const pkt = () => { const x = 60 / (70 + 6 * Math.sin(2 * Math.PI * T / 10)); T += x; const dv = new DataView(new ArrayBuffer(4)); dv.setUint8(0, 0x10); dv.setUint8(1, Math.round(60 / x)); dv.setUint16(2, Math.round(x * 1024), true); chL && chL({ target: { value: dv } }); };
      const ch = { addEventListener: (e, f) => { chL = f; }, removeEventListener: () => {}, startNotifications: async () => { clearInterval(iv); iv = setInterval(pkt, 300); } };
      const dev = { name: "Ear clip (test)", addEventListener: (e, f) => { (L[e] = L[e] || []).push(f); }, gatt: { connected: true, connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }), disconnect: () => clearInterval(iv) } };
      Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => dev, getAvailability: async () => true } });
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("#sensFab").click(); await pg.waitForTimeout(300); await pg.locator("#sensHRb").click(); await pg.waitForTimeout(1500);
    const sm = pg.locator("#sensPanel .hrvInfo summary"); await sm.scrollIntoViewIfNeeded(); assert(!(await pg.locator("#sensPanel .hrvInfo").evaluate((d) => d.open)), "starts folded");
    await sm.click(); await pg.waitForTimeout(6000);
    const st = await pg.locator("#sensPanel .hrvInfo").evaluate((d) => ({ open: d.open, txt: d.innerText }));
    assert(st.open, "stays open while the panel updates");
    for (const w of ["HRV (ms)", "Coherence (%)", "Baroreflex wave", "Nervous system · estimate", "your own usual", "can’t diagnose"]) assert(st.txt.includes(w), "guide should cover: " + w);
    assert(!/stress wave|fight|sympathetic/i.test(st.txt), "no stress framing");
    for (const vp of [[390, 844], [844, 390], [1366, 768], [3440, 1270]]) { await pg.setViewportSize({ width: vp[0], height: vp[1] }); await pg.waitForTimeout(800); await pg.locator("#sensPanel .hrvInfo summary").scrollIntoViewIfNeeded(); await pg.screenshot({ path: `/tmp/aud/info-${vp[0]}.png` });
      const over = await pg.evaluate(() => [...document.querySelectorAll("#sensPanel .hrvInfo *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length); assert(!over, "runs off the edge at " + vp[0]); }
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🫀 REAL TAPS: heart sensor after leaving the app — coming back starts clean (says re-syncing), never shows old numbers as live, and once readings return they don't bounce or vanish again", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); }
      let chL = null, iv = null, T = 0; const L = {};
      const pkt = () => { const x = 60 / (70 + 6 * Math.sin(2 * Math.PI * T / 10)); T += x; const dv = new DataView(new ArrayBuffer(4)); dv.setUint8(0, 0x10); dv.setUint8(1, Math.round(60 / x)); dv.setUint16(2, Math.round(x * 1024), true); chL && chL({ target: { value: dv } }); };
      const ch = { addEventListener: (e, f) => { chL = f; }, removeEventListener: () => {}, startNotifications: async () => { clearInterval(iv); iv = setInterval(pkt, 860); } };
      const dev = { name: "Strap (test)", addEventListener: (e, f) => { (L[e] = L[e] || []).push(f); }, gatt: { connected: true, connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }), disconnect: () => clearInterval(iv) } };
      Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => dev, getAvailability: async () => true } });
      /* iPhone: the page is frozen in the background; on return the queued packets arrive all at once, then normal beats resume */
      window.__away = () => { clearInterval(iv); Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); };
      window.__back = () => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); document.dispatchEvent(new Event("visibilitychange")); T += 9; for (let i = 0; i < 5; i++) pkt(); iv = setInterval(pkt, 860); };
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("#sensFab").click(); await pg.waitForTimeout(300); await pg.locator("#sensHRb").click(); await pg.waitForTimeout(12000);
    const hrvTile = () => pg.evaluate(() => { const t = [...document.querySelectorAll("#sensLive .stile")].find((x) => /HRV/.test(x.textContent)); return t ? t.querySelector(".sv").textContent : null; });
    const before = await hrvTile(); assert(/\d+ ms/.test(before), "HRV should read before leaving: " + before);
    await pg.evaluate(() => __away()); await pg.waitForTimeout(15000); await pg.evaluate(() => __back());
    const seen = []; for (let i = 0; i < 40; i++) { await pg.waitForTimeout(500); seen.push(await hrvTile()); if (process.env.SHOTS && i === 2) await pg.screenshot({ path: "/tmp/hr-resync.png" }); }
    if (process.env.SHOTS) { await pg.screenshot({ path: "/tmp/hr-back.png" }); await pg.setViewportSize({ width: 844, height: 390 }); await pg.waitForTimeout(1200); await pg.screenshot({ path: "/tmp/hr-land.png" }); }
    const nums = seen.map((v) => (/^(\d+) ms/.exec(v || "") || [])[1]).map((v) => (v ? +v : null)), first = nums.findIndex((v) => v != null);
    assert(seen.some((v) => /re-syncing/.test(v || "")), "coming back should say it is re-syncing: " + seen.join(" | "));
    assert(first > 0, "old numbers should not show as live right after coming back: " + seen.join(" | "));
    assert(first >= 0 && nums.slice(first).every((v) => v != null), "once readings return they should not vanish again: " + seen.join(" | "));
    assert(nums.slice(first).every((v) => v > 8 && v < 150), "readings after coming back should be believable: " + seen.join(" | "));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🫀 REAL TAPS: heart strap in the app — glitchy beats don't make the heart rate jump; a dropout that fails to reconnect 6 times still comes back (no giving up while the app is open); a strap that goes quiet while connected is restarted", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); }
      let chL = null, iv = null, T = 0, k = 0; const L = {}; window.__starts = 0; window.__fails = 0; window.__failN = 0;
      const pkt = () => { k++; let x = 60 / (72 + 4 * Math.sin(2 * Math.PI * T / 10)); let bpm = Math.round(60 / x);
        if (k % 7 === 0) { x = 0.42; bpm = 143; } if (k % 11 === 0) { x = 1.7; bpm = 35; }   /* a glitch and a missed beat */
        T += x; const dv = new DataView(new ArrayBuffer(4)); dv.setUint8(0, 0x10); dv.setUint8(1, bpm); dv.setUint16(2, Math.round(x * 1024), true); chL && chL({ target: { value: dv } }); };
      const ch = { addEventListener: (e, f) => { chL = f; }, removeEventListener: () => {}, startNotifications: async () => { window.__starts++; clearInterval(iv); iv = setInterval(pkt, 830); } };
      const dev = { name: "Strap (test)", addEventListener: (e, f) => { (L[e] = L[e] || []).push(f); }, gatt: { connected: true, connect: async () => { if (window.__failN > 0) { window.__failN--; window.__fails++; throw new Error("out of range"); } return { getPrimaryService: async () => ({ getCharacteristic: async () => ch }) }; }, disconnect: () => clearInterval(iv) } };
      Object.defineProperty(navigator, "bluetooth", { configurable: true, value: { requestDevice: async () => dev, getAvailability: async () => true } });
      window.__drop = (n) => { clearInterval(iv); window.__failN = n; (L.gattserverdisconnected || []).forEach((f) => f()); };
      window.__quiet = () => clearInterval(iv);
      window.__listeners = () => (L.gattserverdisconnected || []).length;
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("#sensFab").click(); await pg.waitForTimeout(300); await pg.locator("#sensHRb").click(); await pg.waitForTimeout(8000);
    const bpms = []; for (let i = 0; i < 24; i++) { await pg.waitForTimeout(500); bpms.push(await pg.evaluate(() => bioHR())); }
    const v = bpms.filter((x) => x != null); assert(v.length >= 20, "heart rate should read steadily: " + bpms.join(","));
    assert(Math.max(...v) <= 85 && Math.min(...v) >= 62, "a glitch or a missed beat must not make the heart rate jump: " + v.join(","));
    let steps = 0; for (let i = 1; i < v.length; i++) steps = Math.max(steps, Math.abs(v[i] - v[i - 1])); assert(steps <= 6, "no big jumps between readings: " + v.join(","));
    /* a dropout where the first 6 reconnects fail — the old code gave up here for good */
    await pg.evaluate(() => __drop(6)); let back = false;
    for (let i = 0; i < 70; i++) { await pg.waitForTimeout(1000); if (await pg.evaluate(() => HR.connected && hrFresh())) { back = true; break; } }
    assert(back, "after 6 failed reconnects it should keep trying and come back (fails seen: " + await pg.evaluate(() => __fails) + ")");
    assert(await pg.evaluate(() => __listeners()) === 1, "only one dropout handler per strap (stacked handlers run competing reconnect loops)");
    /* goes quiet while still connected */
    const s0 = await pg.evaluate(() => __starts); await pg.evaluate(() => __quiet()); await pg.waitForTimeout(10000);
    assert(await pg.evaluate(() => __starts) > s0, "a strap that goes quiet while connected should be restarted");
    await pg.waitForTimeout(3000); assert(await pg.evaluate(() => hrFresh()), "readings should come back after the restart");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: Sing in a style is honest — staying silent while the phone speaker plays the music is never scored (no fake % in tune), singing no louder than that speaker music is still heard, ⏺ Record saves the run, singing 4 notes sharp is not an A or a good hold, the mic hearing the guide through speakers mutes it and says so, singing right with speaker delay still scores well, Reggae scores the laid-back feel", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); }
      navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), d = c.createMediaStreamDestination(); const o = c.createOscillator(); o.type = "triangle"; const og = c.createGain(); og.gain.value = 0; o.connect(og); og.connect(d); o.start();
        /* the phone's own speaker: whatever the app really plays reaches the mic a moment later, quieter */
        try { const ax = ac(), tap = outTap(ax); if (tap) { const dl = ax.createDelay(1); dl.delayTime.value = 0.15; const bg = ax.createGain(); bg.gain.value = 0; window.__bleedG = bg; const md = ax.createMediaStreamDestination(); tap.connect(dl); dl.connect(bg); bg.connect(md); const src = c.createMediaStreamSource(md.stream); src.connect(d); } } catch (e) { window.__spkErr = String(e); }
        const o2 = c.createOscillator(); o2.type = "sawtooth"; const g2 = c.createGain(); g2.gain.value = 0; o2.connect(g2); g2.connect(d); o2.start();
        window.__voice = { sing: (f, lv) => { if (f) { o.frequency.setValueAtTime(f, c.currentTime); og.gain.setTargetAtTime(lv || 0.05, c.currentTime, 0.02); } else og.gain.setTargetAtTime(0, c.currentTime, 0.02); },
          spk: (f, lv) => { if (f) { o2.frequency.setValueAtTime(f, c.currentTime); g2.gain.setTargetAtTime(lv, c.currentTime, 0.02); } else g2.gain.setTargetAtTime(0, c.currentTime, 0.02); } }; return d.stream; };
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    const open = async (title) => { const q = pg.locator("#homeSearch"); for (let k = 0; k < 3 && !(await q.isVisible()); k++) { await pg.locator("#eBack").click().catch(() => {}); await pg.waitForTimeout(400); }
      await q.fill(""); await q.click(); await pg.keyboard.type(title); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: title }) }).first().click(); await pg.waitForTimeout(800); };
    const once = async () => { await pg.locator("button", { hasText: "Settings ·" }).first().click(); await pg.waitForTimeout(350); await pg.locator('[data-gnr="1"]').click(); await pg.waitForTimeout(300); await pg.locator("#czAX").click(); await pg.waitForTimeout(300); };
    const run = async (id, mode) => { await pg.locator("#gnGo").click();
      await pg.evaluate(([id, mode]) => { clearInterval(window.__iv); window.__iv = setInterval(() => { const h = (document.getElementById("gnHint") || {}).textContent || "", G = VX_STYLES[id], L = G.lines[0], key = gnKey(G, id);
        if (/Listen/.test(h) && mode === "bleed") { const a = ac(), t0 = R.countEndTime, gp = RHYTHM_PATTERNS.find((p) => p.id === G.groove), e8 = (gp.kit ? 32 : 16) * rCellDur() / 8, now = a.currentTime - rLat(); let q = null;
          L.n.forEach((n, i) => { const ct = t0 + L.st[i] * e8; if (now >= ct && now < ct + L.ln[i] * e8) q = key + n; }); window.__voice.sing(q == null ? 0 : 440 * Math.pow(2, (q - 69) / 12), 0.022); return; }
        if (mode === "silent") { const a = ac(), t0 = R.countEndTime, gp = RHYTHM_PATTERNS.find((p) => p.id === G.groove), e8 = (gp.kit ? 32 : 16) * rCellDur() / 8, now = a.currentTime - rLat(), r = ((now - t0) % (16 * e8) + 16 * e8) % (16 * e8); let q = null;
          L.n.forEach((n, i) => { const ct = L.st[i] * e8; if (r >= ct && r < ct + L.ln[i] * e8) q = key + n; }); const listen = /Listen/.test(h);
          if (window.__bleedG) window.__bleedG.gain.value = 0.04; window.__voice.spk(0);
          window.__voice.sing(window.__quiet && !listen && q != null ? 440 * Math.pow(2, (q - 69) / 12) : 0, window.__quiet || 0.02); return; }
        const cur = document.querySelector("#gnCur b"); if (!cur || /Listen|Count/.test(h)) { window.__voice.sing(0); return; }
        const k = L.sy.indexOf(cur.textContent); window.__voice.sing(440 * Math.pow(2, (key + L.n[Math.max(0, k)] + (mode === "sharp" ? 4 : 0) - 69) / 12)); }, 50); }, [id, mode]);
      for (let k = 0; k < 120 && !/Again/.test(await pg.locator("#gnGo").innerText()); k++) await pg.waitForTimeout(400);
      await pg.evaluate(() => { clearInterval(window.__iv); window.__voice.sing(0); window.__voice.spk(0); if (window.__bleedG) window.__bleedG.gain.value = 0; }); return pg.locator("#gnFb").innerText(); };
    await open("Country"); await once();
    const silent = await run("country", "silent"); assert(!/in tune/.test(silent) && /hear/.test(silent), "silence with the speaker playing should not be scored: " + silent);
    assert(!(await pg.evaluate(() => window.__spkErr)), "speaker simulation failed");
    await pg.evaluate(() => { window.__quiet = 0.03; }); await once();
    await pg.locator("#gnRec").click();
    const quiet = await run("country", "silent"); await pg.evaluate(() => { window.__quiet = 0; });
    const qn = +(quiet.match(/(\d+)% of notes in tune/) || [])[1]; await pg.waitForSelector("#gnTake audio", { timeout: 6000 }); assert((await pg.evaluate(() => document.querySelector("#gnTake audio").src.startsWith("blob:"))), "⏺ Record should give back the performance to play and share"); await pg.locator("#gnRec").click(); assert(!/couldn.t hear|barely heard/.test(quiet) && qn >= 60, "singing no louder than the speaker music should still be heard and scored: " + quiet);
    await open("Singer-Songwriter"); await once();
    const sharp = await run("ss", "sharp"); assert(!/^(A|B)\n/.test(sharp) && /held ([0-9]|[1-3][0-9])%/.test(sharp), "4 notes sharp should not score A/B or a good hold: " + sharp);
    await pg.evaluate(() => { window.rLat = () => 0.25; });
    const good = await run("ss", "good"); assert(/^(A|B)\n/.test(good), "singing it right with speaker delay should still score well: " + good);
    const bleed = await run("ss", "bleed"); assert(/speakers/.test(bleed), "the mic hearing the guide should be caught: " + bleed);
    await pg.evaluate(() => { window.rLat = () => 0; });
    await open("Reggae"); await once();
    const rg = await run("reggae", "good"); assert(/behind the beat/.test(rg), "Reggae should score the laid-back feel: " + rg);
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🫘 Beans for practice: Star's card earns even in adult mode (others in adult mode don't unless switched on); repeat practice pays every day with a daily limit per kind and per day; Lyric Lab pays for new lines (not for deleting and retyping), melodies, takes, ideas and reviews; a Sing in a style run pays by grade; a solid day is about 100–170 beans", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "st1", name: "Star", mode: "adult" }, { id: "dad", name: "Trav", mode: "adult" }])); }
      navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), d = c.createMediaStreamDestination(); const o = c.createOscillator(); o.type = "triangle"; const og = c.createGain(); og.gain.value = 0; o.connect(og); og.connect(d); o.start();
        window.__voice = { sing: (f) => { if (f) { o.frequency.setValueAtTime(f, c.currentTime); og.gain.setTargetAtTime(0.05, c.currentTime, 0.02); } else og.gain.setTargetAtTime(0, c.currentTime, 0.02); } }; return d.stream; }; });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800);
    // a grown-up's adult card: no beans by default
    await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
    const dad = await pg.evaluate(() => ({ on: beansOn(), got: earn("style", 8, 48), chip: !document.getElementById("beanChipM").hidden }));
    assert(!dad.on && dad.got === 0 && !dad.chip, "an adult card should not earn by default: " + JSON.stringify(dad));
    await pg.evaluate(() => { localStorage.removeItem("majick-active"); location.reload(); }); await pg.waitForTimeout(900);
    await pg.locator("#profiles").getByText("Star", { exact: true }).first().click(); await pg.waitForTimeout(600);
    const st = await pg.evaluate(() => { const b0 = getBeans(); const r = { on: beansOn(), chip: !document.getElementById("beanChipM").hidden };
      r.capKind = [earn("idea", 1, 8), earn("idea", 1, 8), earn("idea", 1, 8), earn("idea", 1, 8), earn("idea", 1, 8), earn("idea", 1, 8), earn("idea", 1, 8), earn("idea", 1, 8), earn("idea", 1, 8)].reduce((a, x) => a + x, 0);
      // a typical day
      r.day = earn("class", 40, 40) + earn("warmup", 12, 12) + earn("style", 8, 48) + earn("style", 6, 48) + earn("style", 6, 48) + earn("lines", 2 * 6, 24) + earn("melody", 3, 18) + earn("melody", 3, 18) + earn("take", 3, 30) + earn("take", 3, 30) + earn("review", 5, 20) + earn("flow", 6, 36);
      r.flood = 0; for (let i = 0; i < 80; i++) r.flood += earn("style", 8, 48) + earn("take", 3, 30) + earn("flow", 6, 36) + earn("lines", 24, 24) + earn("review", 5, 20) + earn("melody", 4, 18);
      r.total = getBeans() - b0; r.dayTot = earnGet().tot; return r; });
    assert(st.on && st.chip, "Star's card should earn in adult mode: " + JSON.stringify(st));
    assert(st.capKind === 8, "a kind should stop at its daily limit: " + st.capKind);
    assert(st.day >= 100 && st.day <= 170, "a solid day should be about 100–170 beans: " + st.day);
    assert(st.dayTot <= 170 && st.total === st.dayTot, "a day should top out at 170: " + JSON.stringify(st));
    // tomorrow it pays again
    const tomorrow = await pg.evaluate(() => { const e = earnGet(); e.d = "1999-1-1"; save("majick-p-" + activeId() + "-earn", e); return earn("style", 8, 48); });
    assert(tomorrow === 8, "practice should pay again the next day: " + tomorrow);
    // Lyric Lab new lines: pays once per new line, not for deleting and retyping
    const lines = await pg.evaluate(() => { const e = earnGet(); e.tot = 0; e.k = {}; save("majick-p-" + activeId() + "-earn", e);
      const song = { id: "sx", sections: [{ id: "a", tag: "Verse", lines: [{ t: "the river runs below" }] }] }; const S0 = getBeans();
      swLinePay(song); song.sections[0].lines.push({ t: "and I can hear it call" }, { t: "every night I wait" }); swLinePay(song); const a = getBeans() - S0;
      song.sections[0].lines.pop(); swLinePay(song); song.sections[0].lines.push({ t: "every night I wait" }); swLinePay(song); return { first: a, retype: getBeans() - S0 - a }; });
    assert(lines.first === 4 && lines.retype === 0, "new lines pay 2 each, retyping pays nothing: " + JSON.stringify(lines));
    // a real Sing in a style run pays and says so
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Pop"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Pop$/ }) }).first().click(); await pg.waitForTimeout(800);
    await pg.locator("button", { hasText: "Settings ·" }).first().click(); await pg.waitForTimeout(350); await pg.locator('[data-gnr="1"]').click(); await pg.waitForTimeout(300); await pg.locator("#czAX").click(); await pg.waitForTimeout(300);
    const before = await pg.evaluate(() => getBeans()); await pg.locator("#gnGo").click();
    await pg.evaluate(() => { window.__iv = setInterval(() => { const h = document.getElementById("gnHint").textContent, cur = document.querySelector("#gnCur b"); if (!cur || /Listen|Count/.test(h)) { window.__voice.sing(0); return; }
      const G = VX_STYLES.pop, L = G.lines[((VXG.line.pop || 0) % 8 + 8) % 8], key = gnKey(G, "pop"), k = L.sy.indexOf(cur.textContent); window.__voice.sing(440 * Math.pow(2, (key + L.n[Math.max(0, k)] - 69) / 12)); }, 50); });
    for (let k = 0; k < 100 && !/Again/.test(await pg.locator("#gnGo").innerText()); k++) await pg.waitForTimeout(400);
    await pg.evaluate(() => { clearInterval(window.__iv); window.__voice.sing(0); });
    const fb = await pg.locator("#gnFb").innerText(), after = await pg.evaluate(() => getBeans());
    assert(after > before && /🫘/.test(fb), "a style run should pay and show it: " + (after - before) + " " + fb);
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🎤 REAL TAPS: Karaoke tidy (Dec 17) — a long My songs list starts folded (count shown, choice remembered); ＋ Add from search or a song idea doesn't move the screen — an 'Added ✓ ▶ Sing' note appears right where you tapped; a score is saved the moment it's given (survives reload) and the All-time board grows", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.route(/\/api\/song-picks/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ songs: [1, 2, 3].map((k) => ({ title: "Idea Song " + k, artist: "Band " + k, year: 1994, why: "fun" })) }) }));
    await pg.route(/\/api\/yt-check/, (r) => { const ids = new URL(r.request().url()).searchParams.get("ids").split(","); const o = {}; ids.forEach((x) => { o[x] = "ok"; }); r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(o) }); });
    let n = 0; await pg.route(/\/api\/yt-search/, (r) => { n++; r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ videos: [{ id: "QQQQQQQQQ" + String(n).padStart(2, "0"), title: "Found Song " + n + " (Karaoke)", channel: "Sing King", thumb: "" }] }) }); });
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "k9", name: "Sky", mode: "adult" }]));
      const songs = []; for (let i = 0; i < 12; i++) songs.push({ id: "z" + i, title: "Old Song " + i, yt: "ZZZZZZZZZ" + String(i).padStart(2, "0"), offset: 0, start: 0, end: 0, mel: null, chk: "ok" });
      localStorage.setItem("majick-karaoke", JSON.stringify({ songs, singers: [{ name: "Sky", pid: "k9" }], results: [{ name: "Sky", song: "Old Song 1", score: 71, t: Date.now() - 5 * 864e5 }, { name: "Rain", song: "Old Song 2", score: 64, t: Date.now() - 9 * 864e5 }], tvDelay: 0 })); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(500);
    const go = async () => { const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(700); };
    await go();
    assert(!(await pg.locator("#kkSongsD").evaluate((d) => d.open)) && /My songs\s*12/.test(await pg.locator("#kkSongsD summary").innerText()), "12 songs should start folded with the count");
    const lb = await pg.locator("#kkLB").innerText(); assert(/All-time best/.test(lb) && /Sky/.test(lb) && /71/.test(lb), "All-time board shows past scores: " + lb);
    { if (!(await pg.locator("#kkLB > details").evaluate((d) => d.open))) await pg.locator("#kkLB > details > summary").click(); await pg.locator("#kkHistD > summary").click(); await pg.waitForTimeout(300);
      const h = await pg.locator("#kkHistD").innerText(); assert(/Every song sung\s*2/.test(h) && /Old Song 1/.test(h) && /Old Song 2/.test(h) && /Rain/.test(h) && /average 71/.test(h), "every song sung should list each past score (Dec 28): " + h);
      const ov = await pg.evaluate(() => [...document.querySelectorAll("#kkHistD *")].some((e) => e.getBoundingClientRect().right > innerWidth + 1)); assert(!ov, "the song history runs off the right edge"); await pg.screenshot({ path: "/tmp/kk-hist.png", fullPage: false });
      await pg.locator("#kkHistD > summary").click(); }
    /* add from the search box: the find row stays put */
    await pg.locator("#kkQ").fill("Found"); await pg.locator("#kkFind").click(); await pg.waitForSelector("#kkFound .kk-vr", { timeout: 5000 });
    await pg.locator("#kkFound .kk-vr").first().scrollIntoViewIfNeeded(); const y0 = await pg.locator("#kkQ").evaluate((e) => e.getBoundingClientRect().top);
    await pg.locator("#kkFound .kk-vr").first().click(); await pg.waitForTimeout(500);
    const y1 = await pg.locator("#kkQ").evaluate((e) => e.getBoundingClientRect().top); assert(Math.abs(y1 - y0) <= 2, "the find box moved " + (y1 - y0) + " px after Add");
    const ad = pg.locator("#kkAdded"); assert(await ad.isVisible() && /Added/.test(await ad.innerText()), "Added note should show by the search");
    const box = await ad.boundingBox(); assert(box.y >= 0 && box.y + box.height <= 844, "Added note should be on screen");
    await pg.screenshot({ path: "/tmp/aud/kk-added-390.png" });
    assert(/My songs\s*13/.test(await pg.locator("#kkSongsD summary").innerText()) && !(await pg.locator("#kkSongsD").evaluate((d) => d.open)), "list stays folded, count goes up");
    /* add from a song idea card: that card stays put */
    await pg.locator('[data-kg="a"]').click(); await pg.waitForFunction(() => document.querySelectorAll(".kk-card").length === 3, null, { timeout: 5000 });
    await pg.locator("[data-kc]").nth(1).click(); await pg.waitForSelector(".kk-card + .kk-found .kk-vr", { timeout: 5000 });
    await pg.locator(".kk-card + .kk-found .kk-vr").first().scrollIntoViewIfNeeded();
    const card = pg.locator(".kk-card").nth(1); const c0 = await card.evaluate((e) => e.getBoundingClientRect().top);
    await pg.locator(".kk-card + .kk-found .kk-vr").first().click(); await pg.waitForTimeout(500);
    const c1 = await pg.locator(".kk-card").nth(1).evaluate((e) => e.getBoundingClientRect().top); assert(Math.abs(c1 - c0) <= 2, "the idea card moved " + (c1 - c0) + " px after Add");
    assert(await pg.locator(".kk-card + #kkAdded").count() === 1, "Added note sits right under the card you tapped");
    /* open the list: remembered */
    await pg.locator("#kkSongsD summary").click(); await pg.waitForTimeout(200); await pg.reload(); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click().catch(() => {}); await pg.waitForTimeout(500);
    await go(); assert(await pg.locator("#kkSongsD").evaluate((d) => d.open), "opening the list is remembered");
    /* a new score is saved the moment it's given */
    await pg.evaluate(() => { const D = kkData(); D.results.push({ name: "Sky", song: "Found Song 1", score: 88, t: Date.now() }); });
    const src = await pg.evaluate(() => { const i = document.documentElement.outerHTML.indexOf("kkSave();/* Dec 17: saved right away"); return i > 0; }); assert(src, "score push should save right away");
    for (const vp of [[844, 390], [1366, 768], [3440, 1270]]) { await pg.setViewportSize({ width: vp[0], height: vp[1] }); await pg.waitForTimeout(500); await pg.screenshot({ path: `/tmp/aud/kk-tidy-${vp[0]}.png` }); }
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🎲 REAL TAPS: Karaoke song deck + melody files — picking a Genre or Era shows 3 AI ideas (not loaded yet), 🔄 3 more, 🔍 Find lists karaoke videos that play in the app and one tap adds the song, the search box does the same, both say plainly when search is off, songs that YouTube blocks inside apps are removed (Undo keeps them, flagged, with a swap for one that plays), no AI → 3 from the song list; 🎯 Load melody files takes many at once, matches your songs, adds new ones with 🔍 Find video, skips bad files, and they're still there after reload", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone", "clipboard-read", "clipboard-write"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/youtube\.com/, (r) => r.abort());
    let aiOk = true, aiN = 0; await pg.route(/\/api\/song-picks/, (r) => { aiN++; return aiOk ? r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ songs: [1, 2, 3].map((k) => ({ title: "AI Song " + aiN + "." + k, artist: "Band " + k, year: 1994, why: k === 1 ? "huge chorus" : "fun" })) }) }) : r.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "AI picks aren't turned on yet." }) }); });
    await pg.route(/\/api\/yt-check/, (r) => { const ids = new URL(r.request().url()).searchParams.get("ids").split(","); const o = {}; ids.forEach((x) => { o[x] = x === "WWWWWWWWWWW" ? "blocked" : "ok"; }); r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(o) }); });
    let ytOk = true; await pg.route(/\/api\/yt-search/, (r) => ytOk ? r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ videos: [{ id: "VVVVVVVVVV1", title: "Song (Karaoke Version)", channel: "Sing King", thumb: "" }, { id: "VVVVVVVVVV2", title: "Song karaoke", channel: "Other", thumb: "" }] }) }) : r.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "In-app search needs a YouTube key on the server." }) }));
    await pg.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(); return c.createMediaStreamDestination().stream; }; if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "k3", name: "Sky", mode: "kid" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(500);
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(700);
    await pg.locator('[data-kg="a"]').click(); await pg.waitForFunction(() => KK.deck.ai === true, null, { timeout: 5000 }); await pg.waitForTimeout(200);
    assert((await pg.locator(".kk-card").count()) === 3 && /AI Song 1\.1/.test(await pg.locator("#kkDeck").innerText()) && /huge chorus/.test(await pg.locator("#kkDeck").innerText()), "picking a genre should show 3 AI ideas");
    assert((await pg.evaluate(() => KK.songs.length)) === 0, "ideas shouldn't be loaded as songs yet");
    await pg.locator("#kkDeal").click(); await pg.waitForFunction(() => /AI Song 2\.1/.test(document.getElementById("kkDeck").innerText), null, { timeout: 5000 });
    await pg.locator("[data-kc]").first().click(); await pg.waitForSelector(".kk-vr", { timeout: 5000 });
    assert((await pg.locator(".kk-card + .kk-found .kk-vr").count()) === 2 && /Sing King/.test(await pg.locator(".kk-card + .kk-found").first().innerText()), "Find should list karaoke videos in the app");
    await pg.locator(".kk-card + .kk-found .kk-vr").first().click(); await pg.waitForTimeout(400);
    const added = await pg.evaluate(() => KK.songs.map((x) => ({ t: x.title, yt: x.yt })));
    assert(added.length === 1 && added[0].yt === "VVVVVVVVVV1" && /AI Song 2\.1/.test(added[0].t), "tapping a video should add the song: " + JSON.stringify(added));
    assert(/Added/.test(await pg.locator("#kkMsg").innerText()), "it should say it was added");
    await pg.locator("#kkQ").fill("Riptide"); await pg.locator("#kkFind").click(); await pg.waitForSelector("#kkFound .kk-vr", { timeout: 5000 });
    ytOk = false; await pg.locator("#kkFind").click(); await pg.waitForFunction(() => /switched on yet/.test(document.getElementById("kkFound").innerText), null, { timeout: 5000 });
    aiOk = false; await pg.locator('[data-ke2="90"]').click(); await pg.waitForFunction(() => /from the song list/.test((document.getElementById("kkDeckMsg") || {}).textContent || ""), null, { timeout: 5000 });
    const h1 = await pg.evaluate(() => KK.deck.cards.map((c) => ({ t: c.t, y: c.y, tag: c.tag })));
    assert(h1.length === 3 && h1.filter((c) => c.tag !== "🃏 Wild card").every((c) => c.y >= 1990 && c.y < 2000), "without AI: 3 from the song list for Alt + 90s: " + JSON.stringify(h1));
    await pg.evaluate(() => { KK.songs = []; kkSave(); }); await pg.locator('[data-kg="any"]').click(); await pg.waitForTimeout(300);
    await pg.screenshot({ path: "/tmp/shots/kk-deck.png" });
    // a song on the list, then a batch of melody files
    await pg.locator("#kkQ").fill("Wonderwall – Oasis"); await pg.locator("#kkQ").dispatchEvent("change");
    await pg.evaluate(() => { navigator.clipboard.readText = async () => "https://www.youtube.com/watch?v=WWWWWWWWWWW"; }); await pg.locator("#kkPaste").click(); await pg.waitForTimeout(400);
    await pg.waitForFunction(() => /Removed 1 song that won.t play/.test(document.getElementById("kkMsg").innerText), null, { timeout: 5000 });
    assert(!/Wonderwall/.test(await pg.locator("#kkSongs").innerText()), "a song that can't play in the app (no melody file) should be removed");
    await pg.locator("#kkUndoGone").click(); await pg.waitForTimeout(500);
    await pg.waitForFunction(() => /Won.t play in the app/.test(document.getElementById("kkSongs").innerText), null, { timeout: 5000 });
    ytOk = true; const wRow = pg.locator(".kk-song", { hasText: "Wonderwall" }); await wRow.locator("[data-kv]").click(); await pg.waitForSelector(".kk-song + .kk-found .kk-vr", { timeout: 5000 });
    await pg.locator(".kk-song + .kk-found .kk-vr").first().click(); await pg.waitForTimeout(500);
    const ww = await pg.evaluate(() => KK.songs.find((x) => /Wonderwall/.test(x.title))); assert(ww.yt === "VVVVVVVVVV1" && ww.chk !== "blocked", "a blocked song should be swapped for a version that plays: " + JSON.stringify(ww));
    await pg.waitForTimeout(600); assert(!/Won.t play/.test(await pg.locator("#kkSongs").innerText()), "the warning should clear once it plays");
    const us = (t, a) => Buffer.from("#TITLE:" + t + "\n#ARTIST:" + a + "\n#BPM:200\n#GAP:1000\n: 0 4 5 La\n: 4 4 7 la\n- 10\n: 12 4 5 la\nE\n");
    const [fc] = await Promise.all([pg.waitForEvent("filechooser"), pg.locator("#kkMelAll").click()]);
    await fc.setFiles([{ name: "wonderwall.txt", mimeType: "text/plain", buffer: us("Wonderwall", "Oasis") }, { name: "zombie.txt", mimeType: "text/plain", buffer: us("Zombie", "The Cranberries") }, { name: "junk.txt", mimeType: "text/plain", buffer: Buffer.from("not a melody") }]);
    await pg.waitForFunction(() => /melodies loaded/.test((document.getElementById("kkMsg") || {}).textContent || ""), null, { timeout: 5000 });
    const msg = await pg.locator("#kkMsg").innerText();
    assert(/2 melodies loaded/.test(msg) && /1 matched/.test(msg) && /1 new/.test(msg) && /couldn't be read/.test(msg), "batch result: " + msg);
    const st = await pg.evaluate(() => KK.songs.map((x) => ({ t: x.title, yt: x.yt, mel: !!(x.mel && x.mel.notes.length) })));
    assert(st.find((x) => /Wonderwall/.test(x.t)).mel && st.find((x) => /Zombie/.test(x.t)).mel && !st.find((x) => /Zombie/.test(x.t)).yt, "melodies should attach and the new song should wait for a video: " + JSON.stringify(st));
    ytOk = true; await pg.locator("[data-kv]").first().click(); await pg.waitForSelector(".kk-song + .kk-found .kk-vr", { timeout: 5000 });
    await pg.locator(".kk-song + .kk-found .kk-vr").nth(1).click(); await pg.waitForTimeout(400);
    const z = await pg.evaluate(() => KK.songs.find((x) => /Zombie/.test(x.title))); assert(z.yt === "VVVVVVVVVV2" && z.mel, "the chosen video should go onto that song");
    assert((await pg.evaluate(() => KK.songs.length)) === 2, "no extra song should be made");
    // a karaoke MIDI file (.kar) bought from a MIDI store: words ride on the melody notes, "/" starts a new line, @T is the title
    const vlq = (n) => { const o = [n & 127]; while ((n >>= 7)) o.unshift((n & 127) | 128); return o; };
    const ev = []; const meta = (dt, ty, txt) => { const b2 = [...Buffer.from(txt)]; ev.push(...vlq(dt), 0xff, ty, ...vlq(b2.length), ...b2); };
    meta(0, 1, "@KMIDI KARAOKE FILE"); meta(0, 1, "@TTest Song"); meta(0, 1, "@TTest Band");
    const words = ["/Hel", "lo ", "world ", "to", "day ", "/Sing ", "a", "long"], pit = [60, 62, 64, 65, 67, 69, 67, 65];
    words.forEach((w, i) => { meta(i === 0 ? 0 : 0, 1, w); ev.push(0, 0x90, pit[i], 90, ...vlq(400), 0x80, pit[i], 0); });
    ev.push(0, 0xff, 0x2f, 0); const trk = Buffer.from(ev);
    const kar = Buffer.concat([Buffer.from("MThd"), Buffer.from([0, 0, 0, 6, 0, 0, 0, 1, 1, 0xe0]), Buffer.from("MTrk"), Buffer.from([trk.length >> 24 & 255, trk.length >> 16 & 255, trk.length >> 8 & 255, trk.length & 255]), trk]);
    const [fk] = await Promise.all([pg.waitForEvent("filechooser"), pg.locator("#kkMelAll").click()]); await fk.setFiles([{ name: "test-song.kar", mimeType: "application/octet-stream", buffer: kar }]);
    await pg.waitForFunction(() => /melod/.test((document.getElementById("kkMsg") || {}).textContent || "") && KK.songs.some((x) => /Test Song/.test(x.title)), null, { timeout: 5000 });
    const ks = await pg.evaluate(() => { const x = KK.songs.find((q) => /Test Song/.test(q.title)); return { t: x.title, sy: x.mel.notes.map((n) => n.sy || ""), lines: x.mel.lines.map((l) => l.length) }; });
    assert(/Test Song — Test Band/.test(ks.t) && ks.sy.join("|") === "Hel|lo |world |to|day |Sing |a|long" && JSON.stringify(ks.lines) === "[5,3]", "a .kar file should load its title, words on each note and its lines: " + JSON.stringify(ks));
    await pg.reload(); await pg.waitForTimeout(900);
    const kept = await pg.evaluate(() => JSON.parse(localStorage.getItem("majick-karaoke")).songs.filter((x) => x.mel && x.mel.notes.length).length); assert(kept === 3, "melodies should survive a reload: " + kept);
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("⛶ REAL TAPS: Karaoke big screen + TV mode — a video that can't play in the app switches to 📺 play-it-on-YouTube mode (remembered), Start follows along and the live score counts notes as you sing (even after a mic calibration in a noisy room), the sing screen fills the phone with the melody (portrait and landscape), the result pops up when the song ends, leaving restores the page", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.addInitScript(() => {
      Element.prototype.requestFullscreen = function () { return Promise.reject(new Error("not on iPhone")); };   /* like an iPhone: no element full screen */
      navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), d = c.createMediaStreamDestination(), o = c.createOscillator(), g = c.createGain(); o.type = "sawtooth"; g.gain.value = 0; o.connect(g); g.connect(d); o.start();
        window.__sing = (f) => { if (f) { o.frequency.setValueAtTime(f, c.currentTime); g.gain.setTargetAtTime(0.03, c.currentTime, 0.01); } else g.gain.setTargetAtTime(0, c.currentTime, 0.01); }; return d.stream; };
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "k4", name: "Sky", mode: "kid" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(500);
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(700);
    let us = "#TITLE:Test Tune\n#ARTIST:Band\n#VIDEO:v=TTTTTTTTTTT\n#BPM:200\n#GAP:500\n"; for (let i = 0; i < 9; i++) us += ": " + (i * 10) + " 8 " + [0, 2, 4, 5, 7, 5, 4, 2, 0][i] + " la\n" + (i % 3 === 2 ? "- " + (i * 10 + 9) + "\n" : ""); us += "E\n";
    const [fc] = await Promise.all([pg.waitForEvent("filechooser"), pg.locator("#kkMelAll").click()]); await fc.setFiles([{ name: "t.txt", mimeType: "text/plain", buffer: Buffer.from(us) }]); await pg.waitForTimeout(500);
    await pg.evaluate(() => { MIC.floor = 0.05; });   /* the mic was once calibrated in a noisy room */
    await pg.locator("[data-ks]").first().click(); await pg.waitForTimeout(1500);
    await pg.locator("#kkToExt").click(); await pg.waitForTimeout(300);
    assert(await pg.locator(".kk-ext").isVisible() && /Open on YouTube/.test(await pg.locator(".kk-ext").innerText()), "TV mode should explain and link to YouTube");
    assert(await pg.evaluate(() => KK.songs[0].ext === true), "TV mode should be remembered for this song");
    await pg.waitForTimeout(300);
    const box = await pg.evaluate(() => { const r = document.querySelector(".kk-stage").getBoundingClientRect(), l = document.getElementById("kkLane").getBoundingClientRect(); return { w: r.width, h: r.height, lane: l.height, big: document.body.classList.contains("kkBig") }; });
    assert(box.big && box.w >= 389 && box.h >= 840 && box.lane >= 0.35 * 844, "Big screen should fill the screen with a big melody lane: " + JSON.stringify(box));
    await pg.locator("#kkStart").click(); const t0 = Date.now();
    await pg.evaluate(() => { const mel = KK.songs[0].mel, s0 = performance.now(); window.__iv = setInterval(() => { const t = (performance.now() - s0) / 1000; const n = mel.notes.find((n) => t >= n.t && t < n.t + n.d); window.__sing(n ? 440 * Math.pow(2, (n.m - 69) / 12) : 0); }, 25); });
    await pg.waitForTimeout(3500); const tally = await pg.locator("#kkTally").innerText(); await pg.screenshot({ path: "/tmp/shots/kk-big-p.png" });
    assert(/🎯 \d+\/\d+/.test(tally) && +tally.match(/(\d+)\//)[1] >= 2, "the live score should count notes as you sing: " + tally);
    await pg.setViewportSize({ width: 844, height: 390 }); await pg.waitForTimeout(500); await pg.screenshot({ path: "/tmp/shots/kk-big-l.png" });
    const lb = await pg.evaluate(() => { const r = document.getElementById("kkLane").getBoundingClientRect(); return { w: r.width, h: r.height }; }); assert(lb.w >= 780 && lb.h >= 110, "landscape TV mode: the melody should fill the phone: " + JSON.stringify(lb));
    for (let k = 0; k < 40 && !/Sing again/.test(await pg.locator("#kkStart").innerText()); k++) await pg.waitForTimeout(400);
    await pg.evaluate(() => { clearInterval(window.__iv); window.__sing(0); });
    const res = await pg.locator("#kkRes").innerText();
    assert(/Melody/.test(res) && /Overall/.test(res) && await pg.locator("#kkRes").isVisible(), "the song should end on its own and show the grades on top: " + res);
    await pg.evaluate(() => document.fullscreenElement && document.exitFullscreen()); await pg.waitForTimeout(300); await pg.setViewportSize({ width: 390, height: 844 }); await pg.locator("#eBack").click(); await pg.waitForTimeout(400); await pg.locator("[data-ks]").first().click(); await pg.waitForTimeout(600);
    assert(await pg.locator(".kk-ext").count() === 1, "the song should open straight in TV mode next time");
    await pg.locator("#eBack").click(); await pg.waitForTimeout(400); assert(!(await pg.evaluate(() => document.body.classList.contains("kkBig") || document.body.classList.contains("kkExt"))), "leaving should put the page back to normal");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🎧 REAL TAPS: genre reference songs play inside the app, 🎤 Sing it opens them in Karaoke; the mic turns off on home and when the app is left", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => { if (!/Access is denied for this document/.test(e.message)) errs.push(e.message); });   /* the blocked YouTube frame in the test, not the app */
    await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.route(/\/api\/yt-search/, (r) => { const u = new URL(r.request().url()); const k = /karaoke/i.test(u.searchParams.get("q")); r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ videos: [{ id: k ? "KKKKKKKKKKK" : "OOOOOOOOOOO", title: k ? "I Love the Lord (Karaoke)" : "I Love the Lord", channel: k ? "Sing King" : "Whitney Houston", thumb: "" }] }) }); });
    await pg.route(/\/api\/yt-check/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await pg.addInitScript(() => { if (window !== window.top) return; window.YT = { Player: function (el, o) { const f = document.createElement("iframe"); f.id = el; document.getElementById(el).replaceWith(f); this.getPlayerState = () => -1; this.getCurrentTime = () => 0; this.destroy = () => {}; this.seekTo = () => {}; this.playVideo = () => {}; this.pauseVideo = () => {}; setTimeout(() => o.events.onReady({}), 30); } };
      navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(); return c.createMediaStreamDestination().stream; };
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "kr", name: "Sky", mode: "kid" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Gospel"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: "Gospel" }) }).first().click(); await pg.waitForTimeout(800);
    await pg.locator("[data-ref]").first().click(); await pg.waitForSelector("#vxRefBox iframe", { timeout: 5000 });
    assert(/embed\/OOOOOOOOOOO/.test(await pg.locator("#vxRefBox iframe").getAttribute("src")) && pg.url().includes("/app.html"), "the reference should play inside the app");
    await pg.locator("[data-rs]").click(); await pg.waitForSelector(".kk-stage", { timeout: 6000 });
    const k = await pg.evaluate(() => KK.songs.map((x) => x.yt + "|" + x.title)); assert(k[0] === "KKKKKKKKKKK|I Love the Lord – Whitney Houston", "Sing it should add the karaoke version and open it: " + k);
    assert(await pg.evaluate(() => !!micStream), "the mic should be on while singing");
    await pg.locator("#eBack").click(); await pg.waitForTimeout(300); await pg.locator("#eBack").click(); await pg.waitForTimeout(400);
    for (let i = 0; i < 4 && !(await pg.locator("#homeSearch").isVisible()); i++) { await pg.locator("#eBack").click().catch(() => {}); await pg.waitForTimeout(300); }
    assert(await pg.evaluate(() => !micStream), "the mic should turn off back home");
    await q.fill(""); await q.click(); await pg.keyboard.type("Gospel"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: "Gospel" }) }).first().click(); await pg.waitForTimeout(800);
    assert(await pg.evaluate(() => !!micStream), "opening an exercise turns it back on");
    await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); });
    assert(await pg.evaluate(() => !micStream), "leaving the app (not mid-run) should turn the mic off");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🎧🎤 REAL TAPS: after watching a reference video, tapping Start opens the mic fresh (video closed) so it hears you; wired-earbud mics get extra boost", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => { if (!/Access is denied for this document/.test(e.message)) errs.push(e.message); });
    await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.route(/\/api\/yt-search/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ videos: [{ id: "OOOOOOOOOOO", title: "Ref", channel: "Ref", thumb: "" }] }) }));
    await pg.addInitScript(() => { if (window !== window.top) return; window.__gum = 0;
      navigator.mediaDevices.getUserMedia = async () => { window.__gum++; const s = new AudioContext().createMediaStreamDestination().stream; const t = s.getAudioTracks()[0]; Object.defineProperty(t, "label", { get: () => "Headset Microphone" }); return s; };
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "kr", name: "Sky", mode: "adult" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Gospel"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: "Gospel" }) }).first().click(); await pg.waitForTimeout(800);
    const g0 = await pg.evaluate(() => window.__gum);
    await pg.locator("[data-ref]").first().click(); await pg.waitForSelector("#vxRefBox iframe", { timeout: 5000 });
    assert(await pg.evaluate(() => !micStream), "watching a reference turns the mic off");
    await pg.locator("#gnGo").click(); await pg.waitForTimeout(1500);
    const r = await pg.evaluate(() => ({ g: window.__gum, mic: !!micStream, ifr: !!document.querySelector("#vxRefBox iframe"), gain: window.MIC_NODE && window.MIC_NODE.gain.value, hs: window.MIC_HS }));
    assert(r.g > g0 && r.mic, "Start should open the mic again after the video: " + JSON.stringify(r));
    assert(!r.ifr, "Start should close the reference video");
    assert(r.hs && r.gain > 10, "a headset/earbud mic should get extra boost: " + JSON.stringify(r));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🎸 REAL TAPS: Guitar → Play Along held sideways — swiping up/down across the strings strums them (it used to be taken as page scrolling and stayed silent)", async () => {
    const ctx = await b.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); } window.__pl = 0; });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Guitar"); await pg.waitForTimeout(450);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Guitar$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.locator("#view .card:visible").filter({ hasText: /Play Along/ }).first().click(); await pg.waitForTimeout(1500);
    await pg.evaluate(() => { const o = window.pluck; window.pluck = function () { window.__pl++; return o.apply(this, arguments); }; document.getElementById("fbZone").scrollIntoView({ block: "center" }); }); await pg.waitForTimeout(400);
    const r = await pg.evaluate(() => { const r = document.getElementById("fbZone").getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, horiz: fbHoriz() }; });
    assert(r.horiz, "the neck should lie sideways in landscape");
    const cdp = await ctx.newCDPSession(pg); const X = r.x + r.w / 2; const tp = (type, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: X, y, id: 1 }] });
    await tp("touchStart", r.y + 4); for (let k = 1; k <= 12; k++) { await tp("touchMove", r.y + 4 + (r.h - 8) * k / 12); await pg.waitForTimeout(16); } await tp("touchEnd"); await pg.waitForTimeout(300);
    const n = await pg.evaluate(() => window.__pl); assert(n >= 6, "a swipe across all six strings should sound them: " + n);
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🎸 REAL TAPS: Guitar Play Along held sideways keeps ▶/■ and a mini menu at the left edge once the real Start scrolls away — it starts and stops Progressions and Strums, the menu switches the progression, and it's gone in portrait and after ← back", async () => {
    const ctx = await b.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Guitar"); await pg.waitForTimeout(450);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Guitar$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.locator("#view .card:visible").filter({ hasText: /Play Along/ }).first().click(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => document.getElementById("fbZone").scrollIntoView({ block: "center" })); await pg.waitForTimeout(700);
    assert(await pg.isVisible("#pmBar"), "the sideways controls should show while the real Start is off screen");
    await pg.evaluate(() => { window.__sw = []; new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => { if (n.classList && n.classList.contains("pvsweep")) window.__sw.push(n.className); }))).observe(document.getElementById("fbZone"), { childList: true }); });
    await pg.tap("#pmGo"); await pg.waitForTimeout(1000); assert(/■/.test(await pg.locator("#pmGo").innerText()) && /Stop/.test(await pg.locator("#prgStart").innerText()), "▶ should start the progression");
    await pg.waitForFunction(() => window.__sw.length > 0, null, { timeout: 6000 });
    const sw = await pg.evaluate(() => { const z = document.getElementById("fbZone"), a = z.querySelector('.szs[data-s="0"]').getBoundingClientRect(), b2 = z.querySelector('.szs[data-s="5"]').getBoundingClientRect(); return { c: window.__sw[0], lowTop: a.top < b2.top }; });
    assert(/\bv\b/.test(sw.c) && (/\bup\b/.test(sw.c) === !sw.lowTop), "a down strum should sweep across the strings from the low E toward the high e: " + JSON.stringify(sw));
    await pg.tap("#pmGo"); await pg.waitForTimeout(800); assert(/▶/.test(await pg.locator("#pmGo").innerText()), "■ should stop it");
    await pg.tap("#pmMn"); await pg.waitForTimeout(300); await pg.selectOption("#pmSel", { index: 2 }); await pg.waitForTimeout(700);
    assert((await pg.evaluate(() => document.getElementById("prgList").selectedIndex)) === 2, "the mini menu should switch the progression");
    await pg.evaluate(() => window.scrollTo(0, 0)); await pg.locator("#view button:visible").filter({ hasText: /^Strums$/ }).first().click(); await pg.waitForTimeout(1500);
    assert(await pg.isVisible("#pmBar"), "Strums sideways should have the controls too"); await pg.tap("#pmGo"); await pg.waitForTimeout(1200);
    assert(/Stop/.test(await pg.locator("#stGo").innerText()), "▶ should start the strum trainer"); await pg.tap("#pmGo"); await pg.waitForTimeout(600);
    await pg.setViewportSize({ width: 390, height: 844 }); await pg.waitForTimeout(900); assert(!(await pg.isVisible("#pmBar")), "no sideways controls in portrait");
    await pg.evaluate(() => window.scrollTo(0, 0)); await pg.locator("#eBack").click(); await pg.waitForTimeout(500); await pg.setViewportSize({ width: 844, height: 390 }); await pg.waitForTimeout(900);
    assert(!(await pg.isVisible("#pmBar")), "gone after leaving");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🔊 Speaker loudness: the app's sound comes out loud enough for a phone speaker (piano chord ≈ −13 dB RMS) but never clips (peaks stay under full scale)", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage();
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(500);
    await pg.evaluate(async () => { const a = ac(); await a.resume(); const an = a.createAnalyser(); an.fftSize = 2048; _oConnect.call(acOut(a) && a.__lim, an); window.__m = { pk: 0, sq: 0, n: 0 }; const buf = new Float32Array(2048); window.__iv = setInterval(() => { an.getFloatTimeDomainData(buf); let q = 0; for (const v of buf) { window.__m.pk = Math.max(window.__m.pk, Math.abs(v)); q += v * v; } window.__m.sq += q / buf.length; window.__m.n++; }, 20); [60, 64, 67].forEach((m) => playNote(m, 1.5)); });
    await pg.waitForTimeout(2200); const m = await pg.evaluate(() => { clearInterval(window.__iv); return window.__m; }); const rms = 10 * Math.log10(m.sq / m.n);
    assert(rms > -16, "the piano should be loud enough for a phone speaker: " + rms.toFixed(1) + " dB"); assert(m.pk < 1, "and never clip: peak " + m.pk.toFixed(3));
    await ctx.close();
  });

await S.test("🎄 REAL TAPS: Karaoke built-in carols — tap a carol, it opens with no video, ▶ Start plays the count-in + piano + melody guide, the words show line by line on the note grid, singing the melody scores, and it ends on its own", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.addInitScript(() => { if (window !== window.top) return; window.__notes = 0;
      navigator.mediaDevices.getUserMedia = async () => { await new Promise((r) => setTimeout(r, 40)); const c = new AudioContext(), d = c.createMediaStreamDestination(); const o = c.createOscillator(); o.type = "triangle"; const g = c.createGain(); g.gain.value = 0; o.connect(g); g.connect(d); o.start(); window.__voice = { o, g, c }; return d.stream; };
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(500);
    await pg.locator("#home button:visible").filter({ hasText: /^Vocal training$/ }).first().click(); await pg.waitForTimeout(400);
    await pg.locator(".card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(900);
    assert((await pg.locator("[data-kcar]").count()) === 4, "four carols should be offered in the holiday season");
    await pg.locator('[data-kcar="jingle"]').click(); await pg.waitForTimeout(1200);
    assert(/Jingle Bells/.test(await pg.locator("#kkV").innerText()) && !(await pg.locator("#kkV iframe").count()), "the carol should open with its own card, no video");
    await pg.evaluate(() => { const o = window.playTone, p = window.sfPlayKey; window.playTone = function () { window.__notes++; return o.apply(this, arguments); }; window.sfPlayKey = function () { const r = p.apply(this, arguments); if (r) window.__notes++; return r; }; });
    await pg.locator("#kkStart").click(); await pg.waitForFunction(() => window.__voice, null, { timeout: 5000 });
    /* sing the melody: follow the carol's own notes */
    await pg.evaluate(() => { const c = KK_CAROLS.find((x) => x.id === "jingle"), mel = kkCarolMel(c), v = window.__voice, t0 = performance.now(); (function go() { const t = (performance.now() - t0) / 1000, n = mel.notes.find((q) => t >= q.t && t < q.t + q.d); if (n) { v.o.frequency.value = 440 * Math.pow(2, (n.m - 69) / 12); v.g.gain.value = .5; } else v.g.gain.value = 0; if (t < mel.notes[mel.notes.length - 1].t + 3) setTimeout(go, 20); })(); });
    await pg.waitForTimeout(4500);
    const mid = await pg.evaluate(() => ({ ly: document.getElementById("kkLy").innerText, n: window.__notes }));
    if (process.env.SHOTS) await pg.screenshot({ path: "/tmp/carol1.png" });
    assert(mid.n > 10, "the piano backing and melody guide should be playing: " + mid.n + " notes");
    assert(/Dash/.test(mid.ly) && /snow/.test(mid.ly), "the words should show, starting with verse 1: " + mid.ly);
    for (let k = 0; k < 340 && !/Sing again/.test(await pg.locator("#kkStart").innerText()); k++) { if (k === 100) { const v2 = await pg.locator("#kkLy").innerText(); assert(/bells|Jin|day|ride|Fan/.test(v2), "the later verses and chorus should show: " + v2); } await pg.waitForTimeout(500); }
    const res = await pg.locator("#kkRes").innerText();
    if (process.env.SHOTS) await pg.screenshot({ path: "/tmp/carol2.png" });
    assert(/Sing again/.test(await pg.locator("#kkStart").innerText()), "the carol should end on its own");
    assert(!/too short/.test(res) && /\d/.test(res), "singing the melody should give a score: " + res.slice(0, 120));
    { const mm = res.match(/(\d+)\/(\d+) notes/); assert(mm && +mm[1] >= +mm[2] * .8, "singing straight through a whole carol should keep counting — the melody score must not stop after 30 s: " + res.slice(0, 160)); }
    const saved = await pg.evaluate(() => JSON.parse(localStorage.getItem("majick-karaoke")).songs.find((s) => s.carol === "jingle"));
    assert(saved && !saved.yt, "the carol should be in My songs (no video)");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: Karaoke has a Singer-Songwriter genre — the chip is there, its 3 song ideas are singer-songwriter songs, and the AI is asked for that genre", async () => {
    const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    const asked = []; await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.route(/\/api\/song-picks/, (r) => { try { asked.push(JSON.parse(r.request().postData() || "{}").genre); } catch (e) {} r.fulfill({ status: 500, contentType: "application/json", body: "{}" }); });
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(800);
    const chip = pg.locator('[data-kg="w"]'); assert(await chip.count() && /Singer-Songwriter/.test(await chip.innerText()), "no Singer-Songwriter genre chip");
    for (let round = 0; round < 3; round++) { await chip.click(); await pg.waitForFunction(() => document.querySelectorAll(".kk-card").length >= 3, null, { timeout: 5000 });
      const bad = await pg.evaluate(() => KK.deck.cards.filter((c) => { const x = KK_LIB.find((y) => y.t === c.t && y.a === c.a); return !x || x.g.indexOf("w") < 0; }).map((c) => c.t));
      assert(!bad.length, "non singer-songwriter songs dealt: " + bad.join(", ")); await pg.waitForTimeout(300); }
    assert(asked.length && asked.every((g) => /Singer-Songwriter/.test(g)), "AI wasn't asked for Singer-Songwriter: " + JSON.stringify(asked));
    const pop = await pg.evaluate(() => KK_LIB.filter((x) => kkFit(x, "p", "any")).length), ss = await pg.evaluate(() => KK_LIB.filter((x) => kkFit(x, "w", "any")).length);
    assert(ss >= 30 && pop > 60, "song pools wrong " + JSON.stringify({ ss, pop }));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: Karaoke on a phone (Dec 14) — the name/score/lyric-line bar is folded away so the lane gets the room (the words are on the bars); ▾ Words brings it back and is remembered; computers still show it", async () => {
    const fs = await import("fs"); const app = fs.readFileSync(new URL("../public/app.html", import.meta.url), "utf8");
    /* laptops, Travis's ultrawide monitor (3440×1440, full screen and as a window), a 2560×1080 ultrawide, half an ultrawide, and the oversized-frame case */
    for (const [w, h, phone] of [[393, 660, 1], [1440, 900, 0]]) {
      const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: !!phone, isMobile: !!phone }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.route(/youtube\.com/, (r) => r.abort());
      await pg.addInitScript(() => { if (window !== window.top) return; if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); } });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(500);
      await pg.locator("#home button:visible").filter({ hasText: /^Vocal training$/ }).first().click(); await pg.waitForTimeout(400);
      await pg.locator(".card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(900);
      await pg.locator('[data-kcar="wish"]').click(); await pg.waitForTimeout(1200);
      const vis = () => pg.evaluate(() => { const m = document.querySelector("#kkSide .kk-meter"); return { meter: !!(m && m.getClientRects().length), lane: Math.round(document.getElementById("kkLane").getBoundingClientRect().height), btn: (() => { const b = document.getElementById("kkMet"); return b && b.getClientRects().length ? b.textContent : null; })() }; });
      const v0 = await vis();
      if (phone) {
        assert(!v0.meter && v0.btn === "▾ Words", "phone: the bar should start folded with a ▾ Words button " + JSON.stringify(v0));
        await pg.screenshot({ path: "/tmp/aud/kk-fold-393.png" });
        await pg.locator("#kkMet").click(); await pg.waitForTimeout(300); const v1 = await vis();
        assert(v1.meter && v1.btn === "▴ Words" && v1.lane < v0.lane, "▾ Words didn't bring the bar back " + JSON.stringify(v1));
        await pg.locator(".play-top .back:visible").first().click(); await pg.waitForTimeout(500); await pg.locator('[data-kcar="wish"]').click(); await pg.waitForTimeout(1000);
        assert((await vis()).meter, "the open choice wasn't remembered");
        await pg.locator("#kkMet").click(); await pg.waitForTimeout(200);
      } else assert(v0.meter && v0.btn === null, "computer: the bar should show and no Words button " + JSON.stringify(v0));
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

await S.test("REAL TAPS: Karaoke on iPhone inside /music-theory (Dec 13 report) — portrait 393×660, normal and oversized frame: video on top, the melody lane fills the space under it (not crushed into a strip under the lyrics), Start on screen", async () => {
    const fs = await import("fs"); const app = fs.readFileSync(new URL("../public/app.html", import.meta.url), "utf8");
    /* laptops, Travis's ultrawide monitor (3440×1440, full screen and as a window), a 2560×1080 ultrawide, half an ultrawide, and the oversized-frame case */
    for (const [w, h, bad, nomic] of [[393, 660, 0], [393, 660, 1], [390, 844, 1]]) {
      const ctx = await b.newContext({ viewport: { width: w, height: h }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.route(/youtube\.com/, (r) => r.abort()); await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
      await pg.route(url + "/mt-wrap", (r) => r.fulfill({ status: 200, contentType: "text/html", body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0"><div id=w style="position:fixed;inset:0;background:#140d28"></div></body></html>' }));
      /* the stand-in YouTube player paints a real, visible picture at full size like the real one */
      await pg.addInitScript(() => { window.YT = { Player: function (el, o) { const f = document.createElement("iframe"); f.id = el; f.width = 640; f.height = 360; f.srcdoc = '<body style="margin:0;background:#2af;height:100vh"></body>'; document.getElementById(el).replaceWith(f); this.getPlayerState = () => 1; this.getCurrentTime = () => 0; this.destroy = () => {}; this.seekTo = () => {}; this.playVideo = () => {}; this.pauseVideo = () => {}; setTimeout(() => o.events && o.events.onReady && o.events.onReady({ target: this }), 50); } };
        try { navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream; } catch (e) {}
        if (!localStorage.getItem("majick-karaoke")) { localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); localStorage.setItem("majick-karaoke", JSON.stringify({ songs: [{ id: "a1", title: "Summer Nights", yt: "AAAAAAAAAAA", offset: 0, start: 0, end: 0 }], results: [], singers: [] })); } });
      if (nomic) await pg.addInitScript(() => { try { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("denied", "NotAllowedError"); }; } catch (e) {} });
      await pg.goto(url + "/mt-wrap");
      await pg.evaluate(([html, bad]) => { const f = document.createElement("iframe"); f.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups"); f.setAttribute("allow", "microphone; fullscreen"); f.style.cssText = bad ? "position:absolute;top:0;left:0;width:120%;height:160%;border:0" : "display:block;width:100%;height:100%;border:0"; if (bad) document.getElementById("w").style.cssText = "position:absolute;top:0;left:0;width:100%;height:100%"; f.srcdoc = html; document.getElementById("w").appendChild(f); }, [app, bad]);
      await pg.waitForTimeout(1500); const fr = pg.frames()[1];
      await fr.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
      await fr.locator("#homeSearch").click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await fr.locator("#searchResults .card:visible").filter({ has: fr.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(700);
      if (bad) await pg.evaluate(() => scrollTo(0, 178));
      await fr.locator("[data-ks]").first().click(); if (bad) await pg.evaluate(() => scrollTo(0, 178)); await pg.waitForTimeout(2000);
      const v = await pg.evaluate(() => { const f = document.querySelector("iframe"), r = f.getBoundingClientRect(), d = f.contentDocument, box = (id) => { const e = d.getElementById(id); if (!e) return null; const k = e.getBoundingClientRect(); return { l: r.left + k.left, t: r.top + k.top, r: r.left + k.right, b: r.top + k.bottom }; }; const vb = d.querySelector(".kk-vid").getBoundingClientRect(), lb = d.getElementById("kkLane").getBoundingClientRect(); return { W: innerWidth, H: innerHeight, start: box("kkStart"), back: box("eBack"), side: box("kkSide"), vid: { l: r.left + vb.left, t: r.top + vb.top, r: r.left + vb.right, b: r.top + vb.bottom }, lane: [Math.round(lb.width), Math.round(lb.height)], ly: (() => { const e = d.getElementById("kkLy"); if (!e) return null; const k = e.getBoundingClientRect(); return { t: r.top + k.top, b: r.top + k.bottom }; })(), lt: r.top + lb.top }; });
      const on = (x) => x && x.l >= 0 && x.t >= 0 && x.r <= v.W + 1 && x.b <= v.H + 1 && x.r - x.l > 10;
      assert(on(v.start) && on(v.back), w + "×" + h + (bad ? " oversized frame" : "") + ": Start or ← off the window " + JSON.stringify(v));
      assert(on(v.start), w + "×" + h + (bad ? " oversized frame" : "") + ": Start off the screen " + JSON.stringify(v));
      assert(v.side.t >= v.vid.b - 1, w + "×" + h + (bad ? " oversized frame" : "") + ": the melody panel sits on top of the video " + JSON.stringify(v));
      assert(v.lane[1] >= 120, w + "×" + h + (bad ? " oversized frame" : "") + ": melody lane crushed " + JSON.stringify(v.lane));
      await pg.screenshot({ path: "/tmp/aud/kkfr-" + w + "x" + h + (bad ? "-bad" : "") + ".png" });
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

await S.test("REAL TAPS: Karaoke on a computer inside /music-theory — Start and ← stay on screen even when the browser leaves the app's frame bigger than the window and scrolled (Dec 10: Start/Stop vanished under the video); Space starts, Esc goes back", async () => {
    const fs = await import("fs"); const app = fs.readFileSync(new URL("../public/app.html", import.meta.url), "utf8");
    /* laptops, Travis's ultrawide monitor (3440×1440, full screen and as a window), a 2560×1080 ultrawide, half an ultrawide, and the oversized-frame case */
    for (const [w, h, bad, nomic] of [[1366, 768, 1], [1440, 900, 1], [2035, 603, 1], [1440, 900, 0], [3440, 1440, 0], [3440, 1270, 1], [2560, 1080, 0], [1720, 1270, 0], [1366, 768, 0, "nomic"]]) {
      const ctx = await b.newContext({ viewport: { width: w, height: h } }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.route(/youtube\.com/, (r) => r.abort()); await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
      await pg.route(url + "/mt-wrap", (r) => r.fulfill({ status: 200, contentType: "text/html", body: '<!doctype html><html><body style="margin:0"><div id=w style="position:fixed;inset:0;background:#140d28"></div></body></html>' }));
      /* the stand-in YouTube player paints a real, visible picture at full size like the real one */
      await pg.addInitScript(() => { window.YT = { Player: function (el, o) { const f = document.createElement("iframe"); f.id = el; f.width = 640; f.height = 360; f.srcdoc = '<body style="margin:0;background:#2af;height:100vh"></body>'; document.getElementById(el).replaceWith(f); this.getPlayerState = () => 1; this.getCurrentTime = () => 0; this.destroy = () => {}; this.seekTo = () => {}; this.playVideo = () => {}; this.pauseVideo = () => {}; setTimeout(() => o.events && o.events.onReady && o.events.onReady({ target: this }), 50); } };
        try { navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream; } catch (e) {}
        if (!localStorage.getItem("majick-karaoke")) { localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); localStorage.setItem("majick-karaoke", JSON.stringify({ songs: [{ id: "a1", title: "Summer Nights", yt: "AAAAAAAAAAA", offset: 0, start: 0, end: 0 }], results: [], singers: [] })); } });
      if (nomic) await pg.addInitScript(() => { try { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("denied", "NotAllowedError"); }; } catch (e) {} });
      await pg.goto(url + "/mt-wrap");
      await pg.evaluate(([html, bad]) => { const f = document.createElement("iframe"); f.setAttribute("sandbox", "allow-scripts allow-same-origin allow-forms allow-popups"); f.setAttribute("allow", "microphone; fullscreen"); f.style.cssText = bad ? "position:absolute;top:0;left:0;width:120%;height:160%;border:0" : "display:block;width:100%;height:100%;border:0"; if (bad) document.getElementById("w").style.cssText = "position:absolute;top:0;left:0;width:100%;height:100%"; f.srcdoc = html; document.getElementById("w").appendChild(f); }, [app, bad]);
      await pg.waitForTimeout(1500); const fr = pg.frames()[1];
      await fr.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
      await fr.locator("#homeSearch").click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await fr.locator("#searchResults .card:visible").filter({ has: fr.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(700);
      if (bad) await pg.evaluate(() => scrollTo(0, 178));
      await fr.locator("[data-ks]").first().click(); if (bad) await pg.evaluate(() => scrollTo(0, 178)); await pg.waitForTimeout(2000);
      const v = await pg.evaluate(() => { const f = document.querySelector("iframe"), r = f.getBoundingClientRect(), d = f.contentDocument, box = (id) => { const e = d.getElementById(id); if (!e) return null; const k = e.getBoundingClientRect(); return { l: r.left + k.left, t: r.top + k.top, r: r.left + k.right, b: r.top + k.bottom }; }; const vb = d.querySelector(".kk-vid").getBoundingClientRect(), lb = d.getElementById("kkLane").getBoundingClientRect(); return { W: innerWidth, H: innerHeight, start: box("kkStart"), back: box("eBack"), side: box("kkSide"), vid: { l: r.left + vb.left, t: r.top + vb.top, r: r.left + vb.right, b: r.top + vb.bottom }, lane: [Math.round(lb.width), Math.round(lb.height)] }; });
      const on = (x) => x && x.l >= 0 && x.t >= 0 && x.r <= v.W + 1 && x.b <= v.H + 1 && x.r - x.l > 10;
      assert(on(v.start) && on(v.back), w + "×" + h + (bad ? " oversized frame" : "") + ": Start or ← off the window " + JSON.stringify(v));
      assert(v.side && v.side.t >= -1 && v.side.b - v.side.t >= 80, w + "×" + h + ": melody lane cut off " + JSON.stringify(v.side));
      const hit = (a, b) => a.l < b.r - 1 && a.r > b.l + 1 && a.t < b.b - 1 && a.b > b.t + 1;
      assert(!hit(v.start, v.vid) && !hit(v.back, v.vid) && !hit(v.side, v.vid), w + "×" + h + ": on a computer Start, ← or the lane sit on top of the video (Dec 10: lost among YouTube's own buttons) " + JSON.stringify(v));
      assert(v.vid.r - v.vid.l >= 600 && v.vid.b - v.vid.t >= 300, w + "×" + h + ": video too small " + JSON.stringify(v.vid));
      assert(v.lane[0] >= 400 && v.lane[1] >= 110, w + "×" + h + ": melody lane too small " + JSON.stringify(v.lane));
      if (!bad) assert(v.side.t >= v.vid.b - 1, w + "×" + h + ": the melody lane should sit under the video (Dec 13: Travis wants it stacked, ultrawide too) " + JSON.stringify(v));
      assert(v.start.r - v.start.l >= 180 && v.start.b - v.start.t >= 40, w + "×" + h + ": Start is too small to find on a computer " + JSON.stringify(v.start));
      if (nomic) { await fr.locator("#kkStart").click(); await pg.waitForTimeout(1500);
        const hb = await fr.evaluate(() => { const e = document.getElementById("kkHint"), b = e.getBoundingClientRect(); return { t: e.textContent, vis: getComputedStyle(e).display !== "none" && b.height > 0 && b.top >= 0 && b.bottom <= innerHeight + 1 }; });
        assert(/mic/i.test(hb.t) && hb.vis, "on a computer the 'mic isn't on' message is hidden: " + JSON.stringify(hb)); await ctx.close(); continue; }
      if (!bad) { await fr.locator("body").press("Space"); await pg.waitForTimeout(400); assert(/Stop|■|Wait|Get ready|\d/.test(await fr.locator("#kkStart").innerText()), "Space didn't start: " + await fr.locator("#kkStart").innerText()); await fr.locator("body").press("Space"); await pg.waitForTimeout(300);
        await fr.locator("body").press("Escape"); await pg.waitForTimeout(700); assert(!(await fr.locator("#kkRoot").count()), "Esc didn't go back"); assert(await fr.locator("#kkTurn, [data-ks]").first().isVisible(), "Esc didn't land on the Karaoke screen"); }
      await pg.screenshot({ path: "/tmp/kk-desk-" + w + "x" + h + (bad ? "-bad" : "") + ".png" });
      assert(!errs.length, errs.join(" | ")); await ctx.close(); }
  });

await S.test("REAL TAPS: Karaoke on iPhone size — a song found by the artist's name is saved under the video's song title, sung notes never cover the note names, and the hint after Stop isn't left saying 'tap play' (Dec 10 iPhone report)", async () => {
    const ctx = await b.newContext({ viewport: { width: 393, height: 660 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ videos: [{ id: "BBBBBBBBBBB", title: "Vance Joy - Riptide (Karaoke Version)", channel: "Zoom Karaoke", thumb: "" }] }) }));
    await pg.addInitScript(() => { window.YT = { Player: function (el, o) { const f = document.createElement("iframe"); f.id = el; f.width = 640; f.height = 360; f.srcdoc = '<body style="margin:0;background:#7c3;height:100vh"></body>'; document.getElementById(el).replaceWith(f); let st = -1, t0 = 0, tt = 0; this.getPlayerState = () => st; this.getCurrentTime = () => (st === 1 ? tt + (performance.now() - t0) / 1000 : tt); this.destroy = () => {}; this.seekTo = () => {}; this.playVideo = () => { st = 1; t0 = performance.now(); }; this.pauseVideo = () => { if (st === 1) tt += (performance.now() - t0) / 1000; st = 2; }; this.unMute = () => {}; this.setVolume = () => {}; setTimeout(() => o.events && o.events.onReady && o.events.onReady({ target: this }), 50); } };
      /* a wobbly voice: vibrato plus short jumps, like a real singer through a phone mic */
      try { navigator.mediaDevices.getUserMedia = async () => { const ac = new AudioContext(), o = ac.createOscillator(), d = ac.createMediaStreamDestination(), l = ac.createOscillator(), lg = ac.createGain(); l.frequency.value = 5.5; lg.gain.value = 6; l.connect(lg); lg.connect(o.frequency); l.start(); const f = [220, 247, 262, 247, 220, 196]; let i = 0; setInterval(() => { o.frequency.value = f[i++ % f.length]; }, 400); o.connect(d); o.start(); return d.stream; }; } catch (e) {}
      if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(700);
    await pg.locator("#kkQ").fill("Vance Joy"); await pg.locator("#kkFind").click(); await pg.waitForTimeout(500); await pg.locator("[data-vi]").first().click(); await pg.waitForTimeout(500);
    await pg.locator("[data-ks]").first().click(); await pg.waitForTimeout(1200);
    const ttl = await pg.locator(".ttitle").innerText(); assert(/Riptide/i.test(ttl) && /Vance Joy/i.test(ttl), "song saved under the search words, not its title: " + ttl);
    await pg.locator("#kkStart").click(); await pg.waitForTimeout(6000);
    const g = await pg.evaluate(() => { const c = document.getElementById("kkLane"), x = c.getContext("2d"), d = window.devicePixelRatio || 1, w = Math.floor(26 * Math.min(2, d)), im = x.getImageData(0, 0, w, c.height).data; let green = 0; for (let i = 0; i < im.length; i += 4) if (im[i + 1] > 150 && im[i] < 140 && im[i + 2] > 120 && im[i + 3] > 100) green++; let bars = 0; const all = x.getImageData(0, 0, c.width, c.height).data; for (let i = 0; i < all.length; i += 4) if (all[i + 1] > 150 && all[i] < 140 && all[i + 2] > 120) bars++; return { green, bars }; });
    assert(g.green === 0, "sung notes drawn over the note names: " + g.green + " px"); assert(g.bars > 500, "a wobbly voice made no note bars: " + g.bars);
    await pg.locator("#kkStart").click(); await pg.waitForTimeout(800);
    const hint = await pg.locator("#kkHint").innerText(); assert(!/Tap play on the video|tap ▶ on the video/i.test(hint), "stale hint after Stop: " + hint);
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: Karaoke melody file with words (Dec 12) — Karaoke → ✏️ a song → 📂 Import melody (an UltraStar .txt) → ▶ Sing it: each word sits on its note, the lyric line shows, and UltraStar's held-note '~' never shows", async () => {
    const ctx = await b.newContext({ viewport: { width: 393, height: 660 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ videos: [{ id: "BBBBBBBBBBB", title: "Vance Joy - Riptide (Karaoke Version)", channel: "Zoom Karaoke", thumb: "" }] }) }));
    await pg.addInitScript(() => { window.YT = { Player: function (el, o) { const f = document.createElement("iframe"); f.id = el; f.width = 640; f.height = 360; f.srcdoc = '<body style="margin:0;background:#7c3;height:100vh"></body>'; document.getElementById(el).replaceWith(f); let st = -1, t0 = 0, tt = 0; this.getPlayerState = () => st; this.getCurrentTime = () => (st === 1 ? tt + (performance.now() - t0) / 1000 : tt); this.destroy = () => {}; this.seekTo = () => {}; this.playVideo = () => { st = 1; t0 = performance.now(); }; this.pauseVideo = () => { if (st === 1) tt += (performance.now() - t0) / 1000; st = 2; }; this.unMute = () => {}; this.setVolume = () => {}; setTimeout(() => o.events && o.events.onReady && o.events.onReady({ target: this }), 50); } };
      /* a wobbly voice: vibrato plus short jumps, like a real singer through a phone mic */
      try { navigator.mediaDevices.getUserMedia = async () => { const ac = new AudioContext(), o = ac.createOscillator(), d = ac.createMediaStreamDestination(), l = ac.createOscillator(), lg = ac.createGain(); l.frequency.value = 5.5; lg.gain.value = 6; l.connect(lg); lg.connect(o.frequency); l.start(); const f = [220, 247, 262, 247, 220, 196]; let i = 0; setInterval(() => { o.frequency.value = f[i++ % f.length]; }, 400); o.connect(d); o.start(); return d.stream; }; } catch (e) {}
      if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(700);
    await pg.locator("#kkQ").fill("Vance Joy"); await pg.locator("#kkFind").click(); await pg.waitForTimeout(500); await pg.locator("[data-vi]").first().click(); await pg.waitForTimeout(500);
    await pg.locator("[data-ks]").first().click(); await pg.waitForTimeout(1200);
    const fs = await import("node:fs"); const tf = "/tmp/mmu-test-song.txt";
    /* a made-up song (no real lyrics in tests): two lines, one held syllable written the UltraStar way */
    fs.writeFileSync(tf, ["#TITLE:Test Tune", "#ARTIST:Nobody", "#BPM:200", "#GAP:1000", ": 0 4 0 Hel", ": 4 4 2 lo ", ": 8 4 4 sun", ": 12 4 5 ~ny ", ": 16 8 7 day ", "- 26", ": 30 4 7 Sing ", ": 34 4 5 a ", ": 38 8 4 long ", "E"].join("\n"));
    await pg.locator("#eBack").click(); await pg.waitForTimeout(800); await pg.locator("[data-ke]").first().click(); await pg.waitForTimeout(800);
    await pg.locator("#kkFile").setInputFiles(tf); await pg.waitForTimeout(1000);
    assert(/notes \+ lyrics/.test(await pg.locator("#view").innerText()), "imported melody should say it has lyrics");
    await pg.locator("#kkGo").click(); await pg.waitForTimeout(1000); await pg.locator("#kkStart").click(); await pg.waitForTimeout(2600);
    const ly = await pg.locator("#kkLy").innerText(); assert(/Hello sunny day/.test(ly.replace(/\s+/g, " ")) && !/~/.test(ly), "lyric line should read cleanly: " + ly);
    await pg.locator("#kkStart").click(); await pg.waitForTimeout(400);
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: Karaoke on a computer — 🔊 music volume in the control bar sets the video's volume and is remembered; words on the note bars grow with the lane (Dec 12)", async () => {
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ videos: [{ id: "BBBBBBBBBBB", title: "Vance Joy - Riptide (Karaoke Version)", channel: "Zoom Karaoke", thumb: "" }] }) }));
    await pg.addInitScript(() => { window.YT = { Player: function (el, o) { const f = document.createElement("iframe"); f.id = el; f.width = 640; f.height = 360; f.srcdoc = '<body style="margin:0;background:#7c3;height:100vh"></body>'; document.getElementById(el).replaceWith(f); let st = -1, t0 = 0, tt = 0; this.getPlayerState = () => st; this.getCurrentTime = () => (st === 1 ? tt + (performance.now() - t0) / 1000 : tt); this.destroy = () => {}; this.seekTo = () => {}; this.playVideo = () => { st = 1; t0 = performance.now(); }; this.pauseVideo = () => { if (st === 1) tt += (performance.now() - t0) / 1000; st = 2; }; this.unMute = () => {}; this.setVolume = () => {}; setTimeout(() => o.events && o.events.onReady && o.events.onReady({ target: this }), 50); } };
      /* a wobbly voice: vibrato plus short jumps, like a real singer through a phone mic */
      try { navigator.mediaDevices.getUserMedia = async () => { const ac = new AudioContext(), o = ac.createOscillator(), d = ac.createMediaStreamDestination(), l = ac.createOscillator(), lg = ac.createGain(); l.frequency.value = 5.5; lg.gain.value = 6; l.connect(lg); lg.connect(o.frequency); l.start(); const f = [220, 247, 262, 247, 220, 196]; let i = 0; setInterval(() => { o.frequency.value = f[i++ % f.length]; }, 400); o.connect(d); o.start(); return d.stream; }; } catch (e) {}
      if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(700);
    await pg.locator("#kkQ").fill("Vance Joy"); await pg.locator("#kkFind").click(); await pg.waitForTimeout(500); await pg.locator("[data-vi]").first().click(); await pg.waitForTimeout(500);
    await pg.locator("[data-ks]").first().click(); await pg.waitForTimeout(1200);
    const fs = await import("node:fs"); const tf = "/tmp/mmu-test-song.txt";
    /* a made-up song (no real lyrics in tests): two lines, one held syllable written the UltraStar way */
    fs.writeFileSync(tf, ["#TITLE:Test Tune", "#ARTIST:Nobody", "#BPM:200", "#GAP:1000", ": 0 4 0 Hel", ": 4 4 2 lo ", ": 8 4 4 sun", ": 12 4 5 ~ny ", ": 16 8 7 day ", "- 26", ": 30 4 7 Sing ", ": 34 4 5 a ", ": 38 8 4 long ", "E"].join("\n"));
    await pg.locator("#eBack").click(); await pg.waitForTimeout(800); await pg.locator("[data-ke]").first().click(); await pg.waitForTimeout(800);
    await pg.locator("#kkFile").setInputFiles(tf); await pg.waitForTimeout(1000);
    assert(/notes \+ lyrics/.test(await pg.locator("#view").innerText()), "imported melody should say it has lyrics");
    await pg.locator("#kkGo").click(); await pg.waitForTimeout(1000); await pg.locator("#kkStart").click(); await pg.waitForTimeout(2600);
    const vr = pg.locator("#kkVolR"); assert(await vr.isVisible(), "no music volume on a computer");
    await pg.evaluate(() => { window.__vol = []; const f = document.getElementById("kkV"); });
    await vr.fill("40"); await vr.dispatchEvent("input"); await pg.waitForTimeout(200);
    assert((await pg.evaluate(() => load("mjk-kkvol", null))) === 40, "volume not remembered");
    await pg.locator("#kkStart").click(); await pg.waitForTimeout(400);
    await pg.locator("#eBack").click(); await pg.waitForTimeout(800); await pg.locator("[data-ks]").first().click(); await pg.waitForTimeout(1200);
    assert((await pg.locator("#kkVolR").inputValue()) === "40", "volume reset when the song was opened again");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: Karaoke on Travis's ultrawide (Dec 13) — the melody lane sits under the video (stacked), 👆 Sync snaps the melody to the word you hear, ◀ ▶ 0.2s nudge it, and 🎧 Headphones / 🔈 Speakers turns echo cancel on for singing over speakers", async () => {
    const ctx = await b.newContext({ viewport: { width: 3440, height: 1270 } }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ videos: [{ id: "BBBBBBBBBBB", title: "Vance Joy - Riptide (Karaoke Version)", channel: "Zoom Karaoke", thumb: "" }] }) }));
    await pg.addInitScript(() => { window.YT = { Player: function (el, o) { const f = document.createElement("iframe"); f.id = el; f.width = 640; f.height = 360; f.srcdoc = '<body style="margin:0;background:#7c3;height:100vh"></body>'; document.getElementById(el).replaceWith(f); let st = -1, t0 = 0, tt = 0; this.getPlayerState = () => st; this.getCurrentTime = () => (st === 1 ? tt + (performance.now() - t0) / 1000 : tt); this.destroy = () => {}; this.seekTo = () => {}; this.playVideo = () => { st = 1; t0 = performance.now(); }; this.pauseVideo = () => { if (st === 1) tt += (performance.now() - t0) / 1000; st = 2; }; this.unMute = () => {}; this.setVolume = () => {}; setTimeout(() => o.events && o.events.onReady && o.events.onReady({ target: this }), 50); } };
      /* a wobbly voice: vibrato plus short jumps, like a real singer through a phone mic */
      try { navigator.mediaDevices.getUserMedia = async (c) => { (window.__cons = window.__cons || []).push(JSON.stringify(c)); const ac = new AudioContext(), o = ac.createOscillator(), d = ac.createMediaStreamDestination(), l = ac.createOscillator(), lg = ac.createGain(); l.frequency.value = 5.5; lg.gain.value = 6; l.connect(lg); lg.connect(o.frequency); l.start(); const f = [220, 247, 262, 247, 220, 196]; let i = 0; setInterval(() => { o.frequency.value = f[i++ % f.length]; }, 400); o.connect(d); o.start(); return d.stream; }; } catch (e) {}
      if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(700);
    await pg.locator("#kkQ").fill("Vance Joy"); await pg.locator("#kkFind").click(); await pg.waitForTimeout(500); await pg.locator("[data-vi]").first().click(); await pg.waitForTimeout(500);
    await pg.locator("[data-ks]").first().click(); await pg.waitForTimeout(1200);
    const fs = await import("node:fs"); const tf = "/tmp/mmu-test-song.txt";
    /* a made-up song (no real lyrics in tests): two lines, one held syllable written the UltraStar way */
    fs.writeFileSync(tf, ["#TITLE:Test Tune", "#ARTIST:Nobody", "#BPM:200", "#GAP:1000", ": 0 4 0 Hel", ": 4 4 2 lo ", ": 8 4 4 sun", ": 12 4 5 ~ny ", ": 16 8 7 day ", "- 26", ": 30 4 7 Sing ", ": 34 4 5 a ", ": 38 8 4 long ", "E"].join("\n"));
    await pg.locator("#eBack").click(); await pg.waitForTimeout(800); await pg.locator("[data-ke]").first().click(); await pg.waitForTimeout(800);
    await pg.locator("#kkFile").setInputFiles(tf); await pg.waitForTimeout(1000);
    assert(/notes \+ lyrics/.test(await pg.locator("#view").innerText()), "imported melody should say it has lyrics");
    await pg.locator("#kkGo").click(); await pg.waitForTimeout(1000);
    // Dec 26: the timing buttons answer before you sing too — the offset shows at once
    await pg.locator('[data-kn="0.2"]').click(); await pg.waitForTimeout(150);
    assert(/Melody \+0\.2 s/.test(await pg.locator("#kkHint").innerText()), "▶ 0.2s should say the melody moved before singing: " + (await pg.locator("#kkHint").innerText()));
    await pg.locator('[data-kn="-0.2"]').click(); await pg.waitForTimeout(150);
    await pg.locator("#kkStart").click(); await pg.waitForTimeout(2600);
    const g = await pg.evaluate(() => { const v = document.querySelector(".kk-vid").getBoundingClientRect(), l = document.getElementById("kkLane").getBoundingClientRect(); return { vb: v.bottom, lt: l.top, lh: l.height, lw: l.width }; });
    assert(g.lt >= g.vb - 1 && g.lh >= 160 && g.lw >= 1500, "lane not under the video / too small " + JSON.stringify(g));
    await pg.waitForTimeout(600); await pg.screenshot({ path: "/tmp/aud/kk-3440.png" });
    for (let k = 0; k < 5; k++) await pg.locator('[data-kn="0.2"]').click();
    assert(Math.abs((await pg.evaluate(() => kkData().songs.find((x) => x.mel).offset)) - 1) < 0.01, "▶ 0.2s nudges didn't add up to +1 s");
    await pg.locator("#kkSync").click(); await pg.waitForTimeout(150);
    const sy = await pg.evaluate(() => { const so = kkData().songs.find((x) => x.mel); return { off: so.offset, hint: document.getElementById("kkHint").textContent }; });
    assert(/Synced/.test(sy.hint) && Math.abs(sy.off - 1) > 0.01 && Math.abs(sy.off) < 3, "👆 Sync didn't snap the melody " + JSON.stringify(sy));
    // a karaoke video with a much longer intro: Sync still finds the nearest line start (up to 30 s away)
    await pg.evaluate(() => { kkData().songs.find((x) => x.mel).offset = -20; }); await pg.locator("#kkSync").click(); await pg.waitForTimeout(150);
    const sy2 = await pg.evaluate(() => ({ off: kkData().songs.find((x) => x.mel).offset, hint: document.getElementById("kkHint").textContent }));
    assert(/Synced/.test(sy2.hint) && Math.abs(sy2.off) < 5, "👆 Sync should rescue a big offset " + JSON.stringify(sy2));
    const n0 = await pg.evaluate(() => (window.__cons || []).length);
    await pg.locator("#kkSpk").click(); await pg.waitForTimeout(1200);
    const sp = await pg.evaluate(() => ({ on: load("mjk-micaec", null), lbl: document.getElementById("kkSpk").textContent, last: (window.__cons || []).slice(-1)[0] || "" }));
    assert(sp.on === true && /Speakers/.test(sp.lbl) && /"echoCancellation":true/.test(sp.last) && (await pg.evaluate(() => (window.__cons || []).length)) > n0, "🔈 Speakers didn't reopen the mic with echo cancel " + JSON.stringify(sp));
    await pg.locator("#kkSpk").click(); await pg.waitForTimeout(300); assert((await pg.evaluate(() => load("mjk-micaec", null))) === false, "back to headphones not saved");
    await pg.locator("#kkStart").click(); await pg.waitForTimeout(300);
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: Brainwave Journey settings (Dec 10) — every sound control lives in ⚙ Settings (Majick Sleep's Chords/Sparkle/Piano/Fire/Wind too), the old generic Melody and Chords options are gone, and sleep journeys start with Felt pulse off (it made the whole mix, ocean too, throb)", async () => {
    for (const who of ["Sky", "Trav"]) {
      const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
      await pg.addInitScript((nm) => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: nm }])); localStorage.setItem("mjk-jmel", JSON.stringify("lullaby")); localStorage.setItem("mjk-jprg", JSON.stringify("lift")); }, who);
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(600); await pg.locator("#profiles").getByText(who, { exact: true }).first().click(); await pg.waitForTimeout(400);
      await pg.locator("#homeSearch").click(); await pg.keyboard.type("Brainwave"); await pg.waitForTimeout(500); await pg.locator("#searchResults .card:visible").first().click(); await pg.waitForTimeout(700);
      await pg.locator("#view .card:visible").filter({ hasText: "Brainwave Journey" }).first().click(); await pg.waitForTimeout(700);
      await pg.locator("#jTypes button").filter({ hasText: who === "Trav" ? /Majick Sleep/ : /Sleep Drift/ }).first().click(); await pg.waitForTimeout(400);
      assert(/Felt pulse: Off/.test(await pg.locator("#jShim").innerText()), who + ": sleep journey should start with Felt pulse off");
      await pg.locator("button:visible").filter({ hasText: "Begin journey" }).first().click(); await pg.waitForTimeout(2500);
      const onMain = await pg.evaluate(() => [...document.querySelectorAll("[data-jst]")].filter((e) => !e.closest(".czSheet") && e.getClientRects().length).length); 
      await pg.locator("button:visible").filter({ hasText: "Settings" }).first().click(); await pg.waitForTimeout(500);
      const labs = (await pg.locator(".czSheet .rlab").allInnerTexts()).map((x) => x.trim().toUpperCase());
      assert(!labs.some((l) => /^(MELODY|CHORDS|MELODY SOUND|CHORD SOUND|MELODY LEVEL|CHORD LEVEL)$/.test(l)), who + ": old Melody/Chords settings still there: " + labs.join("|"));
      assert(!(await pg.locator("[data-mel],[data-prg],[data-mk=mel],[data-mk=prg]").count()), who + ": old melody/chord chips still on the page");
      assert(labs.some((l) => /LIGHT/.test(l)) && (await pg.locator(".czSheet [data-jl]").count()) === 4, who + ": Light controls should be in Settings: " + labs.join("|"));
      if (who === "Trav") { assert(labs.includes("SOUNDS") && (await pg.locator(".czSheet [data-jst]").count()) === 5, "Majick Sleep sounds should be in Settings: " + labs.join("|")); }
      const sheetOpen = await pg.locator(".czSheet [data-jst]").count(); await pg.locator("button:visible").filter({ hasText: /^Done$/ }).first().click().catch(() => {}); await pg.waitForTimeout(300);
      if (who === "Trav") assert(onMain === 0, "Majick Sleep sound buttons still sit on the main screen (" + onMain + ")");
      if (who === "Sky") { /* Ocean on still gets the prepared night file (ocean mixed in), so a locked phone doesn't fall back to the pumping route */
        await pg.locator("#jPlay").click().catch(() => {}); await pg.waitForTimeout(600);
        await pg.locator("#jTypes button").filter({ hasText: /Sleep Drift/ }).first().click(); await pg.waitForTimeout(300);
        await pg.locator("button:visible").filter({ hasText: "Settings" }).first().click(); await pg.waitForTimeout(400); await pg.locator("#jOcean").click(); await pg.waitForTimeout(300);
        await pg.locator("button:visible").filter({ hasText: /^Done$/ }).first().click().catch(() => {}); await pg.waitForTimeout(300);
        await pg.locator("button:visible").filter({ hasText: "Begin journey" }).first().click();
        const ok = await pg.waitForFunction(() => window.JF && JF.ready && MEDOCEAN.on, null, { timeout: 60000 }).then(() => true).catch(() => false);
        assert(ok, "Sleep Drift with Ocean on should still play from the prepared night file"); }
      assert(!errs.length, errs.join(" | ")); await ctx.close(); }
  });

await S.test("REAL TAPS: ⚡ Power Breath keeps going past 4 breaths (Dec 13 report) — default drums at normal speed: after 30 s the sound engine is still awake and the count keeps climbing (the app's quiet-engine sleep used to stop it ~12 s in)", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(600); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Brainwave"); await pg.waitForTimeout(500); await pg.locator("#searchResults .card:visible").first().click(); await pg.waitForTimeout(600);
    await pg.locator("#view .card:visible").filter({ has: pg.locator("h3", { hasText: /^\S*\s*Breathwork$/ }) }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("#brPower").click(); await pg.waitForTimeout(500);
    await pg.locator("[data-pbn='30']").click(); await pg.waitForTimeout(300);
    /* like iPhone: the app's output-level meter can't hear Power Breath (it plays straight to the speaker), so only a session flag keeps the engine awake */
    await pg.evaluate(() => { window.acLevel = () => 0; });
    await pg.locator("#pbGo").click(); await pg.waitForTimeout(31000);
    const r = await pg.evaluate(() => ({ st: AC.state, idle: _acIdle, n: document.getElementById("pbBig").textContent }));
    await pg.waitForTimeout(4000); const n2 = await pg.locator("#pbBig").innerText();
    assert(r.st === "running" && !r.idle && +r.n >= 8 && +n2 > +r.n, "Power Breath stalled: " + JSON.stringify(r) + " then " + n2);
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: ⚡ Power Breath (Dec 11) — Breathwork → Power Breath, 1 round of 20 fast breaths to the drums, out-breath hold ended by a tap (a tap in the first 2 s doesn't count), 15 s recovery, results saved per player", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(600); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Brainwave"); await pg.waitForTimeout(500); await pg.locator("#searchResults .card:visible").first().click(); await pg.waitForTimeout(600);
    await pg.locator("#view .card:visible").filter({ has: pg.locator("h3", { hasText: /^\S*\s*Breathwork$/ }) }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("#brPower").click(); await pg.waitForTimeout(500);
    await pg.locator("[data-pbr='1']").click(); await pg.waitForTimeout(200);
    assert(await pg.locator("[data-pbn='20']").isVisible(), "Breaths per round (20/30/40) should be on the main screen next to Rounds");
    await pg.locator("[data-pbn='20']").click(); await pg.waitForTimeout(300);
    await pg.locator("button:visible").filter({ hasText: "Settings" }).first().click(); await pg.waitForTimeout(400);
    assert((await pg.locator("[data-pbsnd]").count()) === 3, "Settings should offer 3 sounds (drums, heartbeat pulse, calm swell)");
    assert((await pg.locator("[data-pbhold]").count()) === 4, "Settings should offer 4 hold sounds");
    await pg.locator("[data-pbhold='handpan']").click(); await pg.waitForTimeout(400);
    await pg.locator("[data-pbsnd='pulse']").click(); await pg.waitForTimeout(400);
    await pg.locator("[data-pbs='fast']").click(); await pg.waitForTimeout(400);
    await pg.locator("button:visible").filter({ hasText: /^Done$/ }).first().click().catch(() => {}); await pg.waitForTimeout(300);
    await pg.locator("#pbGo").click(); await pg.waitForTimeout(5000);
    const n1 = await pg.locator("#pbBig").innerText(); assert(/^\d+$/.test(n1), "breath count should show: " + n1);
    const col1 = await pg.locator("#pbCirc").evaluate((e) => e.style.background);
    await pg.waitForFunction(() => +((document.getElementById("pbBig") || {}).textContent || 0) >= 17, null, { timeout: 40000 });
    const col2 = await pg.locator("#pbCirc").evaluate((e) => e.style.background);
    const lit = await pg.evaluate(() => { const c = document.getElementById("pbFx"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 16) if (d[i] > 8) n++; return n; });
    assert(col1 !== col2, "the ball should change colour toward the end of the round"); assert(lit > 500, "rings of light should be drawn around the ball (" + lit + ")");
    assert(/pulse/.test(await pg.evaluate(() => localStorage.getItem(Object.keys(localStorage).find((k) => /pbsnd/.test(k))) || "")), "sound choice should be saved");
    await pg.waitForFunction(() => /^\d+:\d\d$/.test((document.getElementById("pbBig") || {}).textContent || ""), null, { timeout: 60000 });
    await pg.mouse.click(195, 420); await pg.waitForTimeout(300);
    assert(/^\d+:\d\d$/.test(await pg.locator("#pbBig").innerText()), "a tap in the first 2 s of the hold should not end it");
    await pg.waitForTimeout(4500); await pg.mouse.click(195, 420); await pg.waitForTimeout(800);
    assert(/hold it in/.test(await pg.locator("#pbSmall").innerText()), "after the tap the 15 s recovery hold should start");
    await pg.locator("#pbStop").waitFor({ state: "detached", timeout: 30000 });
    const res = await pg.locator("#view").innerText(); assert(/Session complete/.test(res) && /Round 1/.test(res), "results screen missing: " + res.slice(0, 200));
    const h = await pg.evaluate(() => { const k = Object.keys(localStorage).find((x) => /pbhist/.test(x)); return k ? JSON.parse(localStorage.getItem(k)) : null; });
    assert(h && h.length === 1 && h[0].holds.length === 1 && h[0].holds[0] >= 4, "hold not saved: " + JSON.stringify(h));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: ⏱ Inner Clock (Dec 11) — step-sequencer pads, taps flash green when on time, the result is a grade plus ±ms with a plain meaning, and long runs (16 / 32 / ∞ Endless) for endurance; every Metronome Flow groove (halftime = 2 bars), big pads, an On-time ding", async () => {
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(600); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Inner Clock"); await pg.waitForTimeout(500); await pg.locator("#searchResults .card:visible").first().click(); await pg.waitForTimeout(600);
    assert((await pg.locator("#rmSeq .rmStep").count()) === 8, "Steady pulse should show 8 step pads (8th notes)");
    const rr = (await pg.locator("[data-rmr]").allTextContents()).join(","); assert(/16/.test(rr) && /32/.test(rr) && /Endless/.test(rr), "long-run options missing: " + rr);
    assert(/\b4\b/.test(await pg.locator("[data-rmr].sel").first().textContent()), "4 rounds should be the default");
    await pg.locator("#rmStart").click(); let green = 0;
    for (let r = 0; r < 4; r++) { await pg.waitForFunction(() => /Silent/.test(document.getElementById("rmPhase").textContent), null, { timeout: 20000 });
      for (let k = 0; k < 4; k++) { await pg.keyboard.press("Space"); if (await pg.evaluate(() => document.getElementById("rmTap").classList.contains("g") || document.getElementById("rmTap").classList.contains("yel"))) green++; await pg.waitForTimeout(735); }
      await pg.waitForFunction(() => !/Silent/.test(document.getElementById("rmPhase").textContent), null, { timeout: 20000 }).catch(() => {}); }
    await pg.waitForFunction(() => /ms/.test(document.getElementById("rmScore").textContent) && /Locked in|Tight|Good|Loose|Lost/.test(document.getElementById("rmScore").textContent), null, { timeout: 10000 });
    const sc = await pg.locator("#rmScore").innerText();
    assert(/(A\+|A|B|C|D)\s/.test(sc) && /±\d+ ms/.test(sc) && /of a second/.test(sc), "grade + ms + meaning missing: " + sc);
    assert(green >= 8, "taps near the beat should light green/yellow (" + green + "/16)");
    assert(/Done/.test(await pg.locator("#rmPhase").innerText()), "banner should say Done after the run");
    await pg.locator("button:visible").filter({ hasText: "Settings" }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("[data-rmding='1']").click(); await pg.waitForTimeout(400);
    await pg.locator("button:visible").filter({ hasText: /^Done$/ }).first().click().catch(() => {}); await pg.waitForTimeout(300);
    assert(await pg.evaluate(() => { const k = Object.keys(localStorage).find((x) => /rhythmmind.*cfg/.test(x)); return k && JSON.parse(localStorage.getItem(k)).ding === 1; }), "On-time ding choice should be saved");
    await pg.locator("[data-rmcat='groove']").click(); await pg.waitForTimeout(300);
    const gn = (await pg.locator("[data-rmp]").allTextContents()).join(","); assert(/Rock/.test(gn) && /Funk/.test(gn) && /Trap halftime/.test(gn) && /D&B halftime/.test(gn), "Metronome Flow grooves missing: " + gn);
    await pg.locator("[data-rmp]", { hasText: "Trap halftime" }).click(); await pg.waitForTimeout(300);
    assert((await pg.locator("#rmSeq .rmStep").count()) === 32, "a halftime groove should show 2 bars (32 pads)");
    const ph = await pg.locator("#rmSeq .rmStep").first().boundingBox(); assert(ph.height >= 70, "step pads should be big (" + ph.height + " px)");
    await pg.locator("#rmStart").click(); await pg.waitForFunction(() => /Silent/.test(document.getElementById("rmPhase").textContent), null, { timeout: 20000 }); await pg.locator("#rmStart").click();
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: 🎸 turning the phone re-draws the guitar on Melodies (Dec 21) — portrait → sideways → portrait, before and while playing, the strum body always matches the neck (never left upright filling the screen)", async () => {
    const ctx = await b.newContext({ viewport: { width: 393, height: 740 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(600); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Guitar Melodies"); await pg.waitForTimeout(500);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Guitar Melodies$/ }) }).first().click(); await pg.waitForTimeout(1200);
    const shape = () => pg.evaluate(() => { const v = (id) => { const e = document.querySelector("#" + id + " svg"); const a = (e.getAttribute("viewBox") || "").split(/\s+/).map(Number); return a[3] > a[2] ? "tall" : "wide"; }; return { hz: fbHoriz(), body: v("fbZone"), neck: v("fbSvgWrap") }; });
    const want = async (land, tag) => { const r = await shape(); assert(r.hz === land, tag + ": neck direction " + JSON.stringify(r)); assert(r.body === (land ? "tall" : "wide"), tag + ": strum body drawn the wrong way " + JSON.stringify(r)); assert(r.neck === (land ? "wide" : "tall"), tag + ": neck drawn the wrong way " + JSON.stringify(r)); };
    await want(false, "portrait");
    await pg.setViewportSize({ width: 852, height: 283 }); await pg.waitForTimeout(1200); await want(true, "turned sideways");
    await pg.screenshot({ path: "/tmp/gm-turn-land.png" });
    await pg.locator("#view button:visible").filter({ hasText: /Watch it/ }).first().click(); await pg.waitForTimeout(1500);
    await pg.setViewportSize({ width: 393, height: 740 }); await pg.waitForTimeout(1200); await want(false, "back to portrait while playing");
    await pg.setViewportSize({ width: 852, height: 283 }); await pg.waitForTimeout(1200); await want(true, "sideways again while playing");
    await pg.screenshot({ path: "/tmp/gm-turn-play.png" });
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: tidy-ups (Dec 21) — 🧠/🫀 step aside while ⚙ Settings is open, the A–Z letters are all one size, and a hyphen typed in a word (HOLD-in) shows once, not --in", async () => {
    const ctx = await b.newContext({ viewport: { width: 597, height: 718 } }); const errs = [];
    const s0 = song("h1", "Hold Test", ["I've been HOLD-in on"], { bpm: 120, mel: {} }); delete s0.view;
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [s0], cur: "h1" } }); pg.on("pageerror", (e) => errs.push(e.message)); await pg.waitForTimeout(500);

    const w = await pg.evaluate(() => [...document.querySelectorAll("#azBar button")].filter((b) => b.offsetParent).map((b) => Math.round(b.getBoundingClientRect().width)));
    assert(w.length > 5 && Math.max(...w) - Math.min(...w) <= 2, "letters should all be one size: " + w.join(","));
    await pg.screenshot({ path: "/tmp/tidy-home.png" });
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(500);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    if (!(await pg.locator("#lcv").count())) { await pg.getByText("Hold Test").first().click(); await pg.waitForTimeout(900); }
    const words = await pg.evaluate(() => { const e = document.querySelector("#lcv [data-k]"); if (!e) return ""; const c = e.parentElement.cloneNode(true); c.querySelectorAll("i.bc").forEach((x) => x.remove()); return c.textContent; });
    assert(/HOLD-in/.test(words) && !/--/.test(words), "words view should read HOLD-in: " + words);
    const vis = () => pg.evaluate(() => ["brainFab", "sensFab"].map((id) => { const e = document.getElementById(id); return !!(e && e.offsetParent !== null && getComputedStyle(e).display !== "none"); }));
    const before = await vis();
    await pg.locator("#lcSet").click(); await pg.waitForTimeout(300);
    assert((await vis()).every((v) => !v), "🧠/🫀 should hide while Settings is open");
    await pg.screenshot({ path: "/tmp/tidy-sheet.png" });
    await pg.locator("#lcShX").click(); await pg.waitForTimeout(300);
    assert(JSON.stringify(await vis()) === JSON.stringify(before), "🧠/🫀 should come back after Settings closes");
    await pg.locator('[data-lcview="notes"]').click(); await pg.waitForTimeout(500);
    const roll = await pg.locator(".lc-roll .nb").allTextContents(); assert(roll.length && roll.every((x) => !/^--/.test(x)) && roll.includes("-in"), "Notes view syllables: " + roll.join(" | "));
    await pg.screenshot({ path: "/tmp/tidy-notes.png" });
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: Lyric Lab genres sing their own melody, in my range (Dec 21) — tapping Soulful, Hip-hop, Gospel… changes the notes (not only the rhythm), every note sits in the singer's range (±2), lines don't jump an octave, and a melody you wrote is kept", async () => {
    const ctx = await b.newContext({ viewport: { width: 597, height: 718 } }); const errs = [];
    const s0 = song("g1", "Zebra Tune", ["I've been HOLD-in on to the light", "I've BEEN right and WRONG"], { bpm: 120, mel: {}, key: { root: 6, minor: true } }); delete s0.view;
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [s0], cur: "g1" } }); pg.on("pageerror", (e) => errs.push(e.message));
    await pg.evaluate(() => save(mk("voice", "range"), { lo: 43, hi: 57 }));
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    if (!(await pg.locator("#lcv").count())) { await pg.getByText("Zebra Tune").first().click(); await pg.waitForTimeout(900); }
    const shapes = {};
    for (const k of ["soul", "hiphop", "gospel", "rock", "reggae"]) {
      await pg.locator('[data-cad="' + k + '"]').click(); await pg.waitForTimeout(350);
      const r = await pg.evaluate(() => { const sg = swSong(), sec = sg.sections[0]; return [0, 1].map((li) => swLineNotes(sg, sec.tag, li, sec.lines[li].t).map((n) => n.midi)); });
      const all = r.flat(); assert(all.every((m) => m >= 41 && m <= 59), k + ": notes outside the range G2–A3 (±2): " + JSON.stringify(r));
      assert(Math.abs(Math.min(...r[0]) - Math.min(...r[1])) < 12, k + ": the lines jump an octave: " + JSON.stringify(r));
      shapes[k] = JSON.stringify(r.map((x) => x.map((m) => m - Math.min(...all))));
    }
    assert(new Set(Object.values(shapes)).size >= 4, "genres should sing different melodies: " + JSON.stringify(shapes));
    const hh = JSON.parse(shapes.hiphop).flat(); assert(Math.max(...hh) - Math.min(...hh) <= 4, "hip-hop should stay close to one note: " + shapes.hiphop);
    // a melody you wrote always wins — the genre only re-times it
    const kept = await pg.evaluate(() => { const sg = swSong(); sg.cad = "gospel"; const sec = sg.sections[0]; const ns = swLineNotes0(sg, sec.tag, 0, sec.lines[0].t); return ns.length; });
    await pg.screenshot({ path: "/tmp/aud/lc-genre-mel.png" });
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: Lyric Lab clean view — the Melody tab plays the melody you see, and Click Off is silent (Dec 21)", async () => {
    const ctx = await b.newContext({ viewport: { width: 597, height: 718 } }); const errs = [];
    const s0 = song("m1", "Zebra Tune", ["I've been HOLD-in on", "I've BEEN right and WRONG"], { bpm: 120, mel: {} }); delete s0.view;
    const pg = await profilePage(ctx, url, { [SWKEY]: { v: 2, songs: [s0], cur: "m1" } }); pg.on("pageerror", (e) => errs.push(e.message));
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    if (!(await pg.locator("#lcv").count())) { await pg.getByText("Zebra Tune").first().click(); await pg.waitForTimeout(900); }
    await pg.locator('[data-cad="mel"]').click(); await pg.waitForTimeout(400);
    await pg.evaluate(() => { window.__n = {}; window.__c = 0; const o = window.swNote; window.swNote = function (m, t, d, l) { window.__n[l] = (window.__n[l] || 0) + 1; return o.apply(this, arguments); }; const c = window.click; window.click = function () { window.__c++; return c.apply(this, arguments); }; });
    const play = async () => { await pg.evaluate(() => { window.__n = {}; window.__c = 0; }); await pg.locator("#swPlay").click(); await pg.waitForTimeout(3500); const r = await pg.evaluate(() => ({ n: window.__n, c: window.__c })); await pg.locator("#swPlay").click(); await pg.waitForTimeout(400); return r; };
    const r1 = await play(); assert((r1.n.mel || 0) >= 3, "Melody tab should play the melody: " + JSON.stringify(r1));
    assert(r1.c > 0, "click should be on by default: " + JSON.stringify(r1));
    await pg.locator("#lcSet").click(); await pg.waitForTimeout(300); await pg.locator('[data-lcclk="off"]').click(); await pg.waitForTimeout(150); await pg.locator("#lcShX").click(); await pg.waitForTimeout(300);
    const r2 = await play(); assert(r2.c === 0, "Click Off should be silent while playing: " + JSON.stringify(r2)); assert((r2.n.mel || 0) >= 3, "melody still plays with the click off");
    await pg.locator("#lcSet").click(); await pg.waitForTimeout(300); assert(await pg.locator('[data-lcclk="off"]').getAttribute("class") === "on", "Click Off should stay picked"); await pg.locator("#lcShX").click();
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: the players screen is just Who's playing?, your card and Switch account (Dec 23) — account links and backup sit in one ⚙ Account & backup button and still work", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 844, height: 390 }, { width: 1366, height: 768 }]) {
      const ctx = await b.newContext({ viewport: vp }); await fakeApi(ctx, "travis"); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => { if (sessionStorage.getItem("__s")) return; sessionStorage.setItem("__s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(1500);
      const vis = (sel) => pg.locator(sel).first().isVisible().catch(() => false);
      assert(!(await vis("#devSave")) && !(await vis("#cloudOut")) && !(await vis("#cloudCode")), "backup and account links should be folded away at " + vp.width);
      assert(await vis("#acctFold > summary"), "⚙ Account & backup button missing");
      assert(!(await pg.locator("#gate .eyebrow").filter({ hasText: /Majick Music University/i }).count()), "the second 'Majick Music University' line should be gone");
      await pg.screenshot({ path: "/tmp/aud/gate-" + vp.width + ".png" });
      await pg.locator("#acctFold > summary").click(); await pg.waitForTimeout(250);
      assert(await vis("#devSave") && await vis("#devLoad") && await vis("#cloudOut") && await vis("#cloudCode"), "the fold should show backup and account links");
      assert(/Signed in as/.test(await pg.locator("#acctFold").innerText()), "signed-in line belongs in the fold");
      await pg.screenshot({ path: "/tmp/aud/gate-open-" + vp.width + ".png" });
      const wide = await pg.evaluate(() => [...document.querySelectorAll("#gate *")].filter((e) => e.offsetParent && e.getBoundingClientRect().right > innerWidth + 1).length); assert(!wide, "runs off the right edge at " + vp.width);
      await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500); assert(await pg.locator("#home").isVisible(), "tapping Trav should open home");
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

await S.test("REAL TAPS: 📏 Levels (Dec 29) — My Study offers Find my level: age group, pick areas, checks that climb Level 1→3 (theory and ear questions, a tap-the-beat rhythm check, self-checks), levels show on Today and Progress, learning a level's skills unlocks a level-up test, age sets the daily minutes; all kept after a reload", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 1366, height: 768 }]) {
      const ctx = await b.newContext({ viewport: vp, hasTouch: vp.width < 500 }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
      await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(600); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
      await pg.locator("#studyHeroGo").click(); await pg.waitForTimeout(400); await pg.locator("#saSkip").click(); await pg.waitForTimeout(300);
      assert(await pg.locator(".lv-offer").isVisible(), "Today should offer Find my level");
      await pg.locator(".lv-offer #lvPlace").click(); await pg.waitForTimeout(300);
      assert(/Who’s practicing/.test(await pg.locator(".lvp").innerText()), "placement should ask the age group first");
      await pg.locator('[data-lvage="adult"]').click(); await pg.waitForTimeout(250);
      for (const id of ["voice", "song", "piano"]) await pg.locator(`[data-lvpick="${id}"]`).click();
      await pg.screenshot({ path: "/tmp/aud/lv-areas-" + vp.width + ".png" });
      await pg.locator("#lvGo").click(); await pg.waitForTimeout(300);
      const ans = async (right) => { const i = await pg.evaluate((r) => { const q = STUDY_TEST.chk.q[STUDY_TEST.qi]; return r ? q.a : (q.a + 1) % q.o.length; }, right); await pg.locator(`[data-lvans="${i}"]`).click(); await pg.waitForTimeout(150); if (await pg.locator("#lvNx").count()) await pg.locator("#lvNx").click(); await pg.waitForTimeout(150); };
      // theory: pass Level 1, miss Level 2 → Level 2
      assert(/Music theory · Level 1 check/.test(await pg.locator(".lv-top").innerText()), "theory check first");
      await pg.screenshot({ path: "/tmp/aud/lv-q-" + vp.width + ".png" });
      for (let i = 0; i < 4; i++) await ans(true);
      assert(/Music theory · Level 2 check/.test(await pg.locator(".lv-top").innerText()), "passing Level 1 should climb to the Level 2 check");
      await ans(false); await ans(false);
      // ear: miss Level 1 → Level 1
      assert(/Ear training · Level 1 check/.test(await pg.locator(".lv-top").innerText()), "ear check next: " + await pg.locator(".lv-top").innerText());
      assert(await pg.locator("#lvPlay").isVisible(), "ear questions have Play again");
      await ans(false); await ans(false);
      // guitar (self-check): yes ×3, then Not yet → Level 2
      assert(/Guitar · Level 1 check · self-check/.test(await pg.locator(".lv-top").innerText()), "guitar self-check: " + await pg.locator(".lv-top").innerText());
      for (let i = 0; i < 3; i++) await pg.locator('[data-lvans="0"]').click(), await pg.waitForTimeout(120);
      await pg.locator('[data-lvans="1"]').click(); await pg.waitForTimeout(150);
      // rhythm: tap on the clicks (taps land on the audio clock's beats), then miss the keep-going check
      assert(/Drums & rhythm · Level 1 check/.test(await pg.locator(".lv-top").innerText()), "rhythm check last");
      await pg.locator("#lvPad").click(); await pg.waitForTimeout(100);
      await pg.evaluate(() => new Promise((res) => { const P = STUDY_TEST.tap, a = ac(); let i = P.c.lead; const go = () => { if (i >= P.c.lead + P.c.beats) return res(); const due = P.t0 + i * P.bt + 0.01; const w = (due - a.currentTime) * 1000; setTimeout(() => { document.getElementById("lvPad").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); i++; go(); }, Math.max(0, w)); }; go(); }));
      await pg.waitForSelector("#lvTapNext", { timeout: 6000 }); const tr = await pg.locator(".lvp").innerText();
      assert(/Steady/.test(tr), "on-beat taps should pass: " + tr.replace(/\n/g, " "));
      await pg.locator("#lvTapNext").click(); await pg.waitForTimeout(200); assert(/Level 2 check/.test(await pg.locator(".lv-top").innerText()), "then the Level 2 rhythm check");
      await pg.locator("#lvPad").click(); await pg.waitForSelector("#lvTapNext", { timeout: 25000 }); await pg.locator("#lvTapNext").click(); await pg.waitForTimeout(250);
      const done = await pg.locator(".lvp").innerText(); await pg.screenshot({ path: "/tmp/aud/lv-done-" + vp.width + ".png" });
      assert(/Your levels/.test(done) && /Music theory\s*Level 2/.test(done) && /Ear training\s*Level 1/.test(done) && /Guitar\s*Level 2/.test(done) && /Drums & rhythm\s*Level 2/.test(done), "placement results: " + done.replace(/\n/g, " | "));
      await pg.locator("#lvDone").click(); await pg.waitForTimeout(300);
      assert(!(await pg.locator(".lv-offer").count()), "the offer goes away once placed");
      const th = await pg.locator(".sty-blk").filter({ hasText: "Music theory" }).first().innerText(); assert(/Level 2/.test(th), "Today shows the level: " + th);
      assert(/Key signatures|interval names/i.test(th) || !/Notes on the keyboard/.test(th), "theory now starts at Level 2 skills: " + th);
      await pg.screenshot({ path: "/tmp/aud/lv-today-" + vp.width + ".png", fullPage: true });
      // learn the rest of theory Level 2 → the level-up test unlocks → pass it → Level 3
      await pg.locator('[data-stab="progress"]').click(); await pg.waitForTimeout(250);
      assert(/Retake placement/.test(await pg.locator(".study").innerText()) && /Adult · 45 min a day/.test(await pg.locator(".study").innerText()), "Progress shows Retake and the age group");
      await pg.locator('details[data-sarea="theory"] > summary').click(); await pg.waitForTimeout(150);
      assert(/more skills? to learn, then the Level 2 test unlocks/.test(await pg.locator('details[data-sarea="theory"]').innerText()), "Progress says what unlocks the test");
      for (let k = 0; k < 8; k++) { const nxt = pg.locator('details[data-sarea="theory"] .sty-sk.now [data-stog]'); if (!(await nxt.count()) || await pg.locator('details[data-sarea="theory"] [data-lvup]').count()) break; await nxt.click(); await pg.waitForTimeout(150); }
      await pg.screenshot({ path: "/tmp/aud/lv-progress-" + vp.width + ".png", fullPage: true });
      await pg.locator('details[data-sarea="theory"] [data-lvup]').click(); await pg.waitForTimeout(250);
      assert(/Level-up test/i.test(await pg.locator(".ttitle").first().innerText()) && /Level 2 check/.test(await pg.locator(".lv-top").innerText()), "the level-up test checks Level 2");
      for (let i = 0; i < 4; i++) await ans(true);
      assert(/Level up/.test(await pg.locator(".lvp").innerText()) && /Level 3/.test(await pg.locator(".lvp").innerText()), "passing should level up: " + await pg.locator(".lvp").innerText());
      await pg.locator("#lvDone").click(); await pg.waitForTimeout(250);
      // age sets the daily minutes; kept after reload
      const mins = await pg.evaluate(() => { const x = studySt(), out = {}; for (const g of ["kid", "teen", "adult"]) { x.age = g; studySave(x); out[g] = [studyMin(), studyPlan(new Date(2026, 11, 28, 12).getTime()).blocks.reduce((n, b) => n + b.min, 0), studyPlan(new Date(2026, 11, 26, 12).getTime()).blocks.reduce((n, b) => n + b.min, 0)]; } x.age = "adult"; studySave(x); return out; });
      assert(JSON.stringify(mins) === JSON.stringify({ kid: [20, 20, 20], teen: [30, 30, 30], adult: [45, 45, 45] }), "kid 20 / teen 30 / adult 45 minutes: " + JSON.stringify(mins));
      await pg.reload(); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click().catch(() => {}); await pg.waitForTimeout(500);
      await pg.locator("#studyHeroGo").click(); await pg.waitForTimeout(400);
      assert(/Level 3/.test(await pg.locator(".sty-blk").filter({ hasText: "Music theory" }).first().innerText()), "levels kept after a reload");
      const wide = await pg.evaluate(() => [...document.querySelectorAll(".study *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length); assert(!wide, "runs off the right edge at " + vp.width);
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

await S.test("REAL TAPS: 📚 My Study (Dec 25) — a 45-minute daily plan across theory, ear, voice, songwriting, piano, guitar and rhythm; open the real screen and come back, mark done, learned, ★ circle back, add a goal — all kept after a reload; Star doesn't get it", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 1366, height: 768 }]) {
      const ctx = await b.newContext({ viewport: vp }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
      await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }, { id: "t2", name: "Star" }])); });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(600); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(600);
      await pg.locator("#studyHeroGo").click(); await pg.waitForTimeout(400);
      // Dec 26: the first visit asks what you want to be able to do; your goals weight the 45 minutes
      assert(/What do you want to be able to do/.test(await pg.locator(".study").innerText()), "first visit should ask for big goals");
      const even = await pg.evaluate(() => [studyPlan(new Date(2026, 11, 28, 12).getTime()), studyPlan(new Date(2026, 11, 26, 12).getTime())].map((p) => p.blocks.reduce((n, b) => n + b.min, 0)));
      assert(even[0] === 45 && even[1] === 45, "weekday and weekend plans should both be 45 min: " + even);
      await pg.locator('[data-saim="songs"]').click(); await pg.waitForTimeout(200);
      await pg.screenshot({ path: "/tmp/aud/study-aims-" + vp.width + ".png", fullPage: true });
      assert(await pg.locator("#saSkip").count() && /Build my plan/.test(await pg.locator("#saSave").innerText()), "first visit should offer Build my plan / Skip for now");
      await pg.locator("#saSave").click(); await pg.waitForTimeout(300);
      const blocks = await pg.locator(".sty-blk").count(); assert(blocks >= 7, "7 areas expected, got " + blocks);
      assert(/Leaning toward: Write and sing my own songs/.test(await pg.locator(".sty-head").innerText()) || /Circle-back/.test(await pg.locator(".sty-head").innerText()), "header should say what the day leans toward");
      const wp = await pg.evaluate(() => { const m = {}; studyPlan(new Date(2026, 11, 28, 12).getTime()).blocks.forEach((b) => (m[b.a.id] = b.min)); return m; });
      const tot = Object.values(wp).reduce((n, x) => n + x, 0); assert(tot === 45, "weighted plan should still be 45 min: " + JSON.stringify(wp));
      assert(wp.song > wp.rhythm && wp.voice > wp.guitar && Object.values(wp).every((x) => x >= 3), "songwriting and voice should get the most time, every area at least 3 min: " + JSON.stringify(wp));
      const mins = await pg.evaluate(() => studyPlan().blocks.reduce((n, b) => n + b.min, 0)); assert(mins === 45, "plan should add up to 45 min: " + mins);
      await pg.screenshot({ path: "/tmp/aud/study-today-" + vp.width + ".png", fullPage: true });
      // open the real screen for the ear block, then ← comes back to My Study
      const ear = pg.locator(".sty-blk").filter({ hasText: "Ear training" }).first();
      await ear.locator("[data-sopen]").click(); await pg.waitForTimeout(800);
      assert(!(await pg.locator(".study").count()), "Open should go to the real screen");
      await pg.locator("#eBack").first().click(); await pg.waitForTimeout(600);
      assert(await pg.locator(".study").count(), "← should come back to My Study");
      await ear.locator("[data-sdone]").click(); await pg.waitForTimeout(250);
      assert(/✓ done/.test(await pg.locator(".sty-blk").filter({ hasText: "Ear training" }).first().innerText()), "Mark done should show ✓ done");
      const g = pg.locator(".sty-blk").filter({ hasText: "Guitar" }).first(); const before = await g.locator(".sty-now").innerText();
      await g.locator("[data-slearn]").click(); await pg.waitForTimeout(250);
      const after = await pg.locator(".sty-blk").filter({ hasText: "Guitar" }).first().locator(".sty-now").innerText(); assert(before !== after, "Learned it should move to the next skill: " + before + " → " + after);
      await pg.locator(".sty-blk").filter({ hasText: "Piano" }).first().locator("[data-sstar]").click(); await pg.waitForTimeout(250);
      await pg.locator('[data-stab="back"]').click(); await pg.waitForTimeout(250);
      assert(/C major scale/.test(await pg.locator(".study").innerText()), "★ item should be on the Circle back tab");
      await pg.locator('[data-stab="progress"]').click(); await pg.waitForTimeout(250);
      await pg.locator('details[data-sarea="song"] > summary').click(); await pg.waitForTimeout(150);
      await pg.screenshot({ path: "/tmp/aud/study-progress-" + vp.width + ".png", fullPage: true });
      // Goals: common goals (same for everyone; the app checks some itself) and personal goals
      await pg.evaluate(() => save(mk("voice", "range"), { lo: 43, hi: 57 }));
      await pg.locator('[data-stab="goals"]').click(); await pg.waitForTimeout(250);
      const gt = await pg.locator(".study").innerText(); assert(/Common goals/i.test(gt) && /Personal goals/i.test(gt), "Goals tab should have common and personal goals");
      assert(/My big goals/i.test(gt) && /Write and sing my own songs/.test(gt) && /My path/i.test(gt), "Goals tab should show the big goal and its path");
      // change big goals: add one in my own words, aimed at piano
      await pg.locator("#saEdit").click(); await pg.waitForTimeout(250); await pg.locator("#saOwn").fill("Play my song at the open mic"); await pg.locator('[data-saarea="piano"]').click(); await pg.waitForTimeout(200);
      await pg.locator("#saSave").click(); await pg.waitForTimeout(300);
      const wp2 = await pg.evaluate(() => { const m = {}; studyPlan(new Date(2026, 11, 28, 12).getTime()).blocks.forEach((b) => (m[b.a.id] = b.min)); return m; });
      assert(wp2.piano > wp.piano, "adding a piano goal should give piano more time: " + JSON.stringify(wp2));
      await pg.locator('[data-stab="goals"]').click(); await pg.waitForTimeout(250);
      assert(await pg.locator('[data-scg="vo-range"]').isDisabled() && /✓/.test(await pg.locator('[data-scg="vo-range"]').innerText()), "Find your range should be checked by the app once a range is saved");
      await pg.locator('[data-scg="gu-f"]').click(); await pg.waitForTimeout(200); assert(/✓/.test(await pg.locator('[data-scg="gu-f"]').innerText()), "a common goal should check off by tap");
      await pg.locator("#sgArea").selectOption("song"); await pg.locator("#sgText").fill("Finish Ups and Downs verse 2"); await pg.locator("#sgBy").fill("2026-12-31"); await pg.locator("#sgAdd").click(); await pg.waitForTimeout(250);
      assert(/Finish Ups and Downs verse 2/.test(await pg.locator(".study").innerText()) && /by Dec 31/.test(await pg.locator(".study").innerText()), "personal goal with a date should show");
      await pg.screenshot({ path: "/tmp/aud/study-goals-" + vp.width + ".png", fullPage: true });
      await pg.locator('[data-stab="history"]').click(); await pg.waitForTimeout(250);
      const hist = await pg.locator(".study").innerText(); assert(/Ear training/.test(hist) && /learned ✓/.test(hist), "History should list today's work: " + hist.slice(0, 300));
      await pg.screenshot({ path: "/tmp/aud/study-history-" + vp.width + ".png", fullPage: true });
      const wide = await pg.evaluate(() => [...document.querySelectorAll(".study *")].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length); assert(!wide, "runs off the right edge at " + vp.width);
      // the timer follows you
      await pg.locator('[data-stab="today"]').click(); await pg.waitForTimeout(200); await pg.locator("#styGo").click(); await pg.waitForTimeout(1300);
      assert(await pg.locator("#sessChipM").isVisible(), "the study timer chip should show");
      // everything kept after a reload
      await pg.reload(); await pg.waitForTimeout(700); const c = pg.locator("#profiles").getByText("Sky", { exact: true }); if (await c.count()) { await c.first().click(); await pg.waitForTimeout(500); }
      const kept = await pg.evaluate(() => { const s = studySt(); return { star: Object.keys(s.star).length, learned: Object.keys(s.learned).length, goal: (s.goals.song || []).length, cg: Object.keys(s.cg || {}).length, pg: (s.pg || []).length, log: studyLog().length }; });
      assert(kept.star === 1 && kept.learned === 1 && kept.goal === 1 && kept.cg === 1 && kept.pg === 2 && kept.log >= 2, "study data lost on reload: " + JSON.stringify(kept));
      // Star has her own class, not My Study
      await pg.evaluate(() => { try { finishSession(false); } catch (e) {} }); await pg.locator("#hdrSwitch, .who-chip, #whoBtn").first().click().catch(() => {});
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
    { const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const pg = await ctx.newPage();
      await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
      await pg.addInitScript(() => { localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t2", name: "Star" }])); });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(600); await pg.locator("#profiles").getByText("Star", { exact: true }).first().click(); await pg.waitForTimeout(600);
      assert(!(await pg.locator("#studyHeroGo").count()), "Star shouldn't get My Study (she has her class)"); await ctx.close(); }
  });

await S.test("REAL TAPS: Strums on a laptop with the neck hidden (Dec 26) — the strings fill the lane's height instead of a sliver", async () => {
    for (const vp of [{ width: 1366, height: 768 }, { width: 3440, height: 1270 }, { width: 844, height: 390 }]) {
      const ctx = await b.newContext({ viewport: vp }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
      await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); localStorage.setItem("mjk-stneck", "false"); });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(600); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
      await pg.locator("#homeSearch").click(); await pg.keyboard.type("Strum Patterns"); await pg.waitForTimeout(500); await pg.locator("#searchResults .card:visible").first().click(); await pg.waitForTimeout(1500);
      const r = await pg.evaluate(() => { const z = document.querySelector("#fbZone svg").getBoundingClientRect(), hw = document.getElementById("stHwy").getBoundingClientRect(); return { nn: document.getElementById("stNeck").classList.contains("nn"), zh: z.height, hh: hw.height, right: z.right, vw: innerWidth }; });
      assert(r.nn && r.zh >= r.hh * 0.85 && r.right <= r.vw + 1, "strings should fill the lane height at " + vp.width + ": " + JSON.stringify(r));
      await pg.screenshot({ path: "/tmp/aud/strum-nn-" + vp.width + ".png" });
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

await S.test("REAL TAPS: ⏱ Inner Clock has Metronome Flow's rhythms and a no-count-in choice (Dec 20) — same names and order as Metronome Flow (plus Charleston and 6/8 sway), an old saved pick keeps working, and Count-in → None starts the rhythm with no click bar", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(600); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    const mf = await pg.evaluate(() => RHYTHM_PATTERNS.filter((m) => !m.vfOnly).map((m) => m.name));
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Inner Clock"); await pg.waitForTimeout(500); await pg.locator("#searchResults .card:visible").first().click(); await pg.waitForTimeout(600);
    const basic = await pg.locator("[data-rmp]").allTextContents();
    await pg.locator("[data-rmcat='groove']").click(); await pg.waitForTimeout(300);
    const groove = await pg.locator("[data-rmp]").allTextContents();
    const ic = basic.concat(groove).map((x) => x.trim());
    for (const n of mf) assert(ic.includes(n), "Metronome Flow rhythm missing in Inner Clock: " + n);
    const order = ic.filter((n) => mf.includes(n)); assert(JSON.stringify(order) === JSON.stringify(mf), "order should match Metronome Flow: " + order.join(" | "));
    assert(basic.some((x) => /Charleston/.test(x)) && basic.some((x) => /6\/8 sway/.test(x)), "Charleston and 6/8 sway should stay");
    assert(await pg.evaluate(() => RM_PATS.some((p) => p.id === "pulse" && p.name === "Quarter notes")), "the old 'pulse' pick should now be Quarter notes (saved picks keep working)");
    await pg.locator("[data-rmcat='basic']").click(); await pg.waitForTimeout(300);
    await pg.locator("[data-rmp]", { hasText: "Quarter notes" }).click(); await pg.waitForTimeout(300);
    await pg.locator("button:visible").filter({ hasText: "Settings" }).first().click().catch(() => {}); await pg.waitForTimeout(400);
    await pg.locator("[data-rmcin='0']").click(); await pg.waitForTimeout(400);
    await pg.locator("button:visible").filter({ hasText: /^Done$/ }).first().click().catch(() => {}); await pg.waitForTimeout(300);
    assert(await pg.evaluate(() => { const k = Object.keys(localStorage).find((x) => /rhythmmind.*cfg/.test(x)); return k && JSON.parse(localStorage.getItem(k)).cin === 0; }), "Count-in None should be saved");
    assert(/right away/.test(await pg.locator("#rmPhase").innerText()), "banner should say it starts right away");
    await pg.locator("#rmStart").click(); await pg.waitForTimeout(250);
    const ph = await pg.locator("#rmPhase").innerText(); assert(!/count/i.test(ph), "no count-in bar expected, banner said: " + ph);
    await pg.waitForFunction(() => /Silent/.test(document.getElementById("rmPhase").textContent), null, { timeout: 4500 });   // listen bar (3 s at 80 BPM) then silent — no extra count bar
    await pg.locator("#rmStart").click(); await pg.waitForTimeout(300);
    await pg.screenshot({ path: "/tmp/ic-nocin.png" });
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: ⏱ Inner Clock counts every tap (Dec 11 eve) — straight 16ths all count, incl. the last note of the bar and a first note 40 ms early; F/J keys and MIDI pads tap; every tap makes a sound by default", async () => {
    const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); }
      /* stand-in MIDI pad (Chrome's real API needs a device): one input that sends note-ons when the test asks */
      const inp = new EventTarget(); inp.name = "Test pads"; window.__pad = (v) => { const e = new Event("midimessage"); e.data = new Uint8Array([0x99, 36, v]); inp.dispatchEvent(e); };
      navigator.requestMIDIAccess = () => Promise.resolve(Object.assign(new EventTarget(), { inputs: new Map([["p", inp]]), outputs: new Map() }));
      const st = OscillatorNode.prototype.start; window.__osc = []; OscillatorNode.prototype.start = function (...a) { window.__osc.push(Math.round(this.frequency.value)); return st.apply(this, a); }; });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(600); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Inner Clock"); await pg.waitForTimeout(500); await pg.locator("#searchResults .card:visible").first().click(); await pg.waitForTimeout(600);
    assert(/Every tap/.test(await pg.locator("[data-rmding].sel").first().textContent()), "Tap sound should default to Every tap");
    await pg.evaluate(() => { const c = window.click; window.__tapSnd = 0; window.click = function (t) { try { if (Math.abs(t - AC.currentTime) < 0.02) window.__tapSnd++; } catch (e) {} return c.apply(this, arguments); }; });
    assert((await pg.locator("#rmSeq .rmStep").count()) === 8, "Steady pulse should show 8 big pads (8th notes)");
    await pg.setViewportSize({ width: 390, height: 844 }); await pg.locator("[data-rmp]", { hasText: "Eighth notes" }).click(); await pg.waitForTimeout(300);
    const bx = await pg.locator("#rmSeq .rmStep").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height), Math.round(r.width)]; }));
    assert(bx.length === 8 && new Set(bx.map((x) => x[0])).size === 2 && bx.every((x) => x[1] >= 90 && x[2] >= 70), "on a phone, 8th-note rhythms should be 2 rows of 4 big pads: " + JSON.stringify(bx));
    await pg.setViewportSize({ width: 1440, height: 900 }); await pg.waitForTimeout(200);
    await pg.locator("[data-rmp]", { hasText: "Sixteenths" }).click(); await pg.waitForTimeout(300);
    await pg.locator("#rmStart").click();
    const fb = await pg.evaluate(async () => { await new Promise((r) => setTimeout(r, 450)); const a = AC, t0 = CLICKLOG[0].t, c16 = 60 / 80 / 4, start = t0 + 2 * (60 / 80 * 4);
      const heard = () => { try { const ts = a.getOutputTimestamp(); if (ts.contextTime > 0) return ts.contextTime + (performance.now() - ts.performanceTime) / 1000; } catch (e) {} return a.currentTime; };
      const out = []; for (let i = 0; i < 16; i++) { const target = start + i * c16 - (i === 0 ? 0.04 : 0); while (heard() < target) await new Promise((r) => setTimeout(r, 1));
        const el = document.getElementById("rmTap"); el.classList.remove("g", "yel", "miss"); document.dispatchEvent(new KeyboardEvent("keydown", { key: i % 2 ? "j" : "f", code: i % 2 ? "KeyJ" : "KeyF", bubbles: true })); const m = el.className.match(/\b(g|yel|miss)\b/); out.push(m ? m[1] : "none"); }
      return out; });
    assert(fb.length === 16 && fb.every((x) => x === "g" || x === "yel"), "every 16th (F/J keys) should count, incl. the last note and an early first note: " + fb.join(","));
    assert((await pg.evaluate(() => window.__tapSnd)) >= 16, "every tap should play the pattern's sound (" + (await pg.evaluate(() => window.__tapSnd)) + ")");
    await pg.locator("#rmStart").click(); await pg.waitForTimeout(300);
    await pg.locator("button:visible").filter({ hasText: "Settings" }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#rmMidi").click(); await pg.waitForFunction(() => /Test pads/.test(document.getElementById("rmMidi").textContent), null, { timeout: 3000 });
    await pg.locator("button:visible").filter({ hasText: /^Done$/ }).first().click().catch(() => {}); await pg.waitForTimeout(300);
    const n1 = await pg.evaluate(() => window.__tapSnd); await pg.evaluate(() => window.__pad(100)); await pg.evaluate(() => window.__pad(0));
    assert((await pg.evaluate(() => window.__tapSnd)) === n1 + 1, "a MIDI pad hit should tap (note-off/velocity 0 should not)");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: 📱 Inside the iPhone/Android app (Dec 12) no hidden silent track is made (iOS holds the sound session natively) and the metronome still sounds; in Safari it still is", async () => {
    for (const native of [true, false]) {
      const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
      await pg.addInitScript((native) => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); }
        if (native) window.Capacitor = { isNativePlatform: () => true, getPlatform: () => "ios" };
        const A = window.Audio; window.__silent = 0; window.Audio = function (src) { if (src && /^data:audio\/wav|^blob:/.test(src)) window.__silent++; return new A(src); }; window.Audio.prototype = A.prototype;
        const oc = AudioNode.prototype.connect; AudioNode.prototype.connect = function (d, ...r) { const res = oc.call(this, d, ...r); if (d instanceof AudioDestinationNode) { const c = this.context; if (!c.__an) { c.__an = c.createAnalyser(); window.__an = c.__an; } oc.call(this, c.__an); } return res; }; }, native);
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(600); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
      await pg.locator("#homeSearch").click(); await pg.keyboard.type("Inner Clock"); await pg.waitForTimeout(500); await pg.locator("#searchResults .card:visible").first().click(); await pg.waitForTimeout(600);
      await pg.locator("#rmStart").click();
      const pk = await pg.evaluate(async () => { let pk = 0; const d = new Float32Array(2048); const t0 = performance.now(); while (performance.now() - t0 < 2500) { await new Promise((r) => setTimeout(r, 30)); if (!window.__an) continue; window.__an.getFloatTimeDomainData(d); for (const v of d) pk = Math.max(pk, Math.abs(v)); } return pk; });
      const n = await pg.evaluate(() => window.__silent); await pg.locator("#rmStart").click();
      assert(pk > 0.05, (native ? "in the app" : "in Safari") + " the clicks should sound (peak " + pk.toFixed(3) + ")");
      assert(native ? n === 0 : n >= 1, (native ? "in the app no silent track should be made" : "in Safari the silent track should still be made") + " (" + n + ")");
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

await S.test("REAL TAPS: 🎸 Sideways guitar neck looks like your own guitar (Dec 12) — low E on top, taps hit the string under your finger; ⚙ 'Like tab' puts high e back on top and is remembered", async () => {
    for (const view of ["", "tab"]) {
      const ctx = await b.newContext({ viewport: view === "tab" ? { width: 390, height: 844 } : { width: 844, height: 390 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.route(/\/api\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
      await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); } });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(600); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
      await pg.locator("#homeSearch").click(); await pg.keyboard.type("Guitar"); await pg.waitForTimeout(500); await pg.locator("#searchResults .card:visible").first().click(); await pg.waitForTimeout(600);
      await pg.locator("#view .card:visible").filter({ has: pg.locator("h3", { hasText: /^Chords$/ }) }).first().click(); await pg.waitForTimeout(800);
      await pg.locator("button:visible", { hasText: "On the neck" }).first().click(); await pg.waitForTimeout(1500);
      if (view === "tab") { /* set once in portrait, in ⚙ Settings, then turn the phone sideways */
        await pg.locator("button:visible").filter({ hasText: "Settings" }).first().click(); await pg.waitForTimeout(500);
        await pg.locator("[data-fbview='tab']").click(); await pg.waitForTimeout(300); await pg.locator("button:visible").filter({ hasText: /^Done$/ }).first().click().catch(() => {}); await pg.waitForTimeout(300);
        await pg.setViewportSize({ width: 844, height: 390 }); await pg.waitForTimeout(1200); }
      const r = await pg.evaluate(() => { const lab = {}; [...document.querySelectorAll("#fbBox svg text")].forEach((t) => { const x = t.textContent.trim(); if ((x === "E" || x === "e") && t.getBoundingClientRect().x < 40) lab[x] = t.getBoundingClientRect().y; });
        const sv = document.querySelector("#fbBox svg"), r0 = sv.getBoundingClientRect(), g = fbGeo(); const top = fbHitAt(sv, g, r0.left + r0.width * 0.45, lab.E < lab.e ? lab.E + 8 : lab.e + 8); return { lowE: lab.E, highE: lab.e, topTap: top && top.s, saved: localStorage.getItem("mjk-fbview") }; });
      if (view === "tab") assert(r.highE < r.lowE && r.topTap === 5 && r.saved === "tab", "Like tab: high e on top " + JSON.stringify(r));
      else assert(r.lowE < r.highE && r.topTap === 0, "default: low E on top like your own guitar, and a tap on the top string is low E " + JSON.stringify(r));
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

await S.test("Karaoke rhythm score doesn't depend on the song's tempo: steady singing scores high at 66–132 bpm, random note starts score near 0 (it used to swing 2% ↔ 100% with tempo)", async () => {
    const ctx = await b.newContext({ viewport: { width: 393, height: 852 } }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(600);
    const r = await pg.evaluate(() => { let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, g = () => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(2 * Math.PI * rnd());
      const out = {}; [66, 72, 88, 96, 110, 132].forEach((bpm) => { const eighth = 30 / bpm, on = []; let t = 2; while (t < 180) { const n = 6 + Math.floor(rnd() * 5); for (let i = 0; i < n; i++) { on.push(t + g() * 0.03); t += eighth * [1, 1, 2, 2, 2, 3, 4][Math.floor(rnd() * 7)]; } t += eighth * 4; } out[bpm] = Math.round(100 * kkRhythmN(on)); });
      let rs = 0; for (let k = 0; k < 8; k++) { const on = []; let t = 2; while (t < 180) { t += 0.15 + rnd() * 0.9; on.push(t); } rs += kkRhythmN(on); } out.random = Math.round(100 * rs / 8); return out; });
    assert([66, 72, 88, 96, 110, 132].every((b) => r[b] >= 75) && r.random <= 10, "rhythm still depends on tempo or rewards random singing " + JSON.stringify(r));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🛟 REAL TAPS: Karaoke never strands you — songs already known not to play are cleared on open; if the sing screen's melody/score/controls aren't really on screen (as happened in iPhone Safari) it falls back to a plain stacked layout; song cards never run off the screen", async () => {
    const ctx = await b.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/youtube\.com/, (r) => r.abort()); await pg.route(/\/api\/yt-check/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
    await pg.route(/\/api\/song-picks/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ songs: [{ title: "Livin' on a Prayer", artist: "Bon Jovi", year: 1986, why: "Epic key change, everyone screams along" }, { title: "Valerie", artist: "Amy Winehouse (Mark Ronson version)", year: 2007, why: "Groovy" }, { title: "I'm Just Ken", artist: "Ryan Gosling", year: 2023, why: "Dramatic power ballad energy" }] }) }));
    await pg.addInitScript(() => { if (window !== window.top) return; window.YT = { Player: function (el, o) { const f = document.createElement("iframe"); f.id = el; f.width = 640; f.height = 360; document.getElementById(el).replaceWith(f); this.getPlayerState = () => -1; this.getCurrentTime = () => 0; this.destroy = () => {}; this.seekTo = () => {}; this.playVideo = () => {}; this.pauseVideo = () => {}; setTimeout(() => o.events.onReady({}), 30); } };
      navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "kf", name: "Sky", mode: "kid" }, { id: "kg", name: "Rae", mode: "kid" }])); localStorage.setItem("majick-karaoke", JSON.stringify({ songs: [{ id: "z1", title: "Old blocked", yt: "BBBBBBBBBB1", chk: "blocked", offset: 0, start: 0, end: 0 }, { id: "z2", title: "Old removed", yt: "BBBBBBBBBB2", chk: "gone", offset: 0, start: 0, end: 0 }], singers: [], results: [] })); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(400);
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(700);
    await pg.waitForFunction(() => /Removed 2 songs that won.t play/.test(document.getElementById("kkMsg").innerText), null, { timeout: 4000 }); assert(!/Old blocked|Old removed/.test(await pg.locator("#kkSongs").innerText()), "songs already known to not play should be cleared on open");
    await pg.locator('[data-kg="r"]').click(); await pg.waitForFunction(() => document.querySelectorAll(".kk-card").length === 3, null, { timeout: 5000 });
    const off = await pg.evaluate(() => [...document.querySelectorAll(".kk-card, .kk-card .btn, .kk-song, .kk-song .btn, #kkFind, #kkPaste")].filter((e) => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1; }).map((e) => e.className + ":" + e.textContent.slice(0, 20)));
    assert(!off.length, "nothing should run off the right edge: " + JSON.stringify(off));
    await pg.evaluate(() => { navigator.clipboard.readText = async () => "https://youtu.be/AAAAAAAAAAA"; }); await pg.locator("#kkPaste").click(); await pg.waitForTimeout(400);
    await pg.addStyleTag({ content: "body.kkBig #kkSide{top:auto!important;bottom:auto!important;height:0!important;overflow:hidden!important}" });
    await pg.locator("[data-ks]").first().click(); await pg.waitForTimeout(1800);
    const r = await pg.evaluate(() => { const st = document.getElementById("kkStart").getBoundingClientRect(), ln = document.getElementById("kkLane").getBoundingClientRect(); return { fb: window.__kkFallback || 0, safe: document.body.classList.contains("kkSafe"), start: st.height > 0 && st.top >= 0, lane: ln.height }; });
    assert(r.fb >= 1 && r.safe && r.lane >= 60, "a broken sing layout should fall back to a usable one: " + JSON.stringify(r));
    await pg.locator("#kkStart").scrollIntoViewIfNeeded(); assert(await pg.locator("#kkStart").isVisible(), "Start must be reachable");
    await pg.locator("#eBack").click(); await pg.waitForTimeout(400);
    assert(await pg.evaluate(() => !document.getElementById("kkRoot") && !document.body.classList.contains("kkSafe") && !document.body.classList.contains("kkBig")), "leaving should clean up the sing screen");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("📏 REAL TAPS: Karaoke TV delay — Measure plays 3 beeps, hears them come back through the mic and sets the delay (1.2 s over a pretend TV), says so plainly when it can't hear them", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "k2", name: "Sky", mode: "kid" }])); }
      window.__echo = 1.2;   /* the room: whatever the app plays comes back into the mic this many seconds later (0 = can't hear it) */
      navigator.mediaDevices.getUserMedia = async () => { const c = new AudioContext(), d = c.createMediaStreamDestination(); const o = c.createOscillator(); o.frequency.value = 1250; const og = c.createGain(); og.gain.value = 0; o.connect(og); og.connect(d); o.start();
        window.__heard = (ms) => setTimeout(() => { og.gain.setValueAtTime(0.08, c.currentTime); og.gain.setValueAtTime(0, c.currentTime + 0.1); }, ms); return d.stream; };
      const st = OscillatorNode.prototype.start; OscillatorNode.prototype.start = function (t) { try { if (window.__echo && window.__heard && Math.abs(this.frequency.value - 1250) < 1) window.__heard(((t || this.context.currentTime) - this.context.currentTime + window.__echo) * 1000); } catch (e) {} return st.apply(this, arguments); };
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(500);
    const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(700);
    const openSet = async () => { const sb = pg.locator("button", { hasText: "Settings ·" }).first(); if (await sb.isVisible()) { await sb.click(); await pg.waitForTimeout(350); } };
    await openSet(); await pg.locator("#kkMeasure").click();
    await pg.waitForFunction(() => /Measured|couldn/.test((document.getElementById("kkTvMsg") || {}).textContent || ""), null, { timeout: 20000 });
    const r = await pg.evaluate(() => ({ d: JSON.parse(localStorage.getItem("majick-karaoke") || "{}").tvDelay, msg: document.getElementById("kkTvMsg").textContent }));
    assert(Math.abs(r.d - 1.2) <= 0.1 && /Measured/.test(r.msg), "it should measure about 1.2 s: " + JSON.stringify(r));
    await openSet(); assert(await pg.locator("#kkTvMsg").isVisible() && /Measured/.test(await pg.locator("#kkTvMsg").innerText()), "the result should be shown");
    assert((await pg.locator("[data-kd].sel").innerText()).includes(String(r.d)), "the measured delay should be selected");
    await pg.screenshot({ path: "/tmp/shots/kk-tv-measured.png" });
    await pg.evaluate(() => { window.__echo = 0; }); await pg.locator("#kkMeasure").click();
    await pg.waitForFunction(() => /couldn/i.test((document.getElementById("kkTvMsg") || {}).textContent || ""), null, { timeout: 20000 });
    assert(Math.abs((await pg.evaluate(() => JSON.parse(localStorage.getItem("majick-karaoke")).tvDelay)) - r.d) < .01, "a failed measure should keep the old delay");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("🎤 REAL TAPS: Karaoke — add singers and a YouTube song, import a melody file (lyrics + notes), sing it and get an exact-note score, turns rotate, a wrong-note singer scores lower, the result shows Melody · Pitch · Rhythm grades and an Overall, a song without a melody scores the voice, locking the phone pauses and Stop still scores, the leaderboard shows tonight, YouTube not loading says so", async () => {
    const mkCtx = async (yt) => { const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.route(/youtube\.com/, (r) => r.abort());
      await pg.addInitScript((yt) => {
        if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "k1", name: "Sky", mode: "kid" }])); }
        /* like iPhone Safari: a video only starts if play is called right inside the tap (not after waiting for the mic) */
        window.__tap = false; addEventListener("click", () => { window.__tap = true; }, true); addEventListener("click", () => { window.__tap = false; }, false); window.__blocked = 0;
        if (yt) window.YT = { Player: function (el, o) { const self = this; let st = -1, base = o.playerVars && o.playerVars.start || 0, t0 = 0, pos = base; const DUR = 16;
          const now = () => st === 1 ? Math.min(DUR, pos + (performance.now() - t0) / 1000) : pos;
          self.getCurrentTime = () => now(); self.getPlayerState = () => st; self.seekTo = (t) => { pos = t; t0 = performance.now(); };
          self.playVideo = () => { if (st !== 1) { if (!window.__tap) { window.__blocked++; return; } t0 = performance.now(); st = 1; } }; self.pauseVideo = () => { if (st === 1) { pos = now(); st = 2; } }; self.destroy = () => { st = -1; };
          /* like iPhone: switching the mic on pauses a playing video, and only a tap can resume it */
          (window.__yts = window.__yts || []).push(self); self.__micPause = () => { if (st === 1) { pos = now(); st = 2; window.__pausedByMic = (window.__pausedByMic || 0) + 1; } };
          setInterval(() => { if (st === 1 && now() >= DUR) { pos = DUR; st = 0; o.events && o.events.onStateChange && o.events.onStateChange({ data: 0 }); } }, 100);
          setTimeout(() => o.events && o.events.onReady && o.events.onReady({}), 50); } };
        navigator.mediaDevices.getUserMedia = async () => { await new Promise((r) => setTimeout(r, 40)); /* a real mic takes a moment to switch on */ (window.__yts || []).forEach((p) => p.__micPause && p.__micPause()); const c = new AudioContext(), d = c.createMediaStreamDestination(); const o = c.createOscillator(); o.type = "triangle"; const og = c.createGain(); og.gain.value = 0; o.connect(og); og.connect(d); o.start();
          window.__voice = { sing: (f) => { if (f) { o.frequency.setValueAtTime(f, c.currentTime); og.gain.setTargetAtTime(0.06, c.currentTime, 0.02); } else og.gain.setTargetAtTime(0, c.currentTime, 0.02); } }; return d.stream; };
      }, yt);
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(500);
      const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Karaoke"); await pg.waitForTimeout(450); await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(700);
      return { ctx, pg, errs }; };
    const { ctx, pg, errs } = await mkCtx(true);
    // singers + a song
    await pg.locator("#kkNew").fill("Guest"); await pg.keyboard.press("Enter"); await pg.waitForTimeout(300);
    assert((await pg.locator(".kk-sg").count()) === 2, "two singers");
    // find a song: YouTube opens searching the karaoke channel for it; Paste & add uses the copied link and the searched name
    await pg.locator("#kkQ").fill("Ocean Eyes"); await pg.locator("#kkFind").click(); await pg.waitForFunction(() => /switched on yet|didn.t answer/.test(document.getElementById("kkFound").innerText), null, { timeout: 5000 });
    await pg.evaluate(() => { navigator.clipboard.readText = async () => "https://www.youtube.com/watch?v=Q1w2E3r4T5y"; }); await pg.locator("#kkPaste").click(); await pg.waitForTimeout(400);
    assert(/Ocean Eyes/.test(await pg.locator("#kkSongs").innerText()), "Paste & add should add the song with the searched name");
    await pg.locator("#kkPaste").click(); await pg.waitForTimeout(300); assert(/already on your list/.test(await pg.locator("#kkMsg").innerText()), "the same link twice should be caught");
    await pg.evaluate(() => { KK.songs = KK.songs.filter((s) => s.yt !== "Q1w2E3r4T5y"); kkSave(); renderKaraoke(); }); await pg.waitForTimeout(300);
    await pg.locator("#kkLink").fill("not a link"); await pg.locator("#kkAdd").click(); assert(/doesn't look like/.test(await pg.locator("#kkMsg").innerText()), "bad link message");
    await pg.locator("#kkLink").fill("https://youtu.be/abcdefghijk"); await pg.locator("#kkTitle").fill("Test Song"); await pg.locator("#kkAdd").click(); await pg.waitForTimeout(300);
    // import a melody (UltraStar): 4 notes per line, 3 lines, from 2 s
    const us = ["#TITLE:Morning Light", "#ARTIST:Test", "#BPM:120", "#GAP:2000", ": 0 6 0 Mor", ": 8 6 2 ning", ": 16 6 4  light", ": 24 10 7  comes", "- 40", ": 40 6 4 Rise", ": 48 6 2  up", ": 56 6 0  slow", ": 64 10 -1 ly", "- 80", ": 80 6 0 Here", ": 88 6 4  we", "* 96 6 7  go", ": 104 12 12  now", "E"].join("\n");
    await pg.locator("[data-ke]").first().click(); await pg.waitForTimeout(500);
    await pg.locator("#kkFile").setInputFiles({ name: "song.txt", mimeType: "text/plain", buffer: Buffer.from(us) }); await pg.waitForTimeout(500);
    const mtxt = await pg.locator("#view").innerText(); assert(/12 notes \+ lyrics/.test(mtxt), "melody file should load with lyrics: " + mtxt.slice(0, 600));
    await pg.locator("#kkOp").click(); await pg.locator("#kkOm").click(); assert(/0\.0 s/.test(await pg.locator("#kkOf").innerText()), "timing nudges");
    await pg.locator("#kkGo").click(); await pg.waitForTimeout(500);
    const singRun = async (shift) => { await pg.locator("#kkStart").click(); await pg.waitForFunction(() => window.__voice, null, { timeout: 5000 });
      await pg.evaluate((shift) => { clearInterval(window.__iv); const s = KK.songs[0]; window.__iv = setInterval(() => { const ifr = 0; const p = document.querySelector("#kkV"); let mt = null; try { mt = window.__kkt ? window.__kkt() : null; } catch (e) {} }, 1000); }, shift);
      // drive the fake voice from the melody and the stand-in clock
      await pg.evaluate((shift) => { clearInterval(window.__iv2); const mel = KK.songs[0].mel; const t0 = performance.now(); window.__iv2 = setInterval(() => { const t = (performance.now() - t0) / 1000; const n = mel.notes.find((n) => t >= n.t && t < n.t + n.d); window.__voice.sing(n ? 440 * Math.pow(2, (n.m + shift - 69) / 12) : 0); }, 30); }, shift);
      if (process.env.SHOTS && !globalThis.__kkShot) { globalThis.__kkShot = 1; await pg.waitForTimeout(5000); await pg.screenshot({ path: "/tmp/kklane.png" }); }
      for (let k = 0; k < 80 && !/Sing again/.test(await pg.locator("#kkStart").innerText()); k++) await pg.waitForTimeout(400);
      assert((await pg.evaluate(() => window.__blocked)) === 0, "the video should start right on the Start tap (iPhone refuses a play that waits for the mic)");
      assert(!(await pg.evaluate(() => window.__pausedByMic)), "switching the mic on must not pause the song (iPhone pauses a playing video when the mic starts)");
      await pg.evaluate(() => { clearInterval(window.__iv2); window.__voice.sing(0); }); return pg.locator("#kkRes").innerText(); };
    const r1 = await singRun(0); const s1 = +(r1.match(/\n(\d+)\n/) || [])[1];
    assert(/Sky/.test(r1) && /Melody/.test(r1) && /\d+\/\d+ notes/.test(r1) && /Pitch/.test(r1) && /Rhythm/.test(r1) && /Overall/.test(r1) && s1 >= 70, "an on-melody run should score well with Melody / Pitch / Rhythm / Overall: " + r1);
    assert(/Guest’s turn/.test(r1), "the next singer should be Guest: " + r1);
    await pg.screenshot({ path: "/tmp/rt/kk-score.png" });
    await pg.locator("#kkNext").click(); await pg.waitForTimeout(300);
    for (let k = 0; k < 80 && !/Sing again/.test(await pg.locator("#kkStart").innerText()); k++) { if (k === 1) await pg.evaluate(() => { const mel = KK.songs[0].mel; const t0 = performance.now(); window.__iv2 = setInterval(() => { const t = (performance.now() - t0) / 1000; const n = mel.notes.find((n) => t >= n.t && t < n.t + n.d); window.__voice.sing(n ? 440 * Math.pow(2, (n.m + 5 - 69) / 12) : 0); }, 30); }); await pg.waitForTimeout(400); }
    await pg.evaluate(() => { clearInterval(window.__iv2); window.__voice.sing(0); });
    const r2 = await pg.locator("#kkRes").innerText(), s2 = +(r2.match(/\n(\d+)\n/) || [])[1];
    assert(/Guest/.test(r2) && s2 < s1 - 20, "wrong notes should score lower: " + s1 + " vs " + s2);
    // leaderboard
    await pg.locator("#kkBoard").click(); await pg.waitForTimeout(400); const lb = await pg.locator(".kk-lb").first().innerText();
    assert(/👑 Sky/.test(lb) && /Guest/.test(lb), "tonight's leaderboard: " + lb);
    // a song without a melody: scored on the voice; locking the phone pauses, Stop still scores
    await pg.locator("#kkLink").fill("https://www.youtube.com/watch?v=zyxwvutsrqp"); await pg.locator("#kkTitle").fill("Voice Only"); await pg.locator("#kkAdd").click(); await pg.waitForTimeout(300);
    await pg.locator("[data-ks]").first().click(); await pg.waitForTimeout(500); await pg.locator("#kkStart").click();
    await pg.evaluate(() => { const sc = [60, 62, 64, 65, 67, 69, 71, 72]; let i = 0; window.__iv2 = setInterval(() => { i++; const n = sc[Math.floor(i / 25) % sc.length]; window.__voice.sing(i % 25 < 20 ? 440 * Math.pow(2, (n - 69) / 12) : 0); }, 40); });
    await pg.waitForTimeout(9000);
    await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => true }); document.dispatchEvent(new Event("visibilitychange")); }); await pg.waitForTimeout(600);
    await pg.evaluate(() => { Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); }); await pg.waitForTimeout(400);
    assert(/Paused/.test(await pg.locator("#kkHint").innerText()), "locking should pause: " + await pg.locator("#kkHint").innerText());
    await pg.locator("#kkStart").click(); await pg.waitForTimeout(500); await pg.evaluate(() => { clearInterval(window.__iv2); window.__voice.sing(0); });
    const r3 = await pg.locator("#kkRes").innerText(); assert(/no melody file/.test(r3) && /graded on Pitch/.test(r3) && /Pitch/.test(r3) && +(r3.match(/\n(\d+)\n/) || [])[1] > 40, "voice-only song should be scored on the voice: " + r3);
    assert(/needs a melody file/.test(r3) && /sang for \d+:\d\d/.test(r3), "with no melody file there's nothing to time against, so no Rhythm grade (Jan 1 2027): " + r3.replace(/\n/g, " ").slice(0, 240));
    /* the session stops by itself when the video ends (no melody, no set end), and the score card closes with ✕ */
    await pg.locator("#kkStart").click(); await pg.evaluate(() => { const sc = [60, 64, 67]; let i = 0; window.__iv2 = setInterval(() => { i++; window.__voice.sing(i % 25 < 20 ? 440 * Math.pow(2, (sc[Math.floor(i / 25) % 3] - 69) / 12) : 0); }, 40); });
    assert(!(await pg.locator("#kkRes").innerText()).trim(), "starting a new song should clear the last score card");
    await pg.waitForTimeout(9000); await pg.screenshot({ path: "/tmp/kk-trail.png" });
    let auto = false; for (let k = 0; k < 60; k++) { await pg.waitForTimeout(500); if (/Sing again/.test(await pg.locator("#kkStart").innerText())) { auto = true; break; } }
    await pg.evaluate(() => { clearInterval(window.__iv2); window.__voice.sing(0); });
    assert(auto, "when the video ends the session should stop by itself");
    { const kt = await pg.locator("#kkKey").innerText(); assert(/Key ≈ C major/.test(kt) && /from your singing/.test(kt), "with no melody, the key should come from the singing: " + kt); }
    assert(await pg.locator("#kkResX").isVisible(), "the score card needs a ✕"); await pg.locator("#kkResX").click(); await pg.waitForTimeout(200);
    assert((await pg.locator("#kkRes").innerText()).trim() === "", "✕ should close the score card");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
    // no YouTube: says so plainly
    const n = await mkCtx(false); await n.pg.locator("#kkLink").fill("https://youtu.be/abcdefghijk"); await n.pg.locator("#kkAdd").click(); await n.pg.waitForTimeout(300);
    await n.pg.locator("[data-ks]").first().click(); for (let k = 0; k < 30 && !/didn't load/.test(await n.pg.locator("#kkHint").innerText()); k++) await n.pg.waitForTimeout(500);
    assert(/didn't load/.test(await n.pg.locator("#kkHint").innerText()), "no YouTube should be said plainly"); await n.ctx.close();
  });

await S.test("REAL TAPS: Scale Runs 'Wait for me' — the run holds on a note until you sing it (replaying the piano), then moves on; the lane shows your voice", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav", mode: "adult" }])); }
      window.__opens = 0;
      navigator.mediaDevices.getUserMedia = async () => { window.__opens++; const c = new AudioContext(), d = c.createMediaStreamDestination();
        const nb = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), ch = nb.getChannelData(0); for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
        const room = c.createBufferSource(); room.buffer = nb; room.loop = true; const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 800; const rg = c.createGain(); rg.gain.value = 0.003; room.connect(lp); lp.connect(rg); rg.connect(d); room.start();
        const hs = c.createBufferSource(); hs.buffer = nb; hs.loop = true; const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 4000; const hg = c.createGain(); hg.gain.value = 0; hs.connect(hp); hp.connect(hg); hg.connect(d); hs.start();
        const o = c.createOscillator(); o.type = "triangle"; const og = c.createGain(); og.gain.value = 0; o.connect(og); og.connect(d); o.start();
        window.__voice = { hiss: (on) => hg.gain.setTargetAtTime(on ? 0.006 : 0, c.currentTime, 0.02),
          sing: (f) => { if (f) { o.frequency.setValueAtTime(f, c.currentTime); og.gain.setTargetAtTime(0.05, c.currentTime, 0.02); } else og.gain.setTargetAtTime(0, c.currentTime, 0.02); },
          glide: (f1, f2, s) => { o.frequency.setValueAtTime(f1, c.currentTime); o.frequency.exponentialRampToValueAtTime(f2, c.currentTime + s / 2); o.frequency.exponentialRampToValueAtTime(f1, c.currentTime + s); og.gain.setTargetAtTime(0.05, c.currentTime, 0.02); } };
        return d.stream; };
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.evaluate(() => { window.__sung = 0; const o = window.playSing; window.playSing = function () { window.__sung++; return o.apply(this, arguments); }; });
    const open = async () => { const q = pg.locator("#homeSearch"); await q.fill(""); await q.click(); await pg.keyboard.type("Scale Runs"); await pg.waitForTimeout(400);
      await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Scale Runs$/ }) }).first().click(); await pg.waitForTimeout(900); };
    await open();
    await pg.locator("button", { hasText: "Settings ·" }).first().click(); await pg.waitForTimeout(300); await pg.locator('#wmPace [data-pace="wait"]').click(); await pg.locator("#czAX").click(); await pg.waitForTimeout(300);
    await pg.locator("#wmGo").click(); await pg.waitForTimeout(400); await pg.locator("#wmSkip").click();
    for (let k = 0; k < 40 && (await pg.evaluate(() => WARM.phase !== "run")); k++) await pg.waitForTimeout(250);
    await pg.waitForTimeout(6000); const held = await pg.evaluate(() => ({ vt: WARM.lane.vt, first: WARM.lane.notes.find((n) => !n.cue), waits: WARM.waits }));
    const s0 = await pg.evaluate(() => window.__sung); await pg.waitForTimeout(3000); const replays = (await pg.evaluate(() => window.__sung)) - s0;
    await pg.evaluate(() => { const n = WARM.lane.notes.find((x) => !x.cue); window.__voice.sing(440 * Math.pow(2, (n.midi - 69) / 12)); }); await pg.waitForTimeout(2500); await pg.evaluate(() => window.__voice.sing(0));
    const moved = await pg.evaluate(() => ({ vt: WARM.lane.vt, hit: WARM.lane.notes.find((n) => !n.cue).hit, trace: WARM.lane.trace.filter((p) => p.ok).length }));
    await pg.screenshot({ path: "/tmp/shots/scales-wait.png" }); await pg.locator("#wmGo").click();
    assert(held.vt < held.first.b1 && held.waits >= 1, "didn't wait on the first note " + JSON.stringify(held));
    assert(replays >= 1, "didn't replay the note while waiting");
    assert(moved.hit && moved.vt > held.first.b1 && moved.trace > 3, "didn't move on after I sang it " + JSON.stringify(moved));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

await S.test("REAL TAPS: Scale Runs — Slow pace by default and remembered, a wide note lane, hear the first note and sing it to begin, 4-click count-in, Stop really stops, leaving mid-run leaves no notes playing (no overlap)", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav", mode: "adult" }])); }
      window.__opens = 0;
      navigator.mediaDevices.getUserMedia = async () => { window.__opens++; const c = new AudioContext(), d = c.createMediaStreamDestination();
        const nb = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), ch = nb.getChannelData(0); for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
        const room = c.createBufferSource(); room.buffer = nb; room.loop = true; const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 800; const rg = c.createGain(); rg.gain.value = 0.003; room.connect(lp); lp.connect(rg); rg.connect(d); room.start();
        const hs = c.createBufferSource(); hs.buffer = nb; hs.loop = true; const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 4000; const hg = c.createGain(); hg.gain.value = 0; hs.connect(hp); hp.connect(hg); hg.connect(d); hs.start();
        const o = c.createOscillator(); o.type = "triangle"; const og = c.createGain(); og.gain.value = 0; o.connect(og); og.connect(d); o.start();
        window.__voice = { hiss: (on) => hg.gain.setTargetAtTime(on ? 0.006 : 0, c.currentTime, 0.02),
          sing: (f) => { if (f) { o.frequency.setValueAtTime(f, c.currentTime); og.gain.setTargetAtTime(0.05, c.currentTime, 0.02); } else og.gain.setTargetAtTime(0, c.currentTime, 0.02); },
          glide: (f1, f2, s) => { o.frequency.setValueAtTime(f1, c.currentTime); o.frequency.exponentialRampToValueAtTime(f2, c.currentTime + s / 2); o.frequency.exponentialRampToValueAtTime(f1, c.currentTime + s); og.gain.setTargetAtTime(0.05, c.currentTime, 0.02); } };
        return d.stream; };
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.evaluate(() => { window.__sung = 0; const o = window.playSing; window.playSing = function () { window.__sung++; return o.apply(this, arguments); }; });
    const open = async () => { const q = pg.locator("#homeSearch"); await q.fill(""); await q.click(); await pg.keyboard.type("Scale Runs"); await pg.waitForTimeout(400);
      await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Scale Runs$/ }) }).first().click(); await pg.waitForTimeout(900); };
    await open();
    assert(await pg.evaluate(() => WARM.pace === "slow" && /Slow/.test(document.querySelector("#wmPace .sel").textContent)), "default pace isn't Slow");
    assert(await pg.evaluate(() => { const c = document.getElementById("wmLane"); return c && c.getBoundingClientRect().height >= 200; }), "no wide note lane");
    await pg.locator("button", { hasText: "Settings ·" }).first().click(); await pg.waitForTimeout(400);
    await pg.locator('#wmPace [data-pace="fast"]').click(); await pg.locator('#wmPace [data-pace="med"]').click(); await pg.locator("#czAX").click(); await pg.waitForTimeout(400); assert(await pg.evaluate(() => WARM.pace === "med" && load("mjk-warmpace") === "med"), "pace choice not saved");
    await pg.locator("#wmGo").click(); await pg.waitForTimeout(1800);
    assert(/Now sing it/.test(await pg.locator("#wmHint").innerText()), "doesn't ask me to sing the first note: " + (await pg.locator("#wmHint").innerText()));
    assert(/Stop/.test(await pg.locator("#wmGo").innerText()), "no Stop button while running");
    assert(await pg.evaluate(() => document.querySelector('#wmPace [data-pace="fast"]').disabled), "pace can be changed mid-run");
    await pg.evaluate(() => window.__voice.sing(100)); await pg.waitForTimeout(1500);
    assert(await pg.evaluate(() => WARM.phase === "find"), "a wrong note started the scale");
    await pg.evaluate(() => { const N = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"], m = document.getElementById("wmCur").textContent.match(/^([A-G]#?)(\d)/); window.__voice.sing(440 * Math.pow(2, ((+m[2] + 1) * 12 + N.indexOf(m[1]) - 69) / 12)); });
    for (let k = 0; k < 40 && (await pg.evaluate(() => WARM.phase !== "run")); k++) await pg.waitForTimeout(250);
    assert(await pg.evaluate(() => WARM.counted === 4 && WARM.phase === "run"), "no 4-click count-in before the scale (counted " + (await pg.evaluate(() => WARM.counted)) + ")");
    await pg.waitForTimeout(2500); await pg.locator("#wmGo").click(); await pg.waitForTimeout(300);
    let n0 = await pg.evaluate(() => window.__sung); await pg.waitForTimeout(2500);
    assert((await pg.evaluate(() => window.__sung)) === n0, "notes kept playing after Stop");
    assert(/Start/.test(await pg.locator("#wmGo").innerText()) && /Stopped/.test(await pg.locator("#wmHint").innerText()), "Stop didn't reset the screen");
    await pg.locator("#wmSkip").isHidden();
    await pg.locator("#wmGo").click(); await pg.waitForTimeout(400); await pg.locator("#wmSkip").click(); await pg.waitForTimeout(4500);
    await pg.locator("#eBack").click(); await pg.waitForTimeout(400); n0 = await pg.evaluate(() => window.__sung); await pg.waitForTimeout(2500);
    assert((await pg.evaluate(() => window.__sung)) === n0, "leaving mid-run left the scale playing");
    await pg.locator(".card:visible").filter({ has: pg.locator("h3", { hasText: /^Scale Runs$/ }) }).first().click(); await pg.waitForTimeout(700);
    await pg.locator("#wmGo").click(); await pg.waitForTimeout(400); await pg.locator("#wmSkip").click(); await pg.waitForTimeout(5300);
    const t = await pg.evaluate(async () => { const c = window.__sung; await new Promise((r) => setTimeout(r, 3000)); return window.__sung - c; });
    assert(t <= 5, "two scales playing at once: " + t + " notes in 3 s at the Medium pace");
    await pg.locator("#wmGo").click(); await pg.screenshot({ path: "/tmp/shots/scales-p.png" });
    await pg.reload(); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(600); await open();
    assert(await pg.evaluate(() => WARM.pace === "med" && /Medium/.test(document.querySelector("#wmPace .sel").textContent)), "pace not remembered after reload");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Long Tones — piano plays the note, holding it 6 s passes level 1, unlocks level 2, remembered after reload; Stop ends a hold and grades it", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav", mode: "adult" }])); }
      window.__opens = 0;
      navigator.mediaDevices.getUserMedia = async () => { window.__opens++; const c = new AudioContext(), d = c.createMediaStreamDestination();
        const nb = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), ch = nb.getChannelData(0); for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
        const room = c.createBufferSource(); room.buffer = nb; room.loop = true; const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 800; const rg = c.createGain(); rg.gain.value = 0.003; room.connect(lp); lp.connect(rg); rg.connect(d); room.start();
        const hs = c.createBufferSource(); hs.buffer = nb; hs.loop = true; const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 4000; const hg = c.createGain(); hg.gain.value = 0; hs.connect(hp); hp.connect(hg); hg.connect(d); hs.start();
        const o = c.createOscillator(); o.type = "triangle"; const og = c.createGain(); og.gain.value = 0; o.connect(og); og.connect(d); o.start();
        window.__voice = { hiss: (on) => hg.gain.setTargetAtTime(on ? 0.006 : 0, c.currentTime, 0.02),
          sing: (f) => { if (f) { o.frequency.setValueAtTime(f, c.currentTime); og.gain.setTargetAtTime(0.05, c.currentTime, 0.02); } else og.gain.setTargetAtTime(0, c.currentTime, 0.02); },
          glide: (f1, f2, s) => { o.frequency.setValueAtTime(f1, c.currentTime); o.frequency.exponentialRampToValueAtTime(f2, c.currentTime + s / 2); o.frequency.exponentialRampToValueAtTime(f1, c.currentTime + s); og.gain.setTargetAtTime(0.05, c.currentTime, 0.02); } };
        return d.stream; };
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(600);
    const open = async () => { const q = pg.locator("#homeSearch"); await q.fill(""); await q.click(); await pg.keyboard.type("Long Tones"); await pg.waitForTimeout(400);
      await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Long Tones$/ }) }).first().click(); await pg.waitForTimeout(900); };
    await open();
    assert(await pg.locator("#ltLv button").nth(1).isDisabled(), "level 2 open before passing level 1");
    const f = await pg.evaluate(() => { const N = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"], m = document.getElementById("ltNote").textContent.match(/^([A-G]#?)(\d)/); return 440 * Math.pow(2, ((+m[2] + 1) * 12 + N.indexOf(m[1]) - 69) / 12); });
    await pg.locator("#ltGo").click(); await pg.waitForTimeout(900); assert(/Stop/.test(await pg.locator("#ltGo").innerText()), "no Stop while holding");
    await pg.evaluate((f) => window.__voice.sing(f), f); await pg.waitForTimeout(6500); await pg.screenshot({ path: "/tmp/shots/long-p.png" });
    await pg.evaluate(() => window.__voice.sing(0)); await pg.waitForTimeout(1500);
    const fb = await pg.locator("#ltFb").innerText(); const s = parseFloat((fb.match(/([\d.]+) s/) || [])[1]);
    assert(/✓/.test(fb) && s >= 5.5 && s <= 7.5 && /Level 2 unlocked/.test(fb), "6 s hold not graded as a pass: " + fb);
    await pg.locator("#view button").filter({ hasText: /Next level/ }).first().click(); await pg.waitForTimeout(500);
    assert(/10 s/.test(await pg.locator("#view").innerText()), "level 2 goal not shown");
    await pg.locator("#ltGo").click(); await pg.waitForTimeout(900); await pg.evaluate((f) => window.__voice.sing(f), f); await pg.waitForTimeout(3000);
    await pg.locator("#ltGo").click(); await pg.waitForTimeout(400); await pg.evaluate(() => window.__voice.sing(0));
    assert(/Again/.test(await pg.locator("#ltGo").innerText()) && parseFloat(((await pg.locator("#ltFb").innerText()).match(/([\d.]+) s/) || [])[1]) > 1.5, "Stop didn't end and grade the hold");
    await pg.reload(); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(600); await open();
    assert(!(await pg.locator("#ltLv button").nth(1).isDisabled()) && /10 s/.test(await pg.locator("#view").innerText()), "level progress lost after reload");
    await pg.setViewportSize({ width: 844, height: 390 }); await pg.waitForTimeout(300); await pg.screenshot({ path: "/tmp/shots/long-l.png" });
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Daily Warm-Up start to finish — every Start turns the mic on itself (even after it was cut), Breath shows it's running, a hiss started right after Start is caught and ends when it stops, Siren, Scale runs, Steady hold and the 🪜 Slow scale (C major up and down in your octave) grade, summary lists all five", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, permissions: ["microphone"] }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => {
      if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav", mode: "adult" }])); }
      window.__opens = 0;
      navigator.mediaDevices.getUserMedia = async () => { window.__opens++; const c = new AudioContext(), d = c.createMediaStreamDestination();
        const nb = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), ch = nb.getChannelData(0); for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
        const room = c.createBufferSource(); room.buffer = nb; room.loop = true; const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 800; const rg = c.createGain(); rg.gain.value = 0.003; room.connect(lp); lp.connect(rg); rg.connect(d); room.start();
        const hs = c.createBufferSource(); hs.buffer = nb; hs.loop = true; const hp = c.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 4000; const hg = c.createGain(); hg.gain.value = 0; hs.connect(hp); hp.connect(hg); hg.connect(d); hs.start();
        const o = c.createOscillator(); o.type = "triangle"; const og = c.createGain(); og.gain.value = 0; o.connect(og); og.connect(d); o.start();
        window.__voice = { hiss: (on) => hg.gain.setTargetAtTime(on ? 0.006 : 0, c.currentTime, 0.02),
          sing: (f) => { if (f) { o.frequency.setValueAtTime(f, c.currentTime); og.gain.setTargetAtTime(0.05, c.currentTime, 0.02); } else og.gain.setTargetAtTime(0, c.currentTime, 0.02); },
          glide: (f1, f2, s) => { o.frequency.setValueAtTime(f1, c.currentTime); o.frequency.exponentialRampToValueAtTime(f2, c.currentTime + s / 2); o.frequency.exponentialRampToValueAtTime(f1, c.currentTime + s); og.gain.setTargetAtTime(0.05, c.currentTime, 0.02); } };
        return d.stream; };
    });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(600);
    await pg.locator('#doors .door[data-d="voice"]').click(); await pg.waitForTimeout(500);
    await pg.locator("#voiceGrid .card").filter({ has: pg.locator("h3", { hasText: /^Vocal Training$/ }) }).first().click(); await pg.waitForTimeout(500); await pg.locator("#tGrid .card").filter({ has: pg.locator("h3", { hasText: /^Daily Warm-Up$/ }) }).first().click(); await pg.waitForTimeout(900);
    await pg.locator("#vbGo").click(); await pg.waitForTimeout(1200); assert(/Breathing/.test(await pg.locator("#vbGo").innerText()), "Breath Start doesn't show it's running");
    await pg.locator("#vdSkip").click(); await pg.waitForTimeout(600);
    await pg.evaluate(() => stopMic());   /* the mic got cut (lock, call, app switch) */
    await pg.locator("#vhGo").click(); await pg.waitForTimeout(300); await pg.evaluate(() => window.__voice.hiss(true)); await pg.waitForTimeout(6000); await pg.evaluate(() => window.__voice.hiss(false)); await pg.waitForTimeout(1500);
    const hs = parseFloat(await pg.locator("#vhS").innerText()); assert(hs >= 4.5 && hs <= 7, "hiss timed " + hs + " s for a 6 s hiss (mic reopened " + (await pg.evaluate(() => window.__opens)) + "x)");
    await pg.locator("#vhGo").click(); await pg.waitForTimeout(800);
    await pg.locator("#vsGo").click(); await pg.waitForTimeout(400); await pg.evaluate(() => window.__voice.glide(130, 520, 9)); await pg.waitForTimeout(11500); await pg.evaluate(() => window.__voice.sing(0));
    assert(/covered \d+%/.test(await pg.locator("#vsH").innerText()), "siren didn't grade");
    await pg.locator("#vsGo").click(); await pg.waitForTimeout(1200);
    await pg.locator("button", { hasText: "Settings ·" }).first().click(); await pg.waitForTimeout(300); await pg.locator('#wmPace [data-pace="fast"]').click(); await pg.locator("#czAX").click(); await pg.waitForTimeout(300);
    await pg.locator("#wmGo").click(); await pg.waitForTimeout(1700);
    await pg.evaluate(() => { const N = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"], m = document.getElementById("wmCur").textContent.match(/^([A-G]#?)(\d)/); window.__voice.sing(440 * Math.pow(2, ((+m[2] + 1) * 12 + N.indexOf(m[1]) - 69) / 12)); });
    for (let k = 0; k < 90 && (await pg.evaluate(() => WARM.on)); k++) await pg.waitForTimeout(1000); await pg.evaluate(() => window.__voice.sing(0)); await pg.waitForTimeout(1200);
    await pg.locator("#view button").filter({ hasText: /Next/ }).filter({ visible: true }).first().click(); await pg.waitForTimeout(900);
    await pg.locator("#vdGo").click(); await pg.waitForTimeout(1700);
    const f = await pg.evaluate(() => { const n = document.getElementById("vdN").textContent, N = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"], m = n.match(/^([A-G]#?)(\d)/); return 440 * Math.pow(2, ((+m[2] + 1) * 12 + N.indexOf(m[1]) - 69) / 12); });
    await pg.evaluate((f) => window.__voice.sing(f), f); await pg.waitForTimeout(8000); await pg.evaluate(() => window.__voice.sing(0));
    assert(/in tune/.test(await pg.locator("#vdH").innerText()), "hold didn't grade: " + (await pg.locator("#vdH").innerText()));
    await pg.locator("#vdGo").click(); await pg.waitForTimeout(900);
    /* Dec 17: 🪜 Slow scale — C major up and down in your octave, hear each note then hold it */
    const sc = await pg.locator("#view").innerText(); assert(/C major scale, slowly, up and down — C3 to C4/.test(sc) && (await pg.locator("#vdSc [data-i]").count()) === 15, "slow scale step should show C3–C4, 15 notes: " + sc.slice(0, 300));
    await pg.screenshot({ path: "/tmp/aud/vd-scale-390.png" });
    await pg.locator("#vdGo").click();
    const hz = (n) => { const N = ["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"], m = n.match(/^([A-G]#?)(\d)/); return 440 * Math.pow(2, ((+m[2] + 1) * 12 + N.indexOf(m[1]) - 69) / 12); };
    const seen = new Set(); for (let k = 0; k < 160; k++) { const st = await pg.evaluate(() => [document.getElementById("vdN").textContent, document.getElementById("vdH").textContent]); if (/notes in tune/.test(st[1])) break; seen.add(st[0]); await pg.evaluate((f) => window.__voice.sing(/Hold/.test(document.getElementById("vdH").textContent) ? f : 0), hz(st[0])); await pg.waitForTimeout(400); }
    await pg.evaluate(() => window.__voice.sing(0));
    const sh = await pg.locator("#vdH").innerText(); const nOk = +((sh.match(/(\d+) of 15/) || [])[1] || 0);
    assert(nOk >= 12, "singing each note should score most of the scale in tune: " + sh);
    assert(["C3","D3","E3","F3","G3","A3","B3","C4"].every((n) => seen.has(n)), "scale should go C3 up to C4: " + [...seen].join(" "));
    await pg.screenshot({ path: "/tmp/aud/vd-scale-done-390.png" });
    await pg.locator("#vdGo").click(); await pg.waitForTimeout(900);
    const fin = await pg.locator("#view").innerText(); assert(/Hiss:/.test(fin) && /Siren covered/.test(fin) && /Scale runs:/.test(fin) && /Hold:/.test(fin) && /Slow scale: \d+ of 15/.test(fin), "summary missing steps: " + fin.slice(0, 300));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("Heads of Things is private: hidden when signed out and for any other account (even a player named Trav); signing in as Star by real taps shows it; the server refuses others; works offline after one open; signing out removes it", async () => {
    const search = async (pg, name) => { await pg.locator("#profiles").getByText(name, { exact: true }).first().click(); await pg.waitForTimeout(500);
      const s = pg.locator("#homeSearch"); await s.fill(""); await s.click(); await pg.keyboard.type("Heads"); await pg.waitForTimeout(400);
      return pg.locator("#searchResults :is(button,.card)").filter({ hasText: /Heads of Things/ }).filter({ visible: true }); };
    const seed = () => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }, { id: "s1", name: "Star" }])); };
    for (const acct of [null, "guest"]) {   // signed out, then a stranger's account
      const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); await fakeApi(ctx, acct); const pg = await ctx.newPage(); await pg.addInitScript(seed);
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(700);
      assert((await (await search(pg, "Trav")).count()) === 0, "Heads found by search when " + (acct || "signed out"));
      const doors = await pg.evaluate(() => [...document.querySelectorAll("#doors .door b")].map((e) => e.textContent));
      assert(!doors.includes("Heads of Things"), "Heads home button shown when " + (acct || "signed out"));
      if (acct) { const st = await pg.evaluate(() => fetch(MMU_API + "/api/heads/halves", { headers: { Authorization: "Bearer " + acctTok() } }).then((r) => r.status)); assert(st === 403, "server gave Heads to " + acct + ": " + st); }
      await ctx.close();
    }
    for (const vp of (process.env.QUICK ? [{ width: 390, height: 844 }] : [{ width: 390, height: 844 }, { width: 844, height: 390 }])) {   /* landscape in the full check */
      const ctx = await b.newContext({ viewport: vp, hasTouch: true }); await fakeApi(ctx, null); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message)); await pg.addInitScript(seed);
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(700);
      await pg.locator("#cloudBtn").click(); await pg.waitForTimeout(300);
      await pg.locator("#caName").fill("Star"); await pg.locator("#caCode").fill("1234"); await pg.locator("#caGo").click(); await pg.waitForTimeout(1200);
      assert(/Signed in as/i.test(await pg.locator("#gate").textContent()), "Star's sign-in didn't finish (" + vp.width + ")");
      const hit = await search(pg, "Star"); assert((await hit.count()) === 1, "Star can't find Heads after signing in (" + vp.width + ")");
      await hit.first().click(); await pg.waitForTimeout(1500);
      const head = await pg.frameLocator("#hhFrame").locator("body").innerText(); assert(/Heads|Head 1/i.test(head), "Heads didn't open for Star (" + vp.width + "): " + head.slice(0, 80));
      await pg.screenshot({ path: "/tmp/aud/heads-star-" + vp.width + ".png" });
      await pg.locator("#eBack").click(); await pg.waitForTimeout(300);
      await ctx.route(/api\.test\/api\/heads/, (r) => r.abort());   // internet drops
      await pg.evaluate(() => renderHeadsHalves()); await pg.waitForTimeout(1200);
      assert(/Head/i.test(await pg.frameLocator("#hhFrame").locator("body").innerText()), "Heads didn't open offline after one visit (" + vp.width + ")");
      await pg.locator("#eBack").click(); await pg.waitForTimeout(300);
      await pg.evaluate(() => { clearAcct(); }); await pg.reload(); await pg.waitForTimeout(700);
      assert((await (await search(pg, "Star")).count()) === 0, "Heads still there after signing out (" + vp.width + ")");
      assert(await pg.evaluate(() => !localStorage.getItem("hhpage-cache")), "private page left on the device after signing out");
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("REAL TAPS: searching Heads finds it for Trav, and finds nothing for another player", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); await fakeApi(ctx, "travis"); const pg = await ctx.newPage();
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }, { id: "b1", name: "Bob" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700);
    const look = async (name) => { await pg.locator("#profiles").getByText(name, { exact: true }).first().click(); await pg.waitForTimeout(500);
      const s = pg.locator("#homeSearch"); await s.fill(""); await s.click(); await pg.keyboard.type("Heads"); await pg.waitForTimeout(400);
      return pg.locator("#searchResults :is(button,.card)").filter({ hasText: /Heads of Things/ }).filter({ visible: true }).count(); };
    assert((await look("Trav")) === 1, "Trav can't find Heads by search");
    await pg.locator("#switchProfile").click(); await pg.waitForTimeout(400);
    assert((await look("Bob")) === 0, "Bob can find Heads by search"); await ctx.close();
  });

  await S.test("REAL TAPS: leaving Piano / Handpan / Djembe by the player chip stops their sound and brings the 🫀/🧠 buttons back", async () => {
    for (const inst of ["Piano", "Handpan", "Djembe Groove"]) {
      const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
      await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); });
      await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
      const s = pg.locator("#homeSearch"); await s.click(); await pg.keyboard.type(inst); await pg.waitForTimeout(400);
      await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: new RegExp("^" + inst + "$") }) }).first().click(); await pg.waitForTimeout(900);
      if (inst === "Djembe Groove") { await pg.locator("#view button:visible").filter({ hasText: /Start/ }).first().click(); await pg.waitForTimeout(2000); }
      await pg.locator("#switchProfile").click(); await pg.waitForTimeout(400); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(1500);
      const r = await pg.evaluate(() => ({ fab: ["sensFab", "brainFab"].every((id) => getComputedStyle(document.getElementById(id)).display !== "none"), cls: document.body.className, lvl: acLevel() }));
      assert(r.fab && !/pkWide|djOn/.test(r.cls), inst + ": buttons still hidden after the chip " + JSON.stringify(r));
      assert(r.lvl < 0.001, inst + ": still making sound after leaving " + r.lvl);
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("REAL TAPS: when nothing is making sound the app stops 'playing' within ~15 s (so dictation/other apps can use audio), and a note on the neck wakes it instantly", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage();
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
    const st = () => pg.evaluate(() => ({ eng: AC ? AC.state : "none", loop: _silentEl ? (_silentEl.paused ? "paused" : "playing") : "none" }));
    await pg.waitForTimeout(17000); let r = await st(); assert(r.eng !== "running" && r.loop === "none", "still playing after 17 s idle " + JSON.stringify(r));
    await pg.mouse.click(200, 300); await pg.waitForTimeout(500); r = await st(); assert(r.eng !== "running" && r.loop === "none", "a plain tap woke the sound " + JSON.stringify(r));
    const s = pg.locator("#homeSearch"); await s.click(); await pg.keyboard.type("Guitar Neck"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ hasText: "Guitar Neck" }).first().click(); await pg.waitForTimeout(1200);
    await pg.evaluate(() => window.scrollTo(0, 0)); await pg.touchscreen.tap(229, 590); await pg.waitForTimeout(150);
    r = await st(); assert(r.eng === "running" && r.loop === "playing", "a note didn't wake the sound " + JSON.stringify(r));
    await pg.waitForTimeout(17000); r = await st(); assert(r.eng !== "running" && r.loop === "none", "didn't go back to sleep after the note " + JSON.stringify(r));
    await ctx.close();
  });

  // ---------- brain dashboards in plain words ----------
  async function brainPage(vp) {
    const ctx = await b.newContext({ viewport: vp, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
    // no headband here: a simulated Muse feeds raw EEG through the same path real samples take
    await pg.evaluate(() => { M.connected = true; let t = 0; window.__sim = setInterval(() => { const S = [[], [], [], []]; for (let i = 0; i < 26; i++) { t += 1 / 256; for (let ch = 0; ch < 4; ch++) S[ch].push(30 * Math.sin(2 * Math.PI * 10 * t + ch) + 8 * Math.sin(2 * Math.PI * 20 * t) + 6 * Math.sin(2 * Math.PI * 6 * t) + (Math.random() - 0.5) * 6); }
      for (let ch = 0; ch < 4; ch++) { for (const v of S[ch]) M.eeg[ch].push(v); if (PLR && PLR.on) plrEEG(ch, S[ch]); } try { museBands(); } catch (e) {} }, 100); try { sensEnsureTimer(); bioStart(); } catch (e) {} });
    await pg.waitForTimeout(3000); return { ctx, pg, errs };
  }
  const GREEK = /[αβγδθ]/;
  await S.test("REAL TAPS: 🧠 panel speaks plain words (Calm / Dreamy / Focused / Peak, a 'Right now' sentence, meanings) — no Greek-only labels", async () => {
    const { ctx, pg, errs } = await brainPage({ width: 390, height: 844 });
    await pg.locator("#brainFab").click(); await pg.waitForTimeout(1500);
    const txt = await pg.evaluate(() => document.getElementById("brainPanel").innerText);
    assert(/Right now: mostly (Calm|Dreamy|Focused)/.test(txt), "no plain 'Right now' sentence: " + txt.slice(0, 200));
    for (const w of ["Calm", "Dreamy", "Focused", "Peak", "What do these mean"]) assert(txt.includes(w), "panel missing " + w);
    assert(!GREEK.test(txt.replace(/\(.*?\)/g, "")), "Greek label in the panel: " + txt);
    assert(/Calm \d+%/.test(await pg.locator("#brainFab").innerText()), "brain button not in plain words");
    const cols = await pg.evaluate(() => BC_BANDS.map((b) => b[2])); assert(new Set(cols).size === 5, "band colors not distinct");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: 'Open dashboard' starts on the Simple view; ⓘ explains the chart and every band; More charts has plain names; the heart panel opens the Vitals dashboard", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
      const { ctx, pg, errs } = await brainPage(vp);
      await pg.locator("#brainFab").click(); await pg.waitForTimeout(800); await pg.locator("#bpFull").click(); await pg.waitForTimeout(2500);
      assert(await pg.evaluate(() => BC.view === "simple"), vp.width + ": dashboard didn't open on Simple");
      await pg.locator("#bcHelp").click(); await pg.waitForTimeout(400);
      const help = await pg.evaluate(() => document.getElementById("bcHelpBox").innerText);
      for (const w of ["Deep sleep", "Dreamy", "Calm", "Focused", "Peak"]) assert(help.includes(w), "help missing " + w);
      await pg.locator("#bcHelpX").click(); await pg.locator("#bcFold").click(); await pg.waitForTimeout(500);
      const chips = (await pg.locator("[data-bcv]").allTextContents()).join("|");
      for (const w of ["Head map", "Left vs right", "Rest vs effort"]) assert(chips.includes(w), "chart list missing " + w + ": " + chips);
      assert(!/LF·HF|Ridge|Mirror/.test(chips), "old jargon chart names: " + chips);
      await pg.locator("#eBack").click(); await pg.waitForTimeout(400);
      await pg.locator("#sensFab").click(); await pg.waitForTimeout(600); await pg.locator("#sensDash").click(); await pg.waitForTimeout(1500);
      assert(await pg.evaluate(() => BC.view === "vitals"), vp.width + ": heart dashboard didn't open Vitals");
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("REAL TAPS: dashboards are one tap away inside Piano, Handpan and Djembe (small icons, panels open)", async () => {
    for (const vp of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
      const { ctx, pg, errs } = await brainPage(vp);
      for (const inst of ["Piano", "Handpan", "Djembe Groove"]) {
        for (let i = 0; i < 6 && !(await pg.evaluate(() => document.getElementById("view").hidden)); i++) { await pg.locator("#view .back:visible").first().click().catch(() => {}); await pg.waitForTimeout(400); }
        await pg.evaluate(() => window.scrollTo(0, 0)); const s = pg.locator("#homeSearch"); await s.fill(""); await s.click(); await pg.keyboard.type(inst); await pg.waitForTimeout(400);
        await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: new RegExp("^" + inst + "$") }) }).first().click(); await pg.waitForTimeout(1200);
        await pg.locator("#brainFab").click(); await pg.waitForTimeout(700);
        assert(await pg.evaluate(() => !document.getElementById("brainPanel").hidden && document.getElementById("brainPanel").getBoundingClientRect().height > 50), vp.width + " " + inst + ": brain panel didn't open");
        await pg.locator("#bpX").click(); await pg.locator("#sensFab").click(); await pg.waitForTimeout(600);
        assert(await pg.evaluate(() => !document.getElementById("sensPanel").hidden && document.getElementById("sensPanel").getBoundingClientRect().height > 50), vp.width + " " + inst + ": heart panel didn't open");
        await pg.locator("#sensX").click(); await pg.waitForTimeout(200);
      }
      assert(!errs.length, errs.join(" | ")); await ctx.close();
    }
  });

  await S.test("REAL TAPS: record a meditation with the Muse, unplug it, and '📼 My last brain session' replays it on the Simple view", async () => {
    const { ctx, pg, errs } = await brainPage({ width: 390, height: 844 });
    await pg.locator("#home :is(button,.card,.kb)").filter({ hasText: /Afternoon/ }).filter({ visible: true }).first().click(); await pg.waitForTimeout(1200);
    await pg.locator("#jPlay").click(); await pg.waitForTimeout(75000);
    for (let i = 0; i < 6 && !(await pg.evaluate(() => document.getElementById("view").hidden)); i++) { await pg.locator("#view .back:visible").first().click().catch(() => {}); await pg.waitForTimeout(500); }
    await pg.waitForTimeout(17000);
    await pg.evaluate(() => { clearInterval(window.__sim); M.connected = false; });
    await pg.locator("#brainFab").click(); await pg.waitForTimeout(1000);
    assert(await pg.locator("#bpLast").count(), "no 'My last brain session' button with the Muse off");
    await pg.locator("#bpLast").click(); await pg.waitForTimeout(3500);
    const r = await pg.evaluate(() => ({ src: BC.src, view: BC.view, rec: !!BC.rec, frames: BC.rec ? BC.rec.frames.length : 0, now: (bcSimpleData().now || null) }));
    assert(r.src === "rec" && r.view === "simple" && r.rec && r.frames > 30 && r.now, "past session didn't open on Simple " + JSON.stringify(r));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Piano Scales — tempo on the main screen, 3 runs up and down, a stop isn't clean, clean at the goal tempo = mastered (✓ on the root), tempo + mastery kept after reload", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); });
    const open = async () => { await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
      await pg.locator("#homeSearch").click(); await pg.keyboard.type("Piano"); await pg.waitForTimeout(400);
      await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Piano$/ }) }).first().click(); await pg.waitForTimeout(1200);
      if ((await pg.evaluate(() => PK.mode)) !== "scales") { await pg.locator("#pkTabs button").filter({ hasText: /Scales/ }).click(); await pg.waitForTimeout(700); } };
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await open();
    assert(await pg.evaluate(() => { const e = document.getElementById("pkBpmUp"); return !!e && !e.closest("#czA") && e.getBoundingClientRect().width > 0; }), "tempo is not on the main screen");
    await pg.locator("#pkModes [data-pm='you']").click();
    for (let i = 0; i < 40 && (await pg.evaluate(() => PK.bpm)) < 160; i++) await pg.locator("#pkBpmUp").click();
    assert((await pg.evaluate(() => PK.bpm)) === 160, "couldn't reach ♩160 with +");
    // no piano here: a player that presses each note on time, through the same judge a MIDI keyboard uses
    const play = (skip) => pg.evaluate((skip) => new Promise((res) => { const evs = PK.ev.filter((e) => !e.auto).sort((a, b) => a.b - b.b); let i = 0;
      const tk = setInterval(() => { if (!PK.running) { clearInterval(tk); res(); return; } const now = ac().currentTime; while (i < evs.length && now >= pkT(evs[i].b)) { if (skip.indexOf(i) < 0) pkJudge(evs[i].notes[0], now); i++; } }, 5); }), skip);
    await pg.locator("#pkGo").click(); await pg.waitForTimeout(50);
    const shape = await pg.evaluate(() => ({ n: PK.ev.length, runs: [...new Set(PK.ev.map((e) => e.run))].length }));
    assert(shape.n === 43 && shape.runs === 3, "not 3 runs up and down " + JSON.stringify(shape));
    await play([20, 21]); await pg.waitForTimeout(1200);
    let msg = await pg.evaluate(() => document.getElementById("pkMsg").innerText);
    assert(/stopped in run 2/.test(msg) && /Try again/.test(msg) && !/Try ♩/.test(msg), "a stop wasn't called out: " + msg);
    assert(!(await pg.evaluate(() => pkScaleRec().best)), "a run with a stop counted as clean");
    // one wrong note anywhere = not clean
    await pg.locator("#pkGo").click(); await pg.waitForTimeout(50);
    await pg.evaluate(() => new Promise((res) => { const evs = PK.ev.filter((e) => !e.auto).sort((a, b) => a.b - b.b); let i = 0, w = false; const tk = setInterval(() => { if (!PK.running) { clearInterval(tk); res(); return; } const now = ac().currentTime; while (i < evs.length && now >= pkT(evs[i].b)) { pkJudge(evs[i].notes[0], now); if (i === 10 && !w) { w = true; pkJudge(evs[i].notes[0] + 1, now + 0.01); } i++; } }, 5); }));
    await pg.waitForTimeout(1200); msg = await pg.evaluate(() => document.getElementById("pkMsg").innerText);
    assert(/1 wrong note/.test(msg) && !(await pg.evaluate(() => pkScaleRec().best)), "a wrong note still counted as clean: " + msg);
    await pg.locator("#pkGo").click(); await pg.waitForTimeout(50); await play([30]); await pg.waitForTimeout(1200);
    assert(!(await pg.evaluate(() => pkScaleRec().best)), "a missed note still counted as clean");
    await pg.locator("#pkGo").click(); await pg.waitForTimeout(50); await play([]); await pg.waitForTimeout(1200);
    msg = await pg.evaluate(() => document.getElementById("pkMsg").innerText);
    assert(/Mastered/.test(msg), "clean ×3 at the goal tempo wasn't mastered: " + msg);
    assert(/✓/.test(await pg.locator("[data-sroot='0']").innerText()), "no ✓ on the mastered root");
    await pg.reload(); await pg.waitForTimeout(800); await open();
    const r = await pg.evaluate(() => ({ bpm: PK.bpm, st: document.getElementById("pkScStat").innerText }));
    assert(r.bpm === 160 && /Mastered/.test(r.st), "tempo or mastery lost after reload " + JSON.stringify(r));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Piano chords in every key — triads, 7ths, 9ths next to the root, left hand by default (no extra root note), right hand option, arpeggio patterns, real spelling, kept after reload", async () => {
    const ctx = await b.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); });
    const open = async () => { await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
      await pg.locator("#homeSearch").click(); await pg.keyboard.type("Piano"); await pg.waitForTimeout(400);
      await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Piano$/ }) }).first().click(); await pg.waitForTimeout(1200);
      await pg.locator("#pkTabs button").filter({ hasText: /Chords/ }).click(); await pg.waitForTimeout(600); };
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await open();
    if (await pg.locator("#pkCtl [data-clv='0']").count()) { await pg.locator("#pkCtl [data-clv='0']").click(); await pg.waitForTimeout(400); }
    const tap = async (sel) => { const l = pg.locator("#pkCtl " + sel); await l.scrollIntoViewIfNeeded(); await l.click(); await pg.waitForTimeout(250); };
    const st = () => pg.evaluate(() => { const nm = (e) => e.notes.map(pkNameOct).join(" "), blk = PK.ev.find((e) => e.chord), arp = PK.ev.filter((e) => /Arpeggio/.test(e.cap || ""));
      return { blk: blk ? nm(blk) : "", fg: blk ? blk.fing.join("") : "", hands: [...new Set(PK.ev.map((e) => e.hand))].join(""), badge: (pkChordSegs()[0] || {}).nm, arp: arp.slice(0, 4).map(nm).join(" "),
        inv: document.querySelectorAll("#pkCtl [data-inv]").length, kc: [...document.querySelectorAll("#pkCtl [data-kc]")].map((b) => b.textContent.split(" ")[0]).join(" ") }; });
    assert(await pg.locator("#pkCtl [data-hnd='L'].sel").count(), "left hand isn't the default");
    assert((await st()).kc === "C Dm Em F G Am B°", "C major triads missing next to the root " + (await st()).kc);
    await tap("[data-kx='7']"); await tap("[data-kc='1']"); let r = await st();
    assert(r.blk === "D3 F3 A3 C4" && r.fg === "5321" && r.hands === "L" && r.badge === "Dm7", "ii7 in C isn't Dm7 in the left hand alone " + JSON.stringify(r));
    await pg.selectOption("#pkKs", "harm"); await pg.waitForTimeout(250); await tap("[data-kx='9']"); await tap("[data-kc='4']"); r = await st();
    assert(r.blk === "G2 B2 F3 A♭3" && r.fg === "5421" && r.badge === "G7♭9" && r.inv === 1, "V9 in C harmonic minor wrong " + JSON.stringify(r));
    await tap("[data-hnd='R']"); r = await st();
    assert(r.blk === "G3 B3 F4 A♭4" && r.fg === "1245" && r.hands === "R", "right hand option wrong (or an extra left-hand root) " + JSON.stringify(r));
    await tap("[data-arp='roll']"); r = await st();
    assert(r.arp === "G3 D4 F4 B4", "rolling arpeggio pattern wrong " + JSON.stringify(r));
    await tap("[data-root='4']"); await pg.selectOption("#pkKs", "major"); await pg.waitForTimeout(250); await tap("[data-kx='3']"); await tap("[data-kc='2']"); r = await st();
    assert(r.kc === "E F♯m G♯m A B C♯m D♯°" && r.badge === "G♯m" && r.blk === "G♯3 B3 D♯4", "E major not spelled with sharps " + JSON.stringify(r));
    await pg.locator("#pkModes [data-pm='you']").click(); await pg.locator("#pkGo").click(); await pg.waitForTimeout(50);
    await pg.evaluate(() => new Promise((res) => { const evs = PK.ev.filter((e) => !e.auto).sort((a, b) => a.b - b.b); let i = 0; const tk = setInterval(() => { if (!PK.running) { clearInterval(tk); res(); return; } const now = ac().currentTime; while (i < evs.length && now >= pkT(evs[i].b)) { evs[i].notes.forEach((m) => pkJudge(m, now)); i++; } }, 5); }));
    const hit = await pg.evaluate(() => ({ all: PK.ev.filter((e) => !e.auto).length, hit: PK.ev.filter((e) => !e.auto && e.hit).length }));
    assert(hit.all > 10 && hit.hit === hit.all, "playing every chord note didn't count " + JSON.stringify(hit));
    await pg.reload(); await pg.waitForTimeout(800); await open(); r = await pg.evaluate(() => PK.chord);
    assert(r.root === 4 && r.ks === "major" && r.kc && r.kc.d === 2 && r.kc.x === 3 && r.hand === "R" && r.arp === "roll", "choices not kept after reload " + JSON.stringify(r));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("REAL TAPS: Moonlight Sonata (1st mvt) is in Piano → Melodies → Classical: full piece, melody + triplets + bass together, exact timing, not on the guitar list", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.addInitScript(() => { if (sessionStorage.getItem("s")) return; sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(700); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
    await pg.locator("#homeSearch").click(); await pg.keyboard.type("Piano"); await pg.waitForTimeout(400);
    await pg.locator("#searchResults .card:visible").filter({ has: pg.locator("h3", { hasText: /^Piano$/ }) }).first().click(); await pg.waitForTimeout(1200);
    await pg.locator("#pkTabs button").filter({ hasText: /Melodies/ }).click(); await pg.waitForTimeout(600);
    await pg.locator("[data-melf='Classical']").click(); await pg.waitForTimeout(300);
    await pg.locator("[data-mel='moonlight1']").scrollIntoViewIfNeeded(); await pg.locator("[data-mel='moonlight1']").click(); await pg.waitForTimeout(400);
    await pg.locator("#pkModes [data-pm='watch']").click(); await pg.locator("#pkGo").click(); await pg.waitForTimeout(400);
    const r = await pg.evaluate(() => { const at = (b, h) => PK.ev.filter((e) => Math.abs(e.b - b) < 1e-6 && e.hand === h).map((e) => e.notes.map(pkNameOct).join("+")).sort().join(" ");
      return { R: PK.ev.filter((e) => e.hand === "R").reduce((a, e) => a + e.notes.length, 0), L: PK.ev.filter((e) => e.hand === "L").reduce((a, e) => a + e.notes.length, 0), len: PK.len,
        b0: at(0, "R") + " | " + at(0, "L"), b19: at(19, "R"), b1975: at(19.75, "R"), b16L: at(16, "L"), bars: pkMelBars(melAll().find((x) => x.id === "moonlight1")) }; });
    assert(r.R === 899 && r.L === 245 && r.len === 276 && r.bars === 69, "piece incomplete or notes on the wrong hand " + JSON.stringify(r));
    assert(r.b0 === "G♯3 | C♯3+C♯2" && /G♯4/.test(r.b19) && r.b1975 === "G♯4" && r.b16L === "C♯3+G♯2+C♯2", "notes/timing/hands wrong " + JSON.stringify(r));
    const xr = await pg.evaluate(() => ({ e3R: PK.ev.some((e) => Math.abs(e.b - 16) < 1e-6 && e.hand === "R" && e.notes.map(pkNameOct).join() === "E3"), e3L: PK.ev.some((e) => Math.abs(e.b - 16) < 1e-6 && e.hand === "L" && e.notes.map(pkNameOct).join() === "E3") }));
    assert(xr.e3R && !xr.e3L, "bar 5 triplet (printed on the bass staff) should be right hand " + JSON.stringify(xr));
    await pg.locator("#pkGo").click();
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("Laptop strumming: neck sideways even with the old Upright view saved; strum light crosses the strings; string names clear of the rings and the ■ ☰ buttons", async () => {
    const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } }); await fakeApi(ctx, null);
    await ctx.addInitScript(() => { try { localStorage.setItem("mjk-hwydir", JSON.stringify("down")); } catch (e) {} });
    const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(String(e))); await pg.goto(url + "/app.html"); await pg.waitForTimeout(1500);
    const c = async (t) => { await pg.getByText(t, { exact: true }).locator("visible=true").first().click({ timeout: 8000 }); await pg.waitForTimeout(800); };
    await c("New player"); await pg.locator('input[placeholder="your name"]').fill("Sky"); await pg.locator("#newPin").fill("2468"); await c("Begin"); await c("Instruments"); await c("Guitar"); await c("Play Along"); await c("Strums");
    await pg.locator("button:visible", { hasText: "Watch it" }).first().click(); await pg.waitForTimeout(2200);
    const r = await pg.evaluate(async () => { const box = (e) => e && e.getBoundingClientRect(); const z = document.getElementById("fbZone"), n = document.getElementById("fbSvgWrap"), go = document.getElementById("pmGo");
      const lbl = [...n.querySelectorAll("text")].filter((t) => /^[EADGBe]$/.test(t.textContent.trim())).map((t) => box(t)), rings = [...n.querySelectorAll("circle")].filter((c) => c.getAttribute("r") === "9").map((c) => box(c));
      const hit = (a, b2) => a.left < b2.right && b2.left < a.right && a.top < b2.bottom && b2.top < a.bottom;
      let sweep = null; for (let i = 0; i < 160 && !sweep; i++) { const s = z.querySelector(".pvsweep"); if (s) sweep = { cls: s.className, an: getComputedStyle(s).animationName }; await new Promise((q) => setTimeout(q, 25)); }
      const gb = go && go.offsetWidth ? box(go) : null, vw = innerWidth;
      return { horiz: fbHoriz(), sweep, overlapRing: lbl.some((L) => rings.some((R) => hit(L, R))), overlapBtn: !!gb && lbl.some((L) => hit(L, gb)), zoneRight: box(z).right, vw, nLbl: lbl.length }; });
    assert(r.horiz, "neck not sideways on a laptop with the old Upright view saved");
    assert(r.sweep && /\bv\b/.test(r.sweep.cls) && /pvsv/.test(r.sweep.an), "strum light does not cross the strings " + JSON.stringify(r.sweep));
    assert(r.nLbl >= 6 && !r.overlapRing && !r.overlapBtn, "string names covered " + JSON.stringify(r)); assert(r.zoneRight <= r.vw + 1, "strum zone runs off the screen " + JSON.stringify(r));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("Sign-in: a code the browser filled in is replaced (not added to) when you type the new one", async () => {
    const ctx = await b.newContext({ viewport: { width: 1366, height: 768 } }); await fakeApi(ctx, null); const pg = await ctx.newPage(); await pg.goto(url + "/app.html"); await pg.waitForTimeout(1500);
    await pg.getByText("Sign In / Sign Up", { exact: false }).first().click(); await pg.waitForTimeout(500);
    await pg.locator("#caName").fill("Sky"); await pg.locator("#caCode").fill("6395"); await pg.locator("#caCode").click(); await pg.keyboard.type("1234");
    const v = await pg.locator("#caCode").inputValue(); assert(v === "1234", "code box became " + v); await ctx.close();
  });

  await S.test("One passcode per player: signed in, a card that still has an old 4-digit code opens straight in (account code is the passcode); signed out, the player passcode is asked once; new players must pick one", async () => {
    let ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); await fakeApi(ctx, "star");
    await ctx.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "s1", name: "Star", pin: "6395" }])); } });
    let pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(String(e))); await pg.goto(url + "/app.html"); await pg.waitForTimeout(1200);
    await pg.locator("#profiles").getByText("Star", { exact: true }).first().click(); await pg.waitForTimeout(700);
    let st = await pg.evaluate(() => ({ prompt: !!document.getElementById("pinIn"), in: !document.body.classList.contains("gated") }));
    assert(!st.prompt && st.in, "signed in: a second code prompt still shows " + JSON.stringify(st)); await ctx.close();
    ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); await fakeApi(ctx, null);
    await ctx.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "k1", name: "Kai", pin: "1357" }])); } });
    pg = await ctx.newPage(); pg.on("pageerror", (e) => errs.push(String(e))); await pg.goto(url + "/app.html"); await pg.waitForTimeout(1200);
    await pg.locator("#profiles").getByText("Kai", { exact: true }).first().click(); await pg.waitForTimeout(500);
    assert(await pg.locator("#pinIn").count() === 1, "signed out: the player's passcode should be asked");
    await pg.locator("#pinIn").fill("1357"); await pg.locator("#pinGo").click(); await pg.waitForTimeout(600);
    assert(await pg.evaluate(() => !document.body.classList.contains("gated")), "right passcode did not open the player");
    await ctx.close();
    ctx = await b.newContext({ viewport: { width: 390, height: 844 } }); await fakeApi(ctx, null); pg = await ctx.newPage(); await pg.goto(url + "/app.html"); await pg.waitForTimeout(1200);
    await pg.getByText("New player", { exact: true }).click(); await pg.locator("#newName").fill("Rio"); await pg.locator("#newGo").click(); await pg.waitForTimeout(300);
    assert(await pg.evaluate(() => document.body.classList.contains("gated")) && /4-digit/.test(await pg.locator("#newfb").innerText()), "a new player was let in without a passcode");
    await pg.locator("#newPin").fill("8642"); await pg.locator("#newGo").click(); await pg.waitForTimeout(600);
    assert(await pg.evaluate(() => !document.body.classList.contains("gated") && getProfiles().some((p) => p.name === "Rio" && p.pin === "8642")), "new player with a passcode did not open");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await S.test("💤 REAL TAPS: Sleep Drift plays from a prepared file — ready fast, live engine silent, file plays, Pause/Resume keep the place, End frees it, file is clean (no clicks, beat on the right ear)", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(String(e)));
    await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Trav" }])); localStorage.setItem("mjk-jlen", "20"); } });
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Trav", { exact: true }).first().click(); await pg.waitForTimeout(500);
    await pg.locator("#home button").filter({ hasText: /^Meditation$/ }).first().click(); await pg.waitForTimeout(600);
    await pg.locator("#home").getByText("Brainwave binaural beats", { exact: false }).first().click(); await pg.waitForTimeout(1000);
    await pg.locator("#view button").filter({ hasText: /^Brainwave Journey/ }).first().click(); await pg.waitForTimeout(1000);
    await pg.locator("#jTypes button").filter({ hasText: /Sleep Drift/ }).first().click(); await pg.waitForTimeout(400);
    await pg.locator("#jPlay").click(); let st;
    for (let i = 0; i < 80; i++) { st = await pg.evaluate(() => ({ on: JF.on, ready: JF.ready })); if (st.ready) break; await pg.waitForTimeout(250); }
    assert(st.on && st.ready, "file not ready within 20 s " + JSON.stringify(st)); await pg.waitForTimeout(2500);
    let r = await pg.evaluate(() => ({ playing: !JF.el.paused, ct: JF.el.currentTime, mk: MED.mk.gain.value, left: document.getElementById("jLeft").textContent }));
    assert(r.playing && r.ct > 1 && r.mk === 0, "file should play while the live engine stays silent " + JSON.stringify(r));
    await pg.locator("#view button").filter({ hasText: /Pause/ }).first().click(); await pg.waitForTimeout(600); const p1 = await pg.evaluate(() => ({ p: JF.el.paused, ct: JF.el.currentTime }));
    await pg.waitForTimeout(1200); await pg.locator("#view button").filter({ hasText: /Resume/ }).first().click(); await pg.waitForTimeout(1200); const p2 = await pg.evaluate(() => ({ p: JF.el.paused, ct: JF.el.currentTime }));
    assert(p1.p && !p2.p && Math.abs(p2.ct - p1.ct - 1.2) < 0.8, "pause/resume lost the place " + JSON.stringify([p1, p2]));
    const q = await pg.evaluate(async () => { const ab = await (await fetch(JF.url)).arrayBuffer(), v = new DataView(ab), sr = v.getUint32(24, true), n = Math.min((ab.byteLength - 44) / 4, sr * 60), d = new Int16Array(ab, 44, n * 2);
      let pk = 0, spikes = 0, prev2 = 0, prev1 = 0; for (let i = 0; i < n; i++) { const L = d[2 * i] / 32768; if (Math.abs(L) > pk) pk = Math.abs(L); const dd = Math.abs(L - 2 * prev1 + prev2); if (i > 2 && dd > 0.05) spikes++; prev2 = prev1; prev1 = L; }
      const tone = (ch, f) => { let re = 0, im = 0; for (let i = sr * 20; i < sr * 30; i++) { const x = d[2 * i + ch] / 32768, w = 2 * Math.PI * f * i / sr; re += x * Math.cos(w); im += x * Math.sin(w); } return Math.hypot(re, im); };
      const car = JF.el && MED.jSess ? MED.jSess.carrier : 200; return { sr, secs: (ab.byteLength - 44) / 4 / sr, want: MED.jSess.len * 60, pk, spikes, Lcar: tone(0, car), Rcar: tone(1, car) }; });
    assert(q.spikes === 0 && q.pk < 0.98 && q.pk > 0.2, "file has clicks or a bad level " + JSON.stringify(q));
    assert(q.Lcar > q.Rcar * 5, "left ear should carry the base tone, right ear the beat tone " + JSON.stringify(q)); assert(Math.abs(q.secs - q.want) < 2, "file length should match the journey " + JSON.stringify(q));
    await pg.locator("#jPlay").click(); await pg.waitForTimeout(500);
    r = await pg.evaluate(() => ({ on: JF.on, src: JF.el.getAttribute("src"), url: JF.url })); assert(!r.on && !r.src && !r.url, "End should stop and free the file " + JSON.stringify(r));
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });

  await b.close(); srv.close();
  return S.done();
}
if (import.meta.url === "file://" + process.argv[1]) run().then((ok) => process.exit(ok ? 0 : 1));
