// tests/parked-cars.test.mjs
// Empty cars parked at the roadside (lib3d/parkedCars.js), on the real campus map: every one stands entirely outside the carriageway, clear of walls, trees and buildings,
// parallel to the traffic beside it, away from junctions, from each other and from the places the trip names; the same seed gives the same cars.
import assert from "node:assert/strict";
import fs from "node:fs";
import { withExtras } from "../lib3d/mapExtras.js";
import { buildServices } from "../lib3d/worldsvc.js";
import { planParkedCars, parkedNear, outline, seeded, PARK } from "../lib3d/parkedCars.js";
import { takeable } from "../lib3d/carjack.js";

let n = 0; const ok = (name, c, more = "") => { assert.ok(c, more ? `${name} (${more})` : name); n++; };
const read = (f) => JSON.parse(fs.readFileSync(new URL("../public/data/" + f, import.meta.url), "utf8"));
const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json")), { graph, world } = svc;

ok("the generator is seeded: same seed, same numbers; another seed, others", (() => { const a = seeded(5), b = seeded(5), c = seeded(6); const x = [a(), a(), a()], y = [b(), b(), b()], z = [c(), c(), c()]; return x.every((v, i) => v === y[i] && v >= 0 && v < 1) && x.some((v, i) => v !== z[i]); })());

const t0 = Date.now(), cars = planParkedCars({ graph, world, seed: 7 }), took = Date.now() - t0;
ok("the campus has plenty of parked cars", cars.length > 100 && cars.length < 4000, String(cars.length));
ok("making them is quick", took < 3000, took + " ms");
ok("same seed, same cars, same ids", (() => { const b = planParkedCars({ graph, world, seed: 7 }); return b.length === cars.length && b.every((c, i) => c.id === cars[i].id && c.x === cars[i].x && c.z === cars[i].z && c.tint === cars[i].tint); })());
ok("another seed, another street", (() => { const b = planParkedCars({ graph, world, seed: 8 }); return b.length !== cars.length || b.some((c, i) => c.x !== cars[i].x); })());
ok("every car has a unique id", new Set(cars.map((c) => c.id)).size === cars.length);
ok("they look like the traffic's cars to the take rules: an empty ordinary car at rest", cars.every((c) => c.role === "parked" && c.kind === "car" && c.v === 0 && c.y === 0 && !c.done && !c.taken && c.len > 3 && c.wid > 1.4 && Math.abs(Math.hypot(c.hx, c.hz) - 1) < 1e-6 && c.tint >= 0 && c.tint < 1));
ok("a car that has been taken cannot be taken again", !takeable({ ...cars[0], taken: true }) && takeable({ ...cars[0], taken: false }));
ok("the take rules accept them (a parked car is a car that can be taken), and still refuse what is not a car", cars.slice(0, 50).every((c) => takeable(c)) && !takeable({ ...cars[0], kind: "bus" }) && !takeable({ ...cars[0], role: "hero" }));

// every spot, re-checked independently of how it was made
const surf = {}; let onRoad = 0, inSolid = 0, notParallel = 0, wrongSide = 0, tooClose = 0;
for (const c of cars) {
  for (const [x, z] of outline(c.x, c.z, c.hx, c.hz, c.len, c.wid)) { if (graph.surfaceAt(x, z, surf).cls === 1) onRoad++; if (world.blockedAt(x, z, PARK.solidR - 0.01)) inSolid++; }
  const e = graph.byEdge.get(c.edge), lane = e.lanes.find((l) => l.id === c.lane), p = lane.path.at(c.s, {});
  if (Math.abs(p.hx * c.hx + p.hz * c.hz) < 0.999 || p.hx * c.hx + p.hz * c.hz < 0) notParallel++;                // parallel to the lane and nose the way it flows
  if ((c.x - p.x) * -p.hz + (c.z - p.z) * p.hx <= 0) wrongSide++;                                              // on the lane's right-hand side (the kerb side)
}
{ let boxedIn = 0; for (const c of cars) for (const d of PARK.ahead) if (world.blockedAt(c.x + c.hx * (c.len / 2 + d), c.z + c.hz * (c.len / 2 + d), c.wid / 2 - 0.01)) boxedIn++;
  ok("every parked car has clear ground ahead of it to pull away over (nothing boxed in by a tree, stall or wall)", boxedIn === 0, boxedIn + " points"); }
ok("no part of any parked car is on a carriageway or junction", onRoad === 0, onRoad + " points");
ok("none is inside a wall, tree or building", inSolid === 0, inSolid + " points");
ok("all stand parallel to the traffic beside them, nose the way it flows", notParallel === 0, String(notParallel));
ok("all stand on the kerb side of their lane", wrongSide === 0, String(wrongSide));
{ const g = new Map(); for (const c of cars) { const k = Math.floor(c.x / 10) + "," + Math.floor(c.z / 10); (g.get(k) ?? g.set(k, []).get(k)).push(c); }
  for (const c of cars) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const d of g.get(Math.floor(c.x / 10) + i + "," + (Math.floor(c.z / 10) + j)) ?? []) if (d !== c && Math.hypot(d.x - c.x, d.z - c.z) < PARK.between - 1e-6) tooClose++;
  ok("no two parked cars are closer than they should be (none on top of another)", tooClose === 0, String(tooClose)); }
ok("none is near the end of a road (a junction)", cars.every((c) => { const e = graph.byEdge.get(c.edge), lane = e.lanes.find((l) => l.id === c.lane); return c.s >= PARK.endClear - 1e-6 && c.s <= lane.len - PARK.endClear + 1e-6; }));

// the places the trip names are kept clear
{ const spots = cars.slice(0, 30).map((c) => ({ x: c.x, z: c.z })), b = planParkedCars({ graph, world, seed: 7, avoid: spots });
  ok("places named in `avoid` are kept clear", b.every((c) => spots.every((a) => Math.hypot(a.x - c.x, a.z - c.z) >= PARK.avoidR - 1e-6)) && b.length < cars.length && b.length > cars.length - 400);
  ok("a larger radius for one place is respected", (() => { const a = [{ x: cars[0].x, z: cars[0].z, r: 40 }], c = planParkedCars({ graph, world, seed: 7, avoid: a }); return c.every((q) => Math.hypot(a[0].x - q.x, a[0].z - q.z) >= 40 - 1e-6); })()); }


// ground that must stay free (a compound's gate corridor, a driveway): no car on it, and none within the ring around it, so a gate is never sealed
{ const hub = cars[Math.floor(cars.length / 3)], zone = (x, z) => Math.hypot(x - hub.x, z - hub.z) < 30, b = planParkedCars({ graph, world, seed: 7, clear: zone }), reach = 30 + Math.max(...PARK.clearRing);
  ok("none stands on ground that must stay free, nor within the ring round it", b.every((c) => Math.hypot(c.x - hub.x, c.z - hub.z) >= 30 + Math.max(...PARK.clearRing) - 3.5 - 1e-6) && b.every((c) => !zone(c.x, c.z)));
  ok("only the cars near it were taken out: the rest of the street is as before", b.length < cars.length && b.length > cars.length - 80 && cars.filter((c) => Math.hypot(c.x - hub.x, c.z - hub.z) > reach + 20).every((c) => b.some((d) => d.id === c.id)));
  ok("with no `clear` nothing changes (the default is the old street)", planParkedCars({ graph, world, seed: 7, clear: null }).length === cars.length); }

// the ones near a point
{ const c0 = cars[Math.floor(cars.length / 2)], near = parkedNear(cars, c0.x, c0.z, 60);
  ok("the cars near a point are those within the radius", near.includes(c0) && near.every((c) => Math.hypot(c.x - c0.x, c.z - c0.z) <= 60) && cars.filter((c) => Math.hypot(c.x - c0.x, c.z - c0.z) <= 60).length === near.length);
  c0.taken = true; ok("a taken car is no longer near anything", !parkedNear(cars, c0.x, c0.z, 60).includes(c0)); c0.taken = false; }
console.log(`parked cars passed: ${n} checks (${cars.length} cars, ${took} ms)`);
