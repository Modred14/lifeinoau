// lib3d/garageEntry.js
// Getting into a car in the home garage, as pure rules (no drawing, no DOM): lib3d/homeGarage.js plays it.
//
// Before this the garage hid the player and started driving the moment "Enter and drive" was pressed. Now the player walks to the car's door, the door swings open, they step in
// through it and sit, the door closes, and only then do the controls pass to the driver (lib3d/garageDrive.js, unchanged).
//
//   entryGeometry(): which door (the driver's, on the left; the right one when there is no room beside the left) and the points that matter: where to stand, the door line, the seat.
//                    null when neither side has room to stand: the garage then falls back to starting the drive at once (the old behaviour), it never gets stuck.
//   entryAt():       the sequence over time: { phase, door, x, z, y, yaw, seatK, visible, done }. Seconds since the player reached the stand point.
//
// The car's own space: x is the LEFT (the driver of a right-hand-traffic car sits at +x), z is forward. A model turned by `yaw` about the vertical maps its +x to (cos yaw, -sin yaw)
// and its +z to (sin yaw, cos yaw), the same as lib3d/garageDrive.js.
export const ENTRY = Object.freeze({
  open: 0.7,        // the door swings open (s)
  step: 1.0,        // stepping in through it and sitting (s)
  slideStep: 1.7,   // the same when they come in by the far door and slide across to the wheel: a longer way, so the same pace (s)
  close: 0.5,       // the door shuts behind them (s)
  standOut: 0.6,    // metres outside the car's side that the player stands at the door
  standBack: 0.35,  // metres behind the middle of the door: the door is hinged at its front edge and swings forward and out, so this keeps the person clear of it
  doorShare: 0.55,  // the share of the step that is spent getting to the door line; the rest is the way from the door to the seat
  clear: 0.4,       // a person needs this much free ground (m) around the spot they stand on
});
const EPS = 1e-6, DOOR_FALLBACK_Z = { left: 0.3, right: -0.5 };
const smooth = (x) => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); }, lerp = (a, b, k) => a + (b - a) * k;
const inRect = (r, x, z, m = 0) => x >= r.x0 + m - EPS && x <= r.x1 - m + EPS && z >= r.z0 + m - EPS && z <= r.z1 - m + EPS;

/** A point in the car's own space (l: left+, f: forward+) as a world point. `item` = { x, z, yaw }. */
export function carPoint(item, l, f) {
  const c = Math.cos(item.yaw), s = Math.sin(item.yaw);
  return { x: item.x + l * c + f * s, z: item.z - l * s + f * c };
}
/** Can a person stand at (x, z)? On the drivable ground of the compound (not through the wall) and clear of every parked car and post (`world` = lib3d/garageDrive.js driveWorld). */
export function standable(world, x, z, r = ENTRY.clear) {
  if (!world.region.some((q) => inRect(q, x, z, r * 0.5))) return false;
  for (const b of world.solids) if (x > b.x0 - r && x < b.x1 + r && z > b.z0 - r && z < b.z1 + r) return false;
  return true;
}

/**
 * item: { x, z, yaw } (the parked car). model: what makeVehicle returned ({ width, doors?, seat?, driver? }) or any object with width and driver. world: driveWorld(layout, item.id), the car's own bay excluded.
 * Returns { side, stand, door, seat, seatY, yaw, face, slide } or null. `side` +1 is the driver's (left) door. `face` is the heading that looks at the door from the stand point.
 */
export function entryGeometry(item, model, world, { preferSide = 1 } = {}) {
  const hw = (model?.width ?? 1.85) / 2, drv = model?.driver ?? model?.seat ?? { x: 0.45, y: 0.5, z: 0.35 };
  for (const side of [preferSide, -preferSide]) {
    const d = side > 0 ? model?.doors?.left : model?.doors?.right, dz = d?.z ?? (side > 0 ? DOOR_FALLBACK_Z.left : DOOR_FALLBACK_Z.right);
    const stand = carPoint(item, side * (hw + ENTRY.standOut), dz - ENTRY.standBack);
    if (!standable(world, stand.x, stand.z)) continue;
    const door = carPoint(item, side * (hw - 0.12), dz), seat = carPoint(item, drv.x, drv.z);
    return { side, stand, door, seat, seatY: drv.y ?? 0.5, yaw: item.yaw, face: faceTo(stand, door), slide: side !== 1, stepSecs: side !== 1 ? ENTRY.slideStep : ENTRY.step };
  }
  return null;
}
const faceTo = (a, b) => Math.atan2(b.x - a.x, b.z - a.z);
const angDiff = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));

/** The whole entry after the player has reached the stand point (`geo.stand` may be replaced by where they really are). */
export const entrySeconds = (geo = null) => ENTRY.open + (geo?.stepSecs ?? ENTRY.step) + ENTRY.close;
export function entryAt(geo, t) {
  const { open, close, doorShare } = ENTRY, step = geo.stepSecs ?? ENTRY.step, face = geo.face;
  if (t < open) { const k = smooth(t / open); return { phase: "open", door: k, x: geo.stand.x, z: geo.stand.z, y: 0, yaw: face, seatK: 0, visible: true, done: false }; }
  if (t < open + step) {
    const q = (t - open) / step, toDoor = Math.min(1, q / doorShare), toSeat = Math.max(0, (q - doorShare) / (1 - doorShare)), sit = smooth(Math.max(0, (q - 0.45) / 0.55));
    const a = smooth(toDoor), b = smooth(toSeat), x = toSeat > 0 ? lerp(geo.door.x, geo.seat.x, b) : lerp(geo.stand.x, geo.door.x, a), z = toSeat > 0 ? lerp(geo.door.z, geo.seat.z, b) : lerp(geo.stand.z, geo.door.z, a);
    const yaw = face + angDiff(face, geo.yaw) * smooth(q);   // turns from facing the door to facing the way the car points
    return { phase: "step", door: 1, x, z, y: sit * (0.1 + (geo.seatY - 0.55)), yaw, seatK: sit, visible: true, done: false };
  }
  const seatP = { phase: "close", x: geo.seat.x, z: geo.seat.z, y: 0.1 + (geo.seatY - 0.55), yaw: geo.yaw, seatK: 1, visible: true, done: false };
  if (t < open + step + close) return { ...seatP, door: 1 - smooth((t - open - step) / close) };
  return { ...seatP, phase: "done", door: 0, visible: false, done: true };
}
