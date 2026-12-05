// tests/parked-taken-store.test.mjs
// The record of parked cars taken off the street, kept across page reloads (lib/parkedTakenStore.js): it behaves as a Set, survives a reload, forgets old entries, is bounded, is kept per street,
// and can never get in the game's way (no storage, a blocked or full one, damaged data). Then the real trip flow is run through it: a car taken in one trip is gone on the next page load.
import assert from "node:assert/strict";
import fs from "node:fs";
import { createTakenStore, TAKEN_STORE } from "../lib/parkedTakenStore.js";
import { withExtras } from "../lib3d/mapExtras.js";
import { buildServices } from "../lib3d/worldsvc.js";
import { planTrip } from "../lib3d/tripplan.js";
import { createTripFlow } from "../lib3d/tripflow.js";
import { createTrafficSim } from "../lib3d/trafficsim.js";
import { makeVehicle } from "../lib3d/vehicles.js";
import { wheelContacts } from "../lib3d/vehiclepose.js";

let n = 0; const ok = (name, c) => { assert.ok(c, name); n++; };
const fake = () => { const m = new Map(); return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; };
let T = 1_000_000_000_000; const now = () => T;

{ // it is a Set
  const st = fake(), s = createTakenStore({ storage: st, now });
  ok("starts empty", s.size === 0 && !s.has("a") && s instanceof Set);
  s.add("pk1_0_30"); s.add("pk2_1_80"); s.add("pk1_0_30");
  ok("add / has / size work as a Set does (a repeat adds nothing)", s.has("pk1_0_30") && s.has("pk2_1_80") && s.size === 2 && !s.has("zz"));
  ok("delete and clear work", s.delete("pk2_1_80") === true && !s.has("pk2_1_80") && s.size === 1 && (s.clear(), s.size === 0));
}
{ // it survives a reload
  const st = fake(), a = createTakenStore({ storage: st, now }); a.add("pk7_0_40"); a.add("pk9_1_22");
  const b = createTakenStore({ storage: st, now });   // the page is reloaded: a new store on the same storage
  ok("a reload sees what was taken", b.has("pk7_0_40") && b.has("pk9_1_22") && b.size === 2);
  b.add("pk3_0_90"); const c = createTakenStore({ storage: st, now }); ok("and what is taken after the reload too", c.size === 3 && c.has("pk3_0_90"));
}
{ // per street
  const st = fake(), a = createTakenStore({ storage: st, seed: 1, now }), b = createTakenStore({ storage: st, seed: 2, now }); a.add("x1");
  ok("one street's record does not touch another's", !b.has("x1") && createTakenStore({ storage: st, seed: 2, now }).size === 0 && createTakenStore({ storage: st, seed: 1, now }).has("x1"));
}
{ // forgetting
  const st = fake(), a = createTakenStore({ storage: st, now }); a.add("old1");
  T += TAKEN_STORE.ttl - 1000; a.add("mid1"); const b = createTakenStore({ storage: st, now });
  ok("just inside the time limit, both are still remembered", b.has("old1") && b.has("mid1"));
  T += 2000; const c = createTakenStore({ storage: st, now });
  ok("past the time limit the old one is forgotten (its car is back on the street); the newer one stays", !c.has("old1") && c.has("mid1") && c.size === 1);
  c.add("fresh"); ok("writing also drops what has expired, so storage does not keep dead entries", !JSON.parse(st.getItem(`${TAKEN_STORE.key}:1`)).t.old1);
  const fut = fake(); T = 5_000_000_000_000; const d = createTakenStore({ storage: fut, now }); d.add("f1"); T = 4_000_000_000_000;
  ok("an entry stamped in the future (a clock that was wrong) is not kept for ever", !createTakenStore({ storage: fut, now }).has("f1"));
  T = 1_000_000_000_000;
}
{ // bounded
  const st = fake(), s = createTakenStore({ storage: st, now, max: 5 }); for (let i = 0; i < 12; i++) { T += 10; s.add("c" + i); }
  ok("only the newest `max` are kept, in memory and in storage", s.size === 5 && s.has("c11") && s.has("c7") && !s.has("c6") && Object.keys(JSON.parse(st.getItem(`${TAKEN_STORE.key}:1`)).t).length === 5);
}
{ // it never gets in the way
  ok("no storage at all: an ordinary in-memory Set", (() => { const s = createTakenStore({ storage: null, now }); s.add("a"); return s.has("a") && s.size === 1; })());
  const boom = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("quota"); } };
  ok("a storage that throws on read and on write is ignored", (() => { const s = createTakenStore({ storage: boom, now }); s.add("a"); s.add("b"); s.delete("a"); return s.has("b") && !s.has("a"); })());
  for (const junk of ["{not json", "null", "[]", '{"t":5}', '{"t":{"a":"x","b":null,"c":1}}', "\u0000", '{"v":1}']) { const st = fake(); st.m.set(`${TAKEN_STORE.key}:1`, junk); ok("damaged data (" + junk.slice(0, 12).replace("\u0000", "NUL") + ") is ignored and then replaced", (() => { const s = createTakenStore({ storage: st, now }); s.add("ok1"); return s.has("ok1") && createTakenStore({ storage: st, now }).has("ok1"); })()); }
  ok("an absurdly long id from damaged data is not accepted", (() => { const st = fake(); st.m.set(`${TAKEN_STORE.key}:1`, JSON.stringify({ t: { ["x".repeat(500)]: T } })); return createTakenStore({ storage: st, now }).size === 0; })());
}

// ---- the real flow through it: taken in one page load, still gone in the next ----
const read = (f) => JSON.parse(fs.readFileSync(new URL("../public/data/" + f, import.meta.url), "utf8"));
const svc = buildServices(withExtras(read("oau-campus.json")), read("oau-roadgraph.json")), { world } = svc;
const places = svc.data.places.filter((p) => p.x != null && p.kind !== "billboard");
const dims = (() => { const m = makeVehicle("camry-2014", "#2c5aa0"); return { len: m.length, wid: m.width, id: m.id, seat: m.seat, driver: m.driver, wheels: wheelContacts(m) }; })();
let seed = 5; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff, DT = 1 / 30, hyp = Math.hypot;
const trekPlan = (() => { for (let i = 0; i < 200; i++) { const f = places[(i * 7) % places.length], t = places[(i * 11 + 3) % places.length]; if (f.id === t.id) continue; const p = planTrip(svc, { from: f, to: t, mode: "trek", driver: false }); if (p.ok && p.walk?.len > 200) return p; } return null; })();
{
  const st = fake(); T = Date.now();
  const mk = (store) => { const sim = createTrafficSim({ graph: svc.graph, world, focus: () => trekPlan.start, rnd }); return { sim, flow: createTripFlow({ svc, sim }, { plan: trekPlan, parkedTaken: store, onEnter() {}, onEnd() {}, onNotice() {}, makeStolen: () => dims }) }; };
  const { sim, flow } = mk(createTakenStore({ storage: st, now: Date.now }));
  const tick = (inp = {}) => { flow.update(DT, inp); sim.update(DT); }, S = flow.state; for (let i = 0; i < 300 && S.phase !== "trek"; i++) tick();
  const hold = () => { for (const b of sim.vehicles) if (b.role === "npc") { b.hold = true; b.v = 0; } };
  const car = flow.parkedAll.filter((c) => hyp(c.x - trekPlan.start.x, c.z - trekPlan.start.z) < 600).find((c) => { const o = c.wid / 2 + 0.7, x = c.x + c.hz * o + c.hx * 1.3, z = c.z - c.hx * o + c.hz * 1.3; return !world.blockedAt(x, z, 0.45); });
  assert.ok(car, "a parked car to take"); const o = car.wid / 2 + 0.7; flow.walker.place(car.x + car.hz * o + car.hx * 1.3, car.z - car.hx * o + car.hz * 1.3); flow.walker.hx = -car.hz; flow.walker.hz = car.hx;
  for (let i = 0; i < 25; i++) { hold(); tick(); } tick({ jack: true }); for (let i = 0; i < 30 * 20 && S.phase !== "drive"; i++) { hold(); tick(); }
  ok("[flow] the car is taken, and written to storage", S.phase === "drive" && car.taken && JSON.parse(st.getItem(`${TAKEN_STORE.key}:1`)).t[car.id] > 0); flow.dispose();
  const reloaded = mk(createTakenStore({ storage: st, now: Date.now })); ok("[flow] after a reload the street has everything but that car", reloaded.flow.parkedAll.length > 50 && !reloaded.flow.parkedAll.some((c) => c.id === car.id)); reloaded.flow.dispose();
  const later = mk(createTakenStore({ storage: st, now: () => Date.now() + TAKEN_STORE.ttl + 60_000 })); ok("[flow] and after the time limit the car is back where it was", later.flow.parkedAll.some((c) => c.id === car.id)); later.flow.dispose();
}
console.log(`parked taken store passed: ${n} checks`);
