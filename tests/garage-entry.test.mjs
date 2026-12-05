// tests/garage-entry.test.mjs
// Getting into a car in the home garage (lib3d/garageEntry.js): the player walks to the driver's door, the door swings open, they step in THROUGH it and sit, the door closes, and only then
// does driving start. Checked on the real garage layout with every car model in the showroom: the stand point is free ground outside the car, the door is open before anyone is inside the
// car's body, nothing teleports from frame to frame, and a car with no room beside the driver's door is entered by the other door (or, with no room at all, not at all: the garage then
// starts the drive at once, as it used to, so nobody is ever stuck).
import assert from "node:assert/strict";
import { CARS } from "../lib/cars.js";
import { makeVehicle } from "../lib3d/vehicles.js";
import { garageLayout, garageVehicleSize } from "../lib3d/garageLayout.js";
import { driveWorld } from "../lib3d/garageDrive.js";
import { ENTRY, carPoint, standable, entryGeometry, entryAt, entrySeconds } from "../lib3d/garageEntry.js";

let n = 0; const ok = (name, c) => { assert.ok(c, name); n++; };
const hyp = Math.hypot, DT = 1 / 30;
const fleet = CARS.map((c) => ({ id: c.id, modelId: c.id, color: "#2c5aa0" })), L = garageLayout(fleet);
/** Is (x, z) inside the car's body (a box turned by yaw), shrunk by `m`? */
const inside = (s, x, z, m = 0.05) => { const { length, width } = garageVehicleSize(s.modelId), c = Math.cos(s.yaw), sn = Math.sin(s.yaw), dx = x - s.x, dz = z - s.z, l = dx * c - dz * sn, f = dx * sn + dz * c; return Math.abs(l) < width / 2 - m && Math.abs(f) < length / 2 - m; };

ok("carPoint: left is the model's +x, forward its +z", (() => { const p = carPoint({ x: 0, z: 0, yaw: 0 }, 1, 0), q = carPoint({ x: 0, z: 0, yaw: Math.PI / 2 }, 0, 1); return Math.abs(p.x - 1) < 1e-9 && Math.abs(p.z) < 1e-9 && Math.abs(q.x - 1) < 1e-9 && Math.abs(q.z) < 1e-9; })());
ok("the garage has a slot for every model", L.slots.length === CARS.length && CARS.length > 3);

for (const s of L.slots) {
  const tag = `[${s.modelId}] `, model = makeVehicle(s.modelId, s.color), world = driveWorld(L, s.id), geo = entryGeometry(s, model, world);
  ok(tag + "there is a way in, by the driver's (left) door", !!geo && geo.side === 1 && !geo.slide);
  ok(tag + "the player stands on free ground, outside the car and clear of every other car", standable(world, geo.stand.x, geo.stand.z) && !inside(s, geo.stand.x, geo.stand.z, -0.2) && L.slots.every((o) => o === s || !inside(o, geo.stand.x, geo.stand.z, -0.3)));
  ok(tag + "the stand point is on the car's left, level with its door", (() => { const c = Math.cos(s.yaw), sn = Math.sin(s.yaw), dx = geo.stand.x - s.x, dz = geo.stand.z - s.z; return dx * c - dz * sn > garageVehicleSize(s.modelId).width / 2 + 0.3; })());
  ok(tag + "the player looks at the door from there", (() => { const a = Math.atan2(geo.door.x - geo.stand.x, geo.door.z - geo.stand.z); return Math.abs(Math.atan2(Math.sin(a - geo.face), Math.cos(a - geo.face))) < 1e-6; })());
  ok(tag + "the seat is inside the car", inside(s, geo.seat.x, geo.seat.z, 0.05));

  // the timeline, frame by frame at 30 fps
  const T = entrySeconds(geo), frames = []; for (let t = 0; t <= T + 0.5; t += DT) frames.push({ t, ...entryAt(geo, t) });
  ok(tag + "it starts at the stand point, door shut, standing", hyp(frames[0].x - geo.stand.x, frames[0].z - geo.stand.z) < 1e-9 && frames[0].door === 0 && frames[0].seatK === 0 && frames[0].visible);
  ok(tag + "phases run in order: open, step, close, done", (() => { const seq = []; for (const f of frames) if (seq.at(-1) !== f.phase) seq.push(f.phase); return seq.join() === "open,step,close,done"; })());
  ok(tag + "the door opens smoothly and fully BEFORE the player moves", (() => { const op = frames.filter((f) => f.phase === "open"); return op.every((f, i) => i === 0 || (f.door >= op[i - 1].door && f.door - op[i - 1].door < 0.12)) && op.every((f) => hyp(f.x - geo.stand.x, f.z - geo.stand.z) < 1e-9) && frames.find((f) => f.phase === "step").door === 1; })());
  ok(tag + "nobody is inside the car's body until the door is fully open", frames.every((f) => !inside(s, f.x, f.z, 0.05) || f.door > 0.99 || f.phase === "close" || f.phase === "done"));
  ok(tag + "the door stays open while they get in, then shuts behind them, smoothly", (() => { const st = frames.filter((f) => f.phase === "step"), cl = frames.filter((f) => f.phase === "close"); return st.every((f) => f.door === 1) && cl.every((f, i) => i === 0 || (f.door <= cl[i - 1].door && cl[i - 1].door - f.door < 0.12)) && frames.find((f) => f.phase === "done").door === 0; })());
  ok(tag + "nobody teleports: no frame moves them more than a brisk step", frames.every((f, i) => i === 0 || hyp(f.x - frames[i - 1].x, f.z - frames[i - 1].z) < 0.1));
  ok(tag + "turning is smooth too (no snap of the heading)", frames.every((f, i) => i === 0 || Math.abs(Math.atan2(Math.sin(f.yaw - frames[i - 1].yaw), Math.cos(f.yaw - frames[i - 1].yaw))) < 0.2));
  ok(tag + "they sit down gradually, in the seat, and are hidden only once the door has shut", (() => { const sit = frames.map((f) => f.seatK); const last = frames.at(-1); return sit.every((k, i) => i === 0 || k >= sit[i - 1] - 1e-9) && hyp(last.x - geo.seat.x, last.z - geo.seat.z) < 1e-9 && last.seatK === 1 && last.visible === false && frames.filter((f) => !f.visible).every((f) => f.door === 0 && f.done); })());
  ok(tag + "the whole thing takes as long as it says", Math.abs(frames.find((f) => f.done).t - T) < DT + 1e-9);
}

// ---- a car with no room beside its driver's door ----
{
  const s = L.slots[0], model = makeVehicle(s.modelId, s.color), world = driveWorld(L, s.id), left = entryGeometry(s, model, world).stand, right = (() => { const g = entryGeometry(s, model, world, { preferSide: -1 }); return g.stand; })();
  const blockLeft = { ...world, solids: [...world.solids, { x0: left.x - 0.5, x1: left.x + 0.5, z0: left.z - 0.5, z1: left.z + 0.5 }] };
  const g = entryGeometry(s, model, blockLeft); ok("[blocked left] the other door is used, and the player slides across to the wheel", !!g && g.side === -1 && g.slide === true && standable(blockLeft, g.stand.x, g.stand.z));
  const blockBoth = { ...blockLeft, solids: [...blockLeft.solids, { x0: right.x - 0.5, x1: right.x + 0.5, z0: right.z - 0.5, z1: right.z + 0.5 }] };
  ok("[blocked both] no way in: null, so the garage starts the drive at once instead of sticking", entryGeometry(s, model, blockBoth) === null);
  const T = entrySeconds(g), fr = []; for (let t = 0; t <= T + 0.2; t += DT) fr.push(entryAt(g, t));
  ok("[blocked left] the sequence from the right door is just as smooth", fr.every((f, i) => i === 0 || hyp(f.x - fr[i - 1].x, f.z - fr[i - 1].z) < 0.1) && fr.at(-1).done);
}
ok("a stand point outside the compound wall is refused", !standable(driveWorld(L, null), -L.halfW - 3, L.center.z));
ok("the timings are sane (a few seconds, not a blink and not a wait)", entrySeconds() > 1.5 && entrySeconds() < 5 && ENTRY.open > 0.3 && ENTRY.close > 0.2);
console.log(`garage entry passed: ${n} checks`);
