// tests/home-indoor-audio-walls.test.mjs
// Sound zoning (isolation, footsteps, the indoor sound module) and the rooms' walls (collision for every partition, every doorway open), headless.
import fs from "node:fs";
import assert from "node:assert/strict";
import { register } from "node:module";
register(new URL("./fixtures/room-loader.mjs", import.meta.url));
const { createIsolation, IN_S, OUT_S } = await import("../lib/audio/isolation.js");
const { createStepper, STRIDE } = await import("../lib/audio/stepper.js");
const { createHomeAudio, STEP_VOICE, LOOPS } = await import("../lib/audio/homeAudio.js");
const { tierOf, finishFor, stepSoundAt, STEP_SOUNDS } = await import("../lib/homeFinish.js");
const R = await import("../lib/room.js");
const { layoutOf, zoneAt, wallRuns } = await import("../lib/layouts.js");
let n = 0; const ok = (name, cond, extra = "") => { assert.ok(cond, `${name} ${extra}`); n++; };

// ---- 1. isolation: location state, not routes ----
{ const a = createIsolation(); a.set(true); ok("a page opened while standing inside is sealed at once (no first moment of street noise)", a.k === 1 && a.outdoor === 0 && a.settledIn);
  const b = createIsolation(); b.set(false); ok("opened outdoors: full outdoor sound", b.outdoor === 1 && !b.settledIn);
  b.set(true); let t = 0; while (!b.settledIn && t < 5) { b.step(1 / 60); t += 1 / 60; } ok(`stepping in seals within ${IN_S}s`, t <= IN_S + 0.05 && b.outdoor === 0, String(t));
  b.set(false); b.step(0.1); ok("stepping out starts a swell, not a jump", b.outdoor > 0 && b.outdoor < 0.5, String(b.outdoor)); t = 0; while (b.k > 0 && t < 5) { b.step(1 / 60); t += 1 / 60; }
  ok(`and is fully back within ${OUT_S}s`, t <= OUT_S + 0.05 && b.outdoor === 1, String(t));
  let mono = true, last = 0; const c = createIsolation(); c.set(false); c.set(true); for (let i = 0; i < 40; i++) { c.step(1 / 60); if (c.outdoor > last + 1e-9 && i) mono = false; last = c.outdoor; } ok("the outdoor level only falls while going in", mono);
  const d = createIsolation(); d.set(true); for (let i = 0; i < 1000; i++) { d.set(true); d.step(1 / 60); } ok("repeated frames inside stay sealed", d.outdoor === 0);
}
// ---- 2. footsteps: only for ground really covered ----
{ const s = createStepper(); ok("no steps standing still", s.update(0).length === 0 && s.update(0.0005).length === 0);
  let c = 0; for (let i = 0; i < 100; i++) c += s.update(0.78 / 10).length; ok(`walking 7.8 m gives 10 steps (${c})`, c === 10);
  const r = createStepper(); let rc = 0; for (let i = 0; i < 100; i++) rc += r.update(0.115, { run: true }).length; ok(`running 11.5 m gives 10 steps (${rc})`, rc === 10);
  ok("a teleport (a huge jump) is not a walk", createStepper().update(30).length === 0);
  const f = createStepper(), feet = []; for (let i = 0; i < 6; i++) f.update(STRIDE.walk).forEach((x) => feet.push(x.foot)); ok("feet alternate", feet.every((v, i) => !i || v !== feet[i - 1]));
}
// ---- 3. the indoor sound module on a fake audio context: nothing outlives dispose ----
{ let created = 0, connected = 0; const node = () => { created++; const o = { connect(x) { connected++; return x; }, disconnect() { connected = Math.max(0, connected - 1); }, start() {}, stop() {}, gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} }, frequency: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {}, setTargetAtTime() {} }, Q: { value: 0 }, pan: { value: 0 }, playbackRate: { value: 1 } }; return o; };
  const ctx = { currentTime: 0, sampleRate: 8000, createBuffer: () => ({ getChannelData: () => new Float32Array(8) }), createBufferSource: () => node(), createBiquadFilter: () => node(), createGain: () => node(), createOscillator: () => node(), createStereoPanner: () => node() };
  const timers = []; const realSet = globalThis.setTimeout, realInt = globalThis.setInterval; // run timers by hand
  const A = createHomeAudio(ctx, node(), () => 1);
  for (const f of Object.keys(STEP_VOICE)) A.footstep(f, false, 0); A.footstep("tile", true, 1); A.door("open"); A.door("front-close");
  ok("steps and doors make nodes", A.live > 0);
  for (const id of ["tv", "cook", "shower", "wash", "eat", "toilet"]) { A.activity(id); ok(`${id} starts what it should`, A.looping === id); } A.activity(null); ok("no activity, no loop", A.looping === null);
  ok("every footstep voice is one of the known floors", Object.keys(STEP_VOICE).every((k) => STEP_SOUNDS.includes(k)) && STEP_SOUNDS.every((k) => k in STEP_VOICE));
  A.dispose(); ok("dispose empties everything", A.live === 0); A.footstep("tile"); A.activity("tv"); ok("a disposed module makes no new sound", A.live === 0 && A.looping === null);
  ok("only activities with a sound have a loop", Object.keys(LOOPS).every((k) => LOOPS[k] === null || typeof LOOPS[k] === "string"));
}
// ---- 4. floors: finish by room, footsteps match ----
{ ok("tier follows the accommodation", tierOf("Awo") === "basic" && tierOf("Ojaja") === "standard" && tierOf("4-Bedroom House") === "premium");
  for (const h of ["Awo", "Ojaja", "Off-campus", "1-Bedroom Flat", "2-Bedroom Flat", "3-Bedroom House", "4-Bedroom House"]) {
    const room = R.roomFor(h, "p"), L = layoutOf(room);
    for (const k of ["bed", "living", "kitchen", "passage", "bath", "toilet"]) { const f = finishFor(tierOf(h), k); ok(`${h}/${k} has a finish with a footstep sound`, f && STEP_SOUNDS.includes(f.step) && f.size > 0); }
    if (L) { for (let j = 0; j < room.d; j++) for (let i = 0; i < room.w; i++) { const k = zoneAt(L, i, j).kind; if (k === "bath" || k === "toilet") ok(`${h}: ${k} floor is non-slip tile and sounds like tile`, stepSoundAt(room, [], i, j) === "tile" && finishFor(tierOf(h), k).nonSlip); } }
  }
  const o = R.roomFor("Ojaja", "p"); ok("a rug muffles the footstep", stepSoundAt(o, [{ key: "rug", x: 2, z: 2, placed: true }], 2.5, 2.5) === "rug" && stepSoundAt(o, [], 2.5, 2.5) !== "rug");
  ok("the doorstep outside is stone", stepSoundAt(o, [], -1, 3) === "stone");
  ok("premium bedrooms are wood, premium wet rooms tile", finishFor("premium", "bed").step === "wood" && finishFor("premium", "bath").step === "tile");
}
// ---- 5. the walls between the rooms stop a person, and every doorway is open ----
{ const read = (f) => JSON.parse(fs.readFileSync(new URL(`../public/data/${f}`, import.meta.url), "utf8"));
  const { withExtras } = await import("../lib3d/mapExtras.js"), { buildServices } = await import("../lib3d/worldsvc.js"), { homeLot } = await import("../lib3d/homeLot.js"), { homeSite, addSiteCollision, removeSiteCollision } = await import("../lib3d/homeSite.js"), { HOME_PLACE } = await import("../lib/travel.js"), { WALK_R } = await import("../lib3d/walker.js");
  const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json")), places = svc.data.places;
  for (const h of ["Off-campus", "1-Bedroom Flat", "2-Bedroom Flat", "3-Bedroom House", "4-Bedroom House", "Ojaja"]) {
    const room = R.roomFor(h, "p"), L = layoutOf(room), place = places.find((p) => p.id === (HOME_PLACE[h] ?? "senate")), lot = homeLot(svc, room, place, "w"), site = homeSite(room, [], [], lot, { interior: true });
    removeSiteCollision(svc.world); addSiteCollision(svc.world, site);
    const at = (i, j) => site.F.toWorld(i + 0.5, j + 0.5); let walls = 0, doors = 0;
    for (let j = 0; j < L.d; j++) for (let i = 0; i < L.w; i++) for (const [di, dj] of [[1, 0], [0, 1]]) {
      const a = zoneAt(L, i, j), b = zoneAt(L, i + di, j + dj); if (!a || !b || a.id === b.id || a.open || b.open) continue;
      const [ax, az] = at(i, j), [bx, bz] = at(i + di, j + dj), clear = svc.world.segmentClear(ax, az, bx, bz, WALK_R, { bodies: false }), isDoor = L.doorKeys.has(`${i},${j}|${i + di},${j + dj}`);
      if (isDoor) { doors++; ok(`${h}: the doorway ${a.name} <-> ${b.name} at ${i},${j} is open to walk through`, clear); } else { walls++; ok(`${h}: the wall between ${a.name} and ${b.name} at ${i},${j} cannot be walked through`, !clear); }
    }
    ok(`${h}: has walls and doors`, (L.zones.length < 2 || walls > 0) && doors === L.doors.length, `${walls} walls, ${doors}/${L.doors.length} doors`);
    ok(`${h}: wall runs match the plan`, wallRuns(L).doors.length === L.doors.length);
    removeSiteCollision(svc.world);
  }
}
console.log(`${n} checks passed`);
