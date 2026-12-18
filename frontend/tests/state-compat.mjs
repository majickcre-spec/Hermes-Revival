// STATE TEST: a lived-in phone's saved data (frozen in tests/state-fixture.json) must still load in every new build.
// Each feature must still SHOW its data, and after walking every main screen no saved key may be gone and no list
// (songs, singers, results, ideas) may come back shorter. The fixture is never regenerated to make a test pass —
// only when the saved format changes on purpose (UPDATE_STATE=1, and say so in the report).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { serve, browser, suite, assert, song } from "./lib.mjs";

const FIX = new URL("./state-fixture.json", import.meta.url);
const kar = () => { const notes = [60, 62, 64, 65, 67, 65, 64, 62].map((m, i) => ({ t: 2 + i * .6, d: .5, m, sy: ["Hel", "lo ", "there ", "my ", "friend ", "sing ", "a", "long"][i] })); return { src: "midi", title: "", notes, lines: [[0, 1, 2, 3, 4], [5, 6, 7]] }; };

/* how the fixture was made: the app's own save() with realistic data, so the format is exactly what a phone stores */
async function makeFixture(pg) {
  return pg.evaluate(([sw, mel]) => {
    localStorage.clear();
    localStorage.setItem("majick-profiles", JSON.stringify([{ id: "u0", name: "Sky", mode: "adult" }, { id: "u1", name: "River", mode: "adult" }]));
    save("majick-active", "u0");
    save("majick-karaoke", { singers: [{ id: "g1", name: "Sky" }, { id: "g2", name: "River" }], songs: [{ id: "k1", title: "Fixture Song One — Test Band", yt: "AAAAAAAAAAA", mel, start: 0 }, { id: "k2", title: "Fixture Song Two", yt: "BBBBBBBBBBB" }],
      results: [{ who: "Sky", song: "k1", score: 82, mel: 80, pitch: 85, rhy: 79, at: Date.now() - 3600e3 }], tvDelay: .5, turn: 1 });
    save("mjk-sw", { v: 2, songs: [sw], cur: sw.id });
    save("mjk-met-bpm", 96); save("mjk-rbpm", 96); save("mjk-uimode", "advanced");
    save("majick-active", "u1"); save("mjk-met-bpm", 84); save("mjk-rbpm", 84);
    save("majick-active", null);
    const o = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); } return o;
  }, [song("f1", "Fixture Lyric Song", ["The first line I wrote", "And a second one here"]), kar()]);
}

const LISTS = (o) => { const n = {}; for (const [k, v] of Object.entries(o)) { try { const j = JSON.parse(v); if (j && typeof j === "object") for (const f of ["songs", "singers", "results", "ideas", "takes", "sessions", "list"]) if (Array.isArray(j[f])) n[k + "." + f] = j[f].length; if (Array.isArray(j)) n[k] = j.length; } catch (e) {} } return n; };

export async function run() {
  const { srv, url } = await serve(); const b = await browser();
  const S = suite("State", { always: true });
  if (process.env.UPDATE_STATE || !existsSync(FIX)) { const ctx = await b.newContext(); const pg = await ctx.newPage(); await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); writeFileSync(FIX, JSON.stringify(await makeFixture(pg), null, 1) + "\n"); await ctx.close(); console.log("  state fixture written"); }
  const FX = JSON.parse(readFileSync(FIX, "utf8"));

  await S.test("a lived-in phone's saved data loads in this build: players, Simple/Advanced, Karaoke singers + songs + melody file + scores + TV delay, Lyric Lab song, metronome tempo — and after walking every main screen nothing saved is gone or shorter", async () => {
    const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage(); const errs = []; pg.on("pageerror", (e) => errs.push(e.message));
    await pg.route(/youtube\.com/, (r) => r.abort());
    await pg.addInitScript((fx) => { if (sessionStorage.getItem("__st")) return; sessionStorage.setItem("__st", "1"); localStorage.clear(); for (const [k, v] of Object.entries(fx)) localStorage.setItem(k, v); }, FX);
    await pg.goto(url + "/app.html"); await pg.waitForTimeout(1000);
    const cards = await pg.evaluate(() => [...document.querySelectorAll("#profiles .pcard .pnm")].map((e) => e.textContent));
    assert(cards.includes("Sky") && cards.includes("River"), "both players should be on Who's playing?: " + cards);
    await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(700);
    assert(await pg.evaluate(() => { const a = [...document.querySelectorAll("#home button")].find((x) => /^Advanced$/.test(x.textContent.trim())); return !!a && (a.classList.contains("on") || a.classList.contains("sel") || a.getAttribute("aria-pressed") === "true" || getComputedStyle(a).backgroundColor !== getComputedStyle([...document.querySelectorAll("#home button")].find((x) => /^Simple$/.test(x.textContent.trim()))).backgroundColor); }), "Advanced mode should be remembered");
    // Karaoke
    await pg.locator("#home button:visible").filter({ hasText: /^Vocal training$/ }).first().click(); await pg.waitForTimeout(500);
    await pg.locator(".card:visible").filter({ has: pg.locator("h3", { hasText: /^Karaoke$/ }) }).first().click(); await pg.waitForTimeout(1000);
    const kt = await pg.locator("#view").innerText();
    assert(/Fixture Song One/.test(kt) && /Fixture Song Two/.test(kt), "Karaoke should list the saved songs: " + kt.slice(0, 400));
    assert(/River/.test(kt), "Karaoke should list the saved singers");
    await pg.locator("#eBack").first().click(); await pg.waitForTimeout(500);
    // Lyric Lab
    await pg.evaluate(() => window.scrollTo(0, 0)); const q = pg.locator("#homeSearch"); await q.click(); await pg.keyboard.type("Lyric Lab"); await pg.waitForTimeout(450);
    await pg.locator(".card:visible").filter({ has: pg.locator("h3", { hasText: /^Lyric Lab$/ }) }).first().click(); await pg.waitForTimeout(1200);
    assert(/Fixture Lyric Song|The first line I wrote/.test(await pg.locator("#view").innerText()), "Lyric Lab should show the saved song");
    await pg.locator("#eBack").first().click(); await pg.waitForTimeout(500);
    // Metronome
    await pg.evaluate(() => window.scrollTo(0, 0)); await q.click(); await q.fill(""); await pg.keyboard.type("Metronome Flow"); await pg.waitForTimeout(450);
    await pg.locator(".card:visible").filter({ has: pg.locator("h3", { hasText: /^Metronome Flow$/ }) }).first().click(); await pg.waitForTimeout(1000);
    assert((await pg.locator("#bpm").inputValue()) === "96" && (await pg.evaluate(() => MET.bpm)) === 96, "Metronome should come back at the saved 96 bpm: " + (await pg.locator("#bpm").inputValue()));
    await pg.locator("#eBack").first().click(); await pg.waitForTimeout(500);
    // switching players: River gets River's own settings, Sky's stay Sky's
    await pg.evaluate(() => window.scrollTo(0, 0)); await pg.locator("#switchProfile").click(); await pg.waitForTimeout(600);
    await pg.locator("#profiles").getByText("River", { exact: true }).first().click(); await pg.waitForTimeout(700);
    await q.click(); await q.fill(""); await pg.keyboard.type("Metronome Flow"); await pg.waitForTimeout(450);
    await pg.locator(".card:visible").filter({ has: pg.locator("h3", { hasText: /^Metronome Flow$/ }) }).first().click(); await pg.waitForTimeout(1000);
    assert((await pg.locator("#bpm").inputValue()) === "84" && (await pg.evaluate(() => MET.bpm)) === 84, "after switching to River the metronome should be River's 84, not Sky's 96: " + (await pg.locator("#bpm").inputValue()));
    await pg.locator("#eBack").first().click(); await pg.waitForTimeout(500);
    assert((await pg.evaluate(() => localStorage.getItem("music-u0-set:mjk-met-bpm"))) === "96", "Sky's tempo must stay Sky's");
    // nothing gone, nothing shorter
    const now = await pg.evaluate(() => { const o = {}; for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); o[k] = localStorage.getItem(k); } return o; });
    const gone = Object.keys(FX).filter((k) => !(k in now) && k !== "majick-active");
    assert(!gone.length, "saved data gone after walking the app: " + gone.join(", "));
    const a = LISTS(FX), z = LISTS(now), shorter = Object.keys(a).filter((k) => (z[k] || 0) < a[k]).map((k) => k + " " + a[k] + "→" + (z[k] || 0));
    assert(!shorter.length, "saved lists came back shorter: " + shorter.join(", "));
    const mel = JSON.parse(now["majick-karaoke"] || "{}").songs?.find((s) => s.id === "k1")?.mel;
    assert(mel && mel.notes && mel.notes.length === 8 && mel.notes[0].sy === "Hel", "the Karaoke melody file should be untouched");
    assert(!errs.length, errs.join(" | ")); await ctx.close();
  });
  await b.close(); srv.close(); return S.done();
}
if (import.meta.url === "file://" + process.argv[1]) run().then((ok) => process.exit(ok ? 0 : 1));
