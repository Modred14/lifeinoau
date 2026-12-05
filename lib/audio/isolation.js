// lib/audio/isolation.js
// Indoor / outdoor sound zoning (pure JS). The listener is either physically inside the house or not (the trip reports it from the real position every frame, never from the page or route).
// k runs 0 (outdoors) to 1 (indoors). Going in is quick (the door closes behind you), coming out is a short smooth swell. The FIRST state seen snaps, so a page refreshed
// while standing inside the house never lets a moment of street noise through.
export const IN_S = 0.35, OUT_S = 0.6;
export function createIsolation() {
  let k = 0, want = 0, seen = false;
  return {
    /** indoors: boolean from the real position. */
    set(indoors) { want = indoors ? 1 : 0; if (!seen) { seen = true; k = want; } },
    step(dt) { const rate = want > k ? 1 / IN_S : 1 / OUT_S; k = want > k ? Math.min(want, k + dt * rate) : Math.max(want, k - dt * rate); return k; },
    get k() { return k; },
    /** how much of the outdoor world is heard (equal-power-ish curve, exactly 0 once settled indoors). */
    get outdoor() { const o = 1 - k; return o * o * (3 - 2 * o); },
    get settledIn() { return k >= 1; },
    get known() { return seen; },
  };
}
