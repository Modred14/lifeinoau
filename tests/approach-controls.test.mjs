// tests/approach-controls.test.mjs
// Stop signs and traffic lights in the trip plan: (1) a driven vehicle's approach (a recorded path that does not stop for anything) never crosses a controlled junction, (2) the estimate counts the signs and lights
// a route has ahead of a given point, and (3) the guard that keeps the approach clear really does cut a route that crosses one.
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
register(new URL("./fixtures/room-loader.mjs", import.meta.url));
const { withExtras } = await import("../lib3d/mapExtras.js");
const { buildServices } = await import("../lib3d/worldsvc.js");
const { planTrip, lastControlledCrossing, remainingSecs } = await import("../lib3d/tripplan.js");
const F = await import("../lib3d/furnitureplan.js");
const read = (f) => JSON.parse(fs.readFileSync(new URL(`../public/data/${f}`, import.meta.url), "utf8"));
const data = withExtras(read("oau-campus.json")), svc = buildServices(data, read("oau-roadgraph.json")), g = svc.graph, places = data.places.filter((p) => p.x != null);
const sig = F.signalLanes(g); let n = 0; const ok = (name, c) => { assert.ok(c, name); n++; };

// (1) over many real plans, no approach crosses a controlled junction
let plans = 0, cut = 0;
for (let i = 0; i < places.length; i++) for (const mode of ["keke", "bus", "car"]) {
  const a = places[(i * 7 + 3) % places.length], b = places[i]; if (a === b) continue; const p = planTrip(svc, { from: a, to: b, mode, driver: true }); if (!p.ok || !p.inbound) continue; plans++;
  assert.equal(lastControlledCrossing(g, p.inbound), null, `${mode} ${a.id}->${b.id}: the approach crosses a stop sign or traffic light`);
}
ok("many plans were checked: " + plans, plans >= 150);

// (2) and (3) on routes made on purpose: along one signalled lane, through its junction, and through a stop-signed one
const lane = (pred) => g.lanes.find(pred);
const sLane = lane((l) => sig.has(l.id) && l.len > 20), stopLane = lane((l) => !sig.has(l.id) && F.stopControlled(g, l) && l.len > 20);
ok("the map has a signalled and a stop-signed lane to try", !!sLane && !!stopLane);
function through(l) { // a route that starts 12 m before the end of lane l and goes on into the next lane (so it crosses l's junction)
  for (const out of g.lanes) { if (out.id === l.id || out.hw) continue; const r = g.route(l.id, l.len - 12, out.id, Math.min(6, out.len - 1), { cruise: 8, aLat: 2, brake: 3, junctionSpeed: 4 }); if (r && r.segs.some((s) => s.kind === "conn") && r.segs.length <= 4) return r; } return null;
}
const rl = through(sLane), rs = through(stopLane); ok("routes through both kinds of junction exist", !!rl && !!rs);
ok("a route through a signalled junction costs the light's expected wait", Math.abs(F.controlDelay(g, rl) - F.LIGHT_COST) < 1e-9 && F.LIGHT_COST > 5 && F.LIGHT_COST < 20);
ok("a route through a stop sign costs a stop", Math.abs(F.controlDelay(g, rs) - F.STOP_COST) < 1e-9);
ok("only what is still ahead counts: past the junction nothing is left", F.controlDelay(g, rl, rl.len - 1) === 0);
const cross = lastControlledCrossing(g, rl); ok("the guard sees the crossing and says where it ends", cross != null && cross > 12 && cross <= rl.len);
ok("a route that crosses no controlled junction is left alone", lastControlledCrossing(g, g.route(sLane.id, 0, sLane.id, sLane.len - 2, { cruise: 8, aLat: 2, brake: 3, junctionSpeed: 4 }) ?? { segs: [] }) === null);

// the plan carries the estimate and the time left counts what is still ahead
const a = places[3], b = places.find((p) => p !== a && planTrip(svc, { from: a, to: p, mode: "car", driver: true }).parts?.stops > 5);
if (b) { const p = planTrip(svc, { from: a, to: b, mode: "car", driver: true }); ok("a plan through controlled junctions has stops time in it", p.parts.stops > 5 && p.secs >= p.parts.ride + p.parts.stops);
  const full = remainingSecs(p, "ride", { rideS: 0, rideV: 0 }), late = remainingSecs(p, "ride", { rideS: p.route.len * 0.9, rideV: 5 }); ok("the time left shrinks as the ride goes on, stops included", full > late && full - late > 10); }
console.log(`approach controls passed (${n} checks, ${plans} plans)`);
