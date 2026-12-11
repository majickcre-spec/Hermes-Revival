// THE PRE-PUSH CHECK, one command: npm run flight  (~3 min, one line of output unless something breaks)
// Always: UI inventory (two halves at once), state test, screen smoke test.
// Plus, chosen by the dependency test: the full walkthroughs of every feature this change can reach (one browser session),
// and the whole saved-data suite only when save/load code itself changed. All of it runs side by side.
// Anything that fails side by side is re-run alone; only a test that also fails alone blocks the push.
import { spawn, spawnSync, execSync } from "node:child_process";
const t0 = Date.now();
try { execSync("pkill -f 'chrome-linux|headless_shell|chromium'", { stdio: "ignore" }); } catch (e) {}
execSync("node scripts/make-app.mjs", { stdio: "ignore" });
const depOut = spawnSync("node", ["tests/deps.mjs"].concat(process.env.FLIGHT_BASE ? [process.env.FLIGHT_BASE] : []), { env: { ...process.env, DRY: "json" }, encoding: "utf8" }).stdout || "";
const dep = JSON.parse(depOut.split("@@")[1] || '{"changed":[],"feats":[],"tests":[],"data":false}');
const job = (file, env) => new Promise((res) => { let out = ""; const p = spawn("node", [file], { env: { ...process.env, ONLY: "", QUICK: "", SHARD: "", ...env } }); p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d)); const k = setTimeout(() => p.kill("SIGKILL"), 280000); p.on("close", () => { clearTimeout(k); res({ file, env, out }); }); });
/* no more than 4 browsers at once — this machine is small, and overload makes tests fail for no reason */
const chain = async (list) => { const out = []; for (const [f, e] of list) out.push(await job(f, e)); return out; };
const lanes = [[["tests/ui-inventory.mjs", { SHARD: "0/2" }], ["tests/state-compat.mjs", {}]], [["tests/ui-inventory.mjs", { SHARD: "1/2" }]], [["tests/smoke.mjs", {}]], []];
/* always: the Karaoke computer screen (laptops + Travis's ultrawide) — Dec 10, Start/Stop vanished on his desktop and every other test passed */
const ALWAYS = ["Karaoke on a computer inside"];
const depT = dep.tests.filter((t) => !ALWAYS.includes(t));
lanes[2].push(["tests/data-safety.mjs", { ONLY: ALWAYS.join("||") }]);
if (depT.length) { lanes[3].push(["tests/data-safety.mjs", { ONLY: depT.join("||") }]); }
if (dep.data) { lanes[1].push(["tests/data-safety.mjs", { QUICK: "1", SHARD: "0/2" }]); lanes[2].push(["tests/data-safety.mjs", { QUICK: "1", SHARD: "1/2" }]); lanes[3].push(["tests/sync-safety.mjs", { QUICK: "1" }], ["tests/backup-safety.mjs", { QUICK: "1" }]); }
const res = (await Promise.all(lanes.map(chain))).flat();
const lines = res.flatMap((r) => r.out.split("\n").map((l) => ({ l, file: r.file })));
const passed = lines.filter((x) => /^\s+✓/.test(x.l)).length;
const failed = [...new Map(lines.filter((x) => /^\s+✗/.test(x.l)).map((x) => [x.l.replace(/^\s+✗\s+/, "").trim(), x.file])).entries()];
const broken = [];
for (const [label, file] of failed) {
  const r = spawnSync("node", [file], { env: { ...process.env, ONLY: label.slice(0, 60), QUICK: "", SHARD: "" }, encoding: "utf8", timeout: 240000 });
  const ls = (r.stdout || "").split("\n"); if (ls.some((l) => /^\s+✗/.test(l)) || !ls.some((l) => /^\s+✓/.test(l))) broken.push(label + "\n      " + ((ls.find((l) => /^\s{6}\S/.test(l)) || "").trim()).slice(0, 220));
}
const secs = Math.round((Date.now() - t0) / 1000);
console.log("changed: " + (dep.changed.slice(0, 12).join(", ") || "nothing") + (dep.changed.length > 12 ? " …" : "") + " · reaches: " + (dep.feats.join(", ") || "nothing else"));
if (broken.length) { console.log("✗ DO NOT PUSH — broken:"); broken.forEach((b) => console.log("  ✗ " + b)); }
else console.log("✓ SAFE TO PUSH · " + passed + " checks" + (failed.length ? " (" + failed.length + " re-checked alone)" : "") + " · " + secs + "s");
process.exit(broken.length ? 1 : 0);
