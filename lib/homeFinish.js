// lib/homeFinish.js
// What the inside of a home is MADE of, as data (pure JS, no three.js, no DOM): the floor finish of each kind of room, which tier of home it is, and which footstep sound a floor makes.
// lib3d/interiorBuild.js draws the floors from it and lib/audio/homeAudio.js picks the footstep from it, so a tiled bathroom looks AND sounds like tile.
//
// Tiers follow the price and category of the accommodation (lib/homeStyle.js keys):
//   basic     school halls: plain terrazzo-grey vinyl / screed, narrow joints, no shine
//   standard  Ojaja and off campus: ceramic and porcelain tiles, laminate boards in the bedroom
//   premium   the flats and houses: large polished porcelain, engineered wood in the bedrooms, non-slip stone-effect tiles in the wet rooms
import { occupancyKey, PRIVATE_HOMES } from "./rules.js";
import { layoutOf, zoneAt } from "./layouts.js";
import { ITEMS, sizeOf } from "./furniture.js";

/** The zone kinds a floor plan has (lib/layouts.js): bed, living, kitchen, passage, bath, toilet. A room with no plan is one "bed" zone. */
export const ZONE_KINDS = ["bed", "living", "kitchen", "passage", "bath", "toilet"];

const TIER_OF = { school: "basic", bigSchool: "basic", Ojaja: "standard", "Off-campus": "standard", "1-Bedroom Flat": "premium", "2-Bedroom Flat": "premium", "3-Bedroom House": "premium", "4-Bedroom House": "premium" };
export const tierOf = (hostel) => TIER_OF[PRIVATE_HOMES.includes(hostel) ? hostel : occupancyKey(hostel ?? "")] ?? "basic";

/**
 * `pattern`: "tile" (square tiles with grout), "plank" (boards with staggered joints) or "speckle" (terrazzo / screed with no joints but fine control joints).
 * `size`: tile edge or plank width in CELLS (one cell is 0.9 m). `shine`: 0 matt .. 1 polished (becomes material roughness: 1 - 0.65 * shine). `step`: footstep sound.
 */
const F = (pattern, size, a, b, grout, shine, step, extra = {}) => ({ pattern, size, a, b, grout, shine, step, ...extra });
const FINISH = {
  basic: {
    bed: F("speckle", 0.5, "#b4b0a4", "#a8a498", "#8f8b80", 0.1, "concrete"), living: F("speckle", 0.5, "#b4b0a4", "#a8a498", "#8f8b80", 0.1, "concrete"),
    kitchen: F("tile", 0.33, "#bfc3c4", "#b3b8ba", "#8d9294", 0.25, "tile"), passage: F("speckle", 0.5, "#b4b0a4", "#a8a498", "#8f8b80", 0.1, "concrete"),
    bath: F("tile", 0.33, "#c4cbd2", "#b8c0c8", "#8d949b", 0.2, "tile", { nonSlip: true }), toilet: F("tile", 0.33, "#c4cbd2", "#b8c0c8", "#8d949b", 0.2, "tile", { nonSlip: true }),
  },
  standard: {
    bed: F("plank", 0.25, "#b98a5e", "#a9794d", "#5a3a1e", 0.35, "wood"), living: F("tile", 0.55, "#e4ddcd", "#d9d1bf", "#a39b8a", 0.55, "tile"),
    kitchen: F("tile", 0.5, "#c3c7c9", "#b6bbbf", "#8a8f93", 0.5, "tile"), passage: F("tile", 0.55, "#ece6d9", "#e2dbcb", "#aaa392", 0.55, "tile"),
    bath: F("tile", 0.33, "#c8ced6", "#bcc3cc", "#8a919a", 0.3, "tile", { nonSlip: true }), toilet: F("tile", 0.33, "#c8ced6", "#bcc3cc", "#8a919a", 0.3, "tile", { nonSlip: true }),
  },
  premium: {
    bed: F("plank", 0.22, "#a8794d", "#9a6c42", "#4c3018", 0.45, "wood"), living: F("tile", 0.67, "#eee8db", "#e3dccb", "#b3ab9a", 0.8, "stone"),
    kitchen: F("tile", 0.5, "#cfd1d0", "#c2c5c5", "#939798", 0.7, "tile"), passage: F("tile", 0.67, "#f0eadc", "#e6dfce", "#b3ab9a", 0.8, "stone"),
    bath: F("tile", 0.33, "#bfc4c2", "#b2b8b6", "#868c8a", 0.3, "tile", { nonSlip: true }), toilet: F("tile", 0.33, "#bfc4c2", "#b2b8b6", "#868c8a", 0.3, "tile", { nonSlip: true }),
  },
};

/** The floor finish of a kind of room in a tier. Unknown kinds fall back to the living room's. */
export const finishFor = (tier, kind) => (FINISH[tier] ?? FINISH.basic)[kind] ?? (FINISH[tier] ?? FINISH.basic).living;
/** Material roughness for a finish. */
export const roughnessOf = (fin) => +(1 - 0.65 * fin.shine).toFixed(2);

/** The floor finish under cell (cx, cz) of a room, given a function zoneKindAt(cx, cz) (lib/layouts.js zoneAt(..).kind) or null for a plain room. */
export function floorAt(hostel, zoneKindAt, cx, cz) { return finishFor(tierOf(hostel), (zoneKindAt && zoneKindAt(cx, cz)) || "bed"); }

/** Footstep sounds, by the sound name of the finish. `rugged` is set while a rug is under the feet (see lib/audio/homeAudio.js). */
export const STEP_SOUNDS = ["tile", "wood", "stone", "concrete", "rug"];

/**
 * The footstep sound under a point of the room, in cells (cx, cz may be fractional): "rug" over a placed rug, otherwise the sound of the floor finish of the room there.
 * Outside the plan (the doorstep) it is "stone". Pure.
 */
export function stepSoundAt(room, items, cx, cz) {
  const i = Math.floor(cx), j = Math.floor(cz);
  if (i < 0 || j < 0 || i >= room.w || j >= room.d) return "stone";
  for (const it of items ?? []) {
    if (!it || it.placed === false || it.x == null || !ITEMS[it.key] || !/rug|mat$|carpet/.test(it.key)) continue;
    const [w, d] = sizeOf(it.key, it.rot ?? 0); if (cx >= it.x && cx < it.x + w && cz >= it.z && cz < it.z + d) return "rug";
  }
  const L = layoutOf(room); return floorAt(room.hostel, L ? (x, z) => zoneAt(L, x, z)?.kind : null, i, j).step;
}

/** Half the thickness of an inner wall, and how far the outer walls' inner face stands inside the room's edge (cells). */
export const PART_HALF = 0.08, OUTER_IN = 0.06;
/**
 * How far to nudge a piece of furniture (cells) so it stands against the face of a wall instead of in it: away from every wall it touches along one side (a partition by half its thickness,
 * an outer wall by its inner face). A piece with walls on both opposite sides is left where it is. `item`: { key, x, z, rot }. Pure.
 */
export function wallClearance(room, item) {
  const L = layoutOf(room), [w, d] = sizeOf(item.key, item.rot ?? 0), x0 = item.x, z0 = item.z;
  const edge = (i, j, ni, nj) => { // the push (cells) from the wall on the edge between cell (i, j) of the piece and the cell (ni, nj) beyond it
    if (ni < 0 || nj < 0 || ni >= room.w || nj >= room.d) return OUTER_IN;
    if (!L) return 0; const a = zoneAt(L, i, j), b = zoneAt(L, ni, nj); if (!a || !b || a.id === b.id || a.open || b.open) return 0;
    return L.doorKeys.has(`${i},${j}|${ni},${nj}`) ? 0 : PART_HALF;
  };
  const side = (cells) => cells.reduce((m, [i, j, ni, nj]) => Math.max(m, edge(i, j, ni, nj)), 0);
  const west = [], east = [], north = [], south = [];
  for (let j = z0; j < z0 + d; j++) { west.push([x0, j, x0 - 1, j]); east.push([x0 + w - 1, j, x0 + w, j]); }
  for (let i = x0; i < x0 + w; i++) { north.push([i, z0, i, z0 - 1]); south.push([i, z0 + d - 1, i, z0 + d]); }
  const W_ = side(west), E_ = side(east), N_ = side(north), S_ = side(south);
  return [W_ && E_ ? 0 : W_ - E_, N_ && S_ ? 0 : N_ - S_];
}
