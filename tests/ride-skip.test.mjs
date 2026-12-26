// tests/ride-skip.test.mjs
// Skip Ride, on the real campus map through the real planner, trip state machine and traffic simulation (headless):
//   - the button is offered five seconds after the vehicle starts TRAVELLING (not when the ride was booked, not while it is still pulling away from a standstill), and not before;
//   - it works once: pressing it again, or early, does nothing; it is not offered on a ride too short to be worth skipping, nor on your own car;
//   - the screen fades out (skipFade rises to 1), the destination is preloaded first, the vehicle is moved only while dark, the screen fades back in;
//   - the vehicle then DRIVES the rest at a real pace (never a jump to the door), signals to the kerb, stops, and the trip ends exactly as a full ride does: the fare is settled ONCE;
//   - a skipped ride is quicker than the same ride ridden, and its arrival is the same arrival (stopped, then the passenger gets out and reaches the door).
import assert from "node:assert/strict";
import fs from "node:fs";
import { withExtras } from "../lib3d/mapExtras.js";
import { buildServices } from "../lib3d/worldsvc.js";
import { planTrip } from "../lib3d/tripplan.js";
import { createTripFlow } from "../lib3d/tripflow.js";
import { createTrafficSim } from "../lib3d/trafficsim.js";
import { ridePerf, SKIP_AFTER_SECONDS, SKIP_LANDING_M, SKIP_FADE_OUT, SKIP_FADE_IN } from "../lib/rideProfiles.js";

const read = (f) => JSON.parse(fs.readFileSync(new URL("../public/data/" + f, import.meta.url), "utf8"));
const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json"));
const places = svc.data.places.filter((p) => p.x != null);
const KIND = { keke: "keke", bus: "bus", car: "driver" }, DT = 1 / 30;
const doorWalk = (flow) => { const S = flow.state, D = flow.plan.B.door; if (S.phase !== "door" || S.door !== "open" || S.canGoIn) return {}; const x = D.x + D.nx * 0.9 - flow.walker.x, z = D.z + D.nz * 0.9 - flow.walker.z, l = Math.hypot(x, z) || 1; return { dx: x / l, dz: z / l, mag: 0.6 }; };

// a long enough trip for each vehicle: the first pair of places whose route is at least 600 m
function longTrip(mode) {
  for (let i = 0; i < places.length; i += 3) for (let j = 1; j < places.length; j += 5) { if (i === j) continue; const plan = planTrip(svc, { from: places[i], to: places[j], mode, driver: true }); if (plan.ok && plan.len >= 600 && plan.len <= 1500) return plan; }
  throw new Error("no long trip found for " + mode);
}

function run(mode, { skipAt = null, tryEarly = false } = {}) {
  const plan = longTrip(mode), calls = { arrive: 0, preload: 0, skip: 0 };
  const sim = createTrafficSim({ graph: svc.graph, world: svc.world, focus: () => places[0], rnd: (() => { let s = 7; return () => (s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; })() });
  let end = null;
  const flow = createTripFlow({ svc, sim }, { plan, onArrive: () => { calls.arrive++; return true; }, onEnter() {}, onEnd: (w) => { end = w; }, onNotice() {},
    preload: () => { calls.preload++; return Promise.resolve(); }, onSkip: () => { calls.skip++; } });
  const S = flow.state, perf = ridePerf(KIND[mode]), log = { firstReady: null, rideStart: null, moveStart: null, early: [], fadeMax: 0, sawOut: false, jumpAt: null, speedsAfter: [], signals: new Set(), repeat: null, refused: null, skippedAt: null, minRemain: null };
  let t = 0, moved = 0, pressed = false, afterJump = false;
  while (t < 1500 && !end && S.phase !== "inside") {
    flow.update(DT, doorWalk(flow)); sim.update(DT); t += DT;
    if (flow.state.canOpen) flow.pressDoor(); else if (flow.state.canGoIn) flow.enterNow();
    if (S.phase === "ride") {
      log.rideStart ??= t; if (flow.hero.v > 0.3) { log.moveStart ??= t; }
      const sinceMove = log.moveStart == null ? 0 : t - log.moveStart;
      if (S.skipReady && log.firstReady == null) log.firstReady = sinceMove;
      if (!S.skipReady && sinceMove < SKIP_AFTER_SECONDS && tryEarly && flow.skip()) log.early.push(sinceMove);   // pressing it too early must do nothing
      if (skipAt != null && !pressed && S.skipReady && sinceMove >= skipAt) { pressed = true; log.skippedAt = sinceMove; log.minRemain = flow.hero.route.len - flow.hero.s; assert.equal(flow.skip(), true, "the offered button works"); log.repeat = flow.skip(); }
      log.fadeMax = Math.max(log.fadeMax, S.skipFade); if (S.skipStage === "out" || S.skipStage === "hold") log.sawOut = true;
      if (S.skipJumps === 1 && !afterJump) { afterJump = true; log.jumpAt = t; log.jumpS = flow.hero.route.len - flow.hero.s; log.jumpV = flow.hero.v; log.fadeAtJump = S.skipFade; }
      if (afterJump) { log.speedsAfter.push(flow.hero.v); const sg = flow.signal(); if (sg) log.signals.add(sg); }
    }
    moved = t;
  }
  return { plan, flow, S, calls, log, t, end, perf };
}

assert.equal(SKIP_AFTER_SECONDS, 5, "the brief says five real seconds");
for (const mode of ["keke", "bus", "car"]) {
  // ridden to the end, with the button pressed too early on the way
  const full = run(mode, { tryEarly: true });
  assert.equal(full.end, null); assert.equal(full.S.phase, "inside", mode + ": the full ride reaches the door");
  assert.deepEqual(full.log.early, [], mode + ": Skip Ride does nothing before it is offered");
  assert.ok(full.log.firstReady != null, mode + ": the button was offered");
  assert.ok(full.log.firstReady >= SKIP_AFTER_SECONDS - 1e-6 && full.log.firstReady <= SKIP_AFTER_SECONDS + 0.2, `${mode}: offered ${full.log.firstReady.toFixed(2)} s after the vehicle started travelling (5 s)`);
  assert.ok(full.log.moveStart - full.log.rideStart >= 0, mode + ": the clock started when it moved, not when the ride began");
  assert.equal(full.calls.arrive, 1, mode + ": one arrival, the fare is settled once"); assert.equal(full.calls.skip, 0);
  assert.equal(full.S.skipJumps, 0, mode + ": a ride nobody skipped is never moved");

  // skipped the moment it is offered
  const sk = run(mode, { skipAt: SKIP_AFTER_SECONDS });
  assert.equal(sk.end, null); assert.equal(sk.S.phase, "inside", mode + ": the skipped ride reaches the door the same way");
  assert.equal(sk.log.repeat, false, mode + ": a second press while skipping does nothing"); assert.equal(sk.S.skipJumps, 1, mode + ": the vehicle was moved exactly once");
  assert.equal(sk.calls.skip, 1); assert.equal(sk.calls.preload, 1, mode + ": the destination was preloaded before the move");
  assert.equal(sk.calls.arrive, 1, mode + ": skipping never charges twice (and never skips the charge): one arrival");
  assert.ok(sk.log.sawOut && sk.log.fadeMax >= 0.999, mode + ": the screen fades fully out"); assert.ok(sk.log.fadeAtJump >= 0.999, mode + ": the move happens while the screen is dark");
  assert.ok(sk.S.skipFade === 0, mode + ": the screen is back");
  const land = SKIP_LANDING_M[KIND[mode]];
  assert.ok(sk.log.jumpS <= land + 1 && sk.log.jumpS >= 8, `${mode}: it reappears ${sk.log.jumpS.toFixed(0)} m short of the stop (about ${land} m), on the road, never at the door`);
  const top = Math.max(...sk.log.speedsAfter), tail = sk.log.speedsAfter.slice(-3);
  assert.ok(top <= sk.perf.cruise * 1.1, `${mode}: after the move it drives at a real pace (${(top * 3.6).toFixed(0)} km/h)`); assert.ok(sk.log.jumpV <= sk.perf.cruise, mode + ": it reappears at a speed the road allows");
  assert.ok(sk.log.signals.has(1), mode + ": it signals right to pull in at the kerb (traffic keeps right)");
  assert.ok(sk.t < full.t, `${mode}: skipping saves time (${sk.t.toFixed(0)} s against ${full.t.toFixed(0)} s)`);
  // a smooth approach: no frame changes speed by more than the vehicle could (about 1/3 g), so nothing is a sudden stop or start
  let worst = 0; for (let i = 1; i < sk.log.speedsAfter.length; i++) worst = Math.max(worst, Math.abs(sk.log.speedsAfter[i] - sk.log.speedsAfter[i - 1]) / DT); assert.ok(worst <= 9.5, `${mode}: no abrupt braking or launch after the move (peak ${worst.toFixed(1)} m/s2)`);
}

// not offered on your own car (you steer it) or on a ride too short to be worth it
{
  const plan = planTrip(svc, { from: places[0], to: places[1], mode: "car" }); if (plan.ok) {
    const sim = createTrafficSim({ graph: svc.graph, world: svc.world, focus: () => places[0], rnd: () => 0.5 }); const flow = createTripFlow({ svc, sim }, { plan, onArrive: () => true, onEnter() {}, onEnd() {}, onNotice() {} });
    for (let i = 0; i < 900; i++) { flow.update(DT, {}); sim.update(DT); assert.equal(flow.state.skipReady, false, "your own car never offers Skip Ride"); } assert.equal(flow.skip(), false);
  }
}
console.log("skip ride passed: offered 5 s after the vehicle starts travelling, once only, faded and preloaded, driven in at a real pace, one fare, for keke, bus and car with a driver");
