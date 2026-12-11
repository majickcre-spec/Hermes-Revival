# Majick Music University (MMU) — read before every build

Main app file: `frontend/src/pages/music-theory.game.html` · build: `cd frontend && node scripts/make-app.mjs` · push to deploy (Railway).

Humans don't like overwhelming and over complicated things.

## Structure objectives
1. Uniformity
2. Practicality
3. Customizability
4. Effective — results driven
5. Modern feel and look
6. Functional

## Every build: think of the player using it
1. Does it function like the real thing?
2. Does it sound good and professional?
3. Can I break it into buildable or loopable pieces?
4. Can I play it with my fingers on the instrument to simulate the real thing?
5. Can I watch and play it on my real instrument?
6. Is the screen cluttered? Are my eyes drawn to the parts they need to see, easily and quickly?
7. Is this exercise helping me progress and solve my pain point?
8. Does this session load and play smooth, or does it glitch?
9. Can I test myself on what I've learned?
10. Does this orient itself like the real instrument?
11. Can a first-time user start within 10 seconds, with no instructions?
12. Does every tap respond instantly, with a visible press and no audio delay?
13. Does it remember where I left off: tempo, settings, song, progress?
14. Can I reach everything with one thumb? Are the buttons big enough, in both portrait and landscape?
15. Can I read it at a glance, in a dark room and in bright sun?
16. Can I pause, stop or back out at any moment without losing work or getting stuck?
17. If a device, the mic or the internet isn't there, does it tell me clearly and keep working?
18. Is every word on screen needed? Short, plain labels, no jargon, no leftover test text.
19. Does it hold up over a long session: no heat, no battery drain, no audio drift after 30+ minutes?
20. Does it look and behave like the rest of the app: same buttons, same settings spot, same flow?
21. Are the instruments the same size and formatted consistently?
22. Is the instrument as big as the screen allows? Is it sized for real fingers?
23. Can I play it with real finger positions, the way I'd play the real instrument (e.g. piano fingering)?
24. Can I actually play the instrument itself? No pad buttons on instruments — play the instrument directly.
25. Is anything obstructing my view of what I need to see to play?
26. Am I referencing the sound against something professional — a reference track or reference sound? Is that reference professionally produced, or a professionally made sample?
27. Is this helping me learn to play my live instrument — and in what ways, from the user's perspective?

More get added as Travis finds issues (keep this file and the project doc `claude/mmu-goals-and-build-checklist.md` in step).

## Laptops and desktops are a real target (Dec 2026)
Check every touched screen at laptop size too (1366×768 and 1440×900) and on Travis's ultrawide monitor (3440×1440, and 3440×1270 as a browser window), not only phone sizes. Any landscape screen shows the guitar neck sideways. (School demo: neck upright on the laptop from an old synced "Upright" setting, Strums looked broken, and a laptop tab left open showed an old menu.)

**Test inside the /music-theory frame too (Dec 10):** Travis uses /music-theory, where the app runs inside a frame. A browser can leave that frame bigger than the window, or scrolled. Then Karaoke's Start/Stop and ← were hidden, but every test passed on app.html with a black stand-in video. Walk touched screens inside the frame (see the Karaoke "inside /music-theory" test), with a visible stand-in video.

## Scope
When asked to revise an instrument, revise the whole section — every screen and practice mode inside it — not just the main screen.

## Before building: walk the whole real session first
Before writing code, walk through the entire real use, start to finish, as Travis: how he gets there, every screen he might open mid-way, locking the phone, a reload or app switch, the sensor/mic/internet dropping, a call or alarm interrupting, the session ending, and the morning-after report. Write the list of what could break, build for it, and test each item — not just the happy path. Example: the Lucid night was tested only with the descent screen left open; leaving it meant the night never started and a night was lost.

## LAW — no shortcuts, ever
Test exactly the way Travis uses it. Open the app fresh, tap the player card, use the real buttons, search box and ← back button to get everywhere. Never jump to a screen by calling a render function, never seed past a step, never skip a screen because "it should be fine". Every screen touched and every screen you pass through on the way (including going back home afterwards) gets checked. If a test can't reach something by real taps, that is a bug to report, not a reason to shortcut. Example: the 🫀/🧠 device buttons vanished on every screen after visiting guitar; screenshots taken by jumping straight to a screen missed it.

## Test site and live site (real users are on live)
- **Two copies:** the **test site** (Railway environment `staging`, deploys from the `dev` branch, its own database, orange line + 🧪 TEST SITE badge) and the **live site** (Railway `production`, deploys from `main`, real users' data).
- **Every change goes to `dev` first:** build → pre-flight → push `dev` → `npm run postflight:staging` → Travis checks it on the test site (phone/instrument checks happen here).
- **Then promote:** `npm run promote` (from `frontend/`) fast-forwards `main` to exactly what was tested, then `npm run postflight` on live. Never commit straight to `main`, and never promote what Travis hasn't seen on the test site unless he says so.
- **Urgent live fix:** still goes through `dev` → test site → promote, just faster. Only if live is broken and the test site can't help, fix on `main` and merge `main` back into `dev` right after.
- **Data:** never copy live users' data into the test site. Test there with test players (e.g. "Sky"), never real accounts.
- Until the staging environment exists in Railway, `dev` pushes deploy nothing — keep promoting tested work to `main` as before.

## iPhone Safari is the real target (lesson from the karaoke sing screen, Dec 2026)
Chrome-engine tests passed while the sing screen was blank on Travis's iPhone. So:
- **Check in WebKit (Safari's engine) at iPhone size** for every screen touched: `npx playwright install webkit` once (needs `cdn.playwright.dev` allowed in claude.ai Settings → Capabilities), then run the screenshots with `webkit` + an iPhone device profile. If WebKit isn't available, say so in the report — never call a layout "checked" from Chrome alone.
- **Full-screen / fixed layouts:** mount them directly under `<body>` (not inside page panels) and give them a runtime self-check that falls back to a plain stacked layout if the key controls aren't really on screen. Add a test that breaks the layout on purpose and proves the fallback.
- **Stand-ins must behave like the real thing** (e.g. the YouTube player swaps in a 640×360 iframe). A test that only passes because the stand-in is simpler than reality doesn't count.
- **Overflow check:** tests assert nothing on a touched screen runs past the right edge at 393 px wide, with long real-world text (long titles, long AI blurbs).
- **Report honestly:** list what was verified in WebKit, what only in Chrome, and what only the real phone can confirm.

## How to test before calling a build done
0. **Time limits — Travis won't wait longer:** pre-flight ≤2 min, post-flight ≤4 min including waiting for Railway; the whole push-to-confirmed cycle stays under 6 min. Both scripts stop themselves at their limit.
   **Pre-flight (required before every push, ~1½ min when clean): `cd frontend && npm run flight`** → one line: SAFE TO PUSH or DO NOT PUSH. Always runs the UI inventory, the state test and the screen smoke test; the dependency test adds the protected walkthroughs of every feature the change reaches, and the whole saved-data suite only when save/load code itself changed. At most 4 browsers at once (more overloads this machine). Failures are re-run alone; only a real failure blocks (a real break takes ~5 min to confirm). Don't read logs or re-run by hand unless it says DO NOT PUSH — that's what burns Travis's usage.
   **Full check (~15 min, never blocks a push):** `npm run preflight:full` adds the long REAL TAPS walkthroughs. Run it in the background after a big build or before a release, and fix anything it finds. When you change a feature, run that feature's walkthrough with `ONLY="part of its name" node tests/data-safety.mjs` before pushing.
   **Nothing may quietly disappear (UI inventory, part of every pre-flight):** `tests/ui-inventory.mjs` walks the main screens by real taps (signed in and out, portrait and landscape) and compares every visible button, link, box and card with `tests/ui-baseline.json`. Anything missing fails pre-flight. Removing something on purpose: `UPDATE_UI=1 node tests/ui-inventory.mjs` and name what was removed in the report. When you add a screen or a button, add the screen to the walk and refresh the baseline. (Dec 2026: the ⇄ switch button vanished for signed-out players and every other test still passed.)
   **State test (part of every pre-flight):** `tests/state-compat.mjs` loads a lived-in phone's saved data (`tests/state-fixture.json`: two players, Karaoke singers + songs + melody file + scores + TV delay, a Lyric Lab song, metronome tempos, Simple/Advanced) into the new build, walks to each feature by real taps, checks each one still SHOWS its data, switches players and checks each keeps their own, and fails if any saved key is gone or any list came back shorter. Never regenerate the fixture to make a test pass — only when the saved format changes on purpose (`UPDATE_STATE=1`, named in the report).
   **Dependency test (before every push):** `node tests/deps.mjs` compares the app with the last pushed version function by function, follows the call chain upward (a mic change reaches every screen that uses the mic), and runs every affected feature's full REAL TAPS walkthroughs. Its report ("changed code / features it can reach") goes in the build report. `DRY=1 node tests/deps.mjs A B` shows what a past change reached.
   **Protected flows:** every flow Travis has confirmed working on his phone has a walkthrough the dependency test can run (Karaoke Start → sing → score, vocal genre sessions, guitar strumming, heart sync, Joy journeys, sign-in/switch account). When he confirms a new one, add its walkthrough and its code to `FEATURES` in `tests/deps.mjs`.
   **Stand-ins play by iPhone rules:** a video only starts if play is called right inside the tap; the mic takes a moment to switch on; the page stops when the app is left; the speaker is quieter while the mic is on. A stand-in that is kinder than an iPhone doesn't count. (Dec 2026: Karaoke's video stayed black on iPhone after Start while the tests passed, because the stand-in started late plays and its mic was instant.)
   **One change at a time:** each report says what changed, what else it could reach (the dependency report), and what was checked where.
   **Loudness standard (Dec 2026):** every playback lands at **-10 LUFS ±2 on a computer, -7 ±2 on a phone/tablet**, sample peaks under 0 dBFS, and in Lyric Lab a recorded voice sits **1–6 LU over the music** (`LOUD_STD` in the app). Check with `npm run loudness` (computer) and `PHONE=1 npm run loudness`; add a line for any new playback. Admins can show the live meter on screen: sign-in bar → 🔊 Loudness. Real instrument samples load from cdn.jsdelivr.net — if that host is blocked here, guitar/piano lines are measured on the built-in fallback sound and only count as information.
   **Post-flight (after Railway deploys):** `cd frontend && npm run postflight` — waits for the deploy (up to 3 min), then confirms the live site serves the pushed commit and key screens open without errors.
   **Never ship a change that can overwrite or drop user data without a test in `frontend/tests/data-safety.mjs` proving it can't.**
1. Syntax-check the built app (`node --check` on the inline script) before every push.
2. **LAW — look before you call it built:** before a build is done, screenshot every screen touched at phone size (390×844 portrait and 844×390 landscape), as the player, and actually LOOK at each screenshot to confirm the layout makes sense. Check it while it's running too (e.g. after a chord change, mid-session), not only the first frame. Never build by guess. If a screenshot looks wrong, fix it and re-shoot before pushing. Don't change how an instrument looks or feels (orientation, arrows, layout) unless Travis asked — ask first.
3. Answer all 27 questions for each screen; fix what fails before reporting.
4. Test the way it's really used: full session start to finish, with a device connected, including being cut off (sleep, screen lock, reload).
5. Report briefly: what passed, what was fixed, what only a real phone/instrument can confirm.
6. Log the change in the Google Doc tracker (1CIYtRw3wclwBQDeJARNoqcuiqvTEkm1H5ODro-b2ATo).
