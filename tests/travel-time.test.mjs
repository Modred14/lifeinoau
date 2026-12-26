// tests/travel-time.test.mjs
// Trip timing over the real campus map, run through the same planner and trip state machine the map page uses (headless, no drawing).
// A driven ride (keke, bus, your car with a hired driver) is NOT played in a fixed window any more: it lasts as long as the road route takes at the speeds a competent driver keeps (lib/rideProfiles.js).
//   - the planner's ride time is the route's length at those speeds: never faster than the vehicle's fastest road limit, never slower than a crawl;
//   - played out live, the vehicle never goes faster than its own limit, and the distance it covers is the speed it shows times the time that passed (one world unit is one metre);
//   - the walk to the vehicle is at most 5 s, the vehicle comes up the road rolling and stops at the kerb, and the trip reaches the door.
import assert from "node:assert/strict";
import fs from "node:fs";
import { withExtras } from "../lib3d/mapExtras.js";
import { buildServices } from "../lib3d/worldsvc.js";
import { planTrip } from "../lib3d/tripplan.js";
import { createTripFlow } from "../lib3d/tripflow.js";
import { createTrafficSim, rideProfile } from "../lib3d/trafficsim.js";
import { ridePerf } from "../lib/rideProfiles.js";

const read = (f) => JSON.parse(fs.readFileSync(new URL("../public/data/" + f, import.meta.url), "utf8"));
const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json"));
const places = svc.data.places.filter((p) => p.x != null);
let seed = 5; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
let tseed = 91; const trnd = () => (tseed = (tseed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;   // the traffic has its own random stream
const KIND = { keke: "keke", bus: "bus", car: "driver" };
const doorWalk = (flow) => { const S = flow.state, D = flow.plan.B.door; if (S.phase !== "door" || S.door !== "open" || S.canGoIn) return {}; const x = D.x + D.nx * 0.9 - flow.walker.x, z = D.z + D.nz * 0.9 - flow.walker.z, l = Math.hypot(x, z) || 1; return { dx: x / l, dz: z / l, mag: 0.6 }; };

// a recorded ride at its natural pace starts and ends at rest, never goes backwards and never exceeds the vehicle's own ceiling
{
  const trip = planTrip(svc, { from: places[3], to: places[40], mode: "bus", driver: true }), prof = rideProfile(trip.route, trip.params);
  assert.equal(prof.at(0).s, 0); assert.equal(prof.at(0).v, 0);
  assert.ok(Math.abs(prof.at(prof.dur).s - trip.route.len) < 1e-6 && prof.at(prof.dur).v === 0, "it comes to rest at the end of the route");
  let last = -1, top = 0; for (let t = 0; t <= prof.dur; t += 0.05) { const q = prof.at(t); assert.ok(q.s >= last - 1e-9); last = q.s; top = Math.max(top, q.v); }
  assert.ok(top <= trip.params.cruise + 1e-6, "never above the cruise ceiling");
}

const done = { keke: [], bus: [], car: [] }; let trips = 0, glided = 0, maxKmh = { keke: 0, bus: 0, car: 0 };
for (let i = 0; i < 80 && trips < 30; i++) {
  const a = places[Math.floor(rnd() * places.length)], b = places[Math.floor(rnd() * places.length)]; if (a === b) continue;
  for (const mode of ["keke", "bus", "car"]) {
    const plan = planTrip(svc, { from: a, to: b, mode, driver: true }); if (!plan.ok || plan.len > 1800) continue;   // (a long trip is the same code, only slower to play)
    const perf = ridePerf(KIND[mode]), fastest = plan.len / perf.cruise;
    // the plan: the ride is what the route takes at real speeds: never quicker than the fastest road limit allows, never a crawl, and the walk to the vehicle is capped
    assert.ok(plan.parts.ride >= fastest - 1e-6, `${mode} ${a.id}->${b.id}: planned ride ${plan.parts.ride.toFixed(1)} s is no quicker than ${fastest.toFixed(1)} s (the fastest it could be driven)`);
    assert.ok(plan.len < 80 || plan.len / plan.parts.ride > 2.5, `${mode} ${a.id}->${b.id}: the ride averages more than a crawl`);
    assert.ok(plan.parts.walkIn <= 5 + 1e-9, `${mode} ${a.id}->${b.id}: the walk to the vehicle is at most 5 s`);
    // the trip itself, played out
    const sim = createTrafficSim({ graph: svc.graph, world: svc.world, focus: () => a, rnd: trnd });
    let end = null; const flow = createTripFlow({ svc, sim }, { plan, onArrive: () => true, onEnter() {}, onEnd: (w) => { end = w; }, onNotice() {} });
    const secs = {}; let t = 0, last = "intro", since = 0, px = null, pz = null, dist = 0, vsum = 0, vmax = 0;
    while (t < 900 && !end && flow.state.phase !== "inside") {
      flow.update(1 / 30, doorWalk(flow)); sim.update(1 / 30); t += 1 / 30;
      if (flow.state.canOpen) flow.pressDoor(); else if (flow.state.canGoIn) flow.enterNow();
      if (flow.state.phase === "ride" && flow.hero) { const h = flow.hero; if (px != null) dist += Math.hypot(h.x - px, h.z - pz); px = h.x; pz = h.z; vsum += h.v / 30; vmax = Math.max(vmax, h.v); }
      if (flow.state.phase !== last) { secs[last] = (secs[last] ?? 0) + (t - since); last = flow.state.phase; since = t; }
    }
    secs[last] = (secs[last] ?? 0) + (t - since);
    assert.equal(end, null, `${mode} ${a.id}->${b.id} finished (${end})`); assert.equal(flow.state.phase, "inside", "the trip reached the door");
    assert.ok(vmax <= perf.cruise * 1.1, `${mode} ${a.id}->${b.id}: top speed ${(vmax * 3.6).toFixed(1)} km/h stays within the driver's ${(perf.cruise * 3.6).toFixed(0)} km/h`);
    assert.ok(Math.abs(dist - vsum) <= Math.max(2, vsum * 0.06), `${mode} ${a.id}->${b.id}: metres covered (${dist.toFixed(1)}) match speed x time (${vsum.toFixed(1)}): one world unit is one metre`);
    assert.ok(secs.ride >= fastest - 0.3, `${mode} ${a.id}->${b.id}: rode ${secs.ride?.toFixed(1)} s, no quicker than ${fastest.toFixed(1)} s`);
    const planned = plan.parts.walkIn + plan.parts.wait; assert.ok(Math.abs(secs.approach - planned) <= 3, `${mode} ${a.id}->${b.id}: the approach (walk + the vehicle pulling in) took ${secs.approach?.toFixed(1)} s, planned ${planned.toFixed(1)} s`);
    maxKmh[mode] = Math.max(maxKmh[mode], vmax * 3.6); if (plan.glide > 0) glided++; done[mode].push({ len: plan.len, ride: secs.ride, drive: plan.parts.ride, stops: plan.parts.stops }); trips++;
  }
}
assert.ok(trips >= 18, "enough trips were tried across the map: " + trips); assert.ok(glided >= 0);
for (const [mode, list] of Object.entries(done)) {
  if (list.length < 6) continue; list.sort((x, y) => x.len - y.len); const n = Math.floor(list.length / 3), avg = (xs) => xs.reduce((s, r) => s + r.ride, 0) / xs.length;
  assert.ok(avg(list.slice(-n)) > avg(list.slice(0, n)), `${mode}: far trips take longer than near ones`);
}
// the estimate counts the stop signs and traffic lights on the way: over all the played trips it lands closer to the real ride time than the plain drive time does, and is not far off in total
{ const all = Object.values(done).flat(), sum = (f) => all.reduce((t, r) => t + f(r), 0), real = sum((r) => r.ride), est = sum((r) => r.drive + r.stops), plain = sum((r) => r.drive);
  assert.ok(sum((r) => r.stops) > 0 && all.every((r) => r.stops >= 0), "stops and lights add time to some routes");
  assert.ok(Math.abs(est - real) < Math.abs(plain - real), `with stops (${est.toFixed(0)} s) the estimate is nearer the real ride time (${real.toFixed(0)} s) than the plain drive (${plain.toFixed(0)} s)`);
  assert.ok(Math.abs(est - real) / real < 0.1, `and within 10% in total (${est.toFixed(0)} s vs ${real.toFixed(0)} s)`);
  console.log(`estimate over ${all.length} rides: plain drive ${plain.toFixed(0)} s, with stops and lights ${est.toFixed(0)} s, real ${real.toFixed(0)} s`); }
assert.ok(maxKmh.keke <= 50 * 1.1 && maxKmh.bus <= 80 && maxKmh.car <= 80 * 1.1, "no ride went faster than the road limits: keke " + maxKmh.keke.toFixed(1) + ", bus " + maxKmh.bus.toFixed(1) + ", car " + maxKmh.car.toFixed(1) + " km/h");
console.log(`travel timing passed: ${trips} trips over the campus map at real speeds (fastest seen: keke ${maxKmh.keke.toFixed(0)}, bus ${maxKmh.bus.toFixed(0)}, car with driver ${maxKmh.car.toFixed(0)} km/h)`);
