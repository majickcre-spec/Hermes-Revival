// Quick check of the iPhone/Android app shells: the settings MMU's sound, mic and links depend on.
import fs from "node:fs";
const fails = [];
const has = (file, re, what) => { const s = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : ""; if (!re.test(s)) fails.push(`${what} (${file})`); };
has("ios/App/App/Info.plist", /NSMicrophoneUsageDescription<\/key>\s*<string>[^<]{20,}/, "iPhone: mic permission message");
has("ios/App/App/Info.plist", /UIBackgroundModes<\/key>\s*<array>\s*<string>audio<\/string>/, "iPhone: sound keeps playing with the screen locked");
has("ios/App/App/AppDelegate.swift", /setCategory\(\.playback/, "iPhone: playback sound session (plays on silent)");
has("ios/App/App/AppDelegate.swift", /interruptionNotification/, "iPhone: sound comes back after a call/alarm");
has("android/app/src/main/AndroidManifest.xml", /RECORD_AUDIO/, "Android: mic permission");
has("android/app/src/main/AndroidManifest.xml", /WAKE_LOCK/, "Android: sleep journeys with the screen off");
has("ios/App/App/capacitor.config.json", /"url": "https:\/\/frontend-production-19da\.up\.railway\.app\/app\.html"/, "iPhone: opens the live site (run `npx cap sync` for a store build)");
has("www/offline.html", /Try again/, "No-connection page");
console.log(fails.length ? "✗ App shell check failed:\n  - " + fails.join("\n  - ") : "✓ App shell check passed (8 checks)");
process.exit(fails.length ? 1 : 0);
