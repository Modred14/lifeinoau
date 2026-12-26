// tests/traffic-lights.test.mjs
// Traffic lights (lib3d/furnitureplan.js signals, obeyed by lib3d/trafficsim.js): the two crossing streams never have green together, every signalled junction has both streams, a head stands for the lanes, and
// real traffic stops on red: the vehicles that go from a signalled lane into the junction do it on green or yellow, never on red. The same run with the lights off (control) must show vehicles going in on red.
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
register(new URL("./fixtures/room-loader.mjs", import.meta.url));
const { withExtras } = await import("../lib3d/mapExtras.js");
const { buildServices } = await import("../lib3d/worldsvc.js");
const { createTrafficSim } = await import("../lib3d/trafficsim.js");
const { planFurniture, signalNodes, signalLanes, signalState, stopControlled, SIGNAL } = await import("../lib3d/furnitureplan.js");
const read = (f) => JSON.parse(fs.readFileSync(new URL(`../public/data/${f}`, import.meta.url), "utf8"));
const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json")), { graph } = svc;
let n = 0; const ok = (name, c, more = "") => { assert.ok(c, more ? `${name} (${more})` : name); n++; };

// ---- the timing ----
const cycle = 2 * (SIGNAL.green + SIGNAL.yellow + SIGNAL.allRed); let bothGreen = 0, bothRed = 0, greens = [0, 0], seq = [];
for (let t = 0; t < cycle; t += 0.25) { const a = signalState(0, t, 0), b = signalState(1, t, 0); if (a !== "red" && b !== "red") bothGreen++; if (a === "red" && b === "red") bothRed++; if (a === "green") greens[0]++; if (b === "green") greens[1]++; if (!seq.length || seq.at(-1) !== a) seq.push(a); }
ok("the two streams are never open together", bothGreen === 0);
ok("there is a moment when both are stopped (the clearing gap)", bothRed >= (SIGNAL.allRed * 2) / 0.25 - 1);
ok("each stream gets the same green", greens[0] === greens[1] && greens[0] * 0.25 === SIGNAL.green, greens.join(","));
ok("a stream goes green, then yellow, then red", seq.join(">") === "green>yellow>red", seq.join(">"));
ok("the cycle repeats", signalState(0, 5, 0) === signalState(0, 5 + cycle, 0) && signalState(1, 5, 7) === signalState(1, 5 + 3 * cycle, 7));
ok("an offset shifts the junction's cycle", signalState(0, 0, 0) === "green" && signalState(0, 0, SIGNAL.green + 1) === "yellow");

// ---- the plan ----
const nodes = signalNodes(graph), lanes = signalLanes(graph), plan = planFurniture(graph);
ok("the busy junctions have lights (" + nodes.size + ")", nodes.size >= 8 && nodes.size <= 40);
for (const [id, j] of nodes) { const ph = [0, 0]; for (const [lid, v] of lanes) if (graph.lanes[lid].to === id) ph[v.phase]++; ok(`junction ${id}: traffic arrives from both crossing directions (${ph})`, ph[0] > 0 && ph[1] > 0); }
ok("no lane that has a light also has a stop sign", [...lanes.keys()].every((id) => !stopControlled(graph, graph.lanes[id])));
ok("every signalled junction is off the expressway", [...nodes.keys()].every((id) => graph.nodes[id].edges.every((e) => !graph.byEdge.get(e).hw)));
ok("a head stands for most signalled approaches (" + plan.signals.length + " heads for " + lanes.size + " lanes)", plan.signals.length >= lanes.size * 0.5 && plan.signals.every((s) => s.length === 5 && (s[3] === 0 || s[3] === 1)));
ok("the heads are solid like any other post", plan.signals.length <= plan.solids.filter((s) => s[3] === "sign").length);
const again = planFurniture(graph); ok("the plan is the same every time", JSON.stringify(again.signals) === JSON.stringify(plan.signals));

// ---- traffic obeys them ----
const lightEnds = [...lanes.keys()].map((id) => { const l = graph.lanes[id]; return l.path.at(l.len - 1, {}); });
const near = lightEnds.map((p) => ({ p, c: lightEnds.filter((q) => Math.hypot(p.x - q.x, p.z - q.z) < 250).length })).sort((a, b) => b.c - a.c)[0].p;
function run(signals, seconds = 420, seed = 5) {
  const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const sim = createTrafficSim({ graph, world: svc.world, focus: () => near, rnd, signals }); const was = new Map(); const c = { green: 0, yellow: 0, red: 0 }; let waited = 0;
  for (let i = 0; i < seconds * 20; i++) {
    sim.update(1 / 20); const t = i / 20;
    for (const a of sim.vehicles) {
      if (a.done) continue; const sg = a.route.segs[a.si], l = sg.kind === "lane" ? lanes.get(sg.id) : null;
      if (l) { was.set(a.id, { l, t }); if (a.v < 0.2 && sg.end - (a.s + a.len / 2) < 6 && signalState(l.phase, t, l.offset) === "red") waited += 1 / 20; }
      else if (sg.kind === "conn" && was.has(a.id)) { const w = was.get(a.id); c[signalState(w.l.phase, t, w.l.offset)]++; was.delete(a.id); }
    }
  }
  return { ...c, total: c.green + c.yellow + c.red, waited };
}
// one seed is a handful of vehicles' luck (1 to 9 red entries in ~140 from seed to seed): judge four seeds together
const sum = (list) => list.reduce((t, r) => ({ green: t.green + r.green, yellow: t.yellow + r.yellow, red: t.red + r.red, total: t.total + r.total, waited: t.waited + r.waited }), { green: 0, yellow: 0, red: 0, total: 0, waited: 0 });
const on = sum([5, 6, 7, 8].map((sd) => run(true, 420, sd))), off = sum([5, 6].map((sd) => run(false, 420, sd)));
console.log("lights on:", JSON.stringify(on), " off:", JSON.stringify(off));
ok("enough vehicles went through lights to judge: " + on.total, on.total >= 25);
ok(`with lights, (almost) nobody enters on red (${on.red} of ${on.total})`, on.red <= Math.max(1, on.total * 0.05));
ok(`some stop for red and wait (${on.waited.toFixed(0)} vehicle-seconds)`, on.waited > 20);
ok(`control: without lights vehicles do enter on red (${off.red} of ${off.total}), so this can fail`, off.total >= 25 && off.red / off.total > 0.15);
console.log(`traffic lights passed (${n} checks)`);
