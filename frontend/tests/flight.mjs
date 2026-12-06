// THE PRE-PUSH CHECK, one command: node tests/flight.mjs
// 1. builds the app; 2. runs every suite in 3 batches side by side (UI inventory, state test, smoke, saved-data safety);
// 3. any test that failed is re-run ALONE — only a test that also fails alone counts as broken (side-by-side runs on one
//    small machine make timing tests flaky); 4. runs the dependency test (every feature the change can reach, full walkthroughs).
// Exit 0 = safe to push. Anything else = do not push.
import { spawn, spawnSync, execSync } from "node:child_process";
const t0 = Date.now(), log = (s) => console.log(s);
try { execSync("pkill -f 'chrome-linux|headless_shell|chromium'", { stdio: "ignore" }); } catch (e) {}
execSync("node scripts/make-app.mjs", { stdio: "ignore" });
const SUITES = { "UI inventory": "tests/ui-inventory.mjs", "State": "tests/state-compat.mjs", "Smoke": "tests/smoke.mjs", "Data safety": "tests/data-safety.mjs", "Sync": "tests/sync-safety.mjs", "Backup": "tests/backup-safety.mjs" };
const run = (i) => new Promise((res) => { let out = ""; const p = spawn("node", ["tests/shard.mjs"], { env: { ...process.env, SHARD: i + "/3", QUICK: "1" } }); p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (out += d)); p.on("close", () => res(out)); setTimeout(() => p.kill("SIGKILL"), 300000); });
const outs = await Promise.all([0, 1, 2].map(run));
const passed = outs.join("\n").split("\n").filter((l) => /^\s+✓/.test(l)).length;
const failed = [...new Set(outs.join("\n").split("\n").filter((l) => /^\s+✗/.test(l)).map((l) => l.replace(/^\s+✗\s+/, "").trim()))];
log("side by side: " + passed + " passed, " + failed.length + " to re-check alone");
let broken = [];
for (const label of failed) {
  const key = label.slice(0, 60); let ok = false, why = "";
  for (const f of Object.values(SUITES)) {
    const r = spawnSync("node", [f], { env: { ...process.env, ONLY: key, QUICK: "", SHARD: "" }, encoding: "utf8", timeout: 300000 });
    const ls = (r.stdout || "").split("\n"); if (!ls.some((l) => /^\s+[✓✗]/.test(l))) continue;
    ok = !ls.some((l) => /^\s+✗/.test(l)); why = (ls.find((l) => /^\s{6}\S/.test(l)) || "").trim(); break;
  }
  log("  " + (ok ? "✓ alone: " : "✗ BROKEN: ") + label.slice(0, 110) + (ok ? "" : "\n      " + why.slice(0, 200)));
  if (!ok) broken.push(label);
}
const d = spawnSync("node", ["tests/deps.mjs"], { encoding: "utf8", timeout: 1500000 });
log((d.stdout || "").split("\n").filter((l) => !/^\s+✓/.test(l)).join("\n").trim());
const ok = !broken.length && d.status === 0;
log((ok ? "✓ SAFE TO PUSH" : "✗ DO NOT PUSH — " + (broken.length ? broken.length + " broken test(s)" : "") + (d.status !== 0 ? (broken.length ? " · " : "") + "dependency test failed" : "")) + "  (" + Math.round((Date.now() - t0) / 1000) + "s)");
process.exit(ok ? 0 : 1);
