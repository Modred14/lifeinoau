// tests/compound-traffic.test.mjs
// Does traffic ever enter a home compound? It matters because the "Open Car" rules (lib3d/carjack.js) cover cars on the road: if driven cars could be inside a compound, getting into them there would need the
// compound's own entry flow to handle moving cars. Measured, not assumed: for every kind of home, real traffic is run for a simulated minute around it and every vehicle's position is sampled; none may be
// off the carriageway and on the compound's drivable ground (the lot, its drive, its gate corridor). A car passing the gate on the road is on the carriageway and does not count.
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
register(new URL("./fixtures/room-loader.mjs", import.meta.url));
const R = await import("../lib/room.js");
const { withExtras } = await import("../lib3d/mapExtras.js");
const { buildServices } = await import("../lib3d/worldsvc.js");
const { createTrafficSim } = await import("../lib3d/trafficsim.js");
const { homeLot, lotFrame } = await import("../lib3d/homeLot.js");
const { homeSite } = await import("../lib3d/homeSite.js");
const { HOME_PLACE } = await import("../lib/travel.js");

let n = 0; const ok = (name, c, more = "") => { assert.ok(c, more ? `${name} (${more})` : name); n++; };
const read = (f) => JSON.parse(fs.readFileSync(new URL(`../public/data/${f}`, import.meta.url), "utf8"));
const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json")), places = svc.data.places, { graph } = svc;
let seed = 11; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const cars = [{ id: "a", modelId: "corolla", color: "#c33" }, { id: "b", modelId: "corolla", color: "#36c" }], surf = {};

for (const hostel of ["Awo", "Ojaja", "Off-campus", "2-Bedroom Flat", "3-Bedroom House", "4-Bedroom House"]) {
  const room = R.roomFor(hostel, "p"), place = places.find((p) => p.id === (HOME_PLACE[hostel] ?? "senate")), lot = homeLot(svc, room, place, "traffic"), site = homeSite(room, [], cars, lot), F = lotFrame(room, lot), at = { x: F.group.x, z: F.group.z }, tag = `[${hostel}] `;   // the lot stands where the planner put it along a road, not at the place itself
  // control: the predicate is not simply always false. Ground that is drivable for the compound exists around the lot, and none of the carriageway beside it is counted as compound (so a car passing the gate is not mistaken for one inside)
  const inCompound = (x, z) => site.drivable(x, z) && graph.surfaceAt(x, z, surf).cls !== 1;   // off the carriageway and on the compound's drivable ground
  let ground = 0, roadAsGround = 0, probe = null; for (let x = at.x - 120; x <= at.x + 120; x += 2) for (let z = at.z - 120; z <= at.z + 120; z += 2) { if (!site.drivable(x, z)) continue; ground++; if (graph.surfaceAt(x, z, surf).cls === 1) roadAsGround++; else probe = probe ?? { x, z }; }
  ok(tag + "control: the compound has drivable ground around the lot (so a zero below means something)", ground > 20 && !!probe, String(ground));
  ok(tag + "control: a vehicle standing on that ground IS detected by the very check used below (it can fail)", inCompound(probe.x, probe.z) === true && [{ x: probe.x, z: probe.z }, { x: at.x + 5000, z: at.z }].filter((v) => inCompound(v.x, v.z)).length === 1);
  const sim = createTrafficSim({ graph, world: svc.world, focus: () => at, rnd }); let samples = 0, passing = 0, inside = 0, worst = null;
  for (let i = 0; i < 30 * 60; i++) {
    sim.update(1 / 30);
    if (i % 15 !== 0) continue;
    for (const v of sim.vehicles) {
      if (Math.hypot(v.x - at.x, v.z - at.z) > 400) continue;
      samples++;
      const onRoad = graph.surfaceAt(v.x, v.z, surf).cls === 1;
      if (site.drivable(v.x, v.z) && onRoad) passing++;               // on the carriageway beside the gate: just traffic going by
      if (inCompound(v.x, v.z)) { inside++; worst = worst ?? { x: v.x, z: v.z, kind: v.kind }; }
    }
  }
  ok(tag + "there was real traffic to measure", samples > 200, String(samples));
  ok(tag + "no vehicle was ever inside the compound (off the carriageway, on its drivable ground)", inside === 0, `${inside} samples, first ${JSON.stringify(worst)}`);
  console.log(`  ${tag.trim()} ${ground} ground points (${roadAsGround} of them on a carriageway), ${samples} traffic samples, ${passing} on the carriageway beside the gate, ${inside} inside`);
}
console.log(`compound traffic passed: ${n} checks`);
