// tests/home-layout-audit.test.mjs
// Every accommodation against the brief: the right number of separate bedrooms, a living room / kitchen / bathroom where the type has them, the starter furniture placed in the right room,
// nothing standing across a wall, every room reachable from the front door through doorways only, and furniture nudged off the walls' faces.
import assert from "node:assert/strict";
import { register } from "node:module";
register(new URL("./fixtures/room-loader.mjs", import.meta.url));
const R = await import("../lib/room.js"), F = await import("../lib/furniture.js"), { layoutOf, zoneAt, canStep } = await import("../lib/layouts.js"), { wallClearance, PART_HALF, OUTER_IN } = await import("../lib/homeFinish.js");
let n = 0; const ok = (name, c, x = "") => { assert.ok(c, `${name} ${x}`); n++; };
const SPEC = { Ojaja: { bed: 1, bath: 1, kitchen: 1, living: 0 }, "Off-campus": { bed: 1, living: 1, kitchen: 1, bath: 1 }, "1-Bedroom Flat": { bed: 1, living: 1, kitchen: 1, bath: 1, toilet: 1 }, "2-Bedroom Flat": { bed: 2, living: 1, kitchen: 1, bath: 2, toilet: 1 }, "3-Bedroom House": { bed: 3, living: 1, kitchen: 1, bath: 3, toilet: 1, dining: 1 }, "4-Bedroom House": { bed: 4, living: 1, kitchen: 1, bath: 4, toilet: 1, dining: 1 } };
const BEDS = ["single_bed", "double_bed", "luxury_bed", "iron_bunk"];
for (const [h, want] of Object.entries(SPEC)) {
  const room = R.roomFor(h, "p"), L = layoutOf(room), plan = F.starterPlan(h, room.occupants), placed = [];
  for (const [key, zone] of plan) { const s = R.autoPlace(room, placed, key, zone); ok(`${h}: ${key} finds a place in ${zone}`, !!s); placed.push({ id: "s" + placed.length, key, placed: true, ...s }); }
  const count = (k) => L.zones.filter((z) => z.kind === k).length;
  for (const [k, c] of Object.entries(want)) { if (k === "dining") ok(`${h}: has a dining table`, placed.some((i) => i.key === "dining_set")); else ok(`${h}: ${c} ${k} room(s)`, count(k) === c, String(count(k))); }
  // every item sits wholly inside ONE room (never across a wall)
  for (const it of placed) { const cells = R.cellsOf(it.key, it.x, it.z, it.rot ?? 0), zs = new Set(cells.map(([i, j]) => zoneAt(L, i, j)?.id)); ok(`${h}: ${it.key} stands in one room`, zs.size === 1 && !zs.has(undefined), [...zs].join()); }
  // the room's own things are in it: each bedroom has a bed, kitchen a cooker, bathroom a shower/toilet, living room seating
  const inZone = (z, pred) => placed.some((i) => pred(i.key) && zoneAt(L, i.x, i.z).id === z.id);
  for (const z of L.zones) {
    if (z.kind === "bed" && !z.open) ok(`${h}: ${z.name} has a bed`, inZone(z, (k) => BEDS.includes(k)));
    if (z.kind === "kitchen") ok(`${h}: ${z.name} has a cooker and a fridge`, inZone(z, (k) => k === "gas_cooker") && inZone(z, (k) => k === "fridge"));
    if (z.kind === "bath") ok(`${h}: ${z.name} has its shower and toilet`, inZone(z, (k) => k === "ensuite"));
    if (z.kind === "toilet") ok(`${h}: ${z.name} has a toilet`, inZone(z, (k) => k === "toilet"));
    if (z.kind === "living") ok(`${h}: ${z.name} has seating and a television`, inZone(z, (k) => /sofa|loveseat|armchair/.test(k)) && inZone(z, (k) => /tv/.test(k)));
  }
  // every room can be reached from the front door, walking only through doorways
  const seen = new Set([`${L.entry.x},${L.entry.z}`]), q = [[L.entry.x, L.entry.z]];
  while (q.length) { const [x, z] = q.pop(); for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const nx = x + dx, nz = z + dz, k = `${nx},${nz}`; if (!seen.has(k) && zoneAt(L, nx, nz) && canStep(L, [x, z], [nx, nz])) { seen.add(k); q.push([nx, nz]); } } }
  for (const z of L.zones) ok(`${h}: ${z.name} is reachable from the front door`, [...seen].some((k) => { const [x, zz] = k.split(",").map(Number); return zoneAt(L, x, zz).id === z.id; }));
  // furniture is eased off the faces of the walls it stands against
  for (const it of placed) { const [dx, dz] = wallClearance(room, it); ok(`${h}: ${it.key} clearance is within one wall thickness`, Math.abs(dx) <= Math.max(PART_HALF, OUTER_IN) + 1e-9 && Math.abs(dz) <= Math.max(PART_HALF, OUTER_IN) + 1e-9); }
}
{ const room = R.roomFor("Ojaja", "p"); ok("a bed in the north-west corner is pushed off both outer walls", (() => { const [dx, dz] = wallClearance(room, { key: "single_bed", x: 0, z: 3, rot: 0 }); return dx === OUTER_IN && dz === 0; })()); }
{ const room = R.roomFor("Awo", "p"); const [dx, dz] = wallClearance(room, { key: "wardrobe", x: 3, z: 0, rot: 0 }); ok("a school-hostel wardrobe against the north wall is pushed south off it", dx === 0 && dz === OUTER_IN); }
console.log(`${n} checks passed`);
