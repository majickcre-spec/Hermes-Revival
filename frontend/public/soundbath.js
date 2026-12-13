/* Majick Sound Bath — crystal bowls, Koshi-style chimes, gong and rain maker, made in Web Audio.
   The bowls are modelled on Travis's own Crystal Tones alchemy set (measured from his recordings):
   each bowl is a doublet (two tones a fraction of a hertz apart → the slow wah), with its own
   2nd and 3rd overtone. Shared by Realm and Majick Music University.

   SoundBath.compose(seed, minutes) → a list of timed events (a musical session, not random hits)
   SoundBath.render(ctx, out, events, t0) → schedules them (offline or live)
   SoundBath.live(ctx, out, seed, minutes) → plays a session with a 3-second look-ahead; returns {stop()} */
(function () {
  "use strict";
  // measured from the recordings: f = lower tone of the doublet, d = doublet spread (beat rate, Hz),
  // m2/m3 = [ratio to f, level dB] of the 2nd and 3rd overtones
  const BOWLS = [
    { n: "F#3", f: 186.35, d: 0.38, m2: [2.883, -19], m3: [5.363, -30], pan: -0.35 },
    { n: "G#3", f: 201.55, d: 0.35, m2: [2.666, -17], m3: [4.959, -28], pan: 0.3 },
    { n: "A#3", f: 237.31, d: 0.56, m2: [2.945, -21], m3: [4.770, -35], pan: -0.15 },
    { n: "C#4", f: 271.91, d: 0.62, m2: [2.886, -15], m3: [5.322, -36], pan: 0.2 },
    { n: "D#4", f: 305.17, d: 0.67, m2: [2.567, -16], m3: [4.726, -34], pan: -0.25 },
    { n: "F#4", f: 359.46, d: 0.25, m2: [2.642, -15], m3: [4.907, -40], pan: 0.4 },
    { n: "G#4", f: 418.64, d: 1.62, m2: [2.711, -8], m3: [4.697, -34], pan: -0.4 },
  ];
  const db = (x) => Math.pow(10, x / 20);
  function rng(seed) { let a = seed | 0; return function () { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

  /* ---------- the room: a soft, long hall so every strike blooms ---------- */
  function hall(ctx, sec) {
    const sr = ctx.sampleRate, n = (sr * sec) | 0, b = ctx.createBuffer(2, n, sr), R = rng(77);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c); let lp = 0;
      for (let i = 0; i < n; i++) {
        const t = i / sr, e = Math.exp((-t * 6.9) / sec), k = 0.55 - 0.45 * Math.min(1, t / sec); // the tail gets darker as it fades
        lp += (R() * 2 - 1 - lp) * k;
        d[i] = lp * e * (t < 0.02 ? 0 : t < 0.06 ? (t - 0.02) / 0.04 : 1);
      }
    }
    return b;
  }
  function bus(ctx, out) {
    const S = { ctx, nodes: [] };
    S.in = ctx.createGain();
    const dry = ctx.createGain(); dry.gain.value = 0.62;
    const wet = ctx.createGain(); wet.gain.value = 0.5;
    const cv = ctx.createConvolver(); cv.buffer = hall(ctx, 6.5);
    const lim = ctx.createDynamicsCompressor(); lim.threshold.value = -10; lim.knee.value = 8; lim.ratio.value = 4; lim.attack.value = 0.01; lim.release.value = 0.4;
    S.in.connect(dry); S.in.connect(cv); cv.connect(wet); dry.connect(lim); wet.connect(lim); lim.connect(out);
    S.panned = (p) => { const g = ctx.createGain(); if (ctx.createStereoPanner) { const sp = ctx.createStereoPanner(); sp.pan.value = p; g.connect(sp); sp.connect(S.in); } else g.connect(S.in); return g; };
    return S;
  }
  function osc(S, f, t, end, to) { const o = S.ctx.createOscillator(); o.frequency.value = f; o.connect(to); o.start(t); o.stop(end); return o; }

  /* ---------- crystal bowl: struck (o.sing false) or sung with a suede mallet around the rim (o.sing true) ---------- */
  function bowl(S, i, t, o) {
    o = o || {}; const B = BOWLS[i], c = S.ctx, k = o.f ? o.f / B.f : o.oct || 1, f = o.f || B.f * k, v = o.vel == null ? 0.5 : o.vel;
    const T60 = (o.t60 || 30) * (k < 1 ? 1.4 : 1), sing = !!o.sing, sw = o.swell || 5, hold = o.hold || 0;
    const end = t + (sing ? sw + hold : 0) + (o.damp ? o.damp + 4 : T60 * 1.05), out = S.panned((B.pan + (o.pan || 0)) * (k < 1 ? 0.3 : 1));
    // [freq, level, T60 factor] — the fundamental doublet beats at B.d Hz, the overtones beat a little faster
    const P = [[f, 1, 1], [f + B.d * k, 0.6, 1], [f * B.m2[0], db(B.m2[1] + (sing ? -5 : 0)), 0.5], [f * B.m2[0] + B.d * 2.3 * k, db(B.m2[1] + (sing ? -9 : -4)), 0.5], [f * B.m3[0], db(B.m3[1] + (sing ? -8 : 0)), 0.28]];
    const ring = { i, t, gains: [] }; (S.ring = S.ring || []).push(ring); if (S.ring.length > 60) S.ring.shift();
    P.forEach(([pf, lv, tk]) => {
      if (pf > 9000) return;
      const g = c.createGain(); ring.gains.push(g); const a = v * lv * 0.16, T = (T60 * tk) / 6.9; g.gain.setValueAtTime(0, t); g.connect(out);
      if (sing) { g.gain.linearRampToValueAtTime(a * 0.15, t + sw * 0.25); g.gain.linearRampToValueAtTime(a, t + sw); if (hold) g.gain.setValueAtTime(a, t + sw + hold); g.gain.setTargetAtTime(0, t + sw + hold, T); }
      else { g.gain.linearRampToValueAtTime(a, t + 0.006); g.gain.setTargetAtTime(0, t + 0.006, T); }
      if (o.damp) g.gain.setTargetAtTime(0, t + (sing ? sw + hold : 0) + o.damp, o.dampT || 0.35); // a hand on the bowl stops it
      osc(S, pf, t, end, g);
    });
    if (sing) { // the mallet circling the rim: a slow swell and fall on top of the beat
      const lfo = c.createOscillator(), lg = c.createGain(); lfo.frequency.value = 0.42 + 0.2 * ((i * 37) % 10) / 10; lg.gain.value = 0.18; lfo.connect(lg); lg.connect(out.gain); lfo.start(t); lfo.stop(t + sw + hold + 4);
    } else { // the soft mallet touching the bowl
      const n = c.createBufferSource(), sr = c.sampleRate, len = (sr * 0.05) | 0, b = c.createBuffer(1, len, sr), d = b.getChannelData(0), R = rng((t * 1000) | 0);
      for (let j = 0; j < len; j++) d[j] = (R() * 2 - 1) * Math.exp(-j / (sr * 0.008));
      n.buffer = b; const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = f * 1.5; bp.Q.value = 1.2; const g = c.createGain(); g.gain.value = v * 0.05;
      n.connect(bp); bp.connect(g); g.connect(out); n.start(t);
    }
  }

  /* ---------- Koshi-style chimes: eight tuned rods in the bowls' own key, two octaves up ---------- */
  const CHIME = [0, 1, 2, 3, 4, 5, 6].map((i) => BOWLS[i].f * 4).concat([BOWLS[0].f * 8]);
  function chime(S, n, t, v) {
    const c = S.ctx, f = CHIME[n % CHIME.length] * (1 + (n >= CHIME.length ? 1 : 0)), out = S.panned(((n * 0.29) % 1.6) - 0.8);
    [[1, 1, 7], [2.756, 0.32, 2.6], [5.404, 0.12, 1.1], [8.933, 0.05, 0.5]].forEach(([r, lv, T60]) => {
      const pf = f * r; if (pf > 12000) return; const g = c.createGain(), a = v * lv * 0.05; g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + 0.002); g.gain.setTargetAtTime(0, t + 0.002, T60 / 6.9); g.connect(out);
      osc(S, pf * (1 + (Math.sin(n * 91.7) * 0.0015)), t, t + T60 * 1.1, g);
    });
  }

  /* ---------- gong: an inharmonic cloud whose upper partials bloom after the hit; roll = a slow swell ---------- */
  const GONG = (() => { const R = rng(4242), P = []; for (let k = 1; k <= 34; k++) { const r = Math.pow(k, 1.18) * (0.93 + 0.14 * R()); P.push([r, Math.pow(k, -0.75) * (0.7 + 0.6 * R()), 0.4 + 0.6 * R()]); } return P; })();
  function gong(S, t, o) {
    o = o || {}; const c = S.ctx, f0 = o.f || 61.5, v = o.vel == null ? 0.6 : o.vel, roll = o.roll || 0, T60 = o.t60 || 32, out = S.panned(0), end = t + roll + T60;
    GONG.forEach(([r, lv, bl], k) => {
      const pf = f0 * r; if (pf > 4200) return;
      const g = c.createGain(), a = v * lv * 0.07, hi = Math.min(1, pf / 1500), T = (T60 * (1 - 0.7 * hi)) / 6.9; g.gain.setValueAtTime(0, t); g.connect(out);
      if (roll) { g.gain.linearRampToValueAtTime(a * 0.05, t + roll * 0.3); g.gain.exponentialRampToValueAtTime(a * (0.4 + 0.6 * hi), t + roll * (0.85 + 0.15 * bl)); g.gain.setTargetAtTime(0, t + roll, T); }
      else { g.gain.linearRampToValueAtTime(a * (1 - 0.8 * hi), t + 0.01); g.gain.linearRampToValueAtTime(a * (0.6 + 0.5 * hi), t + 0.3 + 1.8 * bl * hi); g.gain.setTargetAtTime(0, t + 0.3 + 1.8 * bl * hi, T); }
      osc(S, pf, t, end, g);
    });
    // the shimmering wash of air the gong pushes
    const sr = c.sampleRate, len = (sr * 4) | 0, b = c.createBuffer(1, len, sr), d = b.getChannelData(0), R = rng(99);
    for (let j = 0; j < len; j++) d[j] = R() * 2 - 1;
    const n = c.createBufferSource(); n.buffer = b; n.loop = true; const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 1800; bp.Q.value = 0.6; const g = c.createGain();
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(v * 0.012, t + (roll || 1.5)); g.gain.setTargetAtTime(0, t + (roll || 1.5), 3); n.connect(bp); bp.connect(g); g.connect(out); n.start(t); n.stop(end);
    if (!roll) { const th = c.createOscillator(), tg = c.createGain(); th.frequency.setValueAtTime(f0 * 0.9, t); th.frequency.exponentialRampToValueAtTime(f0 * 0.6, t + 0.4); tg.gain.setValueAtTime(v * 0.12, t); tg.gain.setTargetAtTime(0, t, 0.12); th.connect(tg); tg.connect(out); th.start(t); th.stop(t + 1); }
  }

  /* ---------- rain maker: thousands of tiny seeds tumbling down a hollow tube, panning as it tilts ---------- */
  function rain(S, t, o) {
    o = o || {}; const c = S.ctx, dur = o.dur || 7, v = o.vel == null ? 0.5 : o.vel, sr = c.sampleRate, len = (sr * (dur + 0.5)) | 0, b = c.createBuffer(2, len, sr), R = rng(o.seed || ((t * 7) | 0) + 3);
    const L = b.getChannelData(0), Rr = b.getChannelData(1), N = (dur * 520) | 0;
    for (let g = 0; g < N; g++) {
      const u = Math.pow(R(), 0.8), tt = u * dur, dens = Math.sin(Math.PI * Math.min(1, tt / dur)) ** 0.6; if (R() > dens) continue;
      const f = 1800 + R() * 6500, amp = (0.25 + R() * 0.75) * 0.08 * dens, dk = 0.0015 + R() * 0.004, st = (tt * sr) | 0, pn = Math.min(1, Math.max(0, tt / dur + (R() - 0.5) * 0.3));
      for (let j = 0, m = (dk * 5 * sr) | 0; j < m && st + j < len; j++) { const s = amp * Math.exp(-j / (dk * sr)) * Math.sin((6.2832 * f * j) / sr); L[st + j] += s * (1 - pn * 0.8); Rr[st + j] += s * (0.2 + pn * 0.8); }
      if (R() < 0.08) { const fw = 380 + R() * 500; for (let j = 0, m = (0.03 * sr) | 0; j < m && st + j < len; j++) { const s = amp * 0.5 * Math.exp(-j / (0.006 * sr)) * Math.sin((6.2832 * fw * j) / sr); L[st + j] += s; Rr[st + j] += s; } } // the tube's hollow knock
    }
    const n = c.createBufferSource(); n.buffer = b; const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 9000; const g = c.createGain(); g.gain.value = v;
    n.connect(lp); lp.connect(g); g.connect(S.in); n.start(t);
  }

  /* ---------- the session: a real musical arc in F# pentatonic ----------
     breath = 8 s. Two sung bowls hold each chord (≈32 s), struck bowls play short phrases that
     answer each other, chimes ripple at chord changes, the gong marks sections and swells at the peak,
     the rain maker carries you between sections. */
  const CH = { I: { sing: [0, 3], tones: [0, 3, 5] }, vi: { sing: [4, 2], tones: [2, 4, 6] }, II: { sing: [1, 4], tones: [1, 4, 6] }, V: { sing: [3, 6], tones: [3, 6, 1] }, IV: { sing: [5, 2], tones: [2, 5, 0] } };
  const PROG = [["I", "I", "vi", "II"], ["I", "V", "vi", "I"], ["vi", "II", "V", "I"], ["I", "vi", "V", "I"]];
  const MOT = [[0, 1, 2], [2, 1, 0], [0, 2, 1, 0], [0, -1, 0], [1, 2, 3, 2], [0, 0, 1]];
  function compose(seed, minutes) {
    const R = rng(seed || 1), E = [], B = 8, total = Math.max(2, minutes || 4.5) * 60, ev = (t, k, a) => { if (t < total) E.push({ t, k, a }); };
    const secs = [["arrive", 0.1], ["ground", 0.2], ["flow", 0.36], ["peak", 0.16], ["return", 0.13], ["rest", 0.05]];
    let t = 0, prog = PROG[Math.floor(R() * PROG.length)], ci = 0, last = 3;
    const step = (cur, d) => Math.max(0, Math.min(6, cur + d));
    for (const [name, frac] of secs) {
      const end = t + frac * total;
      if (name === "arrive") { ev(t + 0.5, "rain", { dur: 7, vel: 0.55 }); ev(t + 4, "bowl", [0, { sing: true, swell: 8, hold: end - t - 6, vel: 0.5 }]); ev(t + 6, "bowl", [0, { sing: true, swell: 10, hold: end - t - 10, vel: 0.35, oct: 0.5 }]); ev(t + 12, "chimes", { n: 3, vel: 0.5 }); }
      if (name === "rest") { ev(t, "bowl", [5, { vel: 0.35 }]); ev(t + 3, "chimes", { n: 2, vel: 0.35 }); break; }
      if (name === "return") ev(t, "rain", { dur: 6, vel: 0.45 });
      if (name === "ground") ev(t + 1, "gong", { vel: 0.35 });
      if (name === "peak") { ev(t, "gong", { roll: Math.min(16, (end - t) * 0.45), vel: 0.75 }); ev(t + Math.min(16, (end - t) * 0.45), "chimes", { n: 7, vel: 0.7 }); }
      let phrase = 0;
      while (t + B * 0.5 < end) {
        const chord = CH[name === "return" ? (ci % 2 ? "I" : "IV") : prog[ci % prog.length]], dur = Math.min(B * 4, end - t);
        if (name !== "arrive") {
          // the chord: two bowls sung together, softer in the return
          chord.sing.forEach((bi, j) => ev(t + j * 1.5, "bowl", [bi, { sing: true, swell: 6, hold: Math.max(2, dur - 8), vel: (name === "peak" ? 0.55 : name === "return" ? 0.3 : 0.42) * (j ? 0.8 : 1) }]));
          if (name === "flow" || name === "peak") ev(t, "chimes", { n: 3 + Math.floor(R() * 3), vel: 0.4 });
        }
        // melody: one short phrase per breath, resting every 4th breath; it leans toward the chord tones
        for (let b = 0; b < 4 && t + b * B < end; b++) {
          const bt = t + b * B; phrase++;
          if (name === "arrive" && b < 1) continue;
          if (b === 3 && name !== "peak") continue;
          const m = MOT[Math.floor(R() * MOT.length)], target = chord.tones[Math.floor(R() * chord.tones.length)];
          let cur = Math.abs(last - target) > 3 ? target : last;
          const gap = name === "peak" ? 1.6 : name === "return" ? 3 : 2.2;
          m.forEach((d, j) => { cur = step(target, d); const vel = (name === "return" ? 0.3 : 0.45) * (j === 0 ? 1 : j === m.length - 1 ? 0.75 : 0.88) * (0.85 + 0.3 * R()); ev(bt + 0.4 + j * gap + (R() - 0.5) * 0.25, "bowl", [cur, { vel }]); });
          last = cur;
          if (name === "peak" && R() < 0.5) ev(bt + 4, "bowl", [step(cur, 2), { vel: 0.35, oct: 2 }]);
        }
        t += dur; ci++;
      }
      t = end;
    }
    E.sort((a, b) => a.t - b.t);
    return E;
  }
  let play = function (S, e, t0) {
    if (e.k === "damp") { (S.ring || []).forEach((r) => { if (e.a === -1 || r.i === e.a) if (r.t < t0 + e.t) r.gains.forEach((g) => { try { g.gain.cancelScheduledValues(t0 + e.t); g.gain.setTargetAtTime(0, t0 + e.t, 0.25); } catch (x) {} }); }); return; }
    const t = t0 + e.t;
    if (e.k === "bowl") bowl(S, e.a[0], t, e.a[1]);
    else if (e.k === "gong") gong(S, t, e.a);
    else if (e.k === "rain") rain(S, t, e.a);
    else if (e.k === "chimes") { const R = rng((e.t * 13) | 0), n = e.a.n || 4; let tt = t; for (let j = 0; j < n; j++) { chime(S, Math.floor(R() * CHIME.length), tt, (e.a.vel || 0.5) * (0.6 + 0.4 * R())); tt += 0.12 + R() * 0.45; } }
  };
  function render(ctx, out, events, t0) { const S = bus(ctx, out); events.forEach((e) => play(S, e, t0 || 0)); return S; }
  function live(ctx, out, seed, minutes, onEnd) {
    const S = bus(ctx, out), E = compose(seed, minutes), t0 = ctx.currentTime + 0.3; let i = 0, done = false;
    const tick = () => { if (done) return; const now = ctx.currentTime - t0; while (i < E.length && E[i].t < now + 3) play(S, E[i++], t0); if (i >= E.length && now > (minutes || 4.5) * 60) { done = true; onEnd && onEnd(); } };
    const id = setInterval(tick, 500); tick();
    return { stop() { done = true; clearInterval(id); try { S.in.disconnect(); } catch (e) {} }, get elapsed() { return ctx.currentTime - t0; }, events: E };
  }
  /* ---------- frame drum: the deep hand drum of sound healing — DUM (open, centre) and dum (softer, near the rim) ---------- */
  function drum(S, t, o) {
    o = o || {}; const c = S.ctx, v = o.vel == null ? 0.6 : o.vel, f0 = o.f || 62, soft = !!o.soft, out = S.panned(0.05);
    [[1, 1, soft ? 0.35 : 0.7], [1.59, 0.35, 0.3], [2.14, 0.16, 0.18]].forEach(([r, lv, dk]) => {
      const os = c.createOscillator(), g = c.createGain(); os.frequency.setValueAtTime(f0 * r * 1.55, t); os.frequency.exponentialRampToValueAtTime(f0 * r, t + 0.07);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(v * lv * 0.5, t + 0.004); g.gain.setTargetAtTime(0, t + 0.004, dk / 4); os.connect(g); g.connect(out); os.start(t); os.stop(t + dk * 2 + 0.2);
    });
    const sr = c.sampleRate, len = (sr * 0.08) | 0, b = c.createBuffer(1, len, sr), d = b.getChannelData(0), R = rng((t * 977) | 0);
    for (let j = 0; j < len; j++) d[j] = (R() * 2 - 1) * Math.exp(-j / (sr * 0.012));
    const n = c.createBufferSource(); n.buffer = b; const lp = c.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = soft ? 900 : 1500; const g = c.createGain(); g.gain.value = v * 0.18;
    n.connect(lp); lp.connect(g); g.connect(out); n.start(t);
  }
  /* ---------- ocean drum / shaker: a soft "shhh" ---------- */
  function shaker(S, t, v, dur) {
    const c = S.ctx, sr = c.sampleRate, len = (sr * (dur || 0.35)) | 0, b = c.createBuffer(1, len, sr), d = b.getChannelData(0), R = rng((t * 333) | 0);
    for (let j = 0; j < len; j++) { const x = j / len; d[j] = (R() * 2 - 1) * Math.sin(Math.PI * Math.pow(x, 0.6)) ** 2; }
    const n = c.createBufferSource(); n.buffer = b; const bp = c.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 5200; bp.Q.value = 0.8; const g = c.createGain(); g.gain.value = (v || 0.3) * 0.09;
    n.connect(bp); bp.connect(g); g.connect(S.panned(-0.3)); n.start(t);
  }

  /* ---------- VERSION 2: a song made of bowls ----------
     60 BPM, 4/4. Same bowl sound as Travis's set (shimmer, overtones, ring), tuned true to A=440, plus B and E# bowls.
     Roles: deep bowls = bass line (struck on each chord, sung underneath); mid bowls sung = the chord;
     small bowls struck and hand-damped = the melody (a hook that comes back, A A' B A'' form);
     frame drum = heartbeat; chimes = sparkle on chord changes; gong = the swell into the peak; rain maker = the doors. */
  const mhz = (m) => 440 * Math.pow(2, (m - 69) / 12);
  // each pitch borrows the sound of the nearest of Travis's bowls (same note name where the set has it)
  const TIMBRE = (m) => { const pc = ((m % 12) + 12) % 12, hi = m >= 66; return ({ 6: hi ? 5 : 0, 8: hi ? 6 : 1, 10: 2, 11: 2, 1: 3, 3: 4, 5: 4 })[pc] ?? 3; };
  const N = { "F#": 6, "G#": 8, "A#": 10, B: 11, "C#": 1, "D#": 3, "E#": 5 };
  const nm = (s) => { const m = s.match(/^([A-G]#?)(\d)$/); return N[m[1]] + 12 * (+m[2] + 1); };
  // chords: [bass note, sung chord tones]
  const C2 = { I: ["F#2", ["C#4", "A#3"]], vi: ["D#2", ["A#3", "F#4"]], IV: ["B2", ["D#4", "F#4"]], V: ["C#3", ["G#3", "E#4"]], ii: ["G#2", ["B3", "D#4"]] };
  // the hook, in [note, beats]; "-" = rest
  const HOOK = [[["A#4", 1.5], ["C#5", 0.5], ["D#5", 2], ["C#5", 4]], [["A#4", 2], ["G#4", 1], ["A#4", 1], ["F#4", 4]], [["D#5", 1.5], ["C#5", 0.5], ["B4", 2], ["A#4", 4]], [["G#4", 2], ["A#4", 1], ["B4", 1], ["E#4", 4]]];
  const HOOK2 = [HOOK[0], HOOK[1], [["F#5", 1.5], ["D#5", 0.5], ["C#5", 2], ["A#4", 4]], [["G#4", 1], ["A#4", 1], ["G#4", 2], ["F#4", 4]]];
  const BRIDGE = [[["D#5", 4], ["C#5", 2], ["B4", 2]], [["A#4", 3], ["B4", 1], ["C#5", 4]], [["D#5", 2], ["F#5", 2], ["D#5", 4]], [["C#5", 2], ["B4", 1], ["C#5", 1], ["E#5", 4]]];
  function compose2(seed) {
    const E = [], ev = (t, k, a) => E.push({ t, k, a }), BAR = 4;
    const sec = [
      { n: "intro", bars: 8, ch: ["I", "I", "IV", "IV"], mel: null, dyn: 0.38, drumFrom: 4 },
      { n: "A", bars: 8, ch: ["I", "vi", "IV", "V"], mel: HOOK, dyn: 0.6 },
      { n: "A2", bars: 8, ch: ["I", "vi", "IV", "I"], mel: HOOK2, dyn: 0.72, chimes: true },
      { n: "B", bars: 8, ch: ["IV", "V", "vi", "V"], mel: BRIDGE, dyn: 0.9, chimes: true, busy: true },
      { n: "peak", bars: 8, ch: ["I", "vi", "IV", "V"], mel: HOOK, oct: true, dyn: 1.3, chimes: true, busy: true },
      { n: "outro", bars: 8, ch: ["IV", "I", "IV", "I"], mel: [[["A#4", 1.5], ["C#5", 0.5], ["D#5", 2], ["C#5", 4]], [["A#4", 2], ["G#4", 2], ["F#4", 4]], [["-", 8]], [["F#4", 8]]], dyn: 0.45, fade: true },
    ];
    let t = 1.5;
    ev(0, "rain", { dur: 7, vel: 0.5 });
    sec.forEach((S, si) => {
      const t0 = t;
      if (S.n === "B") ev(t0 - 6, "rain", { dur: 6, vel: 0.35 });
      if (S.n === "peak") { ev(t0 - 10, "gong", { roll: 10, vel: 0.8 }); }
      if (S.n === "A") ev(t0, "gong", { vel: 0.3 });
      if (S.n === "outro") ev(t0 + 16, "rain", { dur: 8, vel: 0.4 });
      // harmony + bass: one chord every 2 bars
      S.ch.forEach((cn, ci) => {
        const ct = t0 + ci * 2 * BAR, [bass, tones] = C2[cn], fade = S.fade ? 1 - ci / 5 : 1, d = S.dyn * fade;
        ev(ct, "bowlf", [nm(bass), { vel: 0.55 * d, t60: 22, damp: 2 * BAR - 0.3, dampT: 1.2 }]);
        ev(ct, "bowlf", [nm(bass) + 12, { sing: true, swell: 2.5, hold: 2 * BAR - 3.5, vel: 0.42 * d, damp: 0.1, dampT: 1.4 }]);
        tones.forEach((tn, j) => ev(ct + 0.25 + j * 0.35, "bowlf", [nm(tn), { sing: true, swell: 2.5, hold: 2 * BAR - 3.8, vel: 0.3 * d, damp: 0.1, dampT: 1.6 }]));
        if (S.chimes) ev(ct + 0.05, "chimes", { n: S.n === "peak" ? 5 : 3, vel: 0.35 * d });
      });
      // melody: each phrase is 2 bars
      if (S.mel) S.mel.forEach((ph, pi) => {
        let bt = t0 + pi * 2 * BAR;
        ph.forEach(([note, beats]) => {
          if (note !== "-") { const m = nm(note), d = S.dyn * (S.fade ? 0.75 : 1); ev(bt, "bowlf", [m, { vel: 0.62 * d, damp: Math.max(0.8, beats - 0.15), dampT: 0.5, t60: 18 }]); if (S.oct) ev(bt, "bowlf", [m + 12, { vel: 0.3 * d, damp: Math.max(0.8, beats - 0.15), dampT: 0.4, t60: 12 }]); }
          bt += beats;
        });
      });
      // heartbeat: DUM-dum on beats 1 and 3; busier sections add the ocean drum on 2 and 4
      for (let b = 0; b < S.bars; b++) {
        if (S.drumFrom != null && b < S.drumFrom) continue;
        const bt = t0 + b * BAR, d = S.dyn * (S.fade ? Math.max(0, 1 - b / S.bars) : 1);
        [0, 2].forEach((beat, j) => { ev(bt + beat, "drum", { vel: (j ? 0.45 : 0.6) * d }); ev(bt + beat + 0.33, "drum", { vel: 0.3 * d, soft: true }); });
        if (S.busy) [1, 3].forEach((beat) => ev(bt + beat, "shaker", { vel: 0.4 * d }));
        if (S.n === "peak" && b % 2 === 1) ev(bt + 3.5, "drum", { vel: 0.3 * d, soft: true });
      }
      t = t0 + S.bars * BAR;
    });
    ev(t, "bowlf", [nm("F#2"), { vel: 0.35, t60: 30 }]); ev(t + 0.4, "bowlf", [nm("F#4"), { vel: 0.3, t60: 30 }]); ev(t + 2, "chimes", { n: 3, vel: 0.3 });
    E.sort((a, b) => a.t - b.t); E.total = t + 14; return E;
  }
  const _play1 = play;
  play = function (S, e, t0) {
    const t = t0 + e.t;
    if (e.k === "bowlf") { const m = e.a[0]; bowl(S, TIMBRE(m), t, Object.assign({ f: mhz(m) }, e.a[1])); }
    else if (e.k === "drum") drum(S, t, e.a);
    else if (e.k === "shaker") shaker(S, t, e.a.vel);
    else _play1(S, e, t0);
  };
  /* ---------- VERSION 3: what ONE person can play live, two hands, on the exact 7-bowl set as it is tuned ----------
     Chords use only the pairs that are in tune on this set: G#3+F#4, C#4+D#4, F#3+G#4, A#3+F#4.
     Melody notes over each chord are only ones that agree with both bowls of that chord.
     The pulse is the left hand softly re-striking the chord's low bowl every 4 seconds (no drum needed).
     Every event says which hand plays it and how long that hand is busy, and solo3Check() proves no hand is in two places. */
  const P = { gf: [1, 5], cd: [3, 4], fg: [0, 6], af: [2, 5] }; // the in-tune pairs
  const OK = { gf: [4, 3, 2], cd: [5, 1], fg: [2], af: [1, 4] }; // melody bowls that agree with each pair
  const NM = { "F#3": 0, "G#3": 1, "A#3": 2, "C#4": 3, "D#4": 4, "F#4": 5, "G#4": 6 };
  function compose3() {
    const E = [], ev = (t, k, a, h, busy, what) => E.push({ t, k, a, h, busy, what }), BEAT = 1;
    let t = 0;
    // 1. arrive — rain maker with both hands
    ev(t, "rain", { dur: 8, vel: 0.5 }, "LR", 8.5, "tilt the rain maker");
    t = 10;
    // 2. the left hand sings G#3 with the suede mallet; the right hand adds F#4 → the home chord; then a slow melody
    ev(t, "bowl", [1, { sing: true, swell: 6, hold: 16, vel: 0.28 }], "L", 22, "sing G#3 around the rim");
    ev(t + 5, "bowl", [5, { vel: 0.4 }], "R", 0.5, "strike F#4 (home chord)");
    [[12, 4, 0.38], [16, 3, 0.34], [18, 4, 0.36], [22, 2, 0.32]].forEach(([dt, b, v], j, A) => { const nx = A[j + 1] ? A[j + 1][0] - dt : 0, dd = nx - 0.7; ev(t + dt, "bowl", [b, { vel: v, damp: nx >= 1.5 ? dd : 0, dampT: 0.45 }], "R", 0.5, "melody " + Object.keys(NM)[b]); if (nx >= 1.5) ev(t + dt + dd, "damp", b, "R", 0.35, "fingertips on the rim"); });
    t = 34;
    // 3. song section A: chord every 16 s (4 bars of 4), left hand keeps the heartbeat, right hand plays the hook
    const HOOKS = {
      gf: [["D#4", 1], ["C#4", 1], ["D#4", 2], ["A#3", 4], ["-", 2], ["C#4", 2], ["D#4", 4]],
      cd: [["F#4", 2], ["F#4", 1], ["G#3", 1], ["-", 4], ["F#4", 2], ["G#3", 2], ["-", 4]],
      af: [["G#3", 2], ["D#4", 2], ["G#3", 4], ["-", 8]],
      fg: [["A#3", 4], ["-", 4], ["A#3", 2], ["A#3", 2], ["-", 4]],
    };
    function chordBlock(key, t0, dyn, o) {
      o = o || {}; const [lo, hi] = P[key];
      ev(t0, "damp", -1, "LR", 0.5, "palms quiet the last chord");
      ev(t0 + 0.6, "bowl", [lo, { vel: 0.55 * dyn }], "L", 0.5, "strike " + Object.keys(NM)[lo]);
      ev(t0 + 0.6, "bowl", [hi, { vel: 0.5 * dyn }], "R", 0.5, "strike " + Object.keys(NM)[hi] + " (chord)");
      if (o.chimes) ev(t0 + 1.4, "chimes", { n: 3, vel: 0.35 * dyn }, "R", 1.2, "brush the chimes");
      for (let b = 4; b < 16; b += 4) if (!(o.gongAt != null && b >= o.gongAt)) ev(t0 + 0.6 + b, "bowl", [lo, { vel: 0.26 * dyn }], "L", 0.5, "heartbeat: soft tap on " + Object.keys(NM)[lo]);
      if (o.mel !== false) { let bt = t0 + 3; const H = HOOKS[key]; for (const [n, d] of H) { if (bt + d > t0 + 15.6) break; if (n !== "-") { const b = NM[n], dd = d - 0.7; ev(bt, "bowl", [b, { vel: 0.42 * dyn * (o.melUp || 1), damp: d >= 1.5 ? dd : 0, dampT: 0.45 }], "R", 0.5, "melody " + n); if (d >= 1.5) ev(bt + dd, "damp", b, "R", 0.35, "fingertips on the rim"); } bt += d; } }
      if (o.gongAt != null) ev(t0 + 0.6 + o.gongAt, "gong", { roll: 16 - o.gongAt - 1, vel: 0.7 }, "L", 16 - o.gongAt - 1.3, "roll the gong mallet — the swell");
    }
    const A = [["gf", 0.5], ["cd", 0.52], ["gf", 0.56], ["af", 0.6]];
    A.forEach(([k, d], i) => chordBlock(k, t + i * 16, d, { chimes: i === 1 || i === 3 })); t += 64;
    // 4. bridge: the wide chord, the brighter cluster, building to the gong
    [["fg", 0.75, { chimes: true }], ["af", 0.82, {}], ["cd", 0.9, { chimes: true }], ["gf", 0.95, { gongAt: 6 }]].forEach(([k, d, o], i) => chordBlock(k, t + i * 16, d, o)); t += 64;
    // 5. peak: the home chord big, the hook louder, chimes on every change
    [["gf", 1.7], ["cd", 1.6], ["gf", 1.45], ["af", 1.15]].forEach(([k, d], i) => chordBlock(k, t + i * 16, d, { chimes: true, melUp: 1.1 })); t += 64;
    // 6. return home and rest: one soft home chord, last melody, rain maker, silence
    ev(t, "damp", -1, "LR", 0.5, "palms quiet the last chord");
    ev(t + 0.6, "bowl", [1, { vel: 0.35 }], "L", 0.5, "strike G#3"); ev(t + 0.6, "bowl", [5, { vel: 0.32 }], "R", 0.5, "strike F#4 (home)");
    ev(t + 4, "bowl", [4, { vel: 0.3, damp: 3.5 }], "R", 0.5, "melody D#4"); ev(t + 7.5, "damp", 4, "R", 0.4, "fingertips on the rim");
    ev(t + 8.5, "bowl", [3, { vel: 0.28 }], "R", 0.5, "last note C#4 — let it ring");
    ev(t + 14, "rain", { dur: 8, vel: 0.35 }, "LR", 8.5, "tilt the rain maker");
    E.sort((a, b) => a.t - b.t); E.total = t + 36; return E;
  }
  // proves the score is playable: one hand, one job at a time, with time to move between bowls
  function solo3Check(E) {
    const probs = [], last = { L: null, R: null };
    E.forEach((e) => { for (const h of e.h.split("")) { const p = last[h]; if (p && e.t < p.t + p.busy + (p.what !== e.what ? 0.05 : 0) - 1e-6) probs.push(`${h} hand: "${e.what}" at ${e.t.toFixed(2)}s overlaps "${p.what}" (busy until ${(p.t + p.busy).toFixed(2)}s)`); last[h] = e; } });
    return probs;
  }
  const API = { BOWLS, compose, compose2, compose3, solo3Check, render, live, bus, bowl, chime, gong, rain, drum, shaker };
  (typeof window !== "undefined" ? window : globalThis).SoundBath = API;
})();
