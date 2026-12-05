// lib3d/parkedCars.js
// Empty cars parked at the roadside of the campus roads, as pure rules (no drawing, no DOM): lib3d/tripflow.js lets the player take one ("Open Car": walk to the driver's door, it
// opens, step in, drive), lib3d/travel.js draws the ones near the player.
//
// They stand BESIDE the carriageway, never on it: parallel to the traffic of the lane they are beside (nose the way it flows), with the whole car outside the carriageway edge (on the
// pavement or the verge), so the traffic never meets one and nothing needs to queue behind it. Every spot is checked against the real roads and the real collision world: no corner of
// the car is on a carriageway or junction, none is inside a wall, tree or building, a car is never put close to a junction or the end of a road, nor on top of another parked car,
// nor near the places the caller names (`avoid`: the door of the place the trip is going to, where it starts, the kerb stop where a taxi picks up).
//
// The same seed gives the same cars, so the street looks the same from one trip to the next. A car that has been taken is gone for the rest of that trip (the caller keeps the list).
import { KINDS } from "./trafficsim.js";

export const PARK = Object.freeze({
  spacing: 22,      // metres of lane between one chance of a parked car and the next (plus up to `jitter`)
  jitter: 20,
  chance: 0.45,     // the share of those chances that get a car
  endClear: 16,     // no car within this many metres of either end of a lane (that is a junction)
  margin: 0.3,      // clear ground (m) between the carriageway edge and the car
  between: 7,       // never two parked cars closer than this (centre to centre, m)
  avoidR: 10,       // nor this close to a place named in `avoid`
  solidR: 0.25,     // clearance (m) the car's outline needs from walls, trees and buildings
  activeR: 80,      // the cars within this distance of the player are the ones that exist as bodies and are drawn
  tints: 12,        // the paint of a car is picked from the same palette the traffic uses (lib3d/vehicles.js CAR_COLORS), by `tint`
  ahead: [2.5, 5, 8, 11],   // distances (m) beyond the nose that must be free ground, a car's width wide: whoever takes the car must be able to pull away, never be boxed in by a tree, stall or wall in front
  clearRing: [0, 3.5, 7],   // a car is not put where `clear` says the ground must stay free at its middle, nor on rings this far (m) around it: a gate, a driveway or a doorway must never be sealed by a parked car
});

/** A small seeded generator (mulberry32): the same seed gives the same sequence. */
export function seeded(seed = 1) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** The corners and side-middles of a car's outline: [x, z] pairs (hx, hz = unit heading; the car's right is (-hz, hx)). */
export function outline(x, z, hx, hz, len, wid) {
  const rx = -hz, rz = hx, out = [[x, z]];
  for (const u of [-len / 2, 0, len / 2]) for (const w of [-wid / 2, wid / 2]) out.push([x + hx * u + rx * w, z + hz * u + rz * w]);
  return out;
}

/**
 * graph: the road graph, world: the collision world (lib3d/worldsvc.js buildServices). `clear(x, z)` (optional) says whether ground must be kept free of parked cars (the compound a car drives out of). Returns the parked cars:
 *   { id, role: "parked", kind: "car", x, z, hx, hz, len, wid, tint, v: 0, y: 0, done: false, taken: false, edge, lane, s }
 * They have the same fields the traffic's cars have, where lib3d/carjack.js reads them (position, heading, size, kind, speed), so the same rules decide whether one can be taken.
 */
export function planParkedCars({ graph, world, seed = 1, avoid = [], clear = null, len = KINDS.car.len, wid = KINDS.car.wid } = {}) {
  const cars = [], cell = 12, grid = new Map(), surf = {};
  const key = (x, z) => Math.floor(x / cell) + "," + Math.floor(z / cell);
  const near = (x, z, r) => { const cx = Math.floor(x / cell), cz = Math.floor(z / cell), k = Math.ceil(r / cell); for (let i = -k; i <= k; i++) for (let j = -k; j <= k; j++) for (const c of grid.get(cx + i + "," + (cz + j)) ?? []) if (Math.hypot(c.x - x, c.z - z) < r) return true; return false; };
  for (const e of graph.edges) {
    if (e.mask !== 1) continue;   // the ground level only: not the deck or its ramps
    for (const lane of e.lanes) {
      if (!lane || lane.len < PARK.endClear * 2 + 8) continue;
      const edgeGap = (lane.half ?? e.half) - lane.off;   // from the middle of the kerbside lane to the carriageway edge
      if (!(edgeGap >= 0)) continue;
      // each lane has its own stream, and every candidate draws the same three numbers whether or not it gets a car: what happens to one spot (kept clear, blocked) never changes any other, so the street is the same every time
      const rl = seeded(((seed * 73856093) ^ ((Number(e.id) || 0) * 19349663) ^ ((lane.dir ?? 0) * 83492791)) >>> 0);
      for (let s = PARK.endClear + rl() * PARK.jitter, rc, rt; s < lane.len - PARK.endClear; s += PARK.spacing + rl() * PARK.jitter) {
        rc = rl(); rt = rl();
        if (rc > PARK.chance) continue;
        const p = lane.path.at(s, {}), hx = p.hx, hz = p.hz, lat = edgeGap + PARK.margin + wid / 2, x = p.x + -hz * lat, z = p.z + hx * lat;
        if (near(x, z, PARK.between) || avoid.some((a) => Math.hypot(a.x - x, a.z - z) < (a.r ?? PARK.avoidR))) continue;
        if (clear && PARK.clearRing.some((r) => r === 0 ? clear(x, z) : [0, 1, 2, 3, 4, 5, 6, 7].some((k) => clear(x + Math.sin(k * Math.PI / 4) * r, z + Math.cos(k * Math.PI / 4) * r)))) continue;   // ground that must stay free (a compound's gate corridor, say)
        let good = true;
        for (const [qx, qz] of outline(x, z, hx, hz, len, wid)) { if (graph.surfaceAt(qx, qz, surf).cls === 1 || world.blockedAt(qx, qz, PARK.solidR)) { good = false; break; } }
        for (const d of PARK.ahead) if (good && world.blockedAt(x + hx * (len / 2 + d), z + hz * (len / 2 + d), wid / 2)) good = false;
        if (!good) continue;
        const car = { id: `pk${e.id}_${lane.dir}_${Math.round(s)}`, role: "parked", kind: "car", x, z, hx, hz, len, wid, tint: rt, v: 0, y: 0, done: false, taken: false, edge: e.id, lane: lane.id, s };
        cars.push(car); const k = key(x, z); (grid.get(k) ?? grid.set(k, []).get(k)).push(car);
      }
    }
  }
  return cars;
}

/** The parked cars (not yet taken) within `r` metres of (x, z). */
export const parkedNear = (cars, x, z, r = PARK.activeR) => cars.filter((c) => !c.taken && Math.hypot(c.x - x, c.z - z) <= r);
