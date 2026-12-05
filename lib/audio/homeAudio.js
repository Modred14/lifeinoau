// lib/audio/homeAudio.js
// The sounds that belong INSIDE a house, all made live (no files): footsteps by floor material, door sounds, and the loops of home activities (television, cooking, shower, taps, cutlery, flush).
// There is no background bed at all: a quiet house is quiet. Everything routes through ONE bus, which tripAudio fades to nothing outdoors, and dispose() stops and disconnects every node.
import { noiseSource, startNoise } from "./spatial.js";

const rnd = (a, b) => a + Math.random() * (b - a);
/** Per floor: [highpass Hz, bandpass Hz, Q, level, length s, thump Hz (0 = none)]. Tile clicks, wood knocks, stone is a soft tick, concrete scuffs, a rug muffles. */
export const STEP_VOICE = {
  tile: [900, 3200, 1.1, 0.5, 0.045, 0], wood: [120, 700, 0.9, 0.55, 0.07, 150], stone: [500, 2000, 0.8, 0.42, 0.06, 0], concrete: [300, 1400, 0.6, 0.38, 0.06, 0], rug: [60, 420, 0.5, 0.22, 0.08, 0],
};
/** Which activities make a continuous sound while they are being done. */
export const LOOPS = { tv: "tv", cook: "cook", shower: "water", bathe: "water", wash: "tap", brush: "tap", eat: "cutlery", toilet: null };
export const FLUSH_AFTER = new Set(["toilet"]);

export function createHomeAudio(ctx, dest, level = () => 1) {
  const bus = ctx.createGain(); bus.gain.value = 0; bus.connect(dest);
  const timers = new Set(), live = new Set(); let loop = null, disposed = false, maxLive = 8;
  const mk = (n) => { live.add(n); return n; };
  const burst = (fn) => { if (disposed || live.size > 40) return; fn(); };
  const lifetime = (nodes, ms) => { const t = setTimeout(() => { timers.delete(t); for (const n of nodes) { try { n.disconnect(); } catch { /* gone */ } live.delete(n); } }, ms); timers.add(t); };

  function noiseHit({ hp, bp, q, g, len, thump, at = 0, pan = 0 }) {
    const t = ctx.currentTime + 0.005 + at, s = mk(ctx.createBufferSource()), f = mk(ctx.createBiquadFilter()), h = mk(ctx.createBiquadFilter()), e = mk(ctx.createGain()), nodes = [s, f, h, e];
    s.buffer = noiseSource(ctx).buffer; f.type = "bandpass"; f.frequency.value = bp * rnd(0.9, 1.1); f.Q.value = q; h.type = "highpass"; h.frequency.value = hp;
    e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(g, t + 0.004); e.gain.exponentialRampToValueAtTime(0.0001, t + len);
    s.connect(h); h.connect(f); f.connect(e);
    if (ctx.createStereoPanner) { const p = mk(ctx.createStereoPanner()); p.pan.value = pan; e.connect(p); p.connect(bus); nodes.push(p); } else e.connect(bus);
    s.start(t, Math.random() * 3.5); s.stop(t + len + 0.05);
    if (thump) { const o = mk(ctx.createOscillator()), oe = mk(ctx.createGain()); o.frequency.setValueAtTime(thump * 1.3, t); o.frequency.exponentialRampToValueAtTime(thump * 0.6, t + 0.08); oe.gain.setValueAtTime(0.0001, t); oe.gain.exponentialRampToValueAtTime(g * 0.7, t + 0.006); oe.gain.exponentialRampToValueAtTime(0.0001, t + 0.1); o.connect(oe); oe.connect(bus); o.start(t); o.stop(t + 0.12); nodes.push(o, oe); }
    lifetime(nodes, (len + 0.25 + at) * 1000);
  }

  /** One footfall. floor: a STEP_VOICE name; run: faster and firmer; foot: 0 / 1 (a little left / right). */
  function footstep(floor = "tile", run = false, foot = 0) {
    burst(() => { const v = STEP_VOICE[floor] ?? STEP_VOICE.tile; noiseHit({ hp: v[0], bp: v[1], q: v[2], g: v[3] * (run ? 1.3 : 1) * rnd(0.8, 1.1), len: v[4] * (run ? 0.85 : 1), thump: v[5], pan: foot ? 0.12 : -0.12 }); });
  }
  /** Doors: "open" a latch click and a soft creak, "close" a thud with the latch, "front-open" / "front-close" the heavier entrance door. */
  function door(kind = "open") {
    burst(() => {
      const heavy = kind.startsWith("front"), closing = kind.endsWith("close");
      if (!closing) { noiseHit({ hp: 1500, bp: 4200, q: 3, g: 0.3, len: 0.03 }); noiseHit({ hp: 200, bp: rnd(500, 800), q: 6, g: 0.12, len: 0.35, at: 0.03 }); }
      else { noiseHit({ hp: 80, bp: heavy ? 180 : 260, q: 1.2, g: heavy ? 0.85 : 0.6, len: 0.16, thump: heavy ? 70 : 90 }); noiseHit({ hp: 1500, bp: 4000, q: 3, g: 0.28, len: 0.03, at: 0.1 }); }
    });
  }

  // ---- activity loops ----
  const stopLoop = (fadeS = 0.4) => {
    if (!loop) return; const l = loop; loop = null; const t = ctx.currentTime;
    l.gain.gain.cancelScheduledValues(t); l.gain.gain.setTargetAtTime(0, t, fadeS / 3); clearInterval(l.tick); timers.delete(l.tick);
    const done = setTimeout(() => { timers.delete(done); for (const n of l.nodes) { try { n.stop?.(); } catch { /* stopped */ } try { n.disconnect(); } catch { /* gone */ } live.delete(n); } }, fadeS * 1000 + 200); timers.add(done);
  };
  function startLoop(kind, id) {
    const g = mk(ctx.createGain()); g.gain.value = 0; g.connect(bus); const nodes = [g], add = (n) => { nodes.push(n); return mk(n); };
    const lp = (f) => { const x = add(ctx.createBiquadFilter()); x.type = "lowpass"; x.frequency.value = f; return x; }, hpf = (f) => { const x = add(ctx.createBiquadFilter()); x.type = "highpass"; x.frequency.value = f; return x; }, bp = (f, q) => { const x = add(ctx.createBiquadFilter()); x.type = "bandpass"; x.frequency.value = f; x.Q.value = q; return x; };
    const src = (rate = 1) => { const s = add(noiseSource(ctx, rate)); startNoise(s); return s; };
    let tick = null, target = 0.2;
    if (kind === "water") { const s = src(1.3), h = hpf(1400), l = lp(7500); s.connect(h); h.connect(l); l.connect(g); target = id === "bathe" ? 0.16 : 0.22; }
    else if (kind === "tap") { const s = src(1.1), h = hpf(1800), l = lp(6500); s.connect(h); h.connect(l); l.connect(g); target = 0.08; }
    else if (kind === "cook") { const s = src(1.6), h = hpf(3500), l = lp(9000), e = add(ctx.createGain()); e.gain.value = 0.7; s.connect(h); h.connect(l); l.connect(e); e.connect(g); target = 0.1; tick = setInterval(() => { if (Math.random() < 0.6) burst(() => noiseHit({ hp: 2500, bp: rnd(3500, 6000), q: 2, g: 0.18, len: 0.02 })); if (Math.random() < 0.12) burst(() => noiseHit({ hp: 800, bp: rnd(1800, 2600), q: 8, g: 0.1, len: 0.18 })); }, 220); } // a pan sizzling, with pops and now and then a spoon on it
    else if (kind === "tv") { // a television in the next seat: speech-like murmur through two formants that wander, and a soft low bed
      const s = src(0.85), f1 = bp(520, 3), f2 = bp(1700, 4), mix = add(ctx.createGain()); mix.gain.value = 1; s.connect(f1); s.connect(f2); f1.connect(mix); f2.connect(mix); mix.connect(g);
      const wob = add(ctx.createOscillator()), wd = add(ctx.createGain()); wob.frequency.value = 3.1; wd.gain.value = 0.5; wob.connect(wd); wd.connect(mix.gain); wob.start(); target = 0.12;
      tick = setInterval(() => { const t = ctx.currentTime; f1.frequency.setTargetAtTime(rnd(350, 900), t, 0.12); f2.frequency.setTargetAtTime(rnd(1100, 2600), t, 0.12); }, 260);
    } else if (kind === "cutlery") { target = 0.001; tick = setInterval(() => { if (Math.random() < 0.5) burst(() => noiseHit({ hp: 2500, bp: rnd(4200, 6200), q: 14, g: 0.16, len: 0.12 })); }, 900); }
    const t = ctx.currentTime; g.gain.setTargetAtTime(target, t, 0.15); if (tick) timers.add(tick);
    loop = { kind, id, gain: g, nodes, tick };
  }
  /** The activity being done now (id of lib/homeActivities.js), or null. Starts the matching loop once, ends it when the activity changes or stops (a toilet flushes). */
  let cur = null;
  function activity(id) {
    if (disposed) return; const want = id && id in LOOPS ? id : null; if (want === cur) return;
    const was = cur; cur = want; stopLoop(); if (was && FLUSH_AFTER.has(was)) flush();
    if (want && LOOPS[want]) startLoop(LOOPS[want], want);
  }
  function flush() { burst(() => { const t = ctx.currentTime + 0.05, s = mk(ctx.createBufferSource()), h = mk(ctx.createBiquadFilter()), l = mk(ctx.createBiquadFilter()), e = mk(ctx.createGain()); s.buffer = noiseSource(ctx).buffer; h.type = "highpass"; h.frequency.value = 300; l.type = "lowpass"; l.frequency.setValueAtTime(2500, t); l.frequency.linearRampToValueAtTime(900, t + 2.4); e.gain.setValueAtTime(0.0001, t); e.gain.exponentialRampToValueAtTime(0.3, t + 0.5); e.gain.setValueAtTime(0.3, t + 1.4); e.gain.exponentialRampToValueAtTime(0.0001, t + 2.6); s.connect(h); h.connect(l); l.connect(e); e.connect(bus); s.start(t, 1); s.stop(t + 2.7); lifetime([s, h, l, e], 3000); }); }

  return {
    footstep, door, activity, flush,
    /** every frame / tick: the bus follows the master volume and is silent whenever there is nobody to hear it. */
    update(on = true) { if (disposed) return; bus.gain.setTargetAtTime(on ? level() : 0, ctx.currentTime, 0.05); },
    get live() { return live.size; },
    get looping() { return cur; },
    dispose() {
      if (disposed) return; disposed = true; for (const t of timers) { clearTimeout(t); clearInterval(t); } timers.clear();
      if (loop) { clearInterval(loop.tick); for (const n of loop.nodes) { try { n.stop?.(); } catch { /* stopped */ } } loop = null; }
      for (const n of live) { try { n.stop?.(); } catch { /* stopped */ } try { n.disconnect(); } catch { /* gone */ } } live.clear(); try { bus.disconnect(); } catch { /* gone */ }
    },
  };
}
