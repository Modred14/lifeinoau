// tests/open-car-flow.test.mjs
// Open Car with the player's OWN car standing there, over the real campus map and the real trip state machine (headless). Before the fix the flow refused every other car once
// the player owned one (jackEligible required no own car), so a player who got out of their car could never open any other.
//   1. out of your own car (afoot), Open Car is offered for a parked car nearby, and NOT for your own car while you are out of its reach
//   2. taking it: your own car stays exactly where it was (a body, still solid, drawn: the page is told to keep its model under an id), it is saved as yours once, and no car is made twice
//   3. the car you took is never saved as your parked car (not when you leave it, not when the trip ends)
//   4. walking back to your own car: Open Car is offered for it again, reopening it reuses the SAME model (nothing new is made), and it is yours again
//   5. the car you leave behind for it stays too, and the world is left clean at the end
import assert from "node:assert/strict";
import fs from "node:fs";
import { withExtras } from "../lib3d/mapExtras.js";
import { buildServices } from "../lib3d/worldsvc.js";
import { planTrip } from "../lib3d/tripplan.js";
import { createTripFlow, forgetTakenParked } from "../lib3d/tripflow.js";
import { createTrafficSim } from "../lib3d/trafficsim.js";
import { makeVehicle } from "../lib3d/vehicles.js";
import { wheelContacts } from "../lib3d/vehiclepose.js";
import { openCarAction } from "../lib3d/openCar.js";

let n = 0; const ok = (name, c, info = "") => { assert.ok(c, name + (info ? " (" + info + ")" : "")); n++; };
const read = (f) => JSON.parse(fs.readFileSync(new URL("../public/data/" + f, import.meta.url), "utf8"));
const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json")), { world } = svc;
const places = svc.data.places.filter((p) => p.x != null && p.kind !== "billboard");
const DT = 1 / 30, hyp = Math.hypot;
const dims = (() => { const m = makeVehicle("camry-2014", "#2c5aa0"); return { len: m.length, wid: m.width, id: m.id, seat: m.seat, driver: m.driver, wheels: wheelContacts(m) }; })();
let seed = 71; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const free = (x, z) => !world.blockedAt(x, z, 0.45);

// a drive of the player's own car (no driver), long enough that the street around the start has parked cars
let plan = null; for (let i = 0; i < 400 && !plan; i++) { const p = planTrip(svc, { from: places[(i * 7) % places.length], to: places[(i * 13 + 5) % places.length], mode: "car", driver: false }); if (p.ok && p.route?.len > 500) plan = p; }
assert.ok(plan, "a car trip to test with");

function rig() {
  forgetTakenParked();
  let follow = null; const sim = createTrafficSim({ graph: svc.graph, world, focus: () => follow?.walker ?? plan.start, rnd }), made = [], left = [], parkedSaves = [];
  const flow = createTripFlow({ svc, sim }, { plan, dims, onArrive: () => true, onEnter() {}, onEnd() {}, onNotice() {}, onCarLeft: (pose) => left.push(pose), onParked: (p) => parkedSaves.push(p), makeStolen: (info) => { made.push(info); return dims; } }), S = flow.state;
  const hold = () => { for (const b of sim.vehicles) if (b.role === "npc") { b.hold = true; b.v = 0; } };
  const tick = (inp = {}) => { hold(); flow.update(DT, inp); sim.update(DT); }, until = (cond, secs, inp = {}) => { for (let i = 0; i < secs * 30 && !cond(); i++) tick(typeof inp === "function" ? inp() : inp); return cond(); };
  follow = flow;
  assert.ok(until(() => S.phase === "drive", 120), "the player gets into their own car");
  assert.ok(until(() => S.phase === "afoot", 30, { exit: true }), "and gets out of it again (afoot, door open)");
  return { sim, flow, S, tick, until, made, left, parkedSaves };
}
/** Put the player beside the driver's door of a parked car that is within 140 m of their own car (the street layout decides how many stand close: widened from 60 m, which rested on a single car) and has room there. */
function besideParked(R, skip = new Set()) {
  const own = R.flow.own; R.tick();   // (the parked cars near the own car exist as bodies)
  const cand = R.flow.parkedAll.slice().sort((p, q) => hyp(p.x - own.x, p.z - own.z) - hyp(q.x - own.x, q.z - own.z)).filter((c) => !skip.has(c.id) && !c.taken && hyp(c.x - own.x, c.z - own.z) < 140 && hyp(c.x - own.x, c.z - own.z) > 10).find((c) => { const o = c.wid / 2 + 0.7; return free(c.x + c.hz * o + c.hx * 1.3, c.z - c.hx * o + c.hz * 1.3); });
  if (!cand) return null;
  const o = cand.wid / 2 + 0.7; R.flow.walker.place(cand.x + cand.hz * o + cand.hx * 1.3, cand.z - cand.hx * o + cand.hz * 1.3); R.flow.walker.hx = -cand.hz; R.flow.walker.hz = cand.hx;
  for (let i = 0; i < 20; i++) R.tick();
  return cand;
}

// ---- 1-5: take a parked car while your own stands there, then reopen your own ----
{
  const R = rig(), { flow, S, tick, until, made, left } = R, mine = flow.own, at = { x: mine.x, z: mine.z, hx: mine.hx, hz: mine.hz };
  ok("[afoot] beside your own car, Open Car means getting back into it", (() => { for (let i = 0; i < 3; i++) tick(); return S.canEnter && openCarAction(S) === "enter" && S.openCar === "enter"; })(), JSON.stringify({ e: S.canEnter, o: S.openCar }));
  const car = besideParked(R); assert.ok(car, "a parked car with room near the own car");
  ok("[afoot, by a parked car] Open Car is offered for it although you own a car (it was never offered before the fix)", S.canJack && S.openCar === "jack" && !S.canEnter, JSON.stringify({ j: S.canJack, o: S.openCar, e: S.canEnter, ph: S.phase }));
  tick({ jack: true });
  ok("[take] the player goes round to its driver's door", S.phase === "jackwalk");
  ok("[take] it becomes theirs and they drive", until(() => S.phase === "drive", 30), S.phase);
  ok("[take] exactly one model was asked for, for THIS car, and the page was told to keep your car's model", made.length === 1 && made[0].id === car.id && made[0].leave === "left1" && made[0].left == null, JSON.stringify(made));
  ok("[take] your own car is saved where it stands, once", left.length === 1 && hyp(left[0].x - at.x, left[0].z - at.z) < 1e-6);
  const L = flow.leftCars;
  ok("[take] your own car is still there: left exactly where it was, as yours", L.length === 1 && L[0].mine === true && hyp(L[0].x - at.x, L[0].z - at.z) < 1e-6 && L[0].hx === at.hx);
  ok("[take] and still solid (a body in the world and an obstacle to the traffic)", world.bodies.has("vehleft1"));
  ok("[take] the car being driven is the taken one, not yours", flow.own !== mine && hyp(flow.own.x - car.x, flow.own.z - car.z) < 0.05 && S.stolen === true);

  // drive a little, get out beside nothing in particular, walk back to your own car
  const saves0 = R.parkedSaves.length;   // (getting out of your own car at the start was a real save of yours)
  for (let i = 0; i < 45; i++) tick({ gas: 0.6 }); for (let i = 0; i < 90 && S.phase === "drive"; i++) tick({ brake: 1, exit: true }); until(() => S.phase === "afoot", 20);
  ok("[stolen car] got out of it", S.phase === "afoot");
  ok("[stolen car] getting out of a taken car never saves it as yours", left.length === 1 && R.parkedSaves.length === saves0, `${left.length} ${R.parkedSaves.length - saves0}`);
  { const o = L[0].wid / 2 + 0.7, cands = [[o, 0], [o, 1.2], [-o, 0], [0, L[0].len / 2 + 0.8], [0, -(L[0].len / 2 + 0.8)]].map(([l, f]) => ({ x: at.x + at.hz * l + at.hx * f, z: at.z - at.hx * l + at.hz * f })).filter((q) => free(q.x, q.z));
    assert.ok(cands.length, "room beside your own car"); flow.walker.place(cands[0].x, cands[0].z); for (let i = 0; i < 20; i++) tick(); }
  ok("[back at your car] Open Car is offered for it (it is a car like any other now)", S.canJack && S.openCar === "jack", JSON.stringify({ j: S.canJack, o: S.openCar, ph: S.phase }));
  tick({ jack: true }); ok("[reopen] back in your own car", until(() => S.phase === "drive", 30), S.phase);
  ok("[reopen] the SAME model is reused (nothing new is made) and the taken car's model is kept where you left it", made.length === 2 && made[1].left === "left1" && made[1].leave === "left2", JSON.stringify(made[1]));
  ok("[reopen] it is yours again: not stolen", S.stolen === false && !S.stolenVeh);
  ok("[reopen] your car's left-behind body is gone (it is the car being driven now), the taken car's stays", !world.bodies.has("vehleft1") && world.bodies.has("vehleft2") && flow.leftCars.length === 1 && flow.leftCars[0].mine === false);
  ok("[reopen] no car is in two places: the driven car is where yours was", hyp(flow.own.x - at.x, flow.own.z - at.z) < 0.05);
  for (let i = 0; i < 90 && S.phase === "drive"; i++) tick({ brake: 1, exit: true }); until(() => S.phase === "afoot", 20);   // (a car being driven is never reported as parked: get out first)
  const before = left.length; flow.dispose();
  ok("[end] the trip ends with your own car saved as yours", S.phase === "afoot" && left.length === before + 1, `${S.phase} ${left.length - before}`);
  ok("[end] nothing left behind in the world", ![...world.bodies.keys()].some((k) => k.startsWith("vehleft")));
}

// ---- the trip ends standing beside a taken car: it is NOT saved as the player's parked car (before the fix it would have been, moving their real car there) ----
{
  const R = rig(), { flow, S, tick, until, made, left } = R, at = { x: flow.own.x, z: flow.own.z };
  const car = besideParked(R); assert.ok(car, "a parked car with room near the own car");
  tick({ jack: true }); until(() => S.phase === "drive", 30);
  ok("[end in a taken car] driving it", S.phase === "drive" && made.length === 1 && left.length === 1);
  for (let i = 0; i < 30; i++) tick({ gas: 0.5 });
  for (let i = 0; i < 90 && S.phase === "drive"; i++) tick({ brake: 1, exit: true }); until(() => S.phase === "afoot", 20);
  ok("[end beside a taken car] out of it, standing beside it", S.phase === "afoot");
  flow.dispose();
  ok("[end beside a taken car] only your own car was ever saved, where you left it (the taken car never overwrites it)", left.length === 1 && hyp(left[0].x - at.x, left[0].z - at.z) < 1e-6, String(left.length));
}

// ---- one press never starts two things: standing by your own car AND a stranger's, Open Car gets back into yours ----
{
  const R = rig(), { flow, S, tick, until } = R, mine = flow.own;
  for (let i = 0; i < 3; i++) tick();
  if (S.canEnter) { S.canJack = true;   // (whatever is parked nearby, the priority is decided from the state)
    ok("[both in reach] the action is your own car", openCarAction({ ...S, canJack: true }) === "enter"); }
  tick({ enter: true }); ok("[both in reach] pressing it walks you back to your own car's door, it does not take another", S.phase === "reenter" || S.phase === "board", S.phase);
  until(() => S.phase === "drive", 20); ok("[both in reach] and you drive your own car", S.phase === "drive" && flow.own === mine && R.made.length === 0);
  flow.dispose();
}

console.log(`open-car-flow: ${n} checks passed`);
