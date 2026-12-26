// lib3d/tripplan.js
// Plans a whole journey and says how long it will take. Pure JS (no three.js, no DOM): the travel sheet uses it to show an estimate before you go,
// and the trip itself (lib3d/tripflow.js) runs the very plan it returns, so the estimate and the journey cannot disagree about the route.
//
// A trip is: walk to where the vehicle will stop for you (kerbside, the lane whose right-hand side faces you) -> step in -> the vehicle drives the road route ->
// step out at the kerb nearest your destination -> walk to the door. There is no fixed duration anywhere: every part is a distance divided by a speed.
//   walking:    metres / WALK_SPEED               (lib/travel.js)
//   the ride:   rideTime() integrates the vehicle's real motion along its route: it speeds up at its own rate, keeps each road's limit, slows for bends and junctions, brakes to stop
//               at the end. That is the same motion model the live vehicle runs (trafficsim.js idmAccel), so a ride on an empty road takes what is promised.
//   timing:     none is fixed. A driven ride takes the time its route takes at the driver's real pace (lib/rideProfiles.js: each road class's limit, comfortable acceleration and braking, slower in bends
//               and junctions): rideProfile() records that motion at its natural pace, and the live vehicle drives it in the traffic simulation, so traffic ahead can only make it later.
//   walking to the vehicle: never more than APPROACH_MAX_SECONDS (a longer walk is played at a faster pace); the vehicle comes up the road at a real pace and you wait at the kerb for it if you are first.
// The only fixed times left are the animations at each end (INTRO_SECONDS, BOARD_SECONDS, ALIGHT_SECONDS, DOOR_SECONDS).
import { destinationOf } from "./roadnet.js";
import { KINDS, rideTime, rideProfile, doorPoint } from "./trafficsim.js";
import { controlDelay, signalLanes, stopControlled } from "./furnitureplan.js";
import { WALK_SPEED, OWN_CAR, vehicleProfileFor, boardSecondsFor, alightSecondsFor, INTRO_SECONDS, DOOR_SECONDS, APPROACH_MAX_SECONDS, APPROACH_GLIDE_ABOVE, APPROACH_MIN_SECONDS, approachSeconds, rideKind } from "../lib/travel.js";

const KIND_OF = { keke: "keke", bus: "bus", car: "car" };
/** How far up the road the vehicle starts, so it can be seen coming and arrives at a natural pace. */
export const INBOUND_METRES = { car: 40, keke: 35, bus: 45 };
const MIN_INBOUND_METRES = 4;   // the shortest approach: a vehicle that appears this far from the kerb (just past a junction) rolls in slowly (inV0 below)
/** Where (metres along the route) a route has finished crossing its last stop-signed or signalled junction, or null if it crosses none. */
export function lastControlledCrossing(graph, route) {
  const sl = signalLanes(graph); let at = null;
  route.segs.forEach((sg, i, a) => { if (sg.kind === "lane" && a[i + 1]?.kind === "conn" && (sl.has(sg.id) || stopControlled(graph, graph.lanes[sg.id]))) at = a[i + 1].end; });
  return at;
}
const WALK = WALK_SPEED.walk;

const fail = (reason, extra = {}) => ({ ok: false, reason, ...extra });
/** The motion profile a mode uses: the vehicle's own, or the nominal pace of your own car (which you steer). */
export const profileFor = (mode, driver, carId = null) => vehicleProfileFor(rideKind(mode, driver), carId) ?? (mode === "car" ? OWN_CAR : null);

/**
 * svc: from worldsvc (graph, nav, net). from/to: resolved places ({ id, x, z, bid?, ... }). mode: "trek"|"keke"|"bus"|"car". driver: a driver is hired (cars).
 * Returns { ok, secs, parts, ... } or { ok: false, reason: "noroad" | "noroute" | "unreachable" }.
 * `parts` is what the estimate is made of, in seconds, so the screen can say where the time goes.
 */
export function planTrip(svc, { from, to, mode, driver = false, carId = null }) {
  const { graph, nav, net } = svc, A = destinationOf(net, from), B = destinationOf(net, to);
  const start = nav.stand(A.front.x, A.front.z), goal = nav.stand(B.front.x, B.front.z);
  const base = { mode, driver: !!driver, A, B, start, goal };
  if (mode === "trek") {
    const walk = nav.plan(start.x, start.z, goal.x, goal.z); if (!walk.ok) return fail("unreachable", base);
    const w = walk.len / WALK, parts = { intro: INTRO_SECONDS, walk: w, door: DOOR_SECONDS };
    return { ...base, ok: true, walk, parts, secs: INTRO_SECONDS + w + DOOR_SECONDS, len: walk.len, approx: true };
  }
  const kind = KIND_OF[mode], def = KINDS[kind], profile = profileFor(mode, driver, carId), driven = rideKind(mode, driver) != null;
  const pick = graph.stopSpotFor(start.x, start.z, { len: def.len }), drop = graph.stopSpotFor(goal.x, goal.z, { len: def.len });
  if (!pick || !drop) return fail("noroad", base);
  // a driven vehicle keeps each road's speed limit (profile.limits) and crosses a junction at the driver's junction speed; your own car (you steer it) is only estimated at its nominal pace
  const opts = { cruise: profile.cruise, aLat: profile.lat, brake: profile.brake, junctionSpeed: profile.junction ?? profile.cruise * 0.5, ...(driven ? { limits: profile.limits } : {}) };
  const doorIn = doorPoint({ x: pick.x, z: pick.z, hx: pick.hx, hz: pick.hz }, kind), doorOut = doorPoint({ x: drop.x, z: drop.z, hx: drop.hx, hz: drop.hz }, kind);
  const walkIn = nav.plan(start.x, start.z, doorIn.x, doorIn.z), walkOut = nav.plan(doorOut.x, doorOut.z, goal.x, goal.z);
  if (!walkIn.ok || !walkOut.ok) return fail("unreachable", { ...base, pick, drop });
  const route = graph.route(pick.lane.id, pick.s, drop.lane.id, drop.s, opts); if (!route) return fail("noroute", { ...base, pick, drop });
  // a driven vehicle is sent from up the road; your own car is already waiting
  let inbound = driven ? graph.upstreamRoute(pick.lane.id, pick.s, INBOUND_METRES[kind], () => 0.5, opts) : null;
  // the approach is a recorded path, which does not stop for signs or lights: so it must not cross a controlled junction. If it would, the vehicle appears just beyond that junction instead.
  if (inbound) { const at = lastControlledCrossing(graph, inbound); if (at != null) { const d = Math.max(MIN_INBOUND_METRES, inbound.len - at - 2); const again = graph.upstreamRoute(pick.lane.id, pick.s, d, () => 0.5, opts); if (again) inbound = again; }
    // (a pickup spot right after a junction: the vehicle appears on the pickup lane itself, a few metres short of the kerb spot)
    if (lastControlledCrossing(graph, inbound) != null && pick.s > 2.5) { const near = graph.route(pick.lane.id, Math.max(0, pick.s - 10), pick.lane.id, pick.s, opts); if (near) inbound = near; } }
  // the walk to the vehicle: as long as walking takes, but at most APPROACH_MAX_SECONDS (a longer walk is played faster: `glide` is that pace in m/s, 0 = just walk).
  const natWalkIn = walkIn.len / WALK, tWalkIn = Math.min(natWalkIn, APPROACH_MAX_SECONDS), glide = natWalkIn > APPROACH_GLIDE_ABOVE ? walkIn.len / tWalkIn : 0;
  // A driven vehicle comes up the road at a real pace, already rolling (a quarter of the way to the local limit, at most 6.5 m/s = 23 km/h), and brakes to a stop at the kerb: how long that takes is
  // whatever it takes (about 6 s), and you wait at the kerb for it if you get there first. It is NOT squeezed into the length of your walk.
  const inV0 = driven ? Math.min(6.5, profile.limits.local, inbound ? Math.sqrt(2 * 0.6 * profile.brake * inbound.len) : 6.5) : 0, params = { cruise: profile.cruise, aMax: profile.accel, brake: profile.brake };
  const inProf = driven && inbound ? rideProfile(inbound, params, null, inV0) : null, tVeh = driven ? Math.max(inProf?.dur ?? 0, APPROACH_MIN_SECONDS) : 0, ready = driven ? Math.max(approachSeconds(natWalkIn), tVeh) : tWalkIn;
  // the ride: a driven vehicle drives its route at its own pace, the one rideTime() integrates (the live vehicle runs the same traffic model, lib3d/trafficsim.js); your own car is estimated at its nominal pace, you steer it
  const rideProf = driven ? rideProfile(route, params) : null;
  const ride = driven ? rideProf?.dur : rideTime(route, params), tOut = walkOut.len / WALK;
  if (!Number.isFinite(ride)) return fail("noroute", { ...base, pick, drop });
  // a driven vehicle also stops at the stop signs and (on average) waits at the traffic lights on its way: the part of the time a plain drive along the road does not have
  const stops = driven ? controlDelay(graph, route) : 0;
  const parts = { intro: INTRO_SECONDS, walkIn: tWalkIn, wait: Math.max(0, ready - tWalkIn), board: boardSecondsFor(mode), ride, stops, alight: alightSecondsFor(mode), walkOut: tOut, door: DOOR_SECONDS };
  const secs = Object.values(parts).reduce((a, b) => a + b, 0);
  return { ...base, ok: true, graph, kind, def, profile, carId, driven, opts, pick, drop, doorIn, doorOut, walkIn, walkOut, route, inbound, tVeh, inV0, params, rideProf, glide, parts, secs, len: route.len, approx: !driven };
}

/**
 * Time left on a trip that is under way, by the same arithmetic: what is still to be walked or driven, from where things are now.
 * phase: "approach" | "board" | "ride" | "drive" | "alight" | "walk" | "trek" | "door". State: { walkLeft (m), rideS (m along the route), rideV (m/s) }.
 */
export function remainingSecs(plan, phase, st = {}) {
  const p = plan.parts, prof = plan.profile ? { cruise: plan.profile.cruise, aMax: plan.profile.accel, brake: plan.profile.brake } : null;
  // what is left of a ride (driven or your own car): the same arithmetic as the estimate, from where the vehicle is and how fast it is going (a ride that has not started: all of it)
  const ride = () => (plan.route ? rideTime(plan.route, prof, st.rideS ?? 0, st.rideV ?? 0) + (plan.driven ? controlDelay(plan.graph, plan.route, st.rideS ?? 0) : 0) : 0);
  switch (phase) {
    case "intro": return plan.secs;
    case "trek": return (st.walkLeft ?? plan.walk.len) / WALK + p.door;
    case "approach": return Math.max(st.vehLeft ?? 0, st.walkSecsLeft ?? (st.walkLeft ?? 0) / WALK) + p.board + p.ride + p.stops + p.alight + p.walkOut + p.door;
    case "board": return (st.boardLeft ?? p.board) + p.ride + p.stops + p.alight + p.walkOut + p.door;
    case "ride": case "drive": return ride() + p.alight + p.walkOut + p.door;
    case "paying": case "alight": return (st.alightLeft ?? p.alight) + p.walkOut + p.door;
    case "walk": return (st.walkLeft ?? 0) / WALK + p.door;
    case "door": case "enter": return st.doorLeft ?? p.door;
    default: return 0;
  }
}

/**
 * Estimates for the travel sheet: one entry per mode, { secs, len, ok, approx } (len = road distance for rides, walking distance for a trek).
 * `modes` limits which are worked out (each takes a moment); `onEach(mode, result)` is called as each finishes so the sheet can fill in as it goes.
 */
export function estimateModes(svc, { from, to, modes = ["trek", "keke", "bus", "car"], driver = false }, onEach) {
  const out = {};
  for (const mode of modes) { const p = planTrip(svc, { from, to, mode, driver: mode === "car" && driver }); out[mode] = p.ok ? { ok: true, secs: p.secs, len: p.len, approx: p.approx, parts: p.parts } : { ok: false, reason: p.reason }; onEach?.(mode, out[mode]); }
  return out;
}