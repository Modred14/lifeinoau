// lib3d/tripflow.js
// One journey, as a state machine with no drawing in it (pure JS: runs in the browser and in the tests). lib3d/travel.js draws what this says.
//
//   keke / bus / car with a driver:  intro -> approach (you walk to the vehicle while it drives up) -> board (step in through the right-hand door)
//                                    -> ride (it drives the road route) -> paying -> alight (step out at the kerb) -> walk (to the door) -> door -> enter
//   your own car:                    the same, but the car is already parked and "ride" is "drive": you steer. Getting in is a sequence (walk to the driver's door, it opens,
//                                    you step in and sit, it closes; only then do the controls work), and so is getting out (Exit Car: the car stops, the door opens, you climb out onto a
//                                    clear spot beside it) -> "afoot" (you walk; close the door, or get back in) -> the same walk to the building
//   trek:                            intro -> trek (you walk) -> paying -> walk -> door -> enter
//   the door:                        in "door" you stand in front of a CLOSED door and are offered Open Door. Nothing opens by itself: when you press it you step back just far enough to
//                                    clear the leaf (and no further than there is room for), the leaf swings out, and you go in (walk into the doorway, or press Go in).
//   coming out:                      "inside" -> exitBuilding(portal) -> "leave" (the same walk as going in, run backwards: from just inside the wall, through the open doorway, onto the exit spot
//                                    of the building's portal, lib3d/buildingPortals.js) -> "roam" (you are on foot, free, at the door you came out of; the door swings shut behind you). The
//                                    SAME trip carries on: nothing is reloaded and nobody is teleported. In "roam" a tapped name tag (retarget) sends you on, and coming back to the door offers it again.
//   a new destination:               while on foot (trek, or out of your own car) or at the wheel of your own car, retarget() sends the same trip to another place: the plan is made again from
//                                    where you are, and on foot you are walked there until you take the stick or keys yourself.
//
// Everything that moves does so by elapsed time (dt), through the shared collision world, so frame rate changes nothing and nobody passes through anything.
// The person is a Walker (one controller for the stick, the keys and the automatic route, so they never fight). Vehicles are sim vehicles on the road graph.
// The journey time is whatever the motion adds up to; `eta` is the planner's arithmetic (tripplan.js) applied to where things are right now.
import { Walker, WALK_R } from "./walker.js";
import { KINDS, doorPoint, toWorld, rideProfile } from "./trafficsim.js";
import { remainingSecs } from "./tripplan.js";
import { INTRO_SECONDS, BOARD_SECONDS, ALIGHT_SECONDS, CAR_BOARD_SECONDS, CAR_ALIGHT_SECONDS, EXIT_STOP_SPEED, EXIT_REFUSE_SPEED, SKIP_AFTER } from "../lib/travel.js";
import { skipLanding, SKIP_FADE_OUT, SKIP_HOLD_MIN, SKIP_FADE_IN, SKIP_PRELOAD_MAX, SKIP_MIN_REMAIN_M } from "../lib/rideProfiles.js";
import { boxesOverlap } from "./collide.js";
import { createCar, stepCar, gentleStop, carProfile, CAR } from "./carphysics.js";
import { carMaskAt } from "./roadgraph.js";
import { createRoadFollower, defaultContacts } from "./vehiclepose.js";
import { exitSpots, pickDoorSide } from "./carexit.js";
import { SWING, BACK_SPEED, LEAF_ID, canOpenAt, atThreshold, doorLocal, doorFrame, planDoorOpening, inSwing, swingBlocked, leafBody } from "./doorway.js";
import { portalWalk, portalLength } from "./buildingPortals.js";
import { RETARGET_WHY } from "./tripretarget.js";
import { massOf, liftOf } from "./impact.js";
import { JACK, jackTarget, jackStand, jackDoor, createVictim, isMoving } from "./carjack.js";
import { planParkedCars, parkedNear, PARK } from "./parkedCars.js";
import { onFootPhase, openCarAction } from "./openCar.js";
// Parked cars that have been taken stay gone for as long as the page lives, trip after trip (the same street is planned from the same seed every time, so without this they would be back at the
// next trip). Reloading the page brings the street back as it was. Kept per street seed; `o.parkedTaken` (a Set) replaces it for one flow, and forgetTakenParked() empties it (tests).
const TAKEN_PARKED = new Map();
export const forgetTakenParked = () => TAKEN_PARKED.clear();
import { createAir, canTakeOff, takeOff, land, stepAir, isAirborne, fanOut } from "./flightphysics.js";

const ARRIVE_RADIUS = 14, DOOR_OPEN = 0.9, ENTER_SECONDS = 1.4, BACK_TIMEOUT = 2.6, OPEN_HOLD_MAX = 1.6, MANUAL_EXIT_SECONDS = 2.6, PARK_ASSIST_BELOW = 7, CLOSE_AUTO_M = 4.5, ENTER_REACH_M = 3.2;
/** Going through a doorway (in or out) never takes less than ENTER_SECONDS, and is walked at this pace (m/s). */
const DOORWAY_MPS = 2.4;
/** How long the person waits in the doorway for the room behind it to be ready (o.holdEnter), at the very most: after that they go in whatever it shows. */
export const ENTRY_HOLD_MAX = 12;
/** In "roam": how far from the door you must have walked before standing at it again offers it (so stepping out of it never counts as coming back to it), and how close counts as standing at it. */
const ROAM_REARM_M = 4, ROAM_AT_DOOR_M = 1.2;
const clamp01 = (x) => Math.max(0, Math.min(1, x)), smooth = (x) => { x = clamp01(x); return x * x * (3 - 2 * x); }, lerp = (a, b, k) => a + (b - a) * k;

/**
 * env: { svc, sim }. o: { plan (from planTrip), onArrive(): Promise<boolean>|boolean, onEnter(), onEnd(reason), onNotice(text), rnd }.
 * The caller feeds update(dt, input): input = { dx, dz, mag, run } (a walking direction in the world) and { gas, brake, steer } for your own car (steer +1 = right),
 * plus the one-shot buttons { exit } (Exit Car), { enter } (get back in) and { close } (close the door).
 */
export function createTripFlow(env, o) {
  const { svc, sim } = env, { world, nav, graph } = svc; let mode = o.plan.mode, dims = o.dims ?? null;   // (mode, dims and kind change once, when a car is taken from its driver: see startJack)
  // how your own vehicle sits on the road: its height, pitch and roll from where its tyres touch (the model's real wheel positions when the page gives them, otherwise two axles from its size)
  let follower = createRoadFollower(graph, dims?.wheels?.length ? dims.wheels : defaultContacts(dims?.len, dims?.wid));
  let plan = o.plan, B = plan.B, enterable = o.enterable !== false;   // enterable: the place has a door to open (an open-air place, a statue or a gate has none: you simply stop there)   // dims: { len, wid, id (the car model, for its handling), seat, driver } of the model, when it is not the standard size (a purchased car)
  const driven = !!plan.driven; let ownCar = mode === "car" && !plan.driven, vehicleTrip = mode !== "trek", kind = plan.kind;
  const walker = new Walker(world, nav, { x: plan.start.x, z: plan.start.z, hx: 0, hz: 1 });
  const S = { phase: "intro", t: 0, time: 0, eta: plan.secs, notice: null, ended: false, entered: false, pay: "none", doorK: 0, boardK: 0, alightK: 0, speed: 0, vehDoorK: 0, vehDoorSide: -1, seatK: 0, exiting: false, canExit: false, canEnterOther: false, canEnter: false, canClose: false, canJack: false, jackSide: 0, openCar: "", openSide: 0, jackStage: "", jackStopping: false, carLost: false, stolenVeh: "", stolen: false,
    skipReady: false, skipFade: 0, skipStage: "", skipJumps: 0, skipUsed: false, door: "closed", hinge: "left", canOpen: false, canGoIn: false, auto: false, target: 0, hits: 0, down: false, struck: 0 };   // door: "closed" | "back" | "opening" | "open" | "closing"
  let free = !!o.free;   // a free drive: your own car on the road with no destination yet (leaving your compound). Nothing is "arrived at" until a place is chosen (retarget).
  let hero = null, own = null, inProf = null, heroT = 0, rideMoveT = 0, rideMoveWall = null, skipSt = null, spawnAt = 0, spawnTries = 0, waitedForVehicle = 0, boardFrom = null, alightTo = null, lastEta = -1, retargeted = false, approachDoor = null, departed = false, alightFrom = null;
  let dframe = null, dBack = null, dHeld = 0, dStall = 0, dT = 0, arrivals = 0, enterSecs = ENTER_SECONDS, enterPts = null;
  let leave = null, roamArmed = false, holdT = 0;   // leave: { portal, secs } while coming out of a building
  let doorSide = -1, doorStart = 0, doorTarget = 0, closeAsk = false, exitAsk = false, exitTo = null, exitArrival = false, exitSeat = null, reTo = null;
  const person = { visible: true, seated: false, seat: null, x: plan.start.x, z: plan.start.z, hx: 0, hz: 1 };

  const go = (p) => { S.phase = p; S.t = 0; };
  const notice = (m) => { S.notice = m; o.onNotice?.(m); };
  const end = (why) => { if (S.ended) return; S.ended = true; o.onEnd?.(why); };
  const heroPose = () => (own ? { x: own.x, z: own.z, hx: own.hx, hz: own.hz, wid: own.wid } : hero ? { x: hero.x, z: hero.z, hx: hero.hx, hz: hero.hz, wid: hero.wid } : null);
  const vehicleId = () => (own ? "own" : hero ? "veh" + hero.id : null);

  // ---- vehicles ----
  function spawnVehicle() {
    const def = KINDS[kind];
    if (ownCar) { // your car is already waiting at the kerb
      const lane = plan.pick.lane, s0 = Math.max(0, plan.pick.s - 4), r = graph.makeRoute([{ kind: "lane", id: lane.id, s0, s1: Math.min(lane.len, plan.pick.s + 4) }], plan.opts); if (!r) return false;
      hero = sim.addHero(kind, r, { s: plan.pick.s - s0, v: 0, hold: true, len: dims?.len, wid: dims?.wid, cruise: plan.profile.cruise, aMax: plan.profile.accel, brake: plan.profile.brake }); hero.color = "#1c1d21"; hero.ignoreExt = new Set(["player"]); return true;
    }
    const r = plan.inbound ?? graph.makeRoute([{ kind: "lane", id: plan.pick.lane.id, s0: Math.max(0, plan.pick.s - 3), s1: plan.pick.s }], plan.opts); if (!r) return false;
    const p0 = r.path.at(0, {}); const need = (dims?.len ?? def.len) + 4; if (!sim.spotFree(p0.x, p0.z, need)) { sim.clearSpot(p0.x, p0.z, need); if (!sim.spotFree(p0.x, p0.z, need) && spawnTries++ < 30) return false; }   // other traffic parked on the spot moves on at once, so the approach is never held up
    hero = sim.addHero(kind, r, { v: plan.inV0 ?? 0, len: dims?.len, wid: dims?.wid, cruise: plan.profile.cruise, aMax: plan.profile.accel, brake: plan.profile.brake }); hero.ignoreExt = new Set(["player"]);
    // the vehicle comes up the road at a real pace, already rolling, and brakes to a stop at the kerb (its recorded motion, played kinematically so it arrives exactly where and when the plan says)
    inProf = rideProfile(r, plan.params, null, plan.inV0 ?? 0); hero.kinematic = true; heroT = 0; return true;
  }
  const stoppedAtPickup = () => hero && hero.v < 0.2 && (ownCar || hero.s >= hero.route.len - 0.9);   // your own car is already parked there

  // ---- own car controller ----
  // A car high on the expressway or a ramp is not on the ground: people and the traffic below it neither see nor stop for it (the ground cars and walkers of the campus live at height 0).
  const ELEVATED = 2.5;
  function publishOwn() {
    if (S.carLost) return;   // a car that was taken off the player is no longer in their world: it is not a body again
    if (own.h > ELEVATED) { world.removeBody("own"); sim.removeExternal("own"); return; }
    world.setBody("own", { x: own.x, z: own.z, hx: own.hx, hz: own.hz, hl: own.len / 2, hw: own.wid / 2 }); sim.setExternal("own", { x: own.x, z: own.z, hx: own.hx, hz: own.hz, len: own.len, wid: own.wid, v: own.v });
  }
  function makeOwn() { const h = hero; own = Object.assign(createCar({ x: h.x, z: h.z, ang: Math.atan2(h.hx, h.hz) }), { len: h.len, wid: h.wid, kind, P: carProfile(dims?.id), lv: 0, h: 0, slope: 0, air: createAir() }); sim.remove(h); hero = null; own.pen = ownProbe(own.x, own.z, own.hx, own.hz)?.pen ?? 0; follower.reset(own); publishOwn(); }
  /** The player's own car standing where it is parked (the compound): no road lane, no traffic hero. `p` = { x, z, hx, hz, len, wid }. */
  function makeOwnAt(p) {
    own = Object.assign(createCar({ x: p.x, z: p.z, ang: Math.atan2(p.hx, p.hz) }), { len: p.len, wid: p.wid, kind, P: carProfile(dims?.id), lv: 0, h: 0, slope: 0, air: createAir() });
    own.pen = ownProbe(own.x, own.z, own.hx, own.hz)?.pen ?? 0; follower.reset(own); publishOwn();
  }
  const onRoad = (x, z) => graph.surfaceAt(x, z, onRoad.s ??= {}).cls === 1;      // the ground: people, door checks, kerbside exits
  const carSurf = {};
  /** Is (x, z) road for your own car, on the level it is on (the ground, or the expressway deck) and, where roads cross, at the height it is at? */
  const onRoadOwn = (x, z, mask) => graph.surfaceAt(x, z, carSurf, mask, own.h).cls === 1 || (!!o.drivable && own.h < 1 && o.drivable(x, z));   // o.drivable: the player's own compound (lib3d/homeSite.js), which a car may drive over as well as the road
  /**
   * Why a pose is not allowed for your own car: null when it is fine, otherwise { pen, why } with why = "road" (a part of it would be off the carriageway), "building" or "vehicle".
   * `pen` says how bad the place is, so the physics can let a car that is already touching something move AWAY from it (it is never pinned) but never further in.
   */
  function ownProbe(x, z, hx, hz) {
    const hl = own.len / 2, hw = own.wid / 2, rx = -hz, rz = hx; let pen = 0, why = null;
    const mask = carMaskAt(graph.levelAt(x, z, own.lv, own.h).lv, own.h), high = own.h > ELEVATED;      // high up, the ground below (buildings, the lake, other traffic) is not in the way
    for (const u of [-hl, 0, hl]) for (const w of [-hw, 0, hw]) if (!onRoadOwn(x + hx * u + rx * w, z + hz * u + rz * w, mask)) { pen++; why = "road"; }
    if (!high && world.boxBlocked(x, z, hx, hz, hl, hw, 0.05)) { pen += 100; why = "building"; }
    const me = { x, z, hx, hz, hl, hw };
    if (!high) for (const b of sim.vehicles) {
      if (Math.abs(b.x - x) > 8 || Math.abs(b.z - z) > 8) continue;
      if (!boxesOverlap(me, { x: b.x, z: b.z, hx: b.hx, hz: b.hz, hl: b.len / 2, hw: b.wid / 2 }, 0.05)) continue;
      pen += 50 + Math.round(20 * Math.max(0, 1 - Math.hypot(x - b.x, z - b.z) / (hl + b.len / 2))); why = "vehicle";
    }
    return pen ? { pen, why } : null;
  }
  /**
   * Which level the car is on (the ground, or the expressway deck: they are different roads at the same place) and how high the road is under it. Done after every move; the probe asks
   * levelAt itself for a position it has not reached yet. `slope` is the climb of the road ahead (radians, + uphill) so the body can lean with a ramp.
   */
  function updateLevel(dt = 1 / 60) {
    own.lv = graph.levelAt(own.x, own.z, own.lv, own.h).lv;
    follower.update(own, dt);      // own.h (the road under the middle of the car), own.slope (its pitch) and own.road { y, pitch, roll } for the drawing: from the wheels' contacts, lib3d/vehiclepose.js
  }
  /** Asking to get out: the car brakes itself to a stop (not at once, and not at all if it is going far too fast), then the door opens. */
  function requestExit() {
    if (exitAsk || S.phase !== "drive") return;
    if (own.air && isAirborne(own.air)) { notice("You cannot get out while flying. Land first (T)."); return; }
    if (own.h > 0.8) { notice("You cannot get out on the expressway or its ramps. Drive down to a normal road first."); return; }
    if (own.v > EXIT_REFUSE_SPEED) { notice("Slow down before you get out."); return; }
    if (!pickExit()) { notice("There is no room to get out here. Move the car and try again."); return; }
    exitAsk = true; S.exiting = true;
  }
  /**
   * Did your car hit anyone this frame (a pedestrian, another player on the road)? The whole path of the frame is swept (lib3d/impact.js), so a car at 90 m/s cannot skip over a person
   * however long the frame; whoever is hit is thrown by the car's speed at that moment and weight, and the car gives up the momentum it passed on (a few percent of its speed).
   * Only on the ground: high on the expressway or a ramp there is nobody to hit.
   */
  function strikePeople(q0) {
    if (own.h > 0.8 || (Math.abs(q0.v) < 1 && Math.abs(own.v) < 1)) return;
    const r = sim.strike(q0, { x: own.x, z: own.z, hx: own.hx, hz: own.hz, v: own.v }, { len: own.len, wid: own.wid, mass: massOf(kind, dims?.id), lift: liftOf(kind, dims?.id) }, "own");
    if (!r.hits) return; const was = own.v; own.v += r.dv; if ((was > 0 && own.v < 0) || (was < 0 && own.v > 0)) own.v = 0; S.hits += r.hits;
  }
  /** Is the road under the car free to land on (road, no building, no vehicle), as it would be with the wheels down? Looked at with the car temporarily on the ground. */
  function landingClear() { const h = own.h, lv = own.lv; own.h = 0; own.lv = 0; try { return !ownProbe(own.x, own.z, own.hx, own.hz) && graph.levelAt(own.x, own.z, 0, 0).lv === 0; } finally { own.h = h; own.lv = lv; } }
  /** The Fly / Land button or T: a flying car takes off from a stop on a normal road, or starts to land. */
  function toggleFlight() {
    const a = own.air; if (!a || !own.P.flies) { notice("This car cannot fly."); return; }
    if (isAirborne(a)) { land(a); return; }
    if (exitAsk) return;
    const g = canTakeOff(own, a, own.h < 0.8 && graph.levelAt(own.x, own.z, own.lv, own.h).lv === 0);
    if (!g.ok) { notice(g.why); return; }
    takeOff(own, a); exitAsk = false; S.exiting = false;
  }
  /** One step of a flying car: lib3d/flightphysics.js moves it; the ground game does not see it (no road, building or traffic checks) until it is back on the road. */
  function flyOwn(dt, inp) {
    const a = own.air, r = stepAir(own, a, { gas: inp.gas ?? 0, brake: inp.brake ?? 0, steer: inp.steer ?? 0, climb: inp.climb ?? 0 }, dt, { landingClear });
    if (r.notice) notice(r.notice);
    own.road = { y: own.h, pitch: a.pitch, roll: a.roll }; own.slope = 0;      // the flight attitude takes the same road in the drawing as a car's ride: + pitch is nose up, + roll is the left side up (lib3d/heading.js)
    if (r.landed) { updateLevel(dt); own.pen = ownProbe(own.x, own.z, own.hx, own.hz)?.pen ?? 0; }
    publishOwn();
    return { near: false, drv: { gas: inp.gas ?? 0, brake: inp.brake ?? 0, steer: inp.steer ?? 0 } };
  }
  function driveOwn(dt, inp) {
    if (inp.fly) toggleFlight();
    if (own.air && isAirborne(own.air)) { if (inp.exit) requestExit(); return flyOwn(dt, inp); }
    if (inp.exit) requestExit();
    let drv = { gas: inp.gas ?? 0, brake: inp.brake ?? 0, steer: inp.steer ?? 0 };
    const dist = plan.drop ? Math.hypot(own.x - plan.drop.x, own.z - plan.drop.z) : Infinity, near = !free && dist < ARRIVE_RADIUS && own.h < 1.0;   // driving over the place on the expressway is not arriving at it
    if (exitAsk && drv.gas > 0.3 && !lost) { exitAsk = false; S.exiting = false; }     // you changed your mind: you pressed the gas
    if (exitAsk) drv = gentleStop(own, Math.min(4.5, own.P.brake * 0.6), own.P);
    else if (near && own.v > 0.3 && own.v < PARK_ASSIST_BELOW && !drv.gas) drv.brake = Math.max(drv.brake, 0.4);   // by the drop-off the car helps you park: it eases to a stop if you let go of the gas
    const q0 = { x: own.x, z: own.z, hx: own.hx, hz: own.hz, v: own.v };
    stepCar(own, drv, dt, ownProbe, own.P); updateLevel(dt); publishOwn();
    strikePeople(q0);
    return { near, drv };
  }
  /** Where a stopped car's door and the way out are, with the cars and the world as they are now. */
  const carBox = () => { const p = heroPose(); return { x: p.x, z: p.z, hx: p.hx, hz: p.hz, len: p.len ?? (own ?? hero)?.len ?? KINDS[kind].len, wid: p.wid ?? (own ?? hero)?.wid ?? KINDS[kind].wid }; };
  const exitCtx = () => ({ world, onRoad, vehicles: sim.vehicles.filter((b) => b !== hero).map((b) => ({ x: b.x, z: b.z, hx: b.hx, hz: b.hz, len: b.len, wid: b.wid })) });
  const pickExit = () => exitSpots(carBox(), KINDS[kind], exitCtx(), { preferSide: ownCar ? 1 : -1 })[0] ?? null;
  /** Which door to get in by (the driver's, unless something is in the way there). */
  function chooseDoorSide() {
    if (!ownCar) return -1; const hp = heroPose(), box = { ...hp, kind };
    return pickDoorSide((side) => doorPoint(box, kind, side), world, sim.vehicles.filter((b) => b !== hero).map((b) => ({ x: b.x, z: b.z, hx: b.hx, hz: b.hz, len: b.len, wid: b.wid })), hp);
  }
  const doorStand = (hp = heroPose()) => doorPoint({ ...hp, kind }, kind, doorSide);
  /** The line of the door itself (where a person passes through the side of the car) and the seat, in the world. */
  const threshold = (hp, side) => toWorld(hp, { x: side * ((hp.wid ?? KINDS[kind].wid) / 2 - 0.12), z: side > 0 ? KINDS[kind].doorZL ?? KINDS[kind].doorZ : KINDS[kind].doorZ });

  // ---- phases ----
  function startApproach() {
    go("approach"); approachDoor = plan.doorIn;
    if (ownCar && own) {   // your car was left standing here earlier (lib/roadParking.js): nothing is spawned, you walk to its real door
      doorSide = chooseDoorSide(); S.vehDoorSide = doorSide; approachDoor = doorStand(); const r = nav.plan(walker.x, walker.z, approachDoor.x, approachDoor.z, { ignore: new Set(["own"]) });
      if (r.ok) walker.follow(r, { goal: approachDoor, tolerance: 0.4, ignore: new Set(["own"]) }); else { notice("You cannot get to your car from here."); end("unreachable"); }
      spawnAt = 0; return;
    }
    walker.follow(plan.walkIn, { goal: plan.doorIn, tolerance: 0.4, onDone: (why) => { if (why === "blocked") { notice("You cannot get to the " + kindName() + " from here."); end("unreachable"); } } });
    if (ownCar && spawnVehicle()) { doorSide = chooseDoorSide(); S.vehDoorSide = doorSide; }
    spawnAt = 0;   // the vehicle sets off as you do, and both get there together
  }
  const seatLocal = () => (ownCar ? dims?.driver ?? KINDS[kind].driver ?? dims?.seat ?? KINDS[kind].seat : dims?.seat ?? KINDS[kind].seat);   // you drive your own car; in everything else you are a passenger
  const kindName = () => (mode === "car" ? "car" : mode);
  function retarget() { // the vehicle stopped somewhere a little different from the plan: walk to its real door
    const d = doorStand(); if (Math.hypot(d.x - approachDoor.x, d.z - approachDoor.z) < 1.0) return; approachDoor = d;
    const r = nav.plan(walker.x, walker.z, d.x, d.z); if (r.ok) walker.follow(r, { goal: d, tolerance: 0.4 });
  }
  const hasDoors = () => mode === "car";     // a car has doors that open; a keke and a bus are open or have their own door
  const boardSecs = () => (hasDoors() ? CAR_BOARD_SECONDS : BOARD_SECONDS), alightSecs = () => (hasDoors() ? CAR_ALIGHT_SECONDS : ALIGHT_SECONDS);
  function startBoard() {
    const hp = heroPose(); boardFrom = { x: walker.x, z: walker.z }; walker.cancelRoute(); walker.ignore = new Set([vehicleId()]); closeAsk = false;
    if (hasDoors()) { S.vehDoorSide = doorSide = ownCar ? doorSide : -1; doorStart = S.vehDoorK; }
    go("board"); person.seated = false; S.hx = hp.hx;
  }
  function startRide() {
    if (ownCar) { if (!own) makeOwn(); else { own.v = 0; own.thr = own.brk = 0; } exitAsk = false; S.exiting = false; S.seatK = 1; S.vehDoorK = 0; go("drive"); return; }
    sim.setRoute(hero, plan.route, {}); hero.hold = false; hero.stopAt = null; hero.kinematic = false; heroT = 0; rideMoveT = 0; rideMoveWall = null; skipSt = null; go("ride");   // DRIVEN by the traffic model (lib3d/trafficsim.js stepVehicle), not played from a recording: it keeps its distance, gives way at junctions, stops for people ahead and brakes for the kerb, at the pace of its profile (lib/rideProfiles.js)
  }
  // Arriving: the fare is settled with the server IN THE BACKGROUND. The traveller does not stand still waiting for the answer: they step out and walk to the door at once
  // (movement is local). The server stays the authority: if it refuses (or the request finally fails) the trip ends as "failed" and the page rolls the player back to where
  // the server says they are; and the one thing that does wait for the answer is going INTO the building, because what a place lets you do depends on the server's record.
  function payFare() {
    S.pay = "pending"; const ticket = ++arrivals;   // an answer about an EARLIER arrival (you changed your mind and went elsewhere) must not decide this one
    const settle = (ok) => { if (S.ended || ticket !== arrivals) return; if (ok === false) { S.pay = "failed"; end("failed"); } else S.pay = "paid"; };
    let r; try { r = o.onArrive?.() ?? true; } catch { r = false; }
    if (r && typeof r.then === "function") { r.then(settle, () => settle(false)); return true; }
    settle(r); return false;
  }
  function arrive() { go("paying"); const pending = payFare(); if (pending || !S.ended) startAlight(); }
  function startAlight() {
    if (mode === "trek") { startWalk(); return; }
    if (hasDoors()) { beginExit(true); return; }
    const hp = heroPose(), d = doorPoint({ ...hp, kind }), st = nav.stand(d.x, d.z); alightTo = world.blockedAt(d.x, d.z, WALK_R + 0.02) ? st : d; alightFrom = { x: walker.x, z: walker.z }; go("alight");
  }
  /**
   * Getting out of a car (arrival: the trip's own step out at the kerb; otherwise you asked: Exit Car). The car is stopped. A safe spot beside it is chosen first
   * (clear of walls, other vehicles and the car), then the door opens, the person climbs out through it onto that spot, and only then do they walk.
   */
  function beginExit(arrival) {
    const hp = heroPose(), box = carBox(), sp = pickExit(); exitArrival = arrival; exitAsk = false; S.exiting = false; closeAsk = false;
    if (own && (sp || arrival)) { own.v = 0; own.thr = own.brk = 0; own.yawRate = 0; own.steer = 0; publishOwn(); }   // a car you get out of stands still (an arrival stops it within a creep of the bay): traffic must not see a moving obstacle where it is parked
    if (!sp && !arrival) { notice("There is no room to get out here. Move the car and try again."); return false; }
    const side = sp?.side ?? (ownCar ? 1 : -1), d = sp ?? (() => { const st = doorPoint({ ...hp, kind }, kind, side), q = nav.stand(st.x, st.z); return { x: q.x, z: q.z, side, door: threshold(box, side) }; })();
    exitTo = d; doorSide = d.side; S.vehDoorSide = doorSide; exitSeat = toWorld(hp, seatLocal()); doorStart = S.vehDoorK;
    alightFrom = { x: walker.x, z: walker.z }; walker.cancelRoute(); walker.ignore = new Set([vehicleId()]); go("exit"); return true;
  }
  function startWalk() {
    // The first leg is planned past the vehicle you have just got out of: it stands within a metre of you, and on a street where a wall is only a few metres away the planner finds no way round it
    // (the keke at a kerb 3 m from a building); it drives off while you walk.
    walker.ignore = null; const r = nav.plan(walker.x, walker.z, plan.goal.x, plan.goal.z, { ignore: new Set([vehicleId()]) });
    if (!r.ok) { notice("The way to the door is blocked."); end("unreachable"); return; }
    go("walk"); walker.follow(r, { goal: plan.goal, tolerance: 0.45 });
    if (hero && driven) { hero.kinematic = false; hero.role = "npc"; hero.hold = false; hero.stopAt = null; hero.cruise = Math.min(hero.cruise, 9); sim.setRoute(hero, sim.wander(hero.laneId, hero.laneS, 600)); departed = true; }
  }

  // ---- moving the person by hand through the door sequences (the walker is placed, not steered: the car is in the way of any real walking) ----
  function moveWalkerTo(x, z, dt, fx, fz) {
    const dx = x - walker.x, dz = z - walker.z; walker.speed = Math.min(1.6, Math.hypot(dx, dz) / Math.max(dt, 1e-3)); walker.x = x; walker.z = z; walker.vx = walker.vz = 0;
    const moving = Math.hypot(dx, dz) > 0.0015, tx = moving ? dx : fx, tz = moving ? dz : fz, tl = Math.hypot(tx, tz);
    if (tl > 1e-6) { const k = 1 - Math.exp(-dt * 11); let hx = walker.hx + (tx / tl - walker.hx) * k, hz = walker.hz + (tz / tl - walker.hz) * k; const l = Math.hypot(hx, hz) || 1; walker.hx = hx / l; walker.hz = hz / l; }
  }
  const stepDoor = (dt, target) => { S.vehDoorK += Math.max(-dt / 0.5, Math.min(dt / 0.5, target - S.vehDoorK)); };
  function distToCar(x, z) { const b = carBox(), dx = x - b.x, dz = z - b.z, u = dx * b.hx + dz * b.hz, w = -dx * b.hz + dz * b.hx; return Math.hypot(u - Math.max(-b.len / 2, Math.min(b.len / 2, u)), w - Math.max(-b.wid / 2, Math.min(b.wid / 2, w))); }
  /** Walk up, open the door, step in and sit, close the door: the controls only work when this is over. */
  function boardCar(hp, dt) {
    const t = S.t, T = boardSecs(), th = threshold(hp, doorSide), seat = toWorld(hp, seatLocal()), a = smooth((t - 1.1) / 0.9), b = smooth((t - 1.9) / 1.0);
    S.vehDoorK = Math.max(smooth((t - 0.4) / 0.7), doorStart) * (1 - smooth((t - (T - 1.1)) / 0.8));
    S.seatK = smooth((t - 1.8) / 1.2); person.seated = S.seatK >= 0.5; if (b >= 1) person.seat = seatLocal();
    moveWalkerTo(lerp(lerp(boardFrom.x, th.x, a), seat.x, b), lerp(lerp(boardFrom.z, th.z, a), seat.z, b), dt, t < 1.1 ? th.x - boardFrom.x : hp.hx, t < 1.1 ? th.z - boardFrom.z : hp.hz);
    if (t >= T) { S.vehDoorK = 0; S.seatK = 1; walker.speed = 0; walker.hx = hp.hx; walker.hz = hp.hz; walker.ignore = null; startRide(); }
  }
  /** Open the door, climb out through it and step clear onto the chosen spot. For an arrival the door is then closed and the walk to the building starts; for Exit Car you are on foot at once, door open. */
  function exitCar(hp, dt) {
    const t = S.t, T = exitArrival ? CAR_ALIGHT_SECONDS : MANUAL_EXIT_SECONDS, a = smooth((t - 0.7) / 0.9), b = smooth((t - 1.5) / 0.9), open = Math.max(smooth(t / 0.7), doorStart);
    S.vehDoorK = exitArrival ? open * (1 - smooth((t - (T - 0.8)) / 0.6)) : open; S.seatK = 1 - smooth((t - 0.7) / 1.0); person.seated = S.seatK >= 0.5;
    const x = lerp(lerp(exitSeat.x, exitTo.door.x, a), exitTo.x, b), z = lerp(lerp(exitSeat.z, exitTo.door.z, a), exitTo.z, b);
    moveWalkerTo(x, z, dt, exitTo.door.x - exitSeat.x, exitTo.door.z - exitSeat.z); S.alightK = Math.min(1, t / T);
    if (t < T) return;
    person.seated = false; S.seatK = 0; walker.ignore = null; walker.place(exitTo.x, exitTo.z);
    if (exitArrival) { S.vehDoorK = 0; startWalk(); } else { S.vehDoorK = 1; doorTarget = 1; closeAsk = false; go("afoot"); if (lost) finishLoss(); else if (ownCar && !S.stolen && !S.stolenVeh) { try { o.onParked?.(heroPose()); } catch { /* a refused save must never stop the game */ } } }   // your own car now stands where you left it
  }
  /** Enter was pressed beside another of the player's own parked cars: hand it to the trip owner (the map), which swaps the active car and restarts the trip on foot beside it. */
  function enterOther() { const slot = o.otherCar?.(walker.x, walker.z); if (!slot) return false; walker.vx = walker.vz = 0; try { o.onEnterOther?.(slot, { x: walker.x, z: walker.z, hx: walker.hx, hz: walker.hz }); } catch { /* a refused switch leaves them standing */ } return true; }
  function startReenter() {
    const hp = heroPose(); doorSide = chooseDoorSide(); S.vehDoorSide = doorSide; reTo = doorStand(hp);
    const r = nav.plan(walker.x, walker.z, reTo.x, reTo.z, { ignore: new Set(["own"]) }); if (!r.ok) { notice("You cannot get to the car door from here."); return; }
    walker.follow(r, { goal: reTo, tolerance: 0.4, ignore: new Set(["own"]) }); closeAsk = false; go("reenter");   // follow() sets the ignore list itself, so it is passed here: the car being walked to is not in the way
  }

  // ---- the door: it stays shut until the player asks, and never swings into them ----
  const turnToward = (dt, hx, hz, rate = 6) => { const k = 1 - Math.exp(-dt * rate); let x = walker.hx + (hx - walker.hx) * k, z = walker.hz + (hz - walker.hz) * k; const l = Math.hypot(x, z) || 1; walker.hx = x / l; walker.hz = z / l; };
  const hasDoor = () => !!B.building && enterable;
  const setLeaf = () => { const b = dframe ? leafBody(dframe, S.doorK * SWING) : null; if (b) world.setBody(LEAF_ID, b); else world.removeBody(LEAF_ID); };
  const shutDoor = () => { S.door = "closed"; S.doorK = 0; S.canOpen = S.canGoIn = false; dframe = null; world.removeBody(LEAF_ID); };
  /** Open Door was pressed. One press at a time: a second press while the door is moving, or open, does nothing. */
  function pressDoor() {
    if (S.ended || S.phase !== "door" || !hasDoor() || S.door !== "closed" || S.pay === "failed") return false;
    if (!canOpenAt(B.door, walker.x, walker.z).ok) { notice("Step up to the door first."); return false; }
    const pl = planDoorOpening(world, B.door, { x: walker.x, z: walker.z }, { isRoad: onRoad });
    if (!pl.ok) { notice(pl.text); return false; }
    dframe = pl.frame; S.hinge = pl.hinge; dBack = pl.back; walker.cancelRoute(); walker.vx = walker.vz = 0; dT = dHeld = dStall = 0; S.canOpen = false;
    S.door = pl.dist > 0.02 ? "back" : "opening"; return true;
  }
  /** Go in through the open door (the button; walking into the doorway does the same). You must be lined up with the opening, so the walk in never crosses the leaf. */
  function enterNow() {
    if (S.ended || S.phase !== "door" || S.door !== "open") return false;
    const l = doorLocal(B.door, walker.x, walker.z); if (l.v > 4 || Math.abs(l.u) > B.door.width / 2 - 0.15) { notice("Walk up to the open doorway to go in."); return false; }
    beginEnter(); return true;
  }
  function beginEnter() {
    const D = B.door, p1 = { x: D.x + D.nx * 0.5, z: D.z + D.nz * 0.5 }, p2 = { x: D.x - D.nx * 1.6, z: D.z - D.nz * 1.6 }, l1 = Math.hypot(p1.x - walker.x, p1.z - walker.z), l2 = Math.hypot(p2.x - p1.x, p2.z - p1.z);
    S.canOpen = S.canGoIn = false; enterPts = { p0: { x: walker.x, z: walker.z }, p1, p2, l1, l2 }; enterSecs = Math.max(ENTER_SECONDS, (l1 + l2) / 2.4); go("enter");
  }
  function stepBack(dt) {
    const D = B.door, dx = dBack.x - walker.x, dz = dBack.z - walker.z, dl = Math.hypot(dx, dz); dT += dt; walker.vx = walker.vz = 0; turnToward(dt, -D.nx, -D.nz, 9);   // the person keeps looking at the door
    const giveUp = (m) => { walker.speed = 0; shutDoor(); notice(m); };
    if (dl > 0.004 && dT < BACK_TIMEOUT) {   // walk right up to the planned spot: it was chosen on the very edge of the swept area, so stopping short would put the person back inside it
      const sp = Math.min(dl, BACK_SPEED * dt), r = world.moveCircle(walker.x, walker.z, (dx / dl) * sp, (dz / dl) * sp, WALK_R); dStall = r.moved < sp * 0.25 ? dStall + dt : 0;
      walker.x = r.x; walker.z = r.z; walker.speed = BACK_SPEED * 0.9; if (dStall > 0.6) giveUp("There is no room to step back. Move to a clearer spot and try again.");
    } else if (inSwing(dframe, walker.x, walker.z, WALK_R + 0.08)) giveUp("There is no room to open the door from here. Move to a clearer spot and try again.");
    else { walker.speed = 0; S.door = "opening"; dHeld = 0; }
  }
  function swingDoor(dt, dir) {
    walker.step(dt, null);   // the person stands still while the leaf moves
    if (dir > 0) {
      const k = Math.min(1, S.doorK + dt / DOOR_OPEN);
      // never through the person, and never through something that has moved into the way (a vehicle pulling up): the leaf waits, and gives up after a moment
      if (inSwing(dframe, walker.x, walker.z, WALK_R + 0.06, k * SWING) || swingBlocked(world, dframe, k * SWING)) { dHeld += dt; if (dHeld > OPEN_HOLD_MAX) { notice("Something is in the way of the door."); dHeld = 0; S.door = "closing"; } return; }
      dHeld = 0; S.doorK = k; setLeaf(); if (k >= 1) S.door = "open";
    } else { S.doorK = Math.max(0, S.doorK - (dt / DOOR_OPEN) * 1.4); setLeaf(); if (S.doorK <= 0) shutDoor(); }
  }
  function doorPhase(dt, walkIn) {
    S.canOpen = S.canGoIn = false;
    if (!hasDoor()) { walker.step(dt, null); if (S.t > 0.6 && entryReady(dt)) finishEnter(); return; }   // an open-air place, a statue or a gate: you stop there, and that is that
    const D = B.door;
    if (S.door === "closed" || S.door === "open") {
      walker.step(dt, walkIn);
      if (S.door === "closed") { const n = canOpenAt(D, walker.x, walker.z); S.canOpen = n.ok && S.pay !== "failed"; if (n.ok && walker.speed < 0.2 && !(walkIn.mag > 0.06)) turnToward(dt, -D.nx, -D.nz); }   // standing at the door, you face it
      else { const l = doorLocal(D, walker.x, walker.z); S.canGoIn = l.v <= 4 && Math.abs(l.u) <= D.width / 2 - 0.15; if (atThreshold(D, walker.x, walker.z) && S.pay !== "pending") beginEnter(); }
    } else if (S.door === "back") stepBack(dt);
    else swingDoor(dt, S.door === "opening" ? 1 : -1);
  }

  // ---- taking a car from the person driving it (lib3d/carjack.js has the rules; this runs the sequence) ----
  // trek/roam (on foot, no car in play) --"Steal Vehicle"--> jackwalk (go round to the driver's door: a player on the far side is walked round) --> jack (the door opens, the driver is startled,
  // resists, is pulled out through it onto a clear spot and runs off) --> board (the ordinary getting-in: the player steps in through the open door, sits, the door closes) --> drive.
  // Only at the moment the player reaches the door does the computer-driven car become theirs: it is removed from the traffic (so nothing drives it any more) and becomes the own car,
  // with the same physics and handling as any car of the player's (lib3d/carphysics.js); o.makeStolen() gives the drawing its full model with doors.
  // ---- empty cars parked at the roadside (lib3d/parkedCars.js) ----
  // All of them are planned once (the same cars every trip); only those near the person exist as collision bodies and are drawn (flow.parked), so the world stays cheap. They are taken
  // like a car with a driver, with nobody to pull out: the door opens and the player gets in. A taken car is gone for the rest of the trip.
  const takenIds = o.parkedTaken ?? (TAKEN_PARKED.get(o.parkedSeed ?? 1) ?? TAKEN_PARKED.set(o.parkedSeed ?? 1, new Set()).get(o.parkedSeed ?? 1));   // parked cars taken so far: they stay gone, whatever the street is re-planned to, and on later trips
  const along = (w, r) => { const out = [], pts = w?.pts ?? []; for (let i = 1; i < pts.length; i++) { const [ax, az] = pts[i - 1], [bx, bz] = pts[i], n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 4)); for (let k = 0; k <= n; k++) out.push([{ x: ax + (bx - ax) * k / n, z: az + (bz - az) * k / n }, r]); } return out; };
  // The street's parked cars for THIS plan: they are never put where the trip starts, ends, drops off or picks up, on the walk from the drop-off to the door and back, where the player's own car stands, at the door they
  // come out of, or on any compound ground a car must drive out over (o.drivable). The plan can change mid-trip (a new destination): the street is planned again for it.
  const makeParked = () => o.noParked ? [] : planParkedCars({ graph, world, seed: o.parkedSeed ?? 1, clear: o.drivable ?? null,
    avoid: [[plan.start, 12], [plan.goal, 12], [plan.doorIn, 12], [plan.doorOut, 12], [plan.pick, 12], [plan.drop, 14], [o.parked, 40], [o.pose, 40], [o.roam, 30], [o.roamPose, 30], ...along(plan.walkIn, 6), ...along(plan.walkOut, 6)]
      .filter(([q]) => q && Number.isFinite(q.x) && Number.isFinite(q.z)).map(([q, r]) => ({ x: q.x, z: q.z, r })) }).filter((c) => !takenIds.has(c.id));
  let parkedAll = makeParked();
  let parkedAct = [], parkedT = 0;
  const bodyOf = (c) => ({ x: c.x, z: c.z, hx: c.hx, hz: c.hz, hl: c.len / 2, hw: c.wid / 2 });
  function syncParked() {
    const at = own ?? walker, next = parkedNear(parkedAll, at.x, at.z, PARK.activeR), keep = new Set(next);
    for (const c of parkedAct) if (!keep.has(c)) world.removeBody("veh" + c.id);
    for (const c of next) if (!parkedAct.includes(c)) world.setBody("veh" + c.id, bodyOf(c));
    parkedAct = next;
    const oth = othersNow(), ids = new Set(oth.map((q) => "veh" + q.id)); for (const id of othersBodies) if (!ids.has(id)) world.removeBody(id); for (const q of oth) world.setBody("veh" + q.id, bodyOf(q)); othersBodies = ids;
  }
  // Cars other real players are in (o.others(): the page says which, with where they are drawn and how fast they go). Standing still, one can be taken like any other: the SERVER decides first
  // (o.claimPlayerCar: one thief wins, the owner is told and gets out), and only then does the door open. They are bodies in the world so nobody walks through them.
  const takenPlayers = new Set();   // player cars taken in this trip: whatever the page still reports, they are not there to be taken or walked into any more
  const othersNow = () => { let l = []; try { l = o.others?.() ?? []; } catch { l = []; } return takenPlayers.size ? l.filter((q) => !takenPlayers.has(q.id)) : l; };
  let othersBodies = new Set();
  // Cars the player has left standing in THIS trip after taking another one (their own car, or a car they had taken): they stay where they were left, as bodies the traffic and walkers
  // go round, and they can be opened again like any parked car. The page keeps their drawing (o.makeStolen({ leave, left })), so a car is never drawn twice and never vanishes.
  let leftCars = [], leftN = 0;
  const jackables = () => { const oth = othersNow(); return parkedAct.length || oth.length || leftCars.length ? sim.vehicles.concat(parkedAct, leftCars, oth) : sim.vehicles; };   // everything near that could be taken
  const jAlive = (v) => v.role === "parked" ? !v.taken && !v.done : v.role === "player" ? othersNow().some((q) => q.id === v.id) : !v.done && sim.vehicles.includes(v);
  let jk = null;   // { veh, stand, from, back, t, victim, ... } while a take is under way
  // On foot and free (lib3d/openCar.js OPEN_CAR_PHASES): walking the trek, roaming at a door, out of your own car (afoot), or walking to the door after a ride. Your own car may be standing
  // there (it is left where it is, still yours: see leaveOwn), but you must not be in it, nor in a hired vehicle, nor in the middle of a fare being settled.
  const ownFree = () => !own || S.carLost || (!person.seated && (S.phase === "afoot" || S.phase === "roam" || S.phase === "walk"));
  const heroFree = () => !hero || departed || hero.done;
  const jackEligible = () => ownFree() && heroFree() && !jk && !S.entered && !S.ended && !walker.tumble && !!o.makeStolen && onFootPhase(S.phase) && S.pay !== "pending";
  const vBox = (b) => ({ x: b.x, z: b.z, hx: b.hx, hz: b.hz, len: b.len, wid: b.wid });
  function abortJack(text) {
    if (jk?.veh) jk.veh.hold = false;
    walker.cancelRoute(); walker.ignore = null; const back = jk?.back ?? "trek"; jk = null; S.jackStage = ""; if (text) notice(text); go(back);
  }
  function startJack(tg) {
    if (!jackEligible()) return false;
    const v = tg.veh, ignore = new Set(["veh" + v.id]);
    if (isMoving(v)) {   // still rolling: it is made to brake (hold = the traffic model brakes it to a stop with its own deceleration, and the traffic behind queues), and the walk to the door begins when it has stopped
      v.hold = true; walker.cancelRoute(); walker.ignore = ignore;
      jk = { veh: v, stand: null, from: null, back: S.phase, victim: null, stopping: true }; S.jackSide = tg.side; go("jackwalk"); return true;
    }
    const r = nav.plan(walker.x, walker.z, tg.stand.x, tg.stand.z, { ignore });
    if (!r.ok) { notice("You cannot get to the driver's door from here."); return false; }
    v.hold = true;   // it stands still while you go round (it was already stopped by you standing in its way)
    walker.cancelRoute(); walker.ignore = ignore; walker.follow(r, { goal: tg.stand, tolerance: JACK.standTol - 0.15, ignore });
    jk = { veh: v, stand: tg.stand, from: { x: v.x, z: v.z }, back: S.phase, victim: null }; S.jackSide = tg.side; go("jackwalk"); return true;
  }
  function jackWalk(dt) {
    let v = jk.veh; walker.step(dt, null); if (own && !S.carLost) stepDoor(dt, 0);   // the door of a car of yours left open swings shut as you walk off to the other one
    if (v.role === "player") { const f = othersNow().find((q) => q.id === v.id); if (!f) { abortJack("The car drove off."); return; } v = jk.veh = f; }
    if (jk.stopping) {   // waiting for the car to come to a stop; the player stands and watches it
      if (!jAlive(v)) { abortJack("The car drove off."); return; }
      if (!isMoving(v)) {
        const ignore = new Set(["veh" + v.id]), stand = jackStand(v), r = nav.plan(walker.x, walker.z, stand.x, stand.z, { ignore });
        if (!r.ok) { abortJack("You cannot get to the driver's door from here."); return; }
        walker.cancelRoute(); walker.ignore = ignore; walker.follow(r, { goal: stand, tolerance: JACK.standTol - 0.15, ignore });
        jk.stopping = false; jk.stand = stand; jk.from = { x: v.x, z: v.z }; S.t = 0;   // from here on it is the ordinary walk to the door (its timeout counts from now)
      } else if (S.t > JACK.stopTimeout) abortJack("The driver would not stop.");
      return;
    }
    if (!jAlive(v) || Math.hypot(v.x - jk.from.x, v.z - jk.from.z) > (v.role === "player" ? JACK.playerDrift : 1.0)) { abortJack(v.role === "parked" ? "Someone has taken that car." : "The car drove off."); return; }
    jk.stand = jackStand(v); const d = Math.hypot(walker.x - jk.stand.x, walker.z - jk.stand.z);
    if (d < JACK.standTol) { beginJack(); return; }
    if (S.t > JACK.walkTimeout || (!walker.following && d >= JACK.standTol * 1.5)) abortJack("You cannot get to the driver's door from here.");
  }
  function beginJack() {
    const v = jk.veh, car = vBox(v), stand = jk.stand;
    // the driver needs a clear place to be put down outside the driver's own door, well clear of the player: with none, the car cannot be taken from here
    const player = v.role === "player", empty = v.role === "parked" || player;   // nobody to put down here: a parked car has no driver, and a player's real driver is shown by their own screen (they are told, and get out)
    const sp = empty ? null : exitSpots(car, KINDS.car, { ...exitCtx(), vehicles: sim.vehicles.filter((b) => b !== v).map(vBox), accept: (q) => q.side === 1 && Math.hypot(q.x - stand.x, q.z - stand.z) > 1.3 }, { preferSide: 1 })[0];   // the driver comes out of ITS door, onto the best clear spot on that side (the kerb side ranks higher, but is the other door)
    if (!empty && (!sp || sp.side !== 1)) { abortJack("There is no room to pull the driver out here."); return; }
    if (player && !jk.claim) {   // the server decides first, from what it knows: nothing is taken, and nobody is told, until it says yes. The player stands at the door and waits (bounded).
      if (!jk.claiming) {
        jk.claiming = true; jk.claimAt = S.t; const mine = jk; let pr; try { pr = o.claimPlayerCar?.({ id: v.id, short: v.short }); } catch (e) { pr = Promise.reject(e); }
        Promise.resolve(pr).then((r) => { if (jk === mine) mine.claim = r?.ok ? r : { ok: false, text: r?.text ?? "You cannot take this car." }; }, (e) => { if (jk === mine) mine.claim = { ok: false, text: e?.message || "You cannot take this car." }; });
      } else if (S.t - jk.claimAt > JACK.claimTimeout) abortJack("The other car did not respond. Try again.");
      return;
    }
    if (player && !jk.claim.ok) { abortJack(jk.claim.text); return; }
    const cl = player ? jk.claim : null;
    const leaveId = own && !S.carLost ? "left" + (leftN + 1) : null;   // a car of yours standing here: it stays, drawn where it is (the page moves its model aside under this id)
    let d2 = null; try { d2 = o.makeStolen({ ...(cl ? { id: v.id, tint: v.tint, color: cl.carColor, model: cl.car, veh: cl.veh } : { id: v.id, tint: v.tint, color: v.color }), leave: leaveId, left: v.left ? v.id : null }); } catch { d2 = null; }
    if (!d2) { abortJack("You cannot take this car."); return; }
    if (leaveId) leaveOwn(leaveId); else if (S.carLost) { lost = null; S.carLost = false; }   // (a car another player took off you is not in this world any more: nothing to leave)
    // from here on it is the player's: the same car, in the same place, now under the own-car physics, standing still until they are in it
    mode = "car"; kind = "car"; ownCar = true; vehicleTrip = true; dims = d2;
    follower = createRoadFollower(graph, d2.wheels?.length ? d2.wheels : defaultContacts(d2.len, d2.wid));
    own = Object.assign(createCar({ x: v.x, z: v.z, ang: Math.atan2(v.hx, v.hz) }), { len: d2.len ?? v.len, wid: d2.wid ?? v.wid, kind, P: carProfile(d2.id), lv: 0, h: 0, slope: 0, air: createAir() });
    if (player) { takenPlayers.add(v.id); world.removeBody("veh" + v.id); othersBodies.delete("veh" + v.id); S.stolenVeh = cl.veh; try { o.onPlayerCarTaken?.(v); } catch { /* the page hides the other car: informational */ } notice(`You took ${cl.victim ?? "their"}${cl.victim ? "'s" : ""} car.`); }
    else if (v.left) { v.taken = true; world.removeBody("veh" + v.id); sim.removeExternal("veh" + v.id); leftCars = leftCars.filter((c) => c !== v); }   // a car left here earlier in this trip: it is driven again, nothing new is made
    else if (empty) { v.taken = true; takenIds.add(v.id); world.removeBody("veh" + v.id); parkedAct = parkedAct.filter((c) => c !== v); } else sim.remove(v);   // a parked car leaves the street; a driven one leaves the traffic
    jk.veh = null; own.v = 0; own.pen = ownProbe(own.x, own.z, own.hx, own.hz)?.pen ?? 0; follower.reset(own); publishOwn();
    free = true; S.stolen = !(v.left && v.mine); if (!player) S.stolenVeh = v.left ? v.stolenVeh ?? "" : ""; S.canJack = false; S.openCar = ""; walker.ignore = new Set(["own"]);   // your own car, got back into, is yours again (saved where you leave it); any other is not
    jk.victim = empty ? null : createVictim({ car: vBox(own), exit: sp, world, ignore: new Set(["own"]) }); jk.empty = empty; jk.player = player; doorSide = 1; S.vehDoorSide = 1; S.vehDoorK = 0; go("jack");
  }
  /** The car the player stood beside (theirs, or one they had taken) stays where it is when they take another: a body in the world, an obstacle to the traffic, and a car Open Car offers again. */
  function leaveOwn(id) {
    const mine = ownCar && !S.stolen && !S.stolenVeh;
    if (mine) { try { o.onCarLeft?.({ x: own.x, z: own.z, hx: own.hx, hz: own.hz, len: own.len, wid: own.wid }, { arrived: reachedPlace() }); } catch { /* the page's save must never stop the game */ } }   // still theirs: saved where it stands
    const c = { id, role: "parked", kind: "car", left: true, mine, stolenVeh: S.stolenVeh || "", x: own.x, z: own.z, hx: own.hx, hz: own.hz, len: own.len, wid: own.wid, v: 0, y: 0, tint: 0, taken: false, done: false };
    leftN++; leftCars.push(c); world.setBody("veh" + id, bodyOf(c)); sim.setExternal("veh" + id, { x: c.x, z: c.z, hx: c.hx, hz: c.hz, len: c.len, wid: c.wid, v: 0 });
    world.removeBody("own"); sim.removeExternal("own"); S.vehDoorK = 0;
    return c;
  }
  function jackAct(dt) {
    if (jk.empty) {   // an empty car: the door swings open and the player steps in (the ordinary getting in), nobody to pull out
      const t = S.t; walker.step(dt, null); S.vehDoorK = Math.max(S.vehDoorK, Math.min(1, t / JACK.parkedOpen)); const dr = jackDoor(own); turnToward(dt, dr.x - walker.x, dr.z - walker.z, 8);
      if (t >= JACK.parkedOpen) { doorStart = S.vehDoorK; S.jackStage = ""; jk = null; startBoard(); }
      return;
    }
    const V = jk.victim, t = S.t; V.update(dt); jk.stepped = true;   // (stepped: the driver moves once a frame, also on the frame the phase changes)
    S.jackStage = V.V.stage; walker.step(dt, null);
    S.vehDoorK = Math.max(S.vehDoorK, Math.min(1, t / 0.7));   // the door swings open as it begins
    const dr = jackDoor(own); turnToward(dt, dr.x - walker.x, dr.z - walker.z, 8);
    if (t >= JACK.pulled) { doorStart = S.vehDoorK; S.jackStage = ""; startBoard(); }   // the driver is out and running: the ordinary getting in takes over (step in, sit, door shuts)
  }

  // ---- the player's own car taken off them by another player (the server says so: lib/tripSync.js onJacked) ----
  // They are not teleported out and not left driving: the car brakes itself to a stop the way it does when they ask to get out, the door opens and they step out, exactly as ever. Then the car is
  // no longer theirs to drive in this world: it is not saved as parked, it cannot be got into again, it is not a body, and the page stops drawing it. Their ownership record is not touched here
  // or on the server: the car is the other player's only for as long as they keep it. With no room to get out, they are put on the nearest free ground beside it instead of being left stuck.
  let lost = null;   // { by, done } once another player has taken the car
  function loseCar(info) {
    if (lost || !own || !ownCar) return false;   // (a car the player took themselves can be taken off them in turn: it is the same car to the server, and the one who took it is just as much its driver)
    lost = { by: info?.by ?? "Someone", done: false }; notice(`${lost.by} took your car.`);
    if (S.phase === "drive") { if (own.air && isAirborne(own.air)) { /* lands first: the stop below waits for the ground */ } exitAsk = true; S.exiting = true; }
    else if (S.phase === "exit") { /* already getting out: finishLoss runs when they are out */ }
    else finishLoss();
    return true;
  }
  function forceOut() {   // no room to step out (or a refused exit): the nearest free ground beside the car, no sequence
    const q = nav.stand(own.x - own.hz * (own.wid / 2 + 1.0), own.z + own.hx * (own.wid / 2 + 1.0));
    person.seated = false; S.seatK = 0; walker.ignore = null; walker.place(q.x, q.z); S.vehDoorK = 0; exitAsk = false; S.exiting = false; go("afoot"); finishLoss();
  }
  function finishLoss() {
    if (!lost || lost.done) return; lost.done = true; S.carLost = true; S.stolenVeh = ""; S.vehDoorK = 0; own.v = 0;
    world.removeBody("own"); sim.removeExternal("own"); walker.ignore = null;
  }

  // ---- a new destination, in the middle of the trip ----
  const stopAuto = () => { if (walker.path && ["trek", "afoot", "walk"].includes(S.phase)) { walker.cancelRoute(); return true; } return false; };
  function startAuto(route) {
    walker.follow(route, { goal: plan.goal, tolerance: 0.45, yieldToPlayer: true, onDone: (why) => { if (why === "blocked") notice("The way is blocked. Walk round it yourself."); } });   // the stick or the keys end it
  }
  /**
   * Sends the trip somewhere else. np: the new plan (lib3d/tripretarget.js), made from where the traveller is now; enter: whether the new place has a door to open.
   * Returns { ok: true } or { ok: false, reason, text }. Nothing about the trip changes unless it returns ok.
   */
  function retargetTrip(np, en = true) {
    const bad = (reason) => ({ ok: false, reason, text: RETARGET_WHY[reason] }), ph = S.phase;
    if (S.ended || S.entered) return bad("phase");
    const okPhase = mode === "trek" ? ["trek", "walk", "door", "roam"].includes(ph) : ownCar ? ["drive", "afoot"].includes(ph) : false; if (!okPhase) return bad("phase");
    if (S.stolen && ph === "drive") return bad("phase");   // a car taken off the road has no planned route: get out and walk, or keep driving
    if (mode !== "trek" && S.pay !== "none") return bad("paid");       // a fare has been paid for the place you are at: it cannot be taken somewhere else for free
    if (S.door === "back" || S.door === "opening" || (S.door === "closing" && ph !== "roam") || exitAsk) return bad("busy");   // in "roam" the leaf is only swinging shut behind you: retargeting just shuts it
    let route = null;
    if (mode === "trek" || ph === "afoot") { route = mode === "trek" ? np.walk : nav.plan(walker.x, walker.z, np.goal.x, np.goal.z); if (!route?.ok || route.pts.length < 2) return bad("unreachable"); }
    plan = np; B = np.B; enterable = en; shutDoor(); enterPts = null; S.target++; free = false; if (!o.noParked) { parkedAll = makeParked(); for (const c of parkedAct) world.removeBody("veh" + c.id); parkedAct = []; syncParked(); }   // a place was chosen: from now on it is an ordinary trip to it
    if (mode === "trek") { arrivals++; S.pay = "none"; go("trek"); }       // an answer about the place you were going to no longer counts
    if (route) startAuto(route);
    return { ok: true };
  }

  /**
   * A drive that starts already at the wheel: your own car is put on the road at the planned spot (on the lane, nose along the way of the traffic) and moving at `sp.v` m/s,
   * with no walk to it and no getting in. This is how leaving the home compound continues on the map without a break.
   */
  /**
   * Where on the lane beside the place to put a car that is already moving: the nearest spot (the kerb spot first, then up and down the lane) from which the car can roll on without
   * leaving the carriageway for the next stretch, both on the lane's own line and straight ahead of its nose for the first metres (a car that is steered by a person at once).
   */
  function freeSpawnS() {
    const lane = plan.pick.lane, hl = (dims?.len ?? 4.8) / 2, hw = (dims?.wid ?? 1.9) / 2;
    const fits = (x, z, hx, hz) => { const rx = -hz, rz = hx; for (const u of [-hl, 0, hl]) for (const w of [-hw, 0, hw]) if (!onRoad(x + hx * u + rx * w, z + hz * u + rz * w)) return false; return true; };
    for (const d of [0, 4, -4, 8, -8, 12, -12, 16, -16, 24, -24, 32, -32, 44, -44]) {
      const at = plan.pick.s + d, s0 = Math.max(0, at - 4); if (at < 4 || at > lane.len - 32) continue;
      const r = graph.makeRoute([{ kind: "lane", id: lane.id, s0, s1: Math.min(lane.len, at + 30) }], plan.opts); if (!r) continue;
      const q = {}; let ok = true;
      for (let t = at - s0; t <= Math.min(r.len, at - s0 + 28) && ok; t += 2) { const p = r.path.at(t, q); ok = fits(p.x, p.z, p.hx, p.hz); }
      if (!ok) continue;
      const p0 = r.path.at(at - s0, q), x0 = p0.x, z0 = p0.z, hx = p0.hx, hz = p0.hz;
      for (let t = 0; t <= 8 && ok; t += 2) ok = fits(x0 + hx * t, z0 + hz * t, hx, hz);
      if (ok) return at;
    }
    return null;
  }
  function bootDrive(sp) {
    const at = freeSpawnS(); if (at != null) plan = { ...plan, pick: { ...plan.pick, s: at } };
    if (!spawnVehicle()) { notice("There is no room on the road here. Try again."); end("unavailable"); return; }
    makeOwn(); own.v = Math.max(0, Math.min(sp?.v ?? 0, own.P?.vmax ?? CAR.vmax)); own.distance = 0;
    S.seatK = 1; S.vehDoorK = 0; person.seated = true; person.seat = seatLocal(); person.visible = true; S.pay = "none"; go("drive");
  }

  /** The player at the wheel of their own car, out of the garage and already moving (the compound's gate); the compound ground is drivable so no road lane is needed. `p` = { x, z, hx, hz, len, wid }, `v` m/s. */
  function bootAt(p, v) {
    makeOwnAt(p); own.v = Math.max(0, Math.min(v ?? 0, own.P?.vmax ?? CAR.vmax)); own.distance = 0;
    S.seatK = 1; S.vehDoorK = 0; person.seated = true; person.seat = seatLocal(); person.visible = true; S.pay = "none"; go("drive");
  }

  const HIT_PHASES = new Set(["intro", "trek", "approach", "afoot", "walk", "roam"]);
  /** The traffic hit the person on foot: they are thrown (lib3d/impact.js), whatever they were doing is paused, and the walk resumes when they are up. */
  function struckOnFoot(st, by, now) { walker.hit(st, by, now); S.struck++; S.down = true; }
  /**
   * Which indicator the driver of a driven vehicle is showing: +1 right, -1 left, 0 none. A real driver signals before a turn (the next junction's turn, from 40 m short of it until it is made) and
   * to pull in at the kerb (right: traffic keeps right, lib/rideProfiles.js) over the last stretch of the pickup and of the ride. Your own car is yours to signal, so it is always 0.
   * The turn's direction is read from the connector's own angle (turn > 0 is toward +x, which is the driver's LEFT: x east, z south), not from its label.
   */
  const SIGNAL_BEFORE_M = 40, KERB_SIGNAL_M = 55, TURN_MIN = 0.4;
  function signal() {
    if (!hero || hero.done || ownCar || (S.phase !== "ride" && S.phase !== "approach")) return 0;
    const segs = hero.route.segs, here = segs[hero.si];
    if (here?.kind === "conn") { const t = graph.conns[here.id].turn; if (Math.abs(t) >= TURN_MIN) return t < 0 ? 1 : -1; }
    for (let i = hero.si + 1; i < segs.length; i++) { const sg = segs[i]; if (sg.start - hero.s > SIGNAL_BEFORE_M) break; if (sg.kind === "conn") { const t = graph.conns[sg.id].turn; if (Math.abs(t) >= TURN_MIN) return t < 0 ? 1 : -1; } }
    return hero.route.len - hero.s < KERB_SIGNAL_M ? 1 : 0;
  }

  // ---- Skip Ride ----
  // Offered SKIP_AFTER seconds after the vehicle actually starts travelling (the clock starts the first moment it moves, not when the ride was booked; it counts the frames' own time and the wall clock `o.clock`,
  // whichever is further on, so a slow frame rate or a hidden tab never makes it later than five real seconds). Once only. Pressing it: the screen fades out while the destination is preloaded (o.preload), the
  // vehicle is moved to a real road position SKIP_LANDING_M short of the stopping place while the screen is dark (never inside a junction, other traffic cleared from the stretch it reappears on), the screen fades
  // back in and the vehicle DRIVES the rest: it approaches at a real pace, slows, signals, pulls in and stops at the kerb exactly as it would have after a full ride. Nothing after that differs: same stop, same
  // door and exit animation, the fare settled by the same arrive(), so skipping saves time and nothing else.
  const wall = () => (o.clock ? o.clock() : typeof performance !== "undefined" ? performance.now() / 1000 : 0);
  const remainingM = () => (hero ? Math.max(0, hero.route.len - hero.s) : 0);
  function stepRide(dt, inp) {
    if (rideMoveWall == null && hero.v > 0.3) rideMoveWall = wall();   // it has started travelling: the clock starts now
    if (rideMoveWall != null) rideMoveT += dt;
    const moved = rideMoveWall == null ? 0 : Math.max(rideMoveT, wall() - rideMoveWall);
    S.skipReady = !S.skipUsed && !skipSt && S.pay === "none" && moved >= SKIP_AFTER && remainingM() >= SKIP_MIN_REMAIN_M && !!skipLanding(hero.route, kind === "car" ? "driver" : kind);
    S.skipStage = skipSt?.stage ?? "";
    if (inp.skip) skip();
    if (skipSt) stepSkip(dt);
  }
  /** Ask to skip the rest of the ride. False (and nothing happens) unless the button is on offer: it cannot be repeated, started early, or used outside a driven ride. */
  function skip() {
    if (S.ended || S.phase !== "ride" || !S.skipReady || skipSt) return false;
    S.skipUsed = true; S.skipReady = false;
    skipSt = { stage: "out", t: 0, ready: !o.preload };
    if (o.preload) { try { Promise.resolve(o.preload({ x: plan.drop.x, z: plan.drop.z, lane: plan.drop.lane?.id })).then(() => { if (skipSt) skipSt.ready = true; }, () => { if (skipSt) skipSt.ready = true; }); } catch { skipSt.ready = true; } }
    try { o.onSkip?.({ remain: Math.round(remainingM()) }); } catch { /* telling the server is best effort: the ride never depends on it */ }
    return true;
  }
  function stepSkip(dt) {
    const k = skipSt; k.t += dt;
    if (k.stage === "out") { S.skipFade = clamp01(k.t / SKIP_FADE_OUT); if (k.t >= SKIP_FADE_OUT) { k.stage = "hold"; k.t = 0; } }
    else if (k.stage === "hold") { S.skipFade = 1; if (k.t >= SKIP_HOLD_MIN && (k.ready || k.t >= SKIP_PRELOAD_MAX)) { jumpToApproach(); k.stage = "in"; k.t = 0; } }
    else { S.skipFade = 1 - smooth(k.t / SKIP_FADE_IN); if (k.t >= SKIP_FADE_IN) { S.skipFade = 0; skipSt = null; S.skipStage = ""; } }
  }
  /** While the screen is dark: put the vehicle on the road short of the stop, with the traffic that was there cleared from the stretch it will drive. */
  function jumpToApproach() {
    const land = skipLanding(hero.route, kind === "car" ? "driver" : kind); if (!land) return;
    const P = hero.route.path, at = {};
    for (let m = land.s; m <= hero.route.len; m += 10) { P.at(Math.min(hero.route.len, m), at); sim.clearSpot(at.x, at.z, 16); }   // nobody ambles into the stretch it reappears on (they are gone while it is dark)
    sim.placeAlong(hero, Math.max(hero.s, land.s), land.v); hero.stillFor = 0; S.skipJumps++;
  }

  function update(dt, inp = {}) {
    if (S.ended) return S; dt = Math.min(dt, 0.25); S.time += dt; S.t += dt;
    const walkIn = { dx: inp.dx ?? 0, dz: inp.dz ?? 0, mag: inp.mag ?? 0, run: !!inp.run };
    if (inp.jack && jackEligible()) { const tg = jackTarget(jackables(), walker); if (tg) startJack(tg); }
    switch (S.phase) {
      case "intro": walker.step(dt, null); if (S.t >= INTRO_SECONDS) { if (mode === "trek") go("trek"); else startApproach(); } break;
      case "trek": walker.step(dt, walkIn); if (!walker.tumble && Math.hypot(walker.x - plan.goal.x, walker.z - plan.goal.z) < 3.2) { walker.step(0.0001, null); arrive(); } break;
      case "approach": {
        if (driven && !hero && S.t >= spawnAt) spawnVehicle();
        if (hero?.kinematic && inProf) { heroT += dt; const q = inProf.at(heroT); sim.placeAlong(hero, q.s, q.v); }
        const gs = retargeted ? Math.max(plan.glide, 8) : plan.glide;   // once the vehicle has stopped, the last few metres to its real door are covered briskly too
        if (gs > 0 && walker.following) walker.glide(dt, gs); else walker.step(dt, walkIn);   // a long way to the kerb is walked at the pace that fits the approach time
        if (walker.off > 8 && walker.mode !== "manual" && walker.following) { const r = nav.plan(walker.x, walker.z, approachDoor.x, approachDoor.z); if (r.ok) walker.follow(r, { goal: approachDoor, tolerance: 0.4 }); }
        if (hero) {
          if (stoppedAtPickup() && (!hero.kinematic || heroT >= (inProf?.dur ?? plan.tVeh) - 0.05)) { if (!retargeted) { retargeted = true; retarget(); } const d = doorStand(); if (!walker.tumble && Math.hypot(walker.x - d.x, walker.z - d.z) < 0.75) { startBoard(); break; } }
          if (hero.stillFor > 20 && !stoppedAtPickup()) sim.clearAhead(hero);
        }
        if (own && !hero) { const d = doorStand(); if (!walker.tumble && Math.hypot(walker.x - d.x, walker.z - d.z) < 0.75) { startBoard(); break; } if (!walker.following && !walker.tumble) { const r = nav.plan(walker.x, walker.z, d.x, d.z, { ignore: new Set(["own"]) }); if (r.ok) walker.follow(r, { goal: d, tolerance: 0.4, ignore: new Set(["own"]) }); else { notice("You cannot get to your car from here."); end("unreachable"); } } break; }   // a parked car of your own: walk to its door and get in
        waitedForVehicle += dt; if (waitedForVehicle > plan.tVeh + plan.parts.walkIn + 60) { notice("The " + kindName() + " could not get to you. Try again."); end("unavailable"); }
        break; }
      case "board": { // turn to the door, open it, step through it and sit down (in a car: close it too)
        if (hasDoors()) { boardCar(heroPose(), dt); break; }
        const hp = heroPose(), def = KINDS[kind], k = Math.min(1, S.t / BOARD_SECONDS); S.boardK = k; const door = doorPoint({ ...hp, kind }), seat = toWorld(hp, seatLocal()), m = Math.max(0, Math.min(1, (S.t - 0.55) / 1.2));
        const x = boardFrom.x + (door.x - boardFrom.x) * Math.min(1, S.t / 0.55), z = boardFrom.z + (door.z - boardFrom.z) * Math.min(1, S.t / 0.55), px = x + (seat.x - x) * m, pz = z + (seat.z - z) * m;
        walker.x = px; walker.z = pz; walker.vx = walker.vz = 0; walker.speed = 0; const fx = m > 0 ? seat.x - door.x : door.x - boardFrom.x, fz = m > 0 ? seat.z - door.z : door.z - boardFrom.z, fl = Math.hypot(fx, fz) || 1; walker.hx = fx / fl; walker.hz = fz / fl;
        if (m >= 1) { person.seated = true; person.seat = seatLocal(); }
        if (S.t >= BOARD_SECONDS) { walker.ignore = null; startRide(); } break; }
      case "ride": {
        if (!hero || hero.done) { notice("The ride ended unexpectedly."); end("failed"); break; }
        heroT += dt; stepRide(dt, inp);
        { const sp = toWorld(hero, seatLocal()); walker.x = sp.x; walker.z = sp.z; }
        // the vehicle has stopped at the kerb (the end of its route): that is the arrival, whether the ride was skipped or ridden to the end
        if (hero.s >= hero.route.len - 0.9 && hero.v < 0.2 && !skipSt) { hero.v = 0; hero.hold = true; arrive(); break; }
        // stuck behind something that is not moving (a parked car on the lane, a lock): the traffic ahead moves on, as it does for the pickup; a ride that has taken far too long is brought to its stop
        if (hero.stillFor > 12) sim.clearAhead(hero);
        if (heroT > (plan.parts.ride + (plan.parts.stops ?? 0)) * 3 + 90 && !skipSt) { sim.placeAlong(hero, hero.route.len, 0); hero.hold = true; arrive(); }
        break; }
      case "drive": {
        const { near } = driveOwn(dt, inp), sp = toWorld(own, seatLocal());
        walker.x = sp.x; walker.z = sp.z; walker.vx = walker.vz = 0; walker.speed = 0; walker.hx = own.hx; walker.hz = own.hz; S.seatK = 1; S.vehDoorK = 0; person.seated = true;
        if (exitAsk && Math.abs(own.v) < 0.25) { own.v = 0; own.thr = own.brk = 0; own.yawRate = 0; own.steer = 0; publishOwn(); if (!beginExit(false) && lost) forceOut(); break; }
        if (!exitAsk && near && Math.abs(own.v) < EXIT_STOP_SPEED && !(inp.gas > 0.05)) arrive();
        break; }
      case "paying": break;
      case "alight": {
        const k = Math.min(1, S.t / ALIGHT_SECONDS), seat = alightFrom, m = Math.min(1, S.t / (ALIGHT_SECONDS * 0.7)); S.alightK = k; person.seated = m < 1;
        walker.x = seat.x + (alightTo.x - seat.x) * m; walker.z = seat.z + (alightTo.z - seat.z) * m; const fx = alightTo.x - seat.x, fz = alightTo.z - seat.z, fl = Math.hypot(fx, fz) || 1; walker.hx = fx / fl; walker.hz = fz / fl;
        if (S.t >= ALIGHT_SECONDS) { person.seated = false; walker.place(alightTo.x, alightTo.z); startWalk(); } break; }
      case "exit": exitCar(heroPose(), dt); break;
      case "jackwalk": jackWalk(dt); break;
      case "jack": jackAct(dt); break;
      case "afoot": { // out of the car, on foot: walk where you like, close the door, or get back in
        walker.step(dt, walkIn); const d = distToCar(walker.x, walker.z);
        if (inp.close || d > CLOSE_AUTO_M) closeAsk = true; if (closeAsk) doorTarget = 0; stepDoor(dt, doorTarget);
        if (inp.enter && d < ENTER_REACH_M && !walker.tumble && !S.carLost) { startReenter(); break; }
        if (inp.enter && !walker.tumble && enterOther()) break;
        if (!walker.tumble && Math.hypot(walker.x - plan.goal.x, walker.z - plan.goal.z) < 1.2) { walker.vx = walker.vz = 0; doorTarget = 0; payFare(); go("door"); }
        break; }
      case "reenter": {
        walker.step(dt, null); stepDoor(dt, S.vehDoorK);
        if (Math.hypot(walker.x - reTo.x, walker.z - reTo.z) < 0.75) { startBoard(); break; }
        if (!walker.following) { notice("You cannot get to the car door from here."); walker.ignore = null; doorTarget = S.vehDoorK > 0.5 ? 1 : 0; go("afoot"); }
        break; }
      case "walk": walker.step(dt, walkIn); if (!walker.tumble && !walker.following && Math.hypot(walker.x - plan.goal.x, walker.z - plan.goal.z) < 1.2) { walker.vx = walker.vz = 0; go("door"); }
        else if (!walker.tumble && !walker.following && walker.failed) { notice("The way to the door is blocked."); end("unreachable"); } break;
      case "door": doorPhase(dt, walkIn); break;
      case "enter": { // from where they stand, through the doorway, and in (the leaf stays open behind them)
        const k = Math.min(1, S.t / enterSecs), E = enterPts ?? (beginEnter(), enterPts), tot = E.l1 + E.l2 || 1, s = k * tot, d = -B.door.nx, e = -B.door.nz;
        if (s <= E.l1) { const q = E.l1 ? s / E.l1 : 1; walker.x = E.p0.x + (E.p1.x - E.p0.x) * q; walker.z = E.p0.z + (E.p1.z - E.p0.z) * q; } else { const q = E.l2 ? (s - E.l1) / E.l2 : 1; walker.x = E.p1.x + (E.p2.x - E.p1.x) * q; walker.z = E.p1.z + (E.p2.z - E.p1.z) * q; }
        walker.vx = walker.vz = 0; turnToward(dt, d, e, 10); walker.speed = DOORWAY_MPS; person.visible = s < E.l1 + E.l2 * 0.55; if (k >= 1 && entryReady(dt)) finishEnter(); break; }
      case "leave": { // coming out: the walk in, run backwards. They appear as they pass the wall line, and the control comes back at the exit spot.
        // a vehicle that has stopped on the exit spot (a queue at the sign or the light beside the door): wait in the doorway for it to move (not for ever), rather than step out inside it
        let k = Math.min(1, (S.t - leave.wait) / leave.secs); leave.holding = false; if (k >= 1 && leave.wait < LEAVE_WAIT_MAX && vehicleOn(leave.portal.exit)) { leave.wait += dt; leave.holding = true; k = 0.985; }   // (held in the doorway, the person is not an obstacle to the vehicle that has to move off)
        const at = portalWalk(leave.portal, k, { leaving: true }), n = leave.portal.door;
        walker.x = at.x; walker.z = at.z; walker.vx = walker.vz = 0; turnToward(dt, n.nx, n.nz, 10); walker.speed = DOORWAY_MPS; person.visible = at.passedWall;
        if (k >= 1) { person.visible = true; const e = leave.portal.exit; walker.place(e.x, e.z); walker.speed = 0; walker.hx = e.hx; walker.hz = e.hz; startRoam(); }
        break; }
      case "roam": { // on foot, free, at the door you came out of
        walker.step(dt, walkIn);
        if (own && !S.carLost && inp.enter && distToCar(walker.x, walker.z) < ENTER_REACH_M && !walker.tumble) { startReenter(); break; }
        if (inp.enter && !walker.tumble && enterOther()) break;   // another car of yours parked here: the map swaps it in as the trip's own car   // your own car is parked here (the compound): get in it
        if (S.door === "closing") { S.doorK = Math.max(0, S.doorK - (dt / DOOR_OPEN) * 1.4); setLeaf(); if (S.doorK <= 0) shutDoor(); }   // the leaf swings shut behind them (the exit spot is out of its way)
        const dGoal = Math.hypot(walker.x - plan.goal.x, walker.z - plan.goal.z); if (dGoal > ROAM_REARM_M) roamArmed = true;
        // back at the door you came out of: the same door sequence as arriving (Open Door, step in). Walking elsewhere never gets here.
        if (roamArmed && hasDoor() && !walker.tumble && dGoal < ROAM_AT_DOOR_M) { walker.vx = walker.vz = 0; free = false; shutDoor(); go("door"); }
        break; }
      default: break;
    }
    if (S.phase === "door" || S.phase === "enter") { doorTarget = 0; stepDoor(dt, 0); }
    S.auto = !!walker.path && walker.mode === "auto" && ["trek", "afoot", "walk"].includes(S.phase);
    S.canFly = S.phase === "drive" && !!own?.P?.flies; S.airborne = !!(own?.air && isAirborne(own.air)); S.alt = own ? Math.round(own.h) : 0; S.fan = own?.air ? fanOut(own.air) : 0; S.fanSpin = own?.air?.spin ?? 0;
    if (jk?.victim) { if (S.phase !== "jack" && !jk.stepped) jk.victim.update(dt); jk.stepped = false; if (jk.victim.V.done) { jk = null; } }   // the driver runs off while the player gets in, and is gone when it is done
    { const tg = jackEligible() ? jackTarget(jackables(), walker) : null; S.canJack = !!tg; S.jackSide = tg?.side ?? 0; }
    S.jackStopping = !!jk?.stopping;
    if ((parkedT -= dt) <= 0) { parkedT = 0.4; syncParked(); }
    S.canExit = S.phase === "drive" && !exitAsk && !S.airborne; S.canEnter = !S.carLost && (S.phase === "afoot" || (S.phase === "roam" && !!own)) && distToCar(walker.x, walker.z) < ENTER_REACH_M; S.canEnterOther = (S.phase === "afoot" || S.phase === "roam") && !S.canEnter && !walker.tumble && !!o.otherCar?.(walker.x, walker.z); S.canClose = S.phase === "afoot" && S.vehDoorK > 0.02 && doorTarget === 1;
    S.openCar = openCarAction(S); S.openSide = S.openCar === "jack" ? S.jackSide : 1;   // the one thing Open Car (the button, E / F) does now: lib3d/openCar.js
    // the person
    person.x = walker.x; person.z = walker.z; person.hx = walker.hx; person.hz = walker.hz; S.speed = S.phase === "drive" ? own.v : S.phase === "ride" && hero ? hero.v : walker.speed;
    if (!person.seated && S.phase !== "board" && !(S.phase === "leave" && (!person.visible || leave.holding))) sim.setExternal("player", { x: walker.x, z: walker.z, hx: walker.hx, hz: walker.hz, len: 0.6, wid: 0.6, v: walker.speed }); else sim.removeExternal("player");
    // a person on foot can be hit by a moving vehicle (the traffic's and other players' cars); in the scripted moments (boarding, the door, getting out) nobody is, so none of those can be spoilt
    S.down = !!walker.tumble;
    if (!person.seated && person.visible && (HIT_PHASES.has(S.phase) || walker.tumble)) sim.setPerson("player", { x: walker.x, z: walker.z, vx: walker.vx, vz: walker.vz, tumble: walker.tumble, ok: HIT_PHASES.has(S.phase), onStrike: struckOnFoot }); else sim.removePerson("player");
    if (S.time - lastEta > 0.2) { lastEta = S.time; S.eta = etaNow(); }
    return S;
  }
  /**
   * Tells the page where your own car stands now that you have left it (o.onCarLeft(pose, { arrived })), so a later trip can put it back there (lib/roadParking.js). `arrived` is true once the
   * trip has reached its place: only then is the pose "in front of" that place. A car being driven is not parked, so nothing is reported for it.
   */
  const reachedPlace = () => S.pay !== "none" || ["door", "enter", "inside", "leave", "roam"].includes(S.phase);
  function carLeft() {
    if (!own || !ownCar || S.carLost || S.stolen || S.stolenVeh || S.phase === "drive" || exitAsk) return;   // (a car taken from anyone, a traffic driver included, is never saved as this player's own parked car)   // (a car taken from another player is never saved as this player's parked car: it is not theirs)
    try { o.onCarLeft?.({ x: own.x, z: own.z, hx: own.hx, hz: own.hz, len: own.len, wid: own.wid }, { arrived: reachedPlace() }); } catch { /* the page's save must never stop the game */ }
  }
  function finishEnter() { if (S.entered) return; S.entered = true; holdT = 0; world.removeBody(LEAF_ID); carLeft(); go("inside"); o.onEnter?.(); }
  /**
   * May the person go in now? Not while the fare is still being settled, and not while the room behind the door is still being got ready (o.holdEnter(): true = wait): they stand in the
   * doorway instead, so there is never a loading screen, just a person at a door for a moment on a slow device. The wait is capped (ENTRY_HOLD_MAX), so a room that never reports ready cannot trap anyone outside.
   */
  function entryReady(dt) {
    if (S.pay === "pending") return false;
    let held = false; try { held = !!o.holdEnter?.(); } catch { held = false; }
    if (!held) return true;
    holdT += dt; return holdT >= ENTRY_HOLD_MAX;
  }

  // ---- coming out of a building (the portal says where) ----
  /**
   * The person has been inside (phase "inside"), or this is a trip that begins on the doorstep (o.roam). They are put just inside the wall with the door open and walk out along the portal,
   * the walk in run backwards, ending on the portal's exit spot; then they are free. The trip itself is never restarted: same plan, same world, same collision, same traffic.
   * Returns { ok: true } or { ok: false, reason }.
   */
  const LEAVE_WAIT_MAX = 12;   // seconds a person waits in the doorway for a vehicle standing on the exit spot
  /** Is the exit spot (a little wider than a person) under a vehicle's body? */
  function vehicleOn(e) {
    for (const v of sim.vehicles) { if (v.done) continue; const dx = e.x - v.x, dz = e.z - v.z, lon = dx * v.hx + dz * v.hz, lat = -dx * v.hz + dz * v.hx; if (Math.abs(lon) < v.len / 2 + 0.7 && Math.abs(lat) < v.wid / 2 + 0.7) return true; }
    return false;
  }
  function exitBuilding(portal) {
    const fresh = S.phase === "intro" && S.t === 0 && !!o.roam;
    if (S.ended || (S.phase !== "inside" && !fresh)) return { ok: false, reason: "phase" };
    if (!portal?.ok || !portal.exit) return { ok: false, reason: "noportal" };
    S.entered = false; S.pay = "none"; arrivals++; holdT = 0; roamArmed = false; enterPts = null; free = true; closeAsk = false;
    dframe = doorFrame(portal.door, portal.hinge); S.hinge = portal.hinge; S.door = "open"; S.doorK = 1; S.canOpen = S.canGoIn = false; setLeaf();   // the door is open, as it was left
    leave = { portal, wait: 0, secs: Math.max(ENTER_SECONDS, portalLength(portal) / DOORWAY_MPS) };
    const a = portal.entrance; walker.cancelRoute(); walker.ignore = null; walker.x = a.x; walker.z = a.z; walker.vx = walker.vz = 0; walker.speed = 0; walker.hx = portal.door.nx; walker.hz = portal.door.nz;
    person.visible = false; go("leave"); return { ok: true };
  }
  /**
   * A trip that begins on foot at an EXACT place of the compound (the home screen's "TO THE STREET" hands the pose over): the person is put there, facing that way, the door is shut
   * behind them and they are free at once, with no walk out of the door. `portal` is the building's door (it is still where they come back to). `p` = { x, z, hx, hz } in metres.
   */
  function roamAt(p, portal) {
    const fresh = S.phase === "intro" && S.t === 0; if (S.ended || !fresh || !p) return { ok: false, reason: "phase" };
    arrivals++; holdT = 0; enterPts = null; free = true; closeAsk = false; S.entered = false; S.pay = "none"; if (portal?.hinge != null) S.hinge = portal.hinge; shutDoor();
    walker.cancelRoute(); walker.ignore = null; walker.x = p.x; walker.z = p.z; walker.vx = walker.vz = 0; walker.speed = 0; walker.hx = p.hx; walker.hz = p.hz;
    person.visible = true; startRoam(); S.door = "closed"; return { ok: true };
  }
  function startRoam() { go("roam"); roamArmed = false; S.door = "closing"; S.target++; }

  /** Seconds to go, by the planner's own arithmetic from where everything is now. */
  function etaNow() {
    if (S.stolen) return 0;
    const ph = S.phase, walkLeft = walker.path ? Math.max(0, walker.path.len - walker.ps) : Math.hypot(walker.x - plan.goal.x, walker.z - plan.goal.z);
    switch (ph) {
      case "intro": return Math.max(0, plan.secs - S.t);
      case "trek": return remainingSecs(plan, "trek", { walkLeft: Math.hypot(walker.x - plan.goal.x, walker.z - plan.goal.z) * 1.1 });
      case "approach": { const vehLeft = hero ? (hero.kinematic ? Math.max(0, plan.tVeh - heroT) : hero.s >= hero.route.len - 0.9 ? 0 : Math.max(0, plan.tVeh - (S.time - spawnAt))) : Math.max(0, spawnAt - S.t) + plan.tVeh, walkSecsLeft = plan.glide > 0 ? walkLeft / plan.glide : undefined; return remainingSecs(plan, "approach", { walkLeft, vehLeft, walkSecsLeft }); }
      case "board": return remainingSecs(plan, "board", { boardLeft: Math.max(0, boardSecs() - S.t) });
      case "exit": return remainingSecs(plan, "alight", { alightLeft: Math.max(0, alightSecs() - S.t) });
      case "afoot": case "reenter": return remainingSecs(plan, "walk", { walkLeft });
      case "ride": return hero ? remainingSecs(plan, "ride", { rideS: hero.s, rideV: hero.v, rideT: heroT }) : 0;
      case "drive": if (free) return 0; return remainingSecs({ ...plan, route: plan.route }, "ride", { rideS: Math.min(plan.route.len, plan.route.path.nearest(own.x, own.z, 0, plan.route.len + 1)), rideV: Math.max(0, own.v) });
      case "paying": case "alight": return remainingSecs(plan, "alight", { alightLeft: Math.max(0, alightSecs() - (ph === "alight" ? S.t : 0)) });
      case "walk": return remainingSecs(plan, "walk", { walkLeft });
      case "door": case "enter": return Math.max(0, plan.parts.door - S.t);
      default: return 0;
    }
  }
  /** Metres still to go on the road (rides) or on foot (the trek and the last walk). */
  function remainMetres() { const ph = S.phase; if (ph === "ride" && hero) return Math.max(0, hero.route.len - hero.s); if (ph === "drive") return free ? 0 : Math.max(0, Math.hypot(own.x - plan.drop.x, own.z - plan.drop.z)); if (ph === "approach") return walker.path ? Math.max(0, walker.path.len - walker.ps) : 0; return Math.hypot(walker.x - plan.goal.x, walker.z - plan.goal.z); }

  function dispose() {
    if (jk?.veh) jk.veh.hold = false;
    for (const c of parkedAct) world.removeBody("veh" + c.id); parkedAct = []; for (const id of othersBodies) world.removeBody(id); othersBodies = new Set();
    for (const c of leftCars) { world.removeBody("veh" + c.id); sim.removeExternal("veh" + c.id); } leftCars = [];
    carLeft(); S.ended = true; sim.removeExternal("player"); sim.removePerson("player"); sim.removeExternal("own"); world.removeBody("own"); world.removeBody(LEAF_ID);
    if (hero) { if (departed) hero.role = "npc"; else sim.remove(hero); }
  }
  if (o.spawn && o.parked && ownCar) bootAt(o.parked, o.spawn.v);   // driving out of the compound gate: at the wheel, already rolling, on the compound ground
  else if (o.spawn && ownCar) bootDrive(o.spawn);
  else if (o.parked && ownCar) makeOwnAt(o.parked);   // the own car waits where it is parked (the compound)
  if (o.roam && o.roamPose) roamAt(o.roamPose, o.roam);   // the home screen's exact pose: on foot right there, no walk out of the door
  else if (o.roam) exitBuilding(o.roam);
  if (o.autoEnter && own && S.phase === "roam") startReenter();   // restarted beside the car they chose: they walk to its door and get in   // a trip that begins on the doorstep: the person walks out of the door at once (o.roam is the building's portal)
  return { update, dispose, state: S, skip, signal, loseCar, get parked() { return parkedAct; }, get leftCars() { return leftCars; }, get parkedAll() { return parkedAll; }, roamAt, get free() { return free; }, get roaming() { return S.phase === "roam"; }, exitBuilding, walker, person, get plan() { return plan; }, pressDoor, enterNow, retarget: retargetTrip, stopAuto, get doorFrame() { return dframe; }, get hero() { return hero; }, get approachDoor() { return approachDoor ?? plan.doorIn; }, get own() { return own; }, get victim() { return jk?.victim?.V ?? null; }, get kind() { return kind; }, get vehicle() { return own ?? hero; }, eta: () => S.eta, remainMetres, cancel: () => end("cancelled"), get driving() { return S.phase === "drive"; } };
}