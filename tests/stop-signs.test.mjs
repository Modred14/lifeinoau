// tests/stop-signs.test.mjs
// Drivers obey the stop signs the world draws (lib3d/furnitureplan.js stopControlled is the one rule for both): every vehicle that goes from a stop-signed lane into the junction has first come to a halt at the line
// for over a second. Measured over minutes of real traffic around the busiest signed junction; the same run with the rule off (control) must show vehicles rolling through, so the check can fail.
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
register(new URL("./fixtures/room-loader.mjs", import.meta.url));
const { withExtras } = await import("../lib3d/mapExtras.js");
const { buildServices } = await import("../lib3d/worldsvc.js");
const { createTrafficSim } = await import("../lib3d/trafficsim.js");
const { stopControlled } = await import("../lib3d/furnitureplan.js");
const read = (f) => JSON.parse(fs.readFileSync(new URL(`../public/data/${f}`, import.meta.url), "utf8"));
const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json")), { graph } = svc;
const stopIds = new Set(graph.lanes.filter((l) => stopControlled(graph, l)).map((l) => l.id));
assert.ok(stopIds.size > 50, "the map has many stop-signed lanes: " + stopIds.size);
// the centre of the signed lanes' ends: where traffic is watched
const ends = [...stopIds].map((id) => { const l = graph.lanes[id], p = l.path.at(l.len - 1, {}); return p; });
const at = { x: ends.reduce((a, p) => a + p.x, 0) / ends.length, z: ends.reduce((a, p) => a + p.z, 0) / ends.length };
const near = ends.map((p) => ({ p, n: ends.filter((q) => Math.hypot(p.x - q.x, p.z - q.z) < 250).length })).sort((a, b) => b.n - a.n)[0].p;

function run(stopSigns, seconds = 420) {
  let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const sim = createTrafficSim({ graph, world: svc.world, focus: () => near, rnd, stopSigns }); const st = new Map(); let signed = 0, stopped = 0, rolled = 0; const dwell = [];
  for (let i = 0; i < seconds * 20; i++) {
    sim.update(1 / 20); const t = i / 20;
    for (const a of sim.vehicles) {
      if (a.done) continue; const sg = a.route.segs[a.si]; let r = st.get(a.id);
      if (sg.kind === "lane" && stopIds.has(sg.id)) {
        if (!r || r.lane !== sg.id) { r = { lane: sg.id, still: 0 }; st.set(a.id, r); }
        if (sg.end - (a.s + a.len / 2) < 4 && a.v < 0.3) r.still += 1 / 20;
      } else if (sg.kind === "conn" && r && r.lane != null) { signed++; if (r.still >= 1.0) { stopped++; dwell.push(r.still); } else rolled++; r.lane = null; }
    }
  }
  return { signed, stopped, rolled, dwell };
}
const on = run(true), off = run(false);
console.log("rule on:", on.signed, "signed junction entries,", on.stopped, "after a stop of over 1 s,", on.rolled, "without; rule off:", off.signed, "entries,", off.stopped, "stopped,", off.rolled, "rolled through");
assert.ok(on.signed >= 15, "enough entries from signed lanes were watched: " + on.signed);
assert.ok(on.rolled === 0 || on.rolled / on.signed <= 0.03, `with the rule, (nearly) every entry from a signed lane followed a stop of over a second (${on.rolled} of ${on.signed} did not)`);
assert.ok(off.signed >= 10 && off.rolled / off.signed > 0.2, `control: without the rule many vehicles roll through (${off.rolled} of ${off.signed}), so this check can fail`);
assert.ok(Math.max(...on.dwell) < 40, "and nobody is held at a sign for ages: longest " + Math.max(...on.dwell).toFixed(1) + " s");
console.log("stop signs passed");
