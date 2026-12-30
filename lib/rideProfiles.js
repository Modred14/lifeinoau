// lib/rideProfiles.js
// How a DRIVEN ride (a keke, a bus, or your own car with a hired driver) is driven: the speed limit of each kind of road, and how hard a sensible driver uses the vehicle.
// Pure JS (no three.js, no DOM): lib/travel.js, lib3d/tripplan.js, the trip flow, the server and the tests all read it, so the estimate, the ride and the server's checks agree.
//
// WHAT IS WHAT
//   Top speed ("what the vehicle can do") is in lib/vehiclePerformance.js and is never a driving speed. A driver drives at the ROAD'S limit, held below what the vehicle and the
//   driver's temperament allow, and uses only part of the vehicle's acceleration and braking, the way a competent driver does with passengers on board.
//
// ROAD LIMITS. The Nigerian Highway Code caps cars, taxis and buses at 50 km/h in built-up areas, 80 km/h on a highway (100 km/h for a private car on an expressway, 90 for a taxi or bus)
// (summarised at open-exam-prep.com/study-guides/ng-frsc-driving-theory/speed-following-distance/speed-limits, read 9 Dec 2026; the page does not cover tricycles). The campus is a built-up area
// with people on the pavements, so the game sets the limit lower still on the smaller roads. These are game design choices below that cap, not posted Nigerian limits:
//   local street 30 km/h (hostels, residential and crowded areas), collector 40 km/h, arterial 50 km/h (the built-up cap), the elevated expressway 80 km/h (the highway limit).
// A keke never uses the expressway (KINDS.keke.noHw in lib3d/trafficsim.js), so the 80 km/h limit never applies to it.
//
// UNITS: metres and seconds everywhere (m/s, m/s2). One world unit is one metre (lib/vehiclePerformance.js), so m/s = km/h / 3.6 and nothing else scales a speed.
import { VEHICLE_PERFORMANCE, STANDARD_VEHICLE, kmhToMps, mpsToKmh } from "./vehiclePerformance.js";

/** Speed limit by road class, km/h. `express` is the elevated expressway deck. */
export const ROAD_LIMIT_KMH = { local: 30, collector: 40, arterial: 50, express: 80 };
/** The hired driver (your own car with a driver) is driven briskly on purpose: a game-design choice of the player's, above the Highway Code, and only for this kind of ride. Up to 150 km/h on the arterials and the expressway (the planner routes by distance and the expressway only joins the far ends of the campus, so most rides are on the campus roads), 110 on collectors, 60 on local streets. Bends, junctions, stop signs, lights and crossings still slow the driver down. */
export const DRIVER_LIMIT_KMH = { local: 60, collector: 110, arterial: 150, express: 150 };
/** The Highway Code's built-up cap for a car, taxi or bus (km/h): no campus limit may be above it. */
export const BUILT_UP_CAP_KMH = 50;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// How each driver behaves. limitFactor: the share of the road limit they drive at (a careful driver sits a little under it). topFactor: never more than this share of the vehicle's top speed.
// effort: the share of the vehicle's own average acceleration they use; accelCap/brakeCap: the most acceleration / the most comfortable braking they ever use (m/s2); lat: the sideways
// acceleration they accept in a bend (a keke and a loaded bus are tall and top-heavy, so they take bends gently); junction: the speed they cross a junction at (m/s).
const DRIVER = {
  keke: { limitFactor: 0.9, topFactor: 0.7, effort: 0.9, accelCap: 1.4, brakeCap: 2.8, lat: 1.5, junction: 4.5 },
  bus: { limitFactor: 0.85, topFactor: 0.6, effort: 0.9, accelCap: 1.2, brakeCap: 2.6, lat: 1.5, junction: 4.5 },
  driver: { limitFactor: 1.0, topFactor: 0.85, effort: 0.85, accelCap: 3.0, brakeCap: 4.0, lat: 3.0, junction: 9 },
};
// A chauffeur drives a sports car a little more briskly than a family saloon, and a tall SUV a little more gently: the ceilings by body class.
const CAR_CLASS = [
  { re: /supercar|sport sedan|super suv/i, kind: "sports", accelCap: 5, lat: 3.6, limitFactor: 1.0 },
  { re: /luxury/i, kind: "luxury", accelCap: 3.4, lat: 3.0, limitFactor: 0.97 },
  { re: /suv|pickup|truck/i, kind: "suv", accelCap: 3, lat: 2.6, limitFactor: 0.95 },
];

/** The performance entry for a ride: the keke and the bus have their own; a car with a driver is the player's car (an unknown car is the standard family saloon). */
export function specFor(kind, carId = null) {
  if (kind === "keke") return VEHICLE_PERFORMANCE.keke;
  if (kind === "bus") return VEHICLE_PERFORMANCE.bus;
  return VEHICLE_PERFORMANCE[carId] ?? STANDARD_VEHICLE;
}

/**
 * kind: "keke" | "bus" | "driver". carId: the player's car (for "driver"). Returns the way this vehicle is driven:
 *   cruise (m/s)   the free-road ceiling, never above the road class that allows the most (the expressway for a car or bus)
 *   limits         { local, collector, arterial, express } in m/s: what this driver drives at on each class
 *   accel, brake   m/s2 the driver uses (comfortable), brakeMax what the vehicle could do in an emergency
 *   lat, junction  bend comfort (m/s2) and junction crossing speed (m/s)
 *   topMps         the vehicle's real top speed, for reference and for the server's bounds
 */
export function ridePerf(kind, carId = null) {
  const T = DRIVER[kind]; if (!T) return null;
  const spec = specFor(kind, carId), cls = kind === "driver" ? CAR_CLASS.find((c) => c.re.test(spec.class)) : null;
  const topMps = kmhToMps(spec.topKmh), avg = kmhToMps(spec.accel.kmh) / spec.accel.s;   // the quoted acceleration, as an average
  const limitFactor = cls?.limitFactor ?? T.limitFactor, accelCap = cls?.accelCap ?? T.accelCap, lat = cls?.lat ?? T.lat;
  const roads = kind === "keke" ? ["local", "collector", "arterial"] : ["local", "collector", "arterial", "express"];
  const limits = {};
  const table = kind === "driver" ? DRIVER_LIMIT_KMH : ROAD_LIMIT_KMH;
  for (const c of ["local", "collector", "arterial", "express"]) limits[c] = Math.min(kmhToMps(table[c]) * limitFactor, topMps * T.topFactor);
  if (kind === "keke") limits.express = limits.arterial;   // never there; keeps the table complete
  const cruise = Math.max(...roads.map((c) => limits[c]));
  return {
    kind, name: spec.name, class: spec.class, topMps, topKmh: spec.topKmh, cruise, limits,
    accel: clamp(avg * T.effort, 0.7, accelCap), brake: clamp(spec.brake * 0.35, 2.0, T.brakeCap), brakeMax: spec.brake,
    lat, junction: Math.min(T.junction, cruise),
  };
}

/** The speed limit (m/s) a driver of this profile keeps on a road class ("local" | "collector" | "arterial" | "express"); unknown classes count as local. */
export const limitOn = (perf, cls) => perf.limits[cls] ?? perf.limits.local;
/** km/h for display and tests. */
export const kmhOf = (mps) => Math.round(mpsToKmh(mps) * 10) / 10;

// ---- skipping a ride ----
/** Seconds the vehicle must have been travelling before Skip Ride is offered. */
export const SKIP_AFTER_SECONDS = 5;
/** Metres before the stopping place where the vehicle reappears after a skip (it is then seen approaching, slowing, signalling and pulling in). */
export const SKIP_LANDING_M = { keke: 70, bus: 90, driver: 80 };
/** A ride with less than this left to run is not worth skipping: the button is not offered. */
export const SKIP_MIN_REMAIN_M = 160;
/** Seconds of the cinematic transition: fade out, the vehicle is moved while the screen is dark, fade in. The jump never happens before the destination has been preloaded (or PRELOAD_MAX). */
export const SKIP_FADE_OUT = 0.7, SKIP_HOLD_MIN = 0.35, SKIP_FADE_IN = 0.9, SKIP_PRELOAD_MAX = 2.5;
/** The least a skipped ride can honestly take, whatever its length: the wait for the button, the transition and the last stretch driven at a real pace (the server's lower bound). */
export const SKIP_MIN_RIDE_SECONDS = SKIP_AFTER_SECONDS + SKIP_FADE_OUT + SKIP_HOLD_MIN + SKIP_FADE_IN + 4;

/**
 * Where a skipped ride reappears: { s, v } along `route` (a route from lib3d/roadgraph.js: len, segs, vAt). It is `landing` metres before the end, moved back to the start of the
 * stretch of road it falls in if that is a junction (a vehicle never reappears inside one), and it carries the speed the route allows there, never above `cruiseMps`.
 * Null when the ride is too short to skip.
 */
export function skipLanding(route, kind) {
  const land = SKIP_LANDING_M[kind] ?? 80;
  if (!route || route.len < land + SKIP_MIN_REMAIN_M * 0.5) return null;
  let s = route.len - land;
  for (const sg of route.segs ?? []) if (sg.kind === "conn" && s > sg.start - 1 && s < sg.end + 1) s = Math.max(0, sg.start - 4);   // before the junction, on the lane that leads to it
  return { s, v: Math.max(0, Math.min(route.vAt(s), route.vAt(Math.min(route.len, s + 12)) * 1.05)) };
}
