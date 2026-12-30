// tests/crossing-yield.test.mjs
// Drivers give way at a zebra crossing: while somebody is on it (or at its edge walking onto the road), nobody drives over it; a person standing at the kerb or walking along the pavement does not stop the road.
// Measured with real ambient traffic at the busiest crossing; the control runs the same traffic with the rule off, where vehicles do drive over a person standing on a crossing.
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
register(new URL("./fixtures/room-loader.mjs", import.meta.url));
const { withExtras } = await import("../lib3d/mapExtras.js");
const { buildServices } = await import("../lib3d/worldsvc.js");
const { createTrafficSim } = await import("../lib3d/trafficsim.js");
const read = (f) => JSON.parse(fs.readFileSync(new URL(`../public/data/${f}`, import.meta.url), "utf8"));
const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json")), g = svc.graph;
let n = 0; const ok = (name, c, more = "") => { assert.ok(c, more ? `${name} (${more})` : name); n++; };
ok("the map has zebra crossings: " + g.crossings.length, g.crossings.length > 20);

// which lanes pass each crossing (the same projection the sim makes), to count vehicles driving over a crossing
const lanesOf = (c) => g.lanes.filter((l) => l.edge === c.edge && !l.hw).map((l) => { let best = 1e9, bs = 0; for (let q = 0; q <= l.len; q += 0.5) { const p = l.path.at(q, {}), d = Math.hypot(p.x - c.x, p.z - c.z); if (d < best) { best = d; bs = q; } } return best < 4.5 && bs > 1 && bs < l.len - 1 ? { id: l.id, s: bs } : null; }).filter(Boolean);
const rng = (seed) => () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;

/** Run ambient traffic around crossing `c`; `person(t)` returns the person to stand there at time t (or null). Returns how many vehicles drove over the crossing while the person was in the road/at the edge, and in total. */
function run(c, lanes, person, { yieldToPeople = true, seconds = 240, warm = 20, near = false } = {}) {
  const sim = createTrafficSim({ graph: g, world: svc.world, focus: () => c, rnd: rng(11), yieldToPeople }); const at = new Map(), pos = new Map(); let over = 0, total = 0, after = 0;
  for (let i = 0; i < seconds * 20; i++) {
    const t = i / 20, q = t >= warm ? person?.(t) : null; if (q) sim.setPerson("t", { ...q, ok: true }); else sim.removePerson("t"); sim.update(1 / 20);
    for (const a of sim.vehicles) {
      if (a.done) continue; const sg = a.route.segs[a.si]; if (sg.kind !== "lane") { pos.delete(a.id); continue; }
      const cl = lanes.find((l) => l.id === sg.id); if (!cl) { pos.delete(a.id); continue; }
      const mark = sg.start + (cl.s - sg.s0), front = a.s + a.len / 2, was = pos.get(a.id); pos.set(a.id, front);
      if (was != null && was < mark && front >= mark && t >= warm) { total++; if (q) { if (!near) over++; else { const pt = g.lanes[cl.id].path.at(cl.s, {}); if (Math.hypot(q.x - pt.x, q.z - pt.z) < 2.0) over++; } } else if (t > 140) after++; }
    }
  }
  return { over, total, after };
}
// the busiest crossing: most vehicles over it with nobody there
let best = null;
for (const c of g.crossings.filter((c, i) => i % 3 === 0)) { const ls = lanesOf(c); if (!ls.length) continue; const r = run(c, ls, null, { seconds: 90 }); if (!best || r.total > best.r.total) best = { c, ls, r }; }
ok("a crossing with real traffic was found (" + best.r.total + " vehicles in 70 s)", best.r.total >= 4);
const { c, ls } = best, lat = (ac) => ({ x: c.x - c.hz * ac, z: c.z + c.hx * ac }), standOn = () => ({ ...lat(0), vx: 0, vz: 0 });
const onRoad = () => { const pt = g.lanes[ls[0].id].path.at(ls[0].s, {}); return { x: pt.x, z: pt.z, vx: 0, vz: 0 }; };   // standing in the middle of a lane: drivers in that lane keep waiting (after 5 s the other lanes may go on, which is why only this lane is counted)

const during = (f) => (t) => (t < 140 ? f() : null);   // a person is there from 20 s to 140 s, then walks off
const stopped = run(c, ls, during(onRoad), { near: true }), control = run(c, ls, during(onRoad), { yieldToPeople: false, near: true });
console.log("person on the crossing: vehicles over it with the rule", stopped.over, "(of", stopped.total, "in all), without", control.over);
ok(`nobody drives over a person on the crossing (${stopped.over})`, stopped.over <= 1);
ok(`control: without the rule vehicles do drive over (${control.over}), so the check can fail`, control.over >= 3);
ok("and traffic moves on once the person has gone: " + stopped.after + " vehicles crossed in the 100 s after", stopped.after >= 3);

// at the kerb, walking onto the road: they stop too; standing still at the kerb or walking along the pavement: they do not
const kerb = c.half + 0.8;
const first5 = (f) => (t) => (t < 25 ? f() : null);   // drivers give way for 5 s at most to somebody who only stands at the edge, so this is judged over the first 5 s
const walkingOn = run(c, ls, first5(() => ({ ...lat(kerb), vx: c.hz * 1.3, vz: -c.hx * 1.3 })));    // velocity pointing at the road centre line (from +ac side)
const standing = run(c, ls, during(() => ({ ...lat(kerb), vx: 0, vz: 0 })));
const along = run(c, ls, during(() => ({ ...lat(kerb), vx: c.hx * 1.4, vz: c.hz * 1.4 })));
console.log("at the kerb: walking onto the road over", walkingOn.over, "| standing", standing.over, "| walking along", along.over);
ok(`a person stepping off the kerb onto the road is given way to (${walkingOn.over} drove over)`, walkingOn.over <= 1);
ok(`a person standing at the kerb does not hold the road (${standing.over} crossed)`, standing.over >= 3);
ok(`nor does one walking along the pavement (${along.over} crossed)`, along.over >= 3);
console.log(`crossing yield passed (${n} checks)`);
