// DEPENDENCY TEST: what else could this change break?
// Compares the app with the last pushed version function by function, follows the call chain upward
// (a change to the mic code also hits every screen that uses the mic), maps that to features, and runs
// those features' full REAL TAPS walkthroughs. Run before every push: node tests/deps.mjs [base-ref]
import { execSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const FILE = "src/pages/music-theory.game.html", REALM = "public/realm.html";
const base = process.argv[2] || "HEAD", head = process.argv[3] || null;  /* optional: compare two pushed versions (DRY=1 lists without running) */
const show = (ref, f) => { try { return execSync(`git show ${ref}:./${f}`, { maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] }).toString(); } catch (e) { return ""; } };

/* top-level functions and declarations, each with its text */
function parts(src) {
  const out = new Map(), rx = /^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(|^(?:var|let|const)\s+([A-Za-z_$][\w$]*)\s*=/gm; const hits = [];
  let m; while ((m = rx.exec(src))) hits.push([m.index, m[1] || m[2]]);
  hits.forEach(([i, n], k) => { const end = k + 1 < hits.length ? hits[k + 1][0] : src.length; out.set(n, (out.get(n) || "") + src.slice(i, end)); });
  return out;
}
/* features: which code belongs to which feature, and the walkthroughs that prove it still works (Travis's protected flows) */
const FEATURES = [
  ["My Study", /^(study[A-Z]|STUDY_|renderStudy)/, ["📚 My Study", "📏 Levels"]],
  ["Studio", /^(liveOpen|LIVE_|renderStudio|studio[A-Z]|stu[A-Z]|STU$|LV_|lv[A-Z]|beatClipSave|dkRenderClip)/, ["REAL TAPS: Studio is back", "REAL TAPS: Studio Export", "REAL TAPS: ➜ Studio", "Lyric Lab ➜ Studio", "REAL TAPS: Studio Master"]],
  ["Sound Catcher + Sampler", /^(renderSoundCatcher|renderSampler|sc[A-Z]|SC$|samp[A-Z]|SAMP|sp[A-Z]|SPPL|detectSlices|sliceEven|makeSliceBuf)/, ["REAL TAPS: Sound Catcher — record a sound", "Sound Catcher → Sampler", "Sound Catcher playhead", "REAL TAPS: ➜ Studio", "Sound Catcher plays after a quiet pause"]],
  ["Karaoke", /^(renderKaraoke|renderKkSing|kk[A-Z]|KK|findVideos|addSong)/, ["REAL TAPS: Karaoke — add singers", "Karaoke scoring with a melody file", "Travis's ultrawide (Dec 13)", "Karaoke on iPhone inside", "name/score/lyric-line bar is folded", "Karaoke never hangs on the mic", "leaderboard keeps singers straight", "Karaoke tidy", "no score for a run you mostly", "Singer-Songwriter genre", "rhythm score doesn", "Karaoke on a computer inside", "Karaoke on iPhone size", "Karaoke melody file with words", "Karaoke on a computer — 🔊 music volume", "Karaoke never strands", "built-in carols", "every carol shows its words", "leaderboard keeps singers straight", "never hangs on the mic", "carol words show while it plays on a big screen", "recorded take", "grading spreads singers out", "Scale Ear Trainer — after you answer", "Rap & Flow — every groove"]],
  ["Vocal genre training", /^(vx|VX|renderStyleMenu|toneMenu|voxOpen|voxScreen|renderTone|playSing)/, ["Rap & Flow (Dec 18)", "Sing in a style is honest", "after watching a reference", "Singer-Songwriter hears you"]],
  ["Microphone", /^(ensureMic|stopMic|micReady|micIdleOff|micBusy|micLive|voxGate|voxPitch|voxRms|VOXG|VOX_AN|MIC$|mixRec)/, ["vocal exercises hear the raw mic", "Rap & Flow (Dec 18)", "Sing in a style is honest", "REAL TAPS: Karaoke — add singers", "after watching a reference", "Singer-Songwriter hears you"]],
  ["Sound output", /^(acOut|loud|LOUD|night|outK|outLevel|outTap|outRms|outRecent|ac$|AC$|pluck|playNote|_oConnect|audioPlaybackCategory)/, ["Speaker loudness", "Play Along held sideways", "Majick Sleep — gentle bed", "Laptop strumming"]],
  ["Guitar & ukulele", /^(fb|FB|prg|PRG|st[A-Z]|ST$|renderStrings|renderFretboard|renderStrumTrainer|pm[A-Z]|hwy|HWY|mel[A-Z]|MEL$)/, ["Guitar section: 4 cards", "Strums on a laptop with the neck hidden", "turning the phone re-draws the guitar", "keeps ▶/■", "Play Along held sideways", "Laptop strumming", "Sideways guitar neck looks like"]],
  ["Heart sensor", /^(hr|HR$|bio|sens|jHeart)/, ["heart sensor after leaving", "How to read this", "find my breathing rate", "one live target", "rolling 60-second window", "slow trends removed", "bad beats corrected", "first minute skipped", "resonance copy states", "nervous-system estimate", "heart rhythm waves speak plainly", "heart strap in the app", "Realm Heart sync"]],
  ["Sign-in & players", /^(renderGate|acct|cloud|Cloud|showCode|showCloudForm|selectProfile|activate|playerReload|renderCloudBar|clearAcct|setAcct|getProfiles|GATE_SW)/, ["players screen is just", "Heads of Things meditation is private", "Heads of Things in the music app", "never disappears", "sign-in on an iPhone", "admin Reset a code", "Change code", "One person = one account", "filled in is replaced", "One passcode per player"]],
  ["Lyric Lab", /^(sw[A-Z]|SW$|renderIdeaLab|ll[A-Z]|IDEAS)/, ["Lyric Lab long lines", "Two players on one phone", "two windows open", "Lyric Lab track map", "Lyric Lab rap flow", "Lyric Lab tidy", "Word painting", "Does it sing the way you say it", "Ideas stays tidy", "fills the whole bar", "cadence under each line", "Chords switched off stays off", "Line takes: Hear toggles", "Listen → 🎤 Repeat"]],
  ["Metronome", /^(r[A-Z][a-z]|R$|renderRhythm|MET$|met[A-Z])/, ["Halftime"]],
  ["Power Breath", /^(pb[A-Z]|PB$|PB_|renderPowerBreath)/, ["Power Breath (Dec 11)", "past 4 breaths"]],
  ["Inner Clock", /^(renderRhythmMind|RM_PATS)/, ["Inner Clock (Dec 11)", "Inner Clock counts every tap", "Inner Clock has Metronome Flow's rhythms"]],
  ["Journeys", /^(jf|JF$|renderJourney|medBinaural|medStop|jHzAt|jPlanFor|bgKeep|bgRoute)/, ["Sleep Drift plays from a prepared file", "Majick Sleep — gentle bed", "Brainwave Journey settings (Dec 10)"]],
  ["Music class & Sample Class", /^(fs[A-Z]|FS_|renderFocusSession|renderSampleClass|renderFsDone|renderFsBreathe|renderFsMelPick)/, ["Sample Class (Dec 18)", "Sample Class breath cues are on", "Star's Music Class (45 min)"]],
  ["Lyric Lab clean view", /^(swClean|swLc|swCad|swWordStress|swLineSyl|swStressLoad|swViewOf|swSetView|swAddSecWire|swRecNoteWire|SW_CAD|LC_CSS)/, ["genres sing their own melody", "Lyric Lab your own timing", "Lyric Lab tap-to-hold", "Lyric Lab drag timing", "the Melody tab plays the melody you see", "tidy-ups (Dec 21)", "Lyric Lab clean view (Dec 19)", "keeps one pocket per section", "Jam: chords + groove", "Halftime: Trap"]],
  ["How it works panels", /^(HOWTO|howtoMount)$/, ["How it works (Dec 19)", "Note ID sound + key", "Sample Class (Dec 18)"]],
  ["Note ID", /^(renderNoteEar|nid[A-Z]|NID_)/, ["Note ID sound + key", "ear training graduates", "answering then leaving"]],
  ["Piano", /^(pk[A-Z]|PK$|PK_|renderPiano)/, ["Piano chords in every key", "Piano Scales", "Moonlight Sonata"]],
  ["Saved data (everything)", /^(save|load|_pk|_aid|ktsTouch|devBackup|devRestore)$/, []],
];

const oldA = parts(show(base, FILE)), newA = parts(head ? show(head, FILE) : readFileSync(FILE, "utf8"));
const changed = new Set(); for (const [n, t] of newA) if (oldA.get(n) !== t) changed.add(n); for (const n of oldA.keys()) if (!newA.has(n)) changed.add(n);
/* who calls what */
const names = [...newA.keys()], callers = new Map(names.map((n) => [n, new Set()]));
for (const [n, t] of newA) for (const m of names) if (m !== n && m.length > 2 && t.includes(m) && new RegExp("\\b" + m.replace(/\$/g, "\\$") + "\\b").test(t)) callers.get(m).add(n);
const hit = new Set(changed); let frontier = [...changed];
for (let d = 0; d < 3 && frontier.length; d++) { const nx = []; for (const n of frontier) for (const c of callers.get(n) || []) if (!hit.has(c)) { hit.add(c); nx.push(c); } frontier = nx; }
const realmChanged = show(base, REALM) !== (head ? show(head, REALM) : readFileSync(REALM, "utf8"));

/* saved-data code reaches everything, so it only counts when it changed itself — not because something that changed calls it */
const feats = FEATURES.filter(([nm, rx]) => (/Saved data/.test(nm) ? [...changed] : [...hit]).some((n) => rx.test(n)));
const tests = new Set(feats.flatMap(([, , t]) => t)); if (realmChanged) ["Realm Joy (real taps)", "Joy Journey", "Realm Heart sync"].forEach((t) => tests.add(t));
console.log("Dependency check against " + base + ":");
console.log("  changed code: " + ([...changed].slice(0, 30).join(", ") || "none") + (changed.size > 30 ? " …(+" + (changed.size - 30) + ")" : "") + (realmChanged ? " · Realm" : ""));
console.log("  features it can reach: " + (feats.map((f) => f[0]).join(", ") || "none") + (realmChanged ? (feats.length ? ", " : "") + "Realm" : ""));
if (!tests.size) { if (process.env.DRY === "json") { process.stdout.write("\n@@" + JSON.stringify({ changed: [...changed], feats: [], tests: [], data: false }) + "\n"); process.exit(0); } console.log("  nothing else to re-test."); process.exit(0); }
if (process.env.DRY === "json") { process.stdout.write("\n@@" + JSON.stringify({ changed: [...changed], feats: feats.map((f) => f[0]).concat(realmChanged ? ["Realm"] : []), tests: [...tests], data: feats.some((f) => /Saved data/.test(f[0])) }) + "\n"); process.exit(0); }
if (process.env.DRY) { console.log("  would re-test: " + [...tests].join(" · ")); process.exit(0); }
let ok = true; const t0 = Date.now();
for (const t of tests) for (const suite of ["tests/data-safety.mjs", "tests/smoke.mjs"]) {
  const r = spawnSync("node", [suite], { env: { ...process.env, ONLY: t, QUICK: "", SHARD: "" }, encoding: "utf8", timeout: 400000 });
  const lines = (r.stdout || "").split("\n").filter((l) => /^\s+[✓✗]/.test(l) || /^\s{6}\S/.test(l));
  lines.forEach((l) => console.log(l.slice(0, 170))); if (lines.some((l) => /✗/.test(l)) || r.status === null) ok = false;
}
console.log("  " + (ok ? "✓ every affected feature still works" : "✗ something this change reaches is broken — do not push") + "  (" + Math.round((Date.now() - t0) / 1000) + "s)");
process.exit(ok ? 0 : 1);
