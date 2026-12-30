// tests/ambient-crossing.test.mjs
// The ambient pedestrians use the zebra crossings: walking past one, some of them stop at the kerb, wait for the traffic to slow, and walk across it; drivers give way to them like to a player.
// Measured with real ambient traffic around the busiest crossing: people do cross, and no moving vehicle runs into one who is in the road. The control (crossing switched off) shows nobody crosses.
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
register(new URL("./fixtures/room-loader.mjs", import.meta.url));
const { withExtras } = await import("../lib3d/mapExtras.js");
const { buildServices } = await import("../lib3d/worldsvc.js");
const { createTrafficSim } = await import("../lib3d/trafficsim.js");
const read = (f) => JSON.parse(fs.readFileSync(new URL(`../public/data/${f}`, import.meta.url), "utf8"));
const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json")), g = svc.graph;
const rng = (seed) => () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
let n = 0; const ok = (name, c, more = "") => { assert.ok(c, more ? `${name} (${more})` : name); n++; };

function run(c, { seconds = 240, graph = g, peds = 60 } = {}) {
  const sim = createTrafficSim({ graph, world: svc.world, focus: () => c, rnd: rng(7), density: { peds } }); const held = new Map(); let maxHold = 0, holds = 0, crossed = 0, struck = 0, waited = 0, onRoadSteps = 0; const prev = new Map();
  for (let i = 0; i < seconds * 20; i++) {
    sim.update(1 / 20);
    for (const a of sim.vehicles) { if (a.done) continue; if (a.yieldLine != null) holds++; }
    for (const a of sim.vehicles) { if (a.done) continue; if (a.yieldLine != null && a.v < 0.3) { const h = (held.get(a.id) ?? 0) + 1 / 20; held.set(a.id, h); if (h > maxHold) maxHold = h; } else held.delete(a.id); }
    for (const p of sim.peds) {
      const was = prev.get(p.id), side = p.side, k = p.cross; if (was && was.side !== side && !k) crossed++; prev.set(p.id, { side });
      if (k && k.t === 0 && k.wait > 0.1) waited++;
      const cc = k?.c, ac = k ? (p.x - cc.x) * -cc.hz + (p.z - cc.z) * cc.hx : 0;
      if (i >= 30 * 20 && k && k.t > 0 && k.t < 1 && Math.abs(ac) < cc.half) { onRoadSteps++; for (const a of sim.vehicles) { if (a.done || a.v < 1.0) continue; const dx = p.x - a.x, dz = p.z - a.z, al = Math.abs(dx * a.hx + dz * a.hz), la = Math.abs(dx * -a.hz + dz * a.hx); if (al < a.len / 2 + 0.3 && la < a.wid / 2 + 0.3) { struck++; if (process.env.DBG) console.log("hit t=" + (i / 20).toFixed(1), "v=" + a.v.toFixed(2), "seg=" + a.route.segs[a.si].kind, "k.t=" + k.t.toFixed(2), "yl=" + a.yieldLine, "cbT0=" + a.cbT0 + " yT0=" + a.yieldT0 + " now=" + (i / 20) + " res=" + a.res + " pk=" + JSON.stringify([k.wait.toFixed(1)]) + " dist=" + Math.hypot(a.x - k.c.x, a.z - k.c.z).toFixed(1)); } } }
    }
  }
  return { crossed, struck, waited, onRoadSteps, maxHold, holds };
}
// the crossing with the most traffic and pavements, found by a short run
let best = null;
for (const c of g.crossings.filter((c, i) => i % 12 === 0)) { const r = run(c, { seconds: 60 }); if (!best || r.crossed + r.onRoadSteps > best.r.crossed + best.r.onRoadSteps) best = { c, r }; }
const r = run(best.c, { seconds: 240 });
ok(`ambient pedestrians cross at the zebra crossings (${r.crossed} crossings, ${r.onRoadSteps} steps in the road)`, r.crossed >= 3 && r.onRoadSteps > 20);
ok(`a moving vehicle never drives into one who is crossing (${r.struck})`, r.struck === 0);
ok(`no driver stands still at a crossing for more than 5 s (longest ${r.maxHold.toFixed(1)} s)`, r.maxHold <= 5.3);
// with nobody about, nobody stops for a crossing
const r1 = run(best.c, { seconds: 120, peds: 0 });
ok(`with no pedestrians around, no driver holds for a crossing (${r1.holds} held steps)`, r1.holds === 0);
// control: with no crossings in the graph nobody crosses
const none = { ...g, crossings: [] }; Object.setPrototypeOf(none, g);
const r0 = run(best.c, { seconds: 90, graph: none });
ok(`without crossings nobody crosses on foot (${r0.onRoadSteps} steps in the road)`, r0.onRoadSteps === 0);
console.log(`ambient crossing passed (${n} checks): ${r.crossed} people crossed, ${r.waited} waited at the kerb for traffic, none struck`);
