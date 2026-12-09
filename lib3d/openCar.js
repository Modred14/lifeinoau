// lib3d/openCar.js
// The ONE set of rules for "Open Car", shared by every place a car can be got into on foot: the map trip (lib3d/tripflow.js, lib3d/travel.js, components/TripHud.js),
// the walkable home compound (the same trip flow with a home site) and the home garage (lib3d/homeGarage.js, components/HomeGarage.js). Pure JS: no three.js, no DOM.
//
//   bodyGap():       how far (m) a point is from a car's body (an oriented rectangle), 0 when it is touching or inside it. Every proximity check uses this, never the distance to the
//                    car's middle, so a long car is as easy to reach from its nose as from its door.
//   yawBody():       a car given by { x, z, yaw } (the garage and the compound: the nose points along (sin yaw, cos yaw)) as the { x, z, hx, hz } body the rest of this file reads.
//   nearestCar():    the nearest car within reach of a point, or null.
//   openCarAction(): which of the trip flow's ways in the Open Car button means right now. Exactly one, so the button and the E / F key can never start two things at once:
//                      "enter"      the player's own car (the one this trip is about), beside it on foot: walk to its door and get back in
//                      "enterOther" another of the player's own cars parked in their compound: swap it in and get in
//                      "jack"       any other car near enough: an NPC's (moving or stopped), an empty parked one, a car the player left earlier, another player's: open the door,
//                                   pull a driver out if there is one, get in and drive
//                    The player's own car comes first: standing between it and a stranger's car, Open Car never steals the stranger's by accident.
export const OPEN_CAR = Object.freeze({
  reach: 1.6,   // metres from a car's body at which Open Car is offered in the garage and the compound (the map's traffic uses lib3d/carjack.js JACK.reach / JACK.moveReach)
});

/** The phases of a trip in which the person is on foot and free to walk up to a car. */
export const OPEN_CAR_PHASES = Object.freeze(["trek", "roam", "afoot", "walk"]);
const PHASES = new Set(OPEN_CAR_PHASES);
export const onFootPhase = (phase) => PHASES.has(phase);

/** Distance (m) from p = { x, z } to the body of `car` = { x, z, hx, hz, len, wid } (hx, hz: unit heading). 0 inside or on it. */
export function bodyGap(car, p) {
  const dx = p.x - car.x, dz = p.z - car.z, f = dx * car.hx + dz * car.hz, l = dx * car.hz - dz * car.hx;
  return Math.hypot(Math.max(0, Math.abs(f) - car.len / 2), Math.max(0, Math.abs(l) - car.wid / 2));
}

/** Which side of the car p is on: +1 the driver's (left) side, -1 the other. */
export function sideOf(car, p) { const dx = p.x - car.x, dz = p.z - car.z; return dx * car.hz - dz * car.hx >= 0 ? 1 : -1; }

/** A car posed by yaw (nose along (sin yaw, cos yaw)) as a body. */
export const yawBody = (x, z, yaw, len, wid) => ({ x, z, hx: Math.sin(yaw), hz: Math.cos(yaw), len, wid });

/**
 * The nearest car to p within `reach` (m from its body), or null: { car, gap, side }. `bodyOf(item)` turns an item of `list` into a body (default: the item is one). `skip(item)` leaves one out.
 */
export function nearestCar(list, p, { reach = OPEN_CAR.reach, bodyOf = (c) => c, skip = null } = {}) {
  let best = null;
  for (const item of list ?? []) {
    if (!item || (skip && skip(item))) continue;
    const b = bodyOf(item); if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.z)) continue;
    const gap = bodyGap(b, p); if (gap > reach || (best && gap >= best.gap)) continue;
    best = { car: item, gap, side: sideOf(b, p) };
  }
  return best;
}

/** What Open Car does now, from the trip flow's state: "enter" | "enterOther" | "jack" | "" (nothing within reach, or not on foot). */
export function openCarAction(st) {
  if (!st || !onFootPhase(st.phase) || st.down) return "";
  if (st.canEnter) return "enter";
  if (st.canEnterOther) return "enterOther";
  if (st.canJack) return "jack";
  return "";
}

/** The words on the button for that action (the driver's side is +1). */
export function openCarLabel(action, side = 1) {
  if (!action) return "";
  return action === "jack" && side < 0 ? "Open Car (go round to the driver)" : "Open Car";
}

/**
 * The car Open Car is about among cars posed by yaw ({ id, x, z, yaw, len, wid }: the garage, the compound): the one the player chose (`selected`) when it is in reach, else the nearest one
 * in reach, else null. Ownership never matters here: any car standing there can be opened.
 */
export function pickNearCar(items, p, { selected = null, reach = OPEN_CAR.reach } = {}) {
  const bodyOf = (it) => yawBody(it.x, it.z, it.yaw ?? 0, it.len ?? 4.5, it.wid ?? 1.85);
  if (selected != null) { const s = (items ?? []).find((it) => String(it.id) === String(selected)); if (s && bodyGap(bodyOf(s), p) <= reach) return s; }
  return nearestCar(items, p, { reach, bodyOf })?.car ?? null;
}
