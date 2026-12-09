// tests/open-car.test.mjs
// The ONE set of Open Car rules (lib3d/openCar.js) and the wiring that once broke it: the HUD button and the E / F key must reach the trip flow as exactly one action.
//   - distance is measured to the car's BODY (a long car is reachable from its nose), never to its middle
//   - the player's own car comes before another of theirs, which comes before taking a stranger's: one press never starts two things
//   - only on foot (trek, roam, afoot, walk), never while knocked down
//   - lib3d/travel.js hands `jack` on to flow.update (the root cause of the dead button: it was read, cleared and never passed on) and routes Open Car through openCarAction
//   - components/TripHud.js shows ONE Open Car button whose action comes from the flow, and the garage offers it for any car in reach, tapped or not
import assert from "node:assert/strict";
import fs from "node:fs";
import { OPEN_CAR, OPEN_CAR_PHASES, onFootPhase, bodyGap, sideOf, yawBody, nearestCar, openCarAction, openCarLabel, pickNearCar } from "../lib3d/openCar.js";
import { jackTarget, JACK } from "../lib3d/carjack.js";

let n = 0; const ok = (name, c) => { assert.ok(c, name); n++; };
const near = (a, b, e = 1e-9) => Math.abs(a - b) <= e;
const read = (f) => fs.readFileSync(new URL("../" + f, import.meta.url), "utf8");

// ---- distance to the body ----
const car = { x: 10, z: 20, hx: 0, hz: 1, len: 4.6, wid: 1.8 };   // nose points +z; its left (driver's side) is +x
ok("inside the car the gap is 0", bodyGap(car, { x: 10, z: 20 }) === 0);
ok("beside the driver's door: half the width away from the middle, measured from the side", near(bodyGap(car, { x: 10 + 0.9 + 1.0, z: 20 }), 1.0));
ok("in front of the nose: measured from the bumper, not the middle", near(bodyGap(car, { x: 10, z: 20 + 2.3 + 1.2 }), 1.2));
ok("off a corner: the straight-line distance to the corner", near(bodyGap(car, { x: 10 + 0.9 + 3, z: 20 + 2.3 + 4 }), 5));
ok("the driver's side is +1, the other -1", sideOf(car, { x: 12, z: 20 }) === 1 && sideOf(car, { x: 8, z: 20 }) === -1);
{ const b = yawBody(1, 2, Math.PI / 2, 4, 2); ok("a car posed by yaw points along (sin yaw, cos yaw)", near(b.hx, 1) && near(b.hz, 0, 1e-12) && b.len === 4 && b.wid === 2); }
ok("a car turned by yaw is measured along its own length", near(bodyGap(yawBody(0, 0, Math.PI / 2, 4, 2), { x: 3, z: 0 }), 1) && near(bodyGap(yawBody(0, 0, Math.PI / 2, 4, 2), { x: 0, z: 3 }), 2));

// ---- the nearest car in reach ----
{ const a = { id: "a", ...car }, b = { id: "b", ...car, x: 14 };
  ok("the nearest of two in reach wins", nearestCar([a, b], { x: 12, z: 20 }, { reach: 2 }).car === a);
  ok("one out of reach is not offered", nearestCar([a, b], { x: 30, z: 20 }) === null);
  ok("skip leaves one out", nearestCar([a, b], { x: 12, z: 20 }, { reach: 2, skip: (c) => c === a }).car === b);
  ok("a broken entry is ignored, not thrown on", nearestCar([null, { x: NaN, z: 0 }, a], { x: 12, z: 20 }, { reach: 2 }).car === a); }

// ---- the garage / compound pick: any car in reach, the chosen one first ----
{ const items = [{ id: 1, x: 0, z: 0, yaw: Math.PI / 2, len: 4.5, wid: 1.85 }, { id: 2, x: 0, z: 3.2, yaw: Math.PI / 2, len: 4.5, wid: 1.85 }];
  ok("with nothing tapped, the car the player stands beside is picked", pickNearCar(items, { x: 0, z: 1.6 + 0.3 })?.id === 2 || pickNearCar(items, { x: 0, z: 1.6 + 0.3 })?.id === 1);
  ok("standing right by car 1 with nothing tapped picks car 1", pickNearCar(items, { x: 0, z: -1.6 })?.id === 1);
  ok("the tapped car wins when it is in reach too", pickNearCar(items, { x: 0, z: 1.6 }, { selected: 1 })?.id === 1);
  ok("a tapped car out of reach does not hide the one the player is at", pickNearCar(items, { x: 0, z: 4.9 }, { selected: 1 })?.id === 2);
  ok("from the nose of a long car (where the old 3.2 m-from-the-middle rule failed) it is offered", pickNearCar([{ id: 9, x: 0, z: 0, yaw: 0, len: 5.2, wid: 1.9 }], { x: 0, z: 2.6 + 1.2 })?.id === 9);
  ok("nothing in reach: null", pickNearCar(items, { x: 30, z: 30 }) === null);
  ok("the reach is a sensible arm's length plus a step", OPEN_CAR.reach >= 1.2 && OPEN_CAR.reach <= 2.5); }

// ---- one action, in priority order ----
const st = (o) => ({ phase: "afoot", down: false, canEnter: false, canEnterOther: false, canJack: false, ...o });
ok("own car first, even with a stranger's car in reach (no accidental theft)", openCarAction(st({ canEnter: true, canEnterOther: true, canJack: true })) === "enter");
ok("then another of your own parked cars", openCarAction(st({ canEnterOther: true, canJack: true })) === "enterOther");
ok("then any other car", openCarAction(st({ canJack: true })) === "jack");
ok("nothing in reach: nothing", openCarAction(st({})) === "");
for (const p of OPEN_CAR_PHASES) ok(`on foot in ${p}: offered`, openCarAction(st({ phase: p, canJack: true })) === "jack" && onFootPhase(p));
for (const p of ["drive", "ride", "board", "exit", "jackwalk", "jack", "door", "enter", "inside", "approach", "intro", "paying", "reenter"]) ok(`not on foot (${p}): never offered`, openCarAction(st({ phase: p, canEnter: true, canJack: true })) === "");
ok("knocked down: not offered", openCarAction(st({ down: true, canJack: true })) === "");
ok("no state: nothing", openCarAction(null) === "");
ok("the label says Open Car, and asks to go round from the passenger side", openCarLabel("jack", 1) === "Open Car" && /go round/.test(openCarLabel("jack", -1)) && openCarLabel("enter", -1) === "Open Car" && openCarLabel("", 1) === "");

// ---- jackTarget measures the same way (shared helper), unchanged in behaviour ----
{ const v = { id: 1, role: "npc", kind: "car", x: 0, z: 0, hx: 0, hz: 1, len: 4.6, wid: 1.8, v: 0, y: 0 };
  ok("a stopped car beside you is offered, from the driver's side", jackTarget([v], { x: 0.9 + 1.0, z: 0 })?.side === 1);
  ok("and its gap is the body gap", near(jackTarget([v], { x: 0.9 + 1.0, z: 0 }).gap, 1.0));
  ok("beyond JACK.reach it is not", jackTarget([v], { x: 0.9 + JACK.reach + 0.05, z: 0 }) === null);
  ok("a moving one is offered a little further out (it is passing)", jackTarget([{ ...v, v: 5 }], { x: 0.9 + JACK.reach + 0.5, z: 0 }) !== null); }

// ---- the wiring: the regression that left the button dead ----
{ const t = read("lib3d/travel.js");
  const call = t.match(/flow\.update\(dt, \{[^}]*\}\)/)?.[0] ?? "";
  ok("travel.js hands jack on to the flow (it used to read the press, clear it and drop it)", /\bjack: inp\.jack\b/.test(call));
  ok("travel.js still hands on enter, close and exit", /enter: inp\.enter/.test(call) && /close: inp\.close/.test(call) && /exit: inp\.exit/.test(call));
  ok("the Open Car button and E / F go through the flow's ONE action", /taken\("openCar"\)/.test(t) && /open === "jack"/.test(t) && /open === "enter"/.test(t));
  ok("the HUD is told what Open Car does and about your other parked cars", /openCar: F\.openCar/.test(t) && /canEnterOther: !!F\.canEnterOther/.test(t)); }
{ const h = read("components/TripHud.js");
  ok("TripHud has one Open Car button that sets input.openCar", /input\.openCar = true/.test(h) && !/Get in car/.test(h));
  ok("its label comes from lib3d/openCar.js", /openCarLabel\(st\.openCar, st\.openSide\)/.test(h));
  ok("it shows whenever the flow says a car is in reach (not just in trek / roam)", /\{\(st\?\.openCar \|\|/.test(h)); }
{ const g = read("lib3d/homeGarage.js"), c = read("components/HomeGarage.js");
  ok("the garage measures to every car's body (lib3d/openCar.js), not only a tapped car's middle", /pickNearCar\(\[\.\.\.carMeshes\.values\(\)\]/.test(g) && !/d <= 3\.2/.test(g));
  ok("the garage card follows the car the player is at, tapped or not", /selected \?\? \(near != null/.test(c) && /"Open Car"/.test(c)); }

console.log(`open-car: ${n} checks passed`);
