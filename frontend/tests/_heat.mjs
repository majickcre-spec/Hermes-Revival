import { serve, browser } from "./lib.mjs";
const { srv, url } = await serve(); const b = await browser(); const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }); const pg = await ctx.newPage();
await pg.addInitScript(() => { if (!sessionStorage.getItem("s")) { sessionStorage.setItem("s", "1"); localStorage.setItem("majick-profiles", JSON.stringify([{ id: "t1", name: "Sky", mode: "adult" }])); }
  const R = window.requestAnimationFrame.bind(window); window.__raf = new Map(); window.requestAnimationFrame = (f) => { const k = (new Error().stack.split("\n")[2] || "").trim().slice(0, 90); window.__raf.set(k, (window.__raf.get(k) || 0) + 1); return R(f); };
  const SI = window.setInterval.bind(window); window.__iv = []; window.setInterval = (f, ms, ...a) => { window.__iv.push([ms, (new Error().stack.split("\n")[2] || "").trim().slice(0, 90)]); return SI(f, ms, ...a); }; });
await pg.goto(url + "/app.html"); await pg.waitForTimeout(800); await pg.locator("#profiles").getByText("Sky", { exact: true }).first().click(); await pg.waitForTimeout(1500);
const measure = async (label) => { await pg.evaluate(() => window.__raf.clear()); const cpu0 = await pg.evaluate(() => performance.now()); await pg.waitForTimeout(5000); const r = await pg.evaluate(() => [...window.__raf.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)); console.log(label, JSON.stringify(r.map(([k, v]) => [Math.round(v / 5) + "/s", k.replace(/.*\/app\.html:/, "line ")]))); };
await measure("HOME idle:");
console.log("intervals:", JSON.stringify((await pg.evaluate(() => window.__iv)).filter(x => x[0] < 1000).map(x => [x[0], x[1].replace(/.*\/app\.html:/, "line ")])));
await b.close(); srv.close(); process.exit(0);
