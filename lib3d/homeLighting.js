// lib3d/homeLighting.js
// Home lighting numbers, kept pure so they can be tested. Distances are in room cells.
export const LAMP_DECAY = 1.7, LAMP_RANGE = 9;
const clamp = (v) => Math.min(1, Math.max(0, v));

/** A point light's intensity and range do not follow its parent's scale, so convert them from cells to world units. */
export const lampInWorld = (cells, scale) => ({ intensity: cells * Math.pow(scale, LAMP_DECAY), distance: LAMP_RANGE * scale });

/** Ceiling lamp strength (in cells): almost off by day, warm and clear at night. `main` is the lamp in the person's room. */
export const lampCells = (night, main) => (main ? 12 : 7) * (0.1 + 0.9 * clamp(night));

/** Exposure multiplier inside the home. mix: 1 = outside (no change), 0 = inside. */
export const indoorExposure = (mix, night) => 1 - (1 - clamp(mix)) * (0.22 - 0.07 * clamp(night));

/** The /home view: strengths for a night level 0 (day) .. 1 (night). */
export function homeRig(night) {
  const n = clamp(night), l = (a, b) => a + (b - a) * n;
  return { hemi: l(0.7, 0.5), sun: l(1.8, 0.2), fill: l(0.35, 0.12), lamp: l(0.15, 1), exposure: l(0.95, 1), window: l(0.7, 0.04), env: l(0.22, 0.07) };
}
