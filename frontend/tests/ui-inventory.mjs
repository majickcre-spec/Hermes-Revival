// UI INVENTORY: nothing on screen may quietly disappear.
// Walks the main screens by REAL TAPS, lists every visible button, link, box and card, and compares with
// tests/ui-baseline.json. Anything missing fails pre-flight. New things are reported, not failed.
// When something is removed on purpose: UPDATE_UI=1 node tests/ui-inventory.mjs (and say so in the report).
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { serve, browser, suite, assert, fakeApi } from "./lib.mjs";

const BASE = new URL("./ui-baseline.json", import.meta.url);
const UPDATE = !!process.env.UPDATE_UI;
const P = { width: 390, height: 844 }, L = { width: 844, height: 390 };

/* what's on screen right now (visible, inside the page, not inside lists of the player's own data) */
const COLLECT = () => {
  const DYN = "#dayPlan,#homeDay,#kkDeck,#kkFound,#kkSongs,#kkTonight,#profiles .pcard:not(.add),[data-dyn],#pmMenu,#hrv,#hrChip,.toast";
  const norm = (s) => String(s || "").replace(/[0-9]+/g, "").replace(/[·:•]/g, " ").replace(/\s+/g, " ").trim().slice(0, 48);
  const out = new Set();
  document.querySelectorAll("button,a[href],input:not([type=hidden]),select,textarea,[role=button],.card").forEach((e) => {
    if (e.closest(DYN)) return;
    const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return;
    const cs = getComputedStyle(e); if (cs.visibility === "hidden" || +cs.opacity < .05) return;
    if (e.offsetParent === null && cs.position !== "fixed") return;
    let k;
    if (e.classList.contains("card")) { const h = e.querySelector("h3"); k = "card:" + norm(h ? h.textContent : e.textContent); }
    else if (e.id && !/^[a-z]+[0-9]{3,}$/.test(e.id)) k = "#" + e.id;
    else k = e.tagName.toLowerCase() + ":" + norm(e.getAttribute("aria-label") || e.textContent || e.getAttribute("placeholder") || e.value);
    if (k.length > 4) out.add(k);
  });
  return [...out].sort();
};

const prof = (names = ["Sky"]) => ([n]) => { if (sessionStorage.getItem("__ui")) return; sessionStorage.setItem("__ui", "1"); localStorage.setItem("majick-profiles", JSON.stringify(n.map((x, i) => ({ id: "u" + i, name: x, mode: "adult" })))); };
async function open(b, url, vp, opts = {}) {
  const ctx = await b.newContext({ viewport: vp, hasTouch: true, isMobile: true });
  if (opts.api !== undefined) await fakeApi(ctx, opts.api);
  const pg = await ctx.newPage(); pg.__errs = []; pg.on("pageerror", (e) => pg.__errs.push(e.message));
  await pg.addInitScript(([n, tok]) => { if (sessionStorage.getItem("__ui")) return; sessionStorage.setItem("__ui", "1"); localStorage.setItem("majick-profiles", JSON.stringify(n.map((x, i) => ({ id: "u" + i, name: x, mode: "adult" })))); if (tok) { localStorage.setItem("majick-token", "tok-" + tok); localStorage.setItem("majick-acct", tok); } }, [opts.names || ["Sky"], opts.api || null]);
  await pg.goto(url + (opts.page || "/app.html")); await pg.waitForTimeout(900);
  return { ctx, pg };
}
const pick = async (pg, name = "Sky") => { await pg.locator("#profiles").getByText(name, { exact: true }).first().click(); await pg.waitForTimeout(600); };
const chip = async (pg, t) => { await pg.locator("#home button:visible").filter({ hasText: new RegExp("^" + t + "$") }).first().click(); await pg.waitForTimeout(600); };
const card = async (pg, t) => { await pg.locator(".card:visible").filter({ has: pg.locator("h3", { hasText: new RegExp("^" + t + "$") }) }).first().click(); await pg.waitForTimeout(1000); };
const find = async (pg, q, t) => { const s = pg.locator("#homeSearch"); await s.click(); await pg.keyboard.type(q); await pg.waitForTimeout(450); await card(pg, t || q); };

/* each screen: how a player gets there, by real taps */
const SCREENS = [
  ["Who's playing? (signed out)", P, { api: null, names: ["Trav", "Sky"] }, async () => {}],
  ["Who's playing? (signed in)", P, { api: "travis", names: ["Trav", "Sky"] }, async () => {}],
  ["Home (Simple)", P, {}, async (pg) => { await pick(pg); }],
  ["Home (Advanced)", P, {}, async (pg) => { await pick(pg); await chip(pg, "Advanced"); }],
  ["Home (landscape)", L, {}, async (pg) => { await pick(pg); }],
  ...["Study", "Vocal training", "Ear training", "Rhythm", "Instrument", "Lyrics", "Make music", "Meditation"].map((c) => ["Home → " + c, P, {}, async (pg) => { await pick(pg); await chip(pg, c); }]),
  ["Karaoke", P, {}, async (pg) => { await pick(pg); await chip(pg, "Vocal training"); await card(pg, "Karaoke"); }],
  ["Vocal Training menu", P, {}, async (pg) => { await pick(pg); await chip(pg, "Vocal training"); await card(pg, "Vocal Training"); }],
  ["Guitar", P, {}, async (pg) => { await pick(pg); await find(pg, "Guitar"); }],
  ["Guitar → Play Along", P, {}, async (pg) => { await pick(pg); await find(pg, "Guitar"); await pg.locator("#view .card:visible").filter({ hasText: /Play Along/ }).first().click(); await pg.waitForTimeout(1200); }],
  ["Guitar → Play Along (landscape, at the neck)", L, {}, async (pg) => { await pick(pg); await find(pg, "Guitar"); await pg.locator("#view .card:visible").filter({ hasText: /Play Along/ }).first().click(); await pg.waitForTimeout(1200); await pg.evaluate(() => document.getElementById("fbZone").scrollIntoView({ block: "center" })); await pg.waitForTimeout(800); }],
  ["Piano", P, {}, async (pg) => { await pick(pg); await find(pg, "Piano"); }],
  ["Lyric Lab", P, {}, async (pg) => { await pick(pg); await find(pg, "Lyric Lab"); }],
  ["Metronome Flow", P, {}, async (pg) => { await pick(pg); await find(pg, "Metronome Flow"); }],
  ["Realm ✦ menu", P, { page: "/realm.html" }, async (pg) => { await pg.click("#trk"); await pg.waitForTimeout(400); }],
];

export async function run() {
  const { srv, url } = await serve(); const b = await browser();
  const S = suite("UI inventory", { always: true });
  const base = existsSync(BASE) ? JSON.parse(readFileSync(BASE, "utf8")) : {}; const next = { ...base };
  for (const [name, vp, opts, go] of SCREENS) {
    await S.test("nothing missing on: " + name, async () => {
      const { ctx, pg } = await open(b, url, vp, opts);
      try { await go(pg); await pg.waitForTimeout(400); const now = await pg.evaluate(COLLECT);
        if (UPDATE || !base[name]) { next[name] = now; return; }
        const missing = base[name].filter((k) => !now.includes(k)), added = now.filter((k) => !base[name].includes(k));
        if (added.length) console.log("    + new on " + name + ": " + added.join(", "));
        assert(!missing.length, "GONE from " + name + ": " + missing.join(", ") + "  (if removed on purpose: UPDATE_UI=1 node tests/ui-inventory.mjs)");
        assert(!pg.__errs.length, pg.__errs.join(" | "));
      } finally { await ctx.close(); }
    });
  }
  if (UPDATE || Object.keys(next).length > Object.keys(base).length) writeFileSync(BASE, JSON.stringify(next, null, 1) + "\n");
  await b.close(); srv.close(); return S.done();
}
if (import.meta.url === "file://" + process.argv[1]) run().then((ok) => process.exit(ok ? 0 : 1));
