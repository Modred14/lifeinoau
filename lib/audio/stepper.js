// lib/audio/stepper.js
// When a foot lands (pure JS). Fed the distance walked each frame, it says how many footsteps happened: one every half stride, a stride being shorter walking than running,
// so the sound is locked to the walking animation's pace and nothing plays while standing still, sliding against a wall or on the spot.
export const STRIDE = { walk: 0.78, run: 1.15 }; // metres per STEP (one foot)
export function createStepper() {
  let acc = 0, foot = 0;
  return {
    /** moved: metres actually travelled this frame (position change, not input). Returns [{ foot: 0|1, run }] for each step taken. */
    update(moved, { run = false, grounded = true } = {}) {
      if (!grounded || !(moved > 0.002) || moved > 1.5) { if (!(moved > 0.002)) acc = Math.min(acc, STRIDE.walk * 0.5); return []; } // a teleport or a stop is not a walk
      const len = run ? STRIDE.run : STRIDE.walk, out = []; acc += moved;
      while (acc >= len - 1e-9) { acc -= len; foot ^= 1; out.push({ foot, run }); }
      return out;
    },
    reset() { acc = 0; },
  };
}
