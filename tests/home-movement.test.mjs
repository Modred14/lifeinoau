// tests/home-movement.test.mjs
// Walking inside a house: a gentle pace, a soft start and stop, no vibration against a wall, and no passing through a partition. Run on the real walker and the real collision of every plan.
import fs from "node:fs";
import assert from "node:assert/strict";
import { register } from "node:module";
register(new URL("./fixtures/room-loader.mjs", import.meta.url));
const R = await import("../lib/room.js"), { layoutOf, zoneAt } = await import("../lib/layouts.js");
const { withExtras } = await import("../lib3d/mapExtras.js"), { buildServices } = await import("../lib3d/worldsvc.js"), { homeLot } = await import("../lib3d/homeLot.js");
const { homeSite, homePortal, addSiteCollision, removeSiteCollision, indoorSpawn } = await import("../lib3d/homeSite.js"), { HOME_PLACE } = await import("../lib/travel.js");
const { Walker, INDOOR_SPEED, WALK_R } = await import("../lib3d/walker.js"), { WALK_SPEED } = await import("../lib/travel.js");
let n = 0; const ok = (name, c, x = "") => { assert.ok(c, `${name} ${x}`); n++; };
const read = (f) => JSON.parse(fs.readFileSync(new URL(`../public/data/${f}`, import.meta.url), "utf8"));
const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json")), places = svc.data.places;
for (const h of ["Ojaja", "Off-campus", "1-Bedroom Flat", "2-Bedroom Flat", "3-Bedroom House", "4-Bedroom House"]) {
  const room = R.roomFor(h, "p"), L = layoutOf(room), place = places.find((p) => p.id === (HOME_PLACE[h] ?? "senate")), lot = homeLot(svc, room, place, "m"), site = homeSite(room, [], [], lot, { interior: true }), portal = homePortal(room, site), sp = indoorSpawn(portal);
  removeSiteCollision(svc.world); addSiteCollision(svc.world, site);
  const mk = () => { const w = new Walker(svc.world, null, { x: sp.x, z: sp.z, hx: sp.hx, hz: sp.hz }); w.indoor = true; return w; };
  // pace: flat out for 3 s, walking and running, never above the indoor pace
  for (const run of [false, true]) { const w = mk(); let top = 0; for (let i = 0; i < 180; i++) { w.step(1 / 60, { dx: -portal.door.nx, dz: -portal.door.nz, mag: 1, run }); top = Math.max(top, w.speed); }
    ok(`${h}: ${run ? "running" : "walking"} indoors tops out at the indoor pace (${top.toFixed(2)} m/s)`, top <= (run ? WALK_SPEED.run : WALK_SPEED.walk) * INDOOR_SPEED + 0.02 && top > 0.5); }
  // a soft start: not at full pace after a tenth of a second
  { const w = mk(); for (let i = 0; i < 6; i++) w.step(1 / 60, { dx: -portal.door.nx, dz: -portal.door.nz, mag: 1, run: false }); ok(`${h}: speed builds up (${w.speed.toFixed(2)} m/s after 0.1 s)`, w.speed < WALK_SPEED.walk * INDOOR_SPEED * 0.9); }
  // pushing into a wall for 5 s: no vibration (position settles), no leak out of the house, speed ~0
  { const w = mk(); const side = [-portal.door.nx, -portal.door.nz]; let moves = 0, last = [w.x, w.z];
    for (let i = 0; i < 720; i++) { w.step(1 / 60, { dx: side[0], dz: side[1], mag: 1, run: true }); if (i > 480) { moves += Math.hypot(w.x - last[0], w.z - last[1]); } last = [w.x, w.z]; }
    ok(`${h}: pushing into the far wall does not vibrate (moved ${moves.toFixed(3)} m in the last 4 s) and stays inside`, moves < 0.05 && site.insideHouse(w.x, w.z) && w.speed < 0.3, `speed ${w.speed}`); }
  // from the front door, pushing hard in all four directions for 15 s never leaves the house or crosses into another room except through a door
  if (L) for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const w = mk(); let crossed = 0, z0 = zoneAt(L, ...site.toCell(w.x, w.z).map(Math.floor))?.id, last = z0;
    for (let i = 0; i < 900; i++) { w.step(1 / 60, { dx, dz, mag: 1, run: true }); const [cx, cz] = site.toCell(w.x, w.z), zn = zoneAt(L, Math.floor(cx), Math.floor(cz))?.id; if (zn && last && zn !== last) { const a = L.zones.find((z) => z.id === last), b = L.zones.find((z) => z.id === zn); if (!a.open && !b.open) { /* a door was used: fine, but it must be a doorway cell */ const ok2 = L.doors.some(([a1, b1, c1, d1]) => (Math.floor(cx) === a1 && Math.floor(cz) === b1) || (Math.floor(cx) === c1 && Math.floor(cz) === d1)); if (!ok2) crossed++; } } if (zn) last = zn; }
    ok(`${h}: pushing ${dx},${dz} for 15 s crosses no wall`, crossed === 0); }
  removeSiteCollision(svc.world);
}
console.log(`${n} checks passed`);
