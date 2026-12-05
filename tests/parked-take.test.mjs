// tests/parked-take.test.mjs
// Taking an EMPTY car parked at the roadside ("Open Car"), over the real campus map and the real trip state machine (headless): it is offered when the player is within reach, from either
// side; the player goes round to the driver's door, the door swings open (nobody to pull out), they step in, the door shuts, and the car is theirs on the ordinary own-car physics.
// The car is gone from the street for good, no body of it is left behind, a far car is never offered, and leaving mid-way leaves nothing half-built.
import assert from "node:assert/strict";
import fs from "node:fs";
import { withExtras } from "../lib3d/mapExtras.js";
import { buildServices } from "../lib3d/worldsvc.js";
import { planTrip } from "../lib3d/tripplan.js";
import { createTripFlow, forgetTakenParked } from "../lib3d/tripflow.js";
import { createTrafficSim } from "../lib3d/trafficsim.js";
import { JACK, jackTarget } from "../lib3d/carjack.js";
import { PARK } from "../lib3d/parkedCars.js";
import { makeVehicle } from "../lib3d/vehicles.js";
import { wheelContacts } from "../lib3d/vehiclepose.js";

let n = 0; const ok = (name, c) => { assert.ok(c, name); n++; };
const read = (f) => JSON.parse(fs.readFileSync(new URL("../public/data/" + f, import.meta.url), "utf8"));
const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json")), { world } = svc;
const places = svc.data.places.filter((p) => p.x != null && p.kind !== "billboard");
const DT = 1 / 30, hyp = Math.hypot;
const dims = (() => { const m = makeVehicle("camry-2014", "#2c5aa0"); return { len: m.length, wid: m.width, id: m.id, seat: m.seat, driver: m.driver, wheels: wheelContacts(m) }; })();
let seed = 33; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const trekPlan = (() => { for (let i = 0; i < 200; i++) { const f = places[(i * 7) % places.length], t = places[(i * 11 + 3) % places.length]; if (f.id === t.id) continue; const p = planTrip(svc, { from: f, to: t, mode: "trek", driver: false }); if (p.ok && p.walk?.len > 200) return p; } return null; })();
assert.ok(trekPlan, "a walk to test with");
const free = (x, z) => !world.blockedAt(x, z, 0.45);

function rig(side, pickWhich = 0) {
  forgetTakenParked();   // every rig starts from the street as it was planned (a car taken in an earlier rig would otherwise be gone)
  let follow = null; const sim = createTrafficSim({ graph: svc.graph, world, focus: () => follow?.walker ?? trekPlan.start, rnd }), made = [], notices = [];
  const flow = createTripFlow({ svc, sim }, { plan: trekPlan, onEnter() {}, onEnd() {}, onNotice: (m) => notices.push(m), makeStolen: (info) => { made.push(info); return dims; } }), S = flow.state;
  const tick = (inp = {}) => { flow.update(DT, inp); sim.update(DT); }, until = (cond, secs, inp = {}) => { for (let i = 0; i < secs * 30 && !cond(); i++) tick(typeof inp === "function" ? inp() : inp); return cond(); };
  follow = flow; until(() => S.phase === "trek", 10);
  // the traffic stands still: nobody runs the player over while the sequence is measured
  const hold = () => { for (const b of sim.vehicles) if (b.role === "npc") { b.hold = true; b.v = 0; } }; hold();
  // a parked car with room beside the side the player will stand on (side +1: the driver's side, the road side; -1: the kerb side), well away from the trip's start
  const cands = flow.parkedAll.filter((c) => hyp(c.x - trekPlan.start.x, c.z - trekPlan.start.z) < 600).filter((c) => { const o = (side > 0 ? 1 : -1) * (c.wid / 2 + 0.7), x = c.x + c.hz * o + c.hx * 1.3, z = c.z - c.hx * o + c.hz * 1.3; return free(x, z); });
  const car = cands[pickWhich]; assert.ok(car, "a parked car with room on side " + side);
  const o = (side > 0 ? 1 : -1) * (car.wid / 2 + 0.7), spot = { x: car.x + car.hz * o + car.hx * 1.3, z: car.z - car.hx * o + car.hz * 1.3 };   // left of the car is (hz, -hx)
  flow.walker.place(spot.x, spot.z); flow.walker.hx = -(side > 0 ? 1 : -1) * car.hz; flow.walker.hz = (side > 0 ? 1 : -1) * car.hx;
  for (let i = 0; i < 25; i++) { hold(); tick(); }
  return { sim, flow, S, tick, until, car, spot, made, notices, hold };
}

ok("no parked car is near the start of the trip (it is kept clear)", (() => { const f = createTripFlow({ svc, sim: createTrafficSim({ graph: svc.graph, world, focus: () => trekPlan.start, rnd }) }, { plan: trekPlan, onEnter() {}, onEnd() {}, onNotice() {}, makeStolen: () => dims }); const bad = f.parkedAll.filter((c) => hyp(c.x - trekPlan.start.x, c.z - trekPlan.start.z) < 12 - 1e-6); f.dispose(); return f.parkedAll.length > 100 && bad.length === 0; })());

for (const side of [1, -1]) {
  const tag = side > 0 ? "[parked, driver's side] " : "[parked, kerb side] ", R = rig(side), { sim, flow, S, tick, until, car, made, hold } = R, id = car.id;
  ok(tag + "the car is a body in the world while the player is near, and is drawn (flow.parked)", world.bodies.has("veh" + id) && flow.parked.includes(car));
  ok(tag + "it is offered, and the side the player stands on is reported", S.canJack && S.jackSide === side);
  tick({ jack: true });
  ok(tag + "asking for it sends the player to the driver's door; nothing is taken yet", S.phase === "jackwalk" && !flow.own && made.length === 0 && !car.taken);
  ok(tag + "(no stopping stage: it is already at rest)", S.jackStopping === false);
  const w0 = { x: flow.walker.x, z: flow.walker.z }; let maxStep = 0, prev = w0;
  while (S.phase === "jackwalk" && S.t < JACK.walkTimeout + 1) { hold(); tick(); maxStep = Math.max(maxStep, hyp(flow.walker.x - prev.x, flow.walker.z - prev.z)); prev = { x: flow.walker.x, z: flow.walker.z }; }
  ok(tag + "the player walks to the door without jumping", S.phase === "jack" && maxStep < 0.2, S.phase + " " + maxStep.toFixed(2));
  ok(tag + "the car becomes theirs: the model is made once for THIS car, it leaves the street and its body is gone", made.length === 1 && made[0].id === id && car.taken && !world.bodies.has("veh" + id) && !flow.parked.includes(car) && !!flow.own && S.stolen === true);
  ok(tag + "nobody is in the car, nobody comes out of it", flow.victim === null && S.jackStage === "");
  ok(tag + "it has not moved", hyp(flow.own.x - car.x, flow.own.z - car.z) < 0.05 && flow.own.v === 0);
  const ks = []; while (S.phase === "jack" && ks.length < 30 * 4) { hold(); tick(); ks.push(S.vehDoorK); }
  ok(tag + "the door swings open smoothly while they stand at it, then they get in", S.vehDoorSide === 1 && ks.every((k, i) => i === 0 || (k >= ks[i - 1] - 1e-9 && k - ks[i - 1] < 0.12)) && Math.max(...ks) > 0.95 && S.phase !== "jack");
  until(() => S.phase === "drive", 20, () => { hold(); return {}; });
  ok(tag + "they sit in the seat, the door shuts, and they have the wheel", S.phase === "drive" && S.seatK === 1 && S.vehDoorK === 0);
  for (let i = 0; i < 60; i++) { hold(); tick({ gas: 1 }); } ok(tag + "they drive away on the ordinary physics", flow.own.v > 3 && hyp(flow.own.x - car.x, flow.own.z - car.z) > 3);
  ok(tag + "the car is gone from the street for good: not offered again, not a body again", !flow.parked.includes(car) && !world.bodies.has("veh" + id) && jackTarget(flow.parked, { x: car.x, z: car.z }) === null);
  flow.dispose();
  ok(tag + "leaving leaves no parked car body behind", ![...world.bodies.keys()].some((k) => k.startsWith("vehpk")));
}


// ---- the street is planned for THIS trip: the drop-off and the walk to the door are never blocked by a parked car ----
{
  let cp = null; for (let i = 0; i < 400 && !cp; i++) { const p = planTrip(svc, { from: places[(i * 7) % places.length], to: places[(i * 13 + 5) % places.length], mode: "car", driver: false }); if (p.ok && p.route?.len > 500 && p.drop && p.walkOut?.pts?.length) cp = p; }
  assert.ok(cp, "a car trip to test with");
  const sim = createTrafficSim({ graph: svc.graph, world, focus: () => cp.start, rnd }), f = createTripFlow({ svc, sim }, { plan: cp, onEnter() {}, onEnd() {}, onNotice() {}, makeStolen: () => dims });
  const samples = (w) => { const out = [], q = w.pts; for (let i = 1; i < q.length; i++) { const n = Math.max(1, Math.ceil(hyp(q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]) / 2)); for (let k = 0; k <= n; k++) out.push({ x: q[i - 1][0] + (q[i][0] - q[i - 1][0]) * k / n, z: q[i - 1][1] + (q[i][1] - q[i - 1][1]) * k / n }); } return out; };
  const near = (pt, r) => f.parkedAll.some((c) => hyp(c.x - pt.x, c.z - pt.z) < r);
  ok("[plan] nothing is parked at the drop-off, the door, or the pick-up", !near(cp.drop, 14 - 1e-6) && !near(cp.doorOut, 12 - 1e-6) && !near(cp.start, 12 - 1e-6) && (!cp.pick || !near(cp.pick, 12 - 1e-6)));
  ok("[plan] and nothing along the walk from the drop-off to the door (or the way in)", [...samples(cp.walkOut), ...(cp.walkIn?.pts?.length ? samples(cp.walkIn) : [])].every((pt) => !near(pt, 6 - 1e-6)));
  ok("[plan] the street still has cars (this is not just an empty street)", f.parkedAll.length > 50);
  f.dispose();
}
{ // a new destination in the middle of the walk: the street is planned again for it (a car taken off the road cannot be re-targeted while driving, so there is no "taken car stays" case to carry over)
  const R = rig(1, 3), { flow, S, until, hold } = R; until(() => S.phase === "trek", 5, () => { hold(); return {}; });
  const before = flow.parkedAll; let np = null; for (let i = 0; i < 60 && !np; i++) { const p = planTrip(svc, { from: places[(i * 5) % places.length], to: places[(i * 17 + 9) % places.length], mode: "trek", driver: false }); if (p.ok && p.walk?.len > 150) np = p; }
  assert.ok(np, "another place to walk to"); const r = flow.retarget(np, true);
  const near = (pt, r) => flow.parkedAll.some((c) => hyp(c.x - pt.x, c.z - pt.z) < r);
  ok("[retarget] the new destination is accepted", r?.ok !== false);
  ok("[retarget] the street is planned again for the new trip (a new list), clear of its door", flow.parkedAll !== before && (!np.doorIn || !near(np.doorIn, 12 - 1e-6)) && !near(np.goal, 12 - 1e-6) && flow.parkedAll.length > 50);
  ok("[retarget] cars stay offered and takeable on the new trip", flow.parked.every((c) => !c.taken) && flow.parkedAll.every((c) => !c.taken));
  flow.dispose();
}

{ // a taken car stays gone on later trips in the same session; a reload (a fresh record) brings the street back
  const R = rig(1, 4), { flow, S, until, car, hold } = R; R.tick({ jack: true }); until(() => S.phase === "drive", 30, () => { hold(); return {}; });
  ok("[session] a car was taken and driven", S.phase === "drive" && car.taken); flow.dispose();
  const mk = (extra = {}) => createTripFlow({ svc, sim: createTrafficSim({ graph: svc.graph, world, focus: () => trekPlan.start, rnd }) }, { plan: trekPlan, onEnter() {}, onEnd() {}, onNotice() {}, makeStolen: () => dims, ...extra });
  const later = mk(); ok("[session] on the next trip the street is the same street, without that car", later.parkedAll.length > 50 && !later.parkedAll.some((c) => c.id === car.id)); later.dispose();
  const fresh = mk({ parkedTaken: new Set() }); ok("[session] a flow given its own (empty) record has the whole street again", fresh.parkedAll.some((c) => c.id === car.id)); fresh.dispose();
  forgetTakenParked(); const reloaded = mk(); ok("[session] after a reload (the record is empty) the car is back where it was", reloaded.parkedAll.some((c) => c.id === car.id)); reloaded.dispose();
}

{ // far away it is not offered, and has no body
  const R = rig(1), { flow, S, tick, car } = R; flow.walker.place(car.x + 120, car.z); for (let i = 0; i < 45; i++) tick();
  ok("[far] a car well beyond the active radius is neither a body nor offered", !world.bodies.has("veh" + car.id) && !flow.parked.includes(car) && S.canJack === false);
  ok("[far] only the cars near the player exist as bodies (the world stays cheap)", flow.parked.length < flow.parkedAll.length && flow.parked.every((c) => hyp(c.x - flow.walker.x, c.z - flow.walker.z) <= PARK.activeR + 1));
  flow.dispose();
}
{ // asking, then leaving mid-way: nothing held, nothing taken
  const R = rig(1, 1), { flow, S, tick, car, made, hold } = R; tick({ jack: true }); for (let i = 0; i < 10; i++) { hold(); tick(); }
  flow.dispose();
  ok("[leave] leaving while going to the door takes nothing and leaves no body", !car.taken && made.length === 0 && ![...world.bodies.keys()].some((k) => k.startsWith("vehpk")));
}
{ // the car is taken by someone else (or vanishes) while the player is on the way
  const R = rig(1, 2), { flow, S, tick, car, made, notices, hold } = R; tick({ jack: true }); ok("[gone] on the way to the door", S.phase === "jackwalk");
  car.taken = true; for (let i = 0; i < 5; i++) { hold(); tick(); }
  ok("[gone] a car that is no longer there ends the attempt cleanly: the player is free, nothing is taken", S.phase === "trek" && !flow.own && made.length === 0 && notices.some((m) => /taken that car/i.test(m)));
  flow.dispose();
}
console.log(`parked take passed: ${n} checks`);
