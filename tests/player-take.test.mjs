// tests/player-take.test.mjs
// Taking another PLAYER's car, the client half (lib3d/tripflow.js), over the real campus map and the real trip state machine, headless:
//   THIEF: a car another player is in is offered only while it stands still; asking walks the player to the driver's door and then WAITS for the server (nothing is taken, nothing made, until it
//          says yes); a refusal lets the player go with the server's own words; no answer in time lets go too; a car that drives off ends it; on yes the door opens, the player gets in and has the wheel,
//          and the car they drive is named for the server's car string and drawn in the owner's model and colour.
//   VICTIM: told that their car was taken, the car brakes itself to a stop and they step out the way they always do (no teleport, no sudden stop), and then the car is gone from their world: not saved
//           as parked, not a body, not drawn, cannot be got into again; with no room to step out they are put on free ground beside it instead of stuck.
import assert from "node:assert/strict";
import fs from "node:fs";
import { withExtras } from "../lib3d/mapExtras.js";
import { buildServices } from "../lib3d/worldsvc.js";
import { planTrip } from "../lib3d/tripplan.js";
import { createTripFlow } from "../lib3d/tripflow.js";
import { createTrafficSim } from "../lib3d/trafficsim.js";
import { JACK, takeable } from "../lib3d/carjack.js";
import { makeVehicle } from "../lib3d/vehicles.js";
import { wheelContacts } from "../lib3d/vehiclepose.js";

let n = 0; const ok = (name, c) => { assert.ok(c, name); n++; };
const read = (f) => JSON.parse(fs.readFileSync(new URL("../public/data/" + f, import.meta.url), "utf8"));
const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json")), { world } = svc;
const places = svc.data.places.filter((p) => p.x != null && p.kind !== "billboard");
const DT = 1 / 30, hyp = Math.hypot, later = () => new Promise((r) => setImmediate(r));
const dims = (() => { const m = makeVehicle("camry-2014", "#2c5aa0"); return { len: m.length, wid: m.width, id: m.id, seat: m.seat, driver: m.driver, wheels: wheelContacts(m) }; })();
let seed = 91; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const trekPlan = (() => { for (let i = 0; i < 200; i++) { const f = places[(i * 7) % places.length], t = places[(i * 11 + 3) % places.length]; if (f.id === t.id) continue; const p = planTrip(svc, { from: f, to: t, mode: "trek", driver: false }); if (p.ok && p.walk?.len > 200) return p; } return null; })();
assert.ok(trekPlan, "a walk to test with");
const free = (x, z) => !world.blockedAt(x, z, 0.45);

// ================= THIEF =================
// another player's car stands on a roadside spot (a place where the real parked-car planner found room), with the player beside its driver's door
async function thiefRig({ claim, v = 0 } = {}) {
  let follow = null; const sim = createTrafficSim({ graph: svc.graph, world, focus: () => follow?.walker ?? trekPlan.start, rnd }), made = [], notices = [], claims = [], taken = [], saved = [];
  let car = null;   // the remote car, as the page would report it (a fresh object every call)
  const others = () => (car ? [{ ...car }] : []);
  const flow = createTripFlow({ svc, sim }, { plan: trekPlan, noParked: true, onEnter() {}, onEnd() {}, onNotice: (m) => notices.push(m), others,
    claimPlayerCar: (t) => { claims.push(t); return claim ? claim(t) : Promise.resolve({ ok: true, veh: "pc:bbbb2222:camry-2014:#c0392b", car: "camry-2014", carColor: "#c0392b", victim: "Bayo", from: { x: car.x, z: car.z, h: 0 } }); },
    onPlayerCarTaken: (t) => taken.push(t), onParked: (p) => saved.push(p), onCarLeft: (p) => saved.push(p), makeStolen: (info) => { made.push(info); return dims; } }), S = flow.state;
  const tick = async (inp = {}) => { flow.update(DT, inp); sim.update(DT); await later(); };
  const until = async (cond, secs, inp = {}) => { for (let i = 0; i < secs * 30 && !cond(); i++) await tick(typeof inp === "function" ? inp() : inp); return cond(); };
  follow = flow; await until(() => S.phase === "trek", 10);
  const hold = () => { for (const b of sim.vehicles) if (b.role === "npc") { b.hold = true; b.v = 0; } }; hold();
  const spots = createTripFlow.length >= 0 ? (await import("../lib3d/parkedCars.js")).planParkedCars({ graph: svc.graph, world, seed: 5 }) : [];
  const c0 = spots.filter((c) => hyp(c.x - trekPlan.start.x, c.z - trekPlan.start.z) < 500).find((c) => { const x = c.x + c.hz * (c.wid / 2 + 0.7) + c.hx * 1.3, z = c.z - c.hx * (c.wid / 2 + 0.7) + c.hz * 1.3; return free(x, z); });
  assert.ok(c0, "a spot for the other player's car");
  car = { id: "plbbbb2222", short: "bbbb2222", role: "player", kind: "car", x: c0.x, z: c0.z, hx: c0.hx, hz: c0.hz, len: c0.len, wid: c0.wid, v, y: 0, tint: 0.3, color: "#c0392b", car: "camry-2014" };
  const spot = { x: c0.x + c0.hz * (c0.wid / 2 + 0.7) + c0.hx * 1.3, z: c0.z - c0.hx * (c0.wid / 2 + 0.7) + c0.hz * 1.3 };
  flow.walker.place(spot.x, spot.z); flow.walker.hx = -c0.hz; flow.walker.hz = c0.hx;
  for (let i = 0; i < 25; i++) { hold(); await tick(); }
  return { sim, flow, S, tick, until, made, notices, claims, taken, saved, hold, get car() { return car; }, set car(c) { car = c; } };
}

ok("a player's car is takeable only standing still, and not once taken", takeable({ role: "player", kind: "car", v: 0, y: 0 }) && !takeable({ role: "player", kind: "car", v: JACK.maxSpeed + 0.5, y: 0 }) && !takeable({ role: "player", kind: "car", v: 0, y: 0, taken: true }) && !takeable({ role: "player", kind: "bus", v: 0, y: 0 }));

{ // the way in
  let release = null;   // the server's answer is held back by hand, to see what the player does while it is pending
  const R = await thiefRig({ claim: () => new Promise((r) => { release = r; }) }), { flow, S, tick, until, made, notices, claims, taken, hold } = R;
  ok("[thief] the car is a body, so nobody walks through it", world.bodies.has("vehplbbbb2222"));
  ok("[thief] it is offered while it stands still", S.canJack === true);
  await tick({ jack: true });
  ok("[thief] asking sends the player to the driver's door; nothing is claimed yet", S.phase === "jackwalk" && claims.length === 0 && made.length === 0 && !flow.own);
  await until(() => claims.length > 0 || S.phase !== "jackwalk", 12, () => { hold(); return {}; });
  ok("[thief] at the door the server is asked, once, about THIS car", claims.length === 1 && claims[0].short === "bbbb2222" && claims[0].id === "plbbbb2222");
  const at = { x: flow.walker.x, z: flow.walker.z }; for (let i = 0; i < 60; i++) { hold(); await tick(); }
  ok("[thief] until it answers NOTHING is taken, nobody is told, and the player stands at the door waiting", S.phase === "jackwalk" && made.length === 0 && taken.length === 0 && !flow.own && !S.stolen && claims.length === 1 && hyp(flow.walker.x - at.x, flow.walker.z - at.z) < 0.3 && world.bodies.has("vehplbbbb2222"));
  release({ ok: true, veh: "pc:bbbb2222:camry-2014:#c0392b", car: "camry-2014", carColor: "#c0392b", victim: "Bayo", from: { x: R.car.x, z: R.car.z, h: 0 } });
  await until(() => S.phase !== "jackwalk", 6, () => { hold(); return {}; });
  ok("[thief] on yes the car is theirs: made once with the server's car string, model and colour", S.phase === "jack" && made.length === 1 && made[0].veh === "pc:bbbb2222:camry-2014:#c0392b" && made[0].model === "camry-2014" && made[0].color === "#c0392b" && !!flow.own && S.stolen === true && S.stolenVeh === "pc:bbbb2222:camry-2014:#c0392b");
  ok("[thief] the page is told to stop drawing the other car, and its body is gone", taken.length === 1 && taken[0].id === "plbbbb2222" && !world.bodies.has("vehplbbbb2222"));
  ok("[thief] they are told whose car it is", notices.some((m) => /You took Bayo's car/.test(m)));
  ok("[thief] nobody is pulled out on this screen (the real driver is shown by their own)", flow.victim === null);
  await until(() => S.phase === "drive", 12, () => { hold(); return {}; });
  ok("[thief] the door opened, they got in, and they have the wheel", S.phase === "drive" && S.seatK === 1 && S.vehDoorK === 0);
  for (let i = 0; i < 60; i++) { hold(); await tick({ gas: 1 }); }
  ok("[thief] and drive away on the ordinary physics", flow.own.v > 3);
  flow.dispose(); ok("[thief] leaving leaves no body behind", ![...world.bodies.keys()].some((k) => k.startsWith("vehpl")));
}
{ // the server says no
  const R = await thiefRig({ claim: () => Promise.reject(Object.assign(new Error("Someone else got there first."), { status: 409 })) }), { flow, S, tick, until, made, notices, hold } = R;
  await tick({ jack: true }); await until(() => S.phase !== "jackwalk", 15, () => { hold(); return {}; });
  ok("[refused] the player is let go with the server's own words; nothing taken, nothing made, nobody told", S.phase === "trek" && !flow.own && made.length === 0 && R.taken.length === 0 && notices.some((m) => /got there first/i.test(m)));
  await until(() => S.canJack, 2, () => { hold(); return {}; }); ok("[refused] the car is still there to try again", S.canJack === true && world.bodies.has("vehplbbbb2222"));
  flow.dispose();
}
{ // an answer {ok:false}
  const R = await thiefRig({ claim: async () => ({ ok: false, text: "You are too far from that car." }) }), { flow, S, tick, until, notices, hold } = R;
  await tick({ jack: true }); await until(() => S.phase !== "jackwalk", 15, () => { hold(); return {}; });
  ok("[refused 2] a plain no is shown as it is said", S.phase === "trek" && !flow.own && notices.some((m) => /too far/i.test(m))); flow.dispose();
}
{ // no answer in time
  const R = await thiefRig({ claim: () => new Promise(() => {}) }), { flow, S, tick, until, made, notices, hold } = R;
  await tick({ jack: true }); await until(() => S.phase !== "jackwalk", 30, () => { hold(); return {}; });
  ok("[silent] no answer in time: the player lets go, nothing is taken", S.phase === "trek" && !flow.own && made.length === 0 && notices.some((m) => /did not respond/i.test(m))); flow.dispose();
}
{ // an answer that comes after they let go changes nothing
  let release = null; const R = await thiefRig({ claim: () => new Promise((r) => { release = r; }) }), { flow, S, tick, until, made, hold } = R;
  await tick({ jack: true }); await until(() => S.phase !== "jackwalk", 30, () => { hold(); return {}; }); release({ ok: true, veh: "pc:bbbb2222:camry-2014:#c0392b", car: "camry-2014", carColor: "#c0392b", victim: "Bayo" }); for (let i = 0; i < 20; i++) { hold(); await tick(); }
  ok("[late] a yes that arrives after the player let go takes nothing", S.phase === "trek" && !flow.own && made.length === 0); flow.dispose();
}
{ // it drives off while they walk to the door
  const R = await thiefRig(), { flow, S, tick, notices, hold } = R; await tick({ jack: true }); ok("[off] on the way to the door", S.phase === "jackwalk");
  R.car = null; for (let i = 0; i < 5; i++) { hold(); await tick(); }
  ok("[off] a car that is no longer reported ends it cleanly", S.phase === "trek" && !flow.own && R.claims.length === 0 && notices.some((m) => /drove off/i.test(m))); flow.dispose();
}
{ // a moving player's car is not offered
  const R = await thiefRig({ v: 8 }), { flow, S } = R; ok("[moving] a player's car that is moving is not offered (it cannot be braked from here)", S.canJack === false); flow.dispose();
}

// ================= VICTIM =================
async function victimRig() {
  const sim = createTrafficSim({ graph: svc.graph, world, focus: () => trekPlan.start, rnd }), notices = [], parked = [], left = [];
  let ownPlan = null; for (let i = 0; i < 400 && !ownPlan; i++) { const p = planTrip(svc, { from: places[(i * 7) % places.length], to: places[(i * 13 + 5) % places.length], mode: "car", driver: false }); if (p.ok && p.route?.len > 500) ownPlan = p; }
  assert.ok(ownPlan, "a car trip to test with");
  const flow = createTripFlow({ svc, sim }, { plan: ownPlan, noParked: true, spawn: { v: 6 }, onArrive: () => true, onEnter() {}, onEnd() {}, onNotice: (m) => notices.push(m), onParked: (p) => parked.push(p), onCarLeft: (p) => left.push(p) }), S = flow.state;
  const tick = (inp = {}) => { flow.update(DT, inp); sim.update(DT); }, until = (cond, secs, inp = {}) => { for (let i = 0; i < secs * 30 && !cond(); i++) tick(typeof inp === "function" ? inp() : inp); return cond(); };
  until(() => S.phase === "drive", 20); for (let i = 0; i < 10; i++) tick({ gas: 0.3 });   // at the wheel, rolling
  return { sim, flow, S, tick, until, notices, parked, left, ownPlan };
}
{
  const R = await victimRig(), { flow, S, tick, until, notices, parked, left } = R;
  ok("[victim] at the wheel of their own car, moving", S.phase === "drive" && flow.own.v > 2 && !S.stolen && world.bodies.has("own"));
  const v0 = flow.own.v; ok("[victim] told, it is accepted", flow.loseCar({ by: "Ada" }) === true && notices.some((m) => /Ada took your car/.test(m)));
  ok("[victim] a second telling changes nothing", flow.loseCar({ by: "Efe" }) === false);
  let vPrev = flow.own.v, up = false, maxStep = 0, last = { x: flow.person.x, z: flow.person.z };
  for (let i = 0; i < 30 * 12 && S.phase !== "afoot"; i++) { tick({ gas: 1 }); if (flow.own.v > vPrev + 0.05) up = true; vPrev = flow.own.v; if (S.phase === "exit") { maxStep = Math.max(maxStep, hyp(flow.person.x - last.x, flow.person.z - last.z)); } last = { x: flow.person.x, z: flow.person.z }; }
  ok("[victim] the car braked itself (holding the gas did not stop it, and it never sped up), came to a stop, and they stepped out", S.phase === "afoot" && !up && flow.own.v === 0 && v0 > 2);
  ok("[victim] they walked out, they were not teleported", maxStep < 0.2, maxStep.toFixed(2));
  ok("[victim] the car was NOT saved as parked, and is not a body, and is no longer theirs to drive", parked.length === 0 && S.carLost === true && !world.bodies.has("own") && S.canEnter === false);
  for (let i = 0; i < 90; i++) tick({ enter: true }); ok("[victim] pressing enter beside it does nothing: they stay on foot", S.phase === "afoot" && S.canEnter === false && !flow.own?.seated);
  ok("[victim] walking away, the car is not left in the world as something to be saved on the way in to a building", left.length === 0);
  flow.dispose();
}
{ // no room to step out
  const R = await victimRig(), { flow, S, tick } = R, c = flow.own;
  const ring = []; for (const [i, a] of [0, 1, 2, 3, 4, 5, 6, 7].entries()) { const ang = (a * Math.PI) / 4, id = "blk" + i; world.setBody(id, { x: c.x + Math.sin(ang) * 3.2, z: c.z + Math.cos(ang) * 3.2, hx: 1, hz: 0, hl: 3.2, hw: 1.6 }); ring.push(id); }
  ok("[no room] told in a boxed-in spot", flow.loseCar({ by: "Ada" }) === true);
  for (let i = 0; i < 30 * 12 && S.phase !== "afoot"; i++) tick();
  ring.forEach((id) => world.removeBody(id));
  ok("[no room] they are put on the nearest ground beside the car, never left stuck in it, and the car is gone from their world", S.phase === "afoot" && flow.person.seated === false && S.carLost === true && !world.bodies.has("own") && R.parked.length === 0);
  flow.dispose();
}
{ // CHAIN: a player who took a car can have it taken off them in turn (the server flags any car a player is reported driving)
  const R = await thiefRig(), { flow, S, tick, until, hold, saved } = R; await tick({ jack: true }); await until(() => S.phase === "drive", 30, () => { hold(); return {}; });
  for (let i = 0; i < 15; i++) { hold(); await tick({ gas: 0.4 }); }
  ok("[chain] at the wheel of a car taken from a player, moving", S.phase === "drive" && S.stolen === true && S.stolenVeh.startsWith("pc:") && flow.own.v > 0.5 && world.bodies.has("own"));
  ok("[chain] told that someone has taken it from them in turn, it is accepted", flow.loseCar({ by: "Zed" }) === true);
  let up = false, prev = flow.own.v, step = 0, last = { x: flow.person.x, z: flow.person.z };
  for (let i = 0; i < 30 * 12 && S.phase !== "afoot"; i++) { hold(); await tick({ gas: 1 }); if (flow.own.v > prev + 0.05) up = true; prev = flow.own.v; if (S.phase === "exit") step = Math.max(step, hyp(flow.person.x - last.x, flow.person.z - last.z)); last = { x: flow.person.x, z: flow.person.z }; }
  ok("[chain] the car braked itself, they stepped out (not teleported), and it is gone from their world", S.phase === "afoot" && !up && flow.own.v === 0 && step < 0.2 && S.carLost === true && !world.bodies.has("own") && S.canEnter === false);
  ok("[chain] and they are no longer reported in it", S.stolenVeh === "");
  ok("[chain] nothing was saved as their parked car: a car taken from a player is never theirs to park (no second record)", saved.length === 0);
  flow.dispose();
}
{ // taking a car from a player saves nothing as the thief's own parked car, ever
  const R = await thiefRig(), { flow, S, tick, until, hold, saved } = R; await tick({ jack: true }); await until(() => S.phase === "drive", 30, () => { hold(); return {}; });
  for (let i = 0; i < 20; i++) { hold(); await tick({ gas: 0.4 }); } S.canExit = true; for (let i = 0; i < 400 && S.phase === "drive"; i++) { hold(); await tick({ exit: true }); } for (let i = 0; i < 120; i++) { hold(); await tick(); }
  ok("[no save] the thief gets out of the car they took and walks off: it is not saved as a parked car of theirs", saved.length === 0 && S.stolen === true);
  flow.dispose();
}
console.log(`player take passed: ${n} checks`);
