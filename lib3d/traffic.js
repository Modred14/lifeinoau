// lib3d/traffic.js
// The life on the road during a trip: a few NPC cars, the odd keke and bus, some people walking, and the real players who are travelling at the same time.
// It is busy but budgeted: more on the main roads and most on the expressway, fewer on the small roads, and the budget is lighter on phones (densityFor). What moves and where is decided by lib3d/trafficsim.js (vehicles follow lanes on the road
// graph, give way at junctions and keep their distance); this file only draws it. Metres, x east, z south, y up; nose towards +z like vehicles.js.
import * as THREE from "three";
import { createTrafficSim, HOT_KINDS, PED_FADE } from "./trafficsim.js";
import { signalClockNow } from "./furnitureplan.js";
import { createNpc, npcSpec } from "./avatar/npc.js";
import { createAvatar } from "./avatar/loadAvatar.js";
import { lookKey } from "../lib/look.js";
import { headBeamMaterial } from "./vehicleKit.js";
import { carBodyGeometry, CAR_WHEELS, CAR_WHEEL_R, CAR_COLORS, makeKeke, makeBus, makeVehicle, rollWheels, trafficWheelGeometry } from "./vehicles.js";
import { ROAD_TOP } from "./roadsurface.js";
import { createRoadFollower, wheelContacts } from "./vehiclepose.js";
import { sweepHit, vehicleStrike, createTumble, stepTumble, canBeStruck, massOf, liftOf } from "./impact.js";
import { drawTumble, endTumble } from "./tumbleDraw.js";
import { OWN_CAR_MAX } from "../lib/travel.js";

// Entity budgets, within about 250 m of the camera. `cars`/`kekes`/`buses`/`minibuses` are the most of each kind alive at once (campus roads AND expressway together);
// `ground` and `hw` are the totals wanted on the campus roads and on the expressway (kept higher per metre than any small road); `peds` is the number of walkers (each is a rigged character).
// The cars are ONE instanced draw (two with their wheels), so a car costs almost nothing to draw; buses, kekes and walkers are the expensive ones, hence their smaller counts.
export const DENSITY = { cars: 80, kekes: 10, buses: 8, minibuses: 12, ground: 70, hw: 44, peds: 60 };
export const DENSITY_LOW = { cars: 40, kekes: 6, buses: 4, minibuses: 6, ground: 36, hw: 22, peds: 28 };   // phones and small machines
/** Picks the budget for this device: touch screens, 4 GB or less of memory, or 4 or fewer cores get the lighter one. */
export function densityFor(env = globalThis) {
  const nav = env.navigator ?? {}, coarse = !!env.matchMedia?.("(pointer: coarse)")?.matches;
  return coarse || (nav.deviceMemory ?? 8) <= 4 || (nav.hardwareConcurrency ?? 8) <= 4 ? DENSITY_LOW : DENSITY;
}


/** A walking figure made of boxes (for NPCs and for real players seen from a distance). Returns { root, pose(phase, amount) }. */
export function makeWalker(skin, shirt, trouser) {
  const root = new THREE.Group(), m = (c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8 }), part = (w, h, d, x, y, z, c, pivotTop) => { const g = new THREE.BoxGeometry(w, h, d); if (pivotTop) g.translate(0, -h / 2, 0); const o = new THREE.Mesh(g, m(c)); o.position.set(x, y, z); o.castShadow = true; root.add(o); return o; };
  part(0.42, 0.6, 0.24, 0, 1.15, 0, shirt); const head = new THREE.Mesh(new THREE.SphereGeometry(0.12, 10, 8), m(skin)); head.position.y = 1.6; root.add(head);
  const l1 = part(0.16, 0.82, 0.18, -0.11, 0.86, 0, trouser, true), l2 = part(0.16, 0.82, 0.18, 0.11, 0.86, 0, trouser, true), a1 = part(0.1, 0.56, 0.12, -0.27, 1.43, 0, skin, true), a2 = part(0.1, 0.56, 0.12, 0.27, 1.43, 0, skin, true);
  return { root, pose(phase, k) { const s = Math.sin(phase) * 0.7 * k; l1.rotation.x = s; l2.rotation.x = -s; a1.rotation.x = -s * 0.8; a2.rotation.x = s * 0.8; } };
}

const R = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/** How long a real player stays on screen after the last update that listed them (ms). */
export const TRAVELLER_GRACE = 8000;

/**
 * parent: a group in metres. svc: the world services (lib3d/worldsvc.js: road graph and collision world). focus(): { x, z } the camera's ground point.
 * tags: an optional name-tag layer (lib3d/playerTags.js). Real players on the road get a tag that follows them; the NPC cars and walkers never do.
 * Returns { update(dt), setTravellers(list), dispose(), sim }. `sim` is the traffic simulation: the trip uses it for the vehicle that carries the player,
 * and tells it where the player is so vehicles give way to them.
 */
export function createTraffic({ parent, svc, focus, density = densityFor(), seed = 7, tags = null }) {
  const rnd = R(seed), group = new THREE.Group(); parent.add(group);
  const disposables = [];
  const hotspots = (svc.data?.places ?? []).filter((p) => p.x != null && HOT_KINDS[p.kind] && !p.offmap).map((p) => ({ x: p.x, z: p.z, w: HOT_KINDS[p.kind] }));   // where people gather: hostels, shops, the library...
  const sim = createTrafficSim({ graph: svc.graph, world: svc.world, focus, rnd, signalClock: signalClockNow, density: { vehicles: density.ground, hwVehicles: density.hw, peds: density.peds, hotspots, limits: { car: density.cars, keke: density.kekes, bus: density.buses, minibus: density.minibuses } } });
  // ---- cars: one instanced mesh for the paint, glass and lights, one for the wheels ----
  const nCars = density.cars, bodyGeo = carBodyGeometry("#ffffff", false), suvGeo = carBodyGeometry("#ffffff", true);
  const bodies = new THREE.InstancedMesh(bodyGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0.2 }), Math.max(1, nCars));
  const wheelGeo = trafficWheelGeometry();
  const wheelsM = new THREE.InstancedMesh(wheelGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8 }), Math.max(1, nCars * 4));
  bodies.castShadow = true; bodies.frustumCulled = false; wheelsM.frustumCulled = false; group.add(bodies, wheelsM); disposables.push(bodyGeo, suvGeo, wheelGeo);
  // headlamp light on the road ahead of every car, one more instanced mesh that rides the body's matrices (invisible by day: the shared material's opacity follows the night level)
  const beamMat = headBeamMaterial(); let beams = null;
  if (beamMat) { const g = new THREE.PlaneGeometry(3.8, 8.5); g.rotateX(-Math.PI / 2); g.translate(0, 0.06, 5.8); beams = new THREE.InstancedMesh(g, beamMat, Math.max(1, nCars)); beams.frustumCulled = false; beams.renderOrder = 2; group.add(beams); disposables.push(g); }
  // ---- people: real rigged characters, built by the same pipeline as the player (see avatar/npc.js). Each walker keeps a character while it is near the camera;
  //      one that has wandered off is given a new face, clothes and build before it comes back, so the road never fills with the same few people. ----
  const nPed = density.peds, WALK_V = 1.4; // the walk clip's own pace in metres per second; playing it at speed/WALK_V stops the feet sliding
  let gone = false, npcSeq = seed * 1000;
  const addNpc = (s, av) => { av.root.visible = false; av.root.position.set(0, -50, 0); group.add(av.root); s.npc = av; s.cur = null; };
  const loadNpc = async () => { try { const av = await createNpc(npcSpec(++npcSeq, { role: rnd() < 0.08 ? "staff" : "student" })); if (gone) { av.dispose(); return null; } return av; } catch { return null; } };
  // a pool of characters; the simulation's pedestrians take one each while they are alive
  const pedDraw = sim.density.pedView - PED_FADE;   // people are drawn to here; the simulation never creates or removes one inside sim.density.pedView in the open, so none is seen to appear or vanish
  const pedSlots = Array.from({ length: nPed }, () => ({ id: null, npc: null, cur: null, loading: false }));
  // the walkers appear as their characters finish loading: one after another (the shared model files are fetched once), so the start of a trip is not one big hitch
  (async () => { for (const s of pedSlots) { if (gone) return; const av = await loadNpc(); if (av) addNpc(s, av); await new Promise((r) => setTimeout(r, 40)); } })();
  // ---- keke and bus models: a pool, each taken by one simulated vehicle while it is alive ----
  const MINI_LEN = 4.7 / 6.08;   // the commercial minibus is the bus body drawn at this fraction of its length (one body model, so no extra assets)
  const pools = { keke: Array.from({ length: density.kekes }, () => ({ id: null, model: makeKeke() })), bus: Array.from({ length: density.buses }, () => ({ id: null, model: makeBus() })), minibus: Array.from({ length: density.minibuses ?? 0 }, () => { const m = makeBus(); m.root.scale.z = MINI_LEN; return { id: null, model: m }; }) };
  for (const s of [...pools.keke, ...pools.bus, ...pools.minibus]) { s.model.root.visible = false; s.model.root.traverse((o) => { if (o.isMesh) o.castShadow = true; }); group.add(s.model.root); }
  const carSlots = Array.from({ length: nCars }, () => ({ id: null, phase: 0, color: CAR_COLORS[0] }));
  const tmp = new THREE.Matrix4(), base = new THREE.Matrix4(), loc = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), eul = new THREE.Euler(), v3 = new THREE.Vector3(), sc = new THREE.Vector3(1, 1, 1), col = new THREE.Color();
  const hide = new THREE.Matrix4().makeScale(0, 0, 0);

  // ---- real players on the road, drawn at the spot they last reported and eased towards each new one ----
  const live = new Map();
  function setTravellers(list) {
    const now = performance.now(), seen = new Set();
    for (const t of list) {
      seen.add(t.id); let e = live.get(t.id); if (e) e.lostAt = null;
      const key = lookKey(t.look, t.gender);
      const kind = t.mode === "keke" || t.mode === "bus" || t.mode === "car" ? t.mode : "walk";
      // they changed their look, or got into / out of a vehicle: draw the right body, not the old one
      if (e && ((e.walker && e.key !== key) || e.kind !== kind || (kind === "car" && (e.car !== (t.car ?? "") || e.carColor !== (t.carColor ?? ""))))) { group.remove(e.root); tags?.remove(t.id); if (e.av) e.av.dispose(); if (e.model?.dispose) e.model.dispose(); else e.root.traverse((o) => { if (!e.av || !e.av.root.getObjectById(o.id)) o.geometry?.dispose?.(); }); live.delete(t.id); e = undefined; }
      if (!e) { const model = t.mode === "keke" ? makeKeke() : t.mode === "bus" ? makeBus() : t.mode === "car" ? makeVehicle(t.car || "", t.carColor || undefined) : null, walker = model ? null : makeWalker("#8d5a3b", "#2f62c4", "#1f2f55"), root = model ? model.root : new THREE.Group(), tag = new THREE.Object3D();
        if (walker) { // on foot: the player's own look, drawn like everyone else, replaces the stand-in as soon as it has loaded
          e = { rid: t.id, root, model, walker, tag, key, kind, x: t.x, z: t.z, h: t.h, tx: t.x, tz: t.z, th: t.h, vx: 0, vz: 0, phase: 0, at: now };
          // A real player is built by createAvatar from exactly their saved look: the same body, skin tone, hair, clothes and size they have in their room and in every building.
          // (Never through npcSpec: that adds random NPC variation, and gives a random person to a player whose look is not set.) If the model cannot load, the built-in
          // character in the same look is used, so the stand-in box figure is only for a character that could not be built at all.
          createAvatar(t.look, t.gender === "F" ? "F" : "M", { lod: false }).then((av) => { if (!live.has(t.id) || live.get(t.id) !== e || gone) { av.dispose(); return; } av.root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.userData.npcMesh = true; } }); /* the avatar owns its meshes: dispose() below must not free the shared model geometry */ e.av = av; e.cur = null; root.add(av.root); }).catch(() => root.add(walker.root));
        }
        tag.position.set(0, model ? model.height + 0.9 : 2.2, 0); root.add(tag); group.add(root); tags?.set(t.id, { name: t.name, anchor: tag }); root.traverse((o) => { if (o.isMesh) o.castShadow = true; });
        e = e ?? { rid: t.id, root, model, walker, tag, kind, car: t.car ?? "", carColor: t.carColor ?? "", x: t.x, z: t.z, h: t.h, tx: t.x, tz: t.z, th: t.h, vx: 0, vz: 0, phase: 0, at: now }; live.set(t.id, e); }
      // how fast they are going, from the last two reports: between reports they are drawn carrying on at that velocity (never further than the next report is due), so a car glides
      // instead of lurching every two seconds, and an old report never leaves a ghost driving on for ever
      { const moved = Math.hypot(t.x - e.tx, t.z - e.tz) > 0.05, dtS = (now - (e.chAt ?? now)) / 1000;   // the server may hand back the same report twice: only a NEW position says how fast they go
        if (moved) { if (dtS > 0.2 && dtS < 8) { const vx = (t.x - e.tx) / dtS, vz = (t.z - e.tz) / dtS, sp = Math.hypot(vx, vz), cap = kind === "walk" ? 6 : 30, f = sp > cap ? cap / sp : 1; e.vx = vx * f; e.vz = vz * f; } else { e.vx = e.vz = 0; } e.chAt = now; }
        else if (dtS > 5) e.vx = e.vz = 0; }
      Object.assign(e, { tx: t.x, tz: t.z, th: t.h, at: now, mode: t.mode });
      tags?.set(t.id, { name: t.name, anchor: e.tag }); // a no-op for the same player; refuses anyone who may not carry a tag
    }
    // A traveller missing from one update is not gone: the list can skip a player for a moment (a slow report, a busy server, a request that failed). They stay where they last were for TRAVELLER_GRACE, and only a
    // player who is still missing after that is taken out; their avatar is not thrown away and rebuilt in between.
    for (const [id, e] of live) if (!seen.has(id) && (e.lostAt ??= now, now - e.lostAt >= TRAVELLER_GRACE)) { group.remove(e.root); tags?.remove(id); if (e.av) e.av.dispose(); if (e.model?.dispose) e.model.dispose(); else e.root.traverse((o) => { if (!e.av || !e.av.root.getObjectById(o.id)) o.geometry?.dispose?.(); }); live.delete(id); }
  }

  // A real player's vehicle: the server reports where it is on the map (x, z), not how high, so the height is worked out here from the same road the driver drives on (lib3d/vehiclepose.js): on the
  // deck or a ramp when that is where it is, tyres on the surface, tilted with the slope. The level is followed from where it was a moment ago, so it never flips under the deck.
  const graph = svc.graph;
  function poseRemote(e) {
    const c = (e.pose ??= { x: 0, z: 0, hx: 0, hz: 1, lv: 0, h: 0, v: 0, road: null }); e.follow ??= createRoadFollower(graph, wheelContacts(e.model));
    c.x = e.x; c.z = e.z; c.hx = Math.sin(e.h); c.hz = Math.cos(e.h); c.v = e.sp ?? 0; c.lv = graph.levelAt(c.x, c.z, c.lv, c.h).lv;
    const r = e.follow.update(c, 1 / 30); e.root.rotation.order = "YXZ"; e.root.position.set(e.x, ROAD_TOP + r.y, e.z); e.root.rotation.set(-r.pitch, e.h, r.roll);
  }
  // other players on foot can be hit too: a vehicle that sweeps over one of them on this screen throws their drawn figure (the same physics as for you), and slows by what it gave.
  sim.victims.push((b0, b1, spec, by, time, note) => {
    let dv = 0, hits = 0;
    for (const e of live.values()) {
      if (e.model || (e.tumble && (e.tumble.y > 1.6 || !canBeStruck(e.tumble, by, time)))) continue;
      const hit = sweepHit(b0, b1, spec.len, spec.wid, { x: e.x, z: e.z }); if (!hit) continue;
      const st = vehicleStrike({ ...hit.box, v: hit.v, mass: spec.mass, lift: spec.lift }, { x: hit.px, z: hit.pz, vx: e.tumble ? e.tumble.vx : e.vx, vz: e.tumble ? e.tumble.vz : e.vz }); if (!st) continue;
      e.tumble = createTumble(st, { x: e.x, z: e.z, hx: Math.sin(e.h), hz: Math.cos(e.h) }, by, time); e.tumble.ign = new Set([by]); dv += st.dv; hits++;
      note({ type: "hit", t: time, who: "remote", by, x: hit.px, z: hit.pz, closing: st.closing, speed: Math.hypot(st.vx, st.vz), kind: st.kind, severity: st.severity, vehicleSpeed: hit.v });
    }
    return hits ? { dv, hits } : null;
  });
  let clock = 0;
  /** Gives each live id a slot in `slots` (and frees the slots of ids that have gone). */
  function assign(slots, ids) { const live = new Set(ids); for (const s of slots) if (s.id != null && !live.has(s.id)) s.id = null; for (const id of ids) if (!slots.some((s) => s.id === id)) { const s = slots.find((x) => x.id == null); if (s) { s.id = id; s.fresh = true; } } }

  /** Advances the simulation and draws it. */
  function update(dt) {
    clock += dt; sim.update(dt); const f = focus();
    const npcs = sim.vehicles.filter((v) => v.role === "npc" && !v.custom && !v.done), byId = new Map(npcs.map((v) => [v.id, v]));
    // cars
    assign(carSlots, npcs.filter((v) => v.kind === "car").map((v) => v.id));
    carSlots.forEach((s, i) => { const a = s.id == null ? null : byId.get(s.id);
      if (!a) { bodies.setMatrixAt(i, hide); beams?.setMatrixAt(i, hide); for (let w = 0; w < 4; w++) wheelsM.setMatrixAt(i * 4 + w, hide); return; }
      s.phase += (a.v * dt) / CAR_WHEEL_R; q.setFromEuler(eul.set(-(a.pitch ?? 0), a.yaw, 0, "YXZ")); base.compose(v3.set(a.x, a.y + ROAD_TOP, a.z), q, sc); bodies.setMatrixAt(i, base); beams?.setMatrixAt(i, base); bodies.setColorAt(i, col.set(CAR_COLORS[Math.floor(a.tint * CAR_COLORS.length) % CAR_COLORS.length]));
      CAR_WHEELS.forEach(([wx, wz], w) => { tmp.makeRotationX(s.phase); loc.makeTranslation(wx, CAR_WHEEL_R, wz).multiply(tmp); wheelsM.setMatrixAt(i * 4 + w, tmp.multiplyMatrices(base, loc)); }); });
    bodies.instanceMatrix.needsUpdate = true; wheelsM.instanceMatrix.needsUpdate = true; if (beams) beams.instanceMatrix.needsUpdate = true; if (bodies.instanceColor) bodies.instanceColor.needsUpdate = true;
    // kekes and buses
    for (const kind of ["keke", "bus", "minibus"]) { assign(pools[kind], npcs.filter((v) => v.kind === kind).map((v) => v.id));
      for (const s of pools[kind]) { const a = s.id == null ? null : byId.get(s.id); s.model.root.visible = !!a; if (!a) continue; s.model.root.position.set(a.x, a.y + ROAD_TOP, a.z); const dy = s.yaw == null || dt <= 0 ? 0 : ((a.yaw - s.yaw + Math.PI * 3) % (Math.PI * 2) - Math.PI) / dt, sp = Math.abs(a.v), want = sp > 0.4 ? Math.max(-0.6, Math.min(0.6, Math.atan((s.model.wheelbase ?? 2) * dy / sp))) : 0;
        s.st = (s.st ?? 0) + (want - (s.st ?? 0)) * Math.min(1, dt * 8); s.model.root.rotation.order = "YXZ"; s.model.root.rotation.set(-(a.pitch ?? 0), a.yaw, 0); rollWheels(s.model, a.v * dt, s.st); s.model.setBrake?.(s.sp != null && dt > 0 && (sp - s.sp) / dt < -0.9 || sp < 0.15); s.yaw = a.yaw; s.sp = sp; } }
    // people
    const peds = sim.peds, pById = new Map(peds.map((p) => [p.id, p]));
    for (const s of pedSlots) if (s.id != null && !pById.has(s.id)) s.id = null;
    for (const p of peds) if (!pedSlots.some((s) => s.id === p.id)) { const s = pedSlots.find((x) => x.id == null && x.npc); if (s) { s.id = p.id;
      if (!s.loading) { s.loading = true; loadNpc().then((av) => { s.loading = false; if (!av) return; // swap in a new person only if the old one is not being looked at
        const pp = pById.get(s.id); if (s.npc && (!pp || Math.hypot(pp.x - focus().x, pp.z - focus().z) >= pedDraw)) { group.remove(s.npc.root); s.npc.dispose(); addNpc(s, av); } else av.dispose(); }); } } }
    for (const s of pedSlots) { const av = s.npc; if (!av) continue; const p = s.id == null ? null : pById.get(s.id);
      if (!p) { av.root.visible = false; continue; }
      const dist = Math.hypot(p.x - f.x, p.z - f.z);
      if (p.tumble) { s.down = true; drawTumble(av.root, p.tumble, 0.1); if (s.cur !== "idle" && av.has("idle") && av.play("idle", { fade: 0.1 })) s.cur = "idle"; av.tick(clock, dt, dist, { hideAt: pedDraw }); continue; }   // struck by a vehicle: thrown, sliding, lying (lib3d/impact.js)
      if (s.down) { s.down = false; endTumble(av.root, Math.atan2(p.hx, p.hz)); }
      av.root.position.set(p.x, 0.1, p.z); av.root.rotation.y = Math.atan2(p.hx, p.hz);
      const moving = p.v > 0.2 && !(p.pause > 0), want = moving ? "walk" : p.pause > 0 ? p.act : "idle";
      if (want !== s.cur && av.has(want) && av.play(want, { fade: 0.35 })) s.cur = want;
      if (moving && s.cur === "walk") av.setSpeed(Math.max(0.5, Math.min(1.7, p.v / WALK_V)));
      av.tick(clock, dt, dist, { hideAt: pedDraw }); }
    // real players: slide towards the latest reported spot (they report about every two seconds)
    for (const e of live.values()) {
      if (e.hide) { e.root.visible = false; continue; }   // a car the player has taken: not drawn, and not a vehicle that can strike anyone, until that traveller is drawn as something else
      // another player on foot who has been hit by a vehicle (drawn here from what we can see of it: their own screen does the real thing and reports where they end up): thrown, sliding, lying, up again
      if (e.tumble) { const tb = e.tumble; stepTumble(tb, dt, svc.world, { ignore: tb.ign }); e.x = tb.x; e.z = tb.z; drawTumble(e.root, tb, 0.05); if (e.av && e.cur !== "idle" && e.av.play("idle", { fade: 0.1 })) e.cur = "idle"; e.av?.update(clock, dt); if (tb.phase === "done") { e.tumble = null; endTumble(e.root, e.h); } continue; }
      const k = Math.min(1, dt * 4), px = e.x, pz = e.z, ph = e.ph ?? e.h, age = Math.min(2.2, (performance.now() - (e.chAt ?? e.at)) / 1000), ex = e.tx + e.vx * age, ez = e.tz + e.vz * age; e.x += (ex - e.x) * k; e.z += (ez - e.z) * k; let dh = ((e.th - e.h + Math.PI * 3) % (Math.PI * 2)) - Math.PI; e.h += dh * k; if (e.model) poseRemote(e); else { e.root.position.set(e.x, 0.05, e.z); e.root.rotation.y = e.h; } const d = Math.hypot(e.x - px, e.z - pz);
      if (e.model) { const spd = d / Math.max(dt, 1e-3), want = spd > 0.4 ? Math.max(-0.6, Math.min(0.6, Math.atan((e.model.wheelbase ?? 2.7) * (dh * k / Math.max(dt, 1e-3)) / spd))) : 0; e.st = (e.st ?? 0) + (want - (e.st ?? 0)) * Math.min(1, dt * 8); rollWheels(e.model, d, e.st); e.model.setBrake?.(e.sp != null && (spd - e.sp) / Math.max(dt, 1e-3) < -1.5 || spd < 0.15); e.sp = spd; }
      else if (e.av) { const v = d / Math.max(dt, 1e-3), want = v > 0.25 ? "walk" : "idle"; if (want !== e.cur && e.av.play(want, { fade: 0.3 })) e.cur = want; if (want === "walk") e.av.setSpeed(Math.max(0.5, Math.min(1.9, v / WALK_V))); e.av.update(clock, dt); e.av.root.position.y = 0.05; }
      else e.walker.pose((e.phase += d * 2.4), Math.min(1, d / dt / 1.2));
      // a vehicle another player drives can hit the person on foot (you, drawn as everyone else is, or someone else): the path it covered on this screen is swept, at the speed it covered it
      if (e.model) { const hx = Math.sin(e.h), hz = Math.cos(e.h), sx = Math.sin(ph), sz = Math.cos(ph), v = dt > 0 ? ((e.x - px) * hx + (e.z - pz) * hz) / dt : 0, jump = d > Math.max(3, 40 * dt);
        if (e.seen && !jump && Math.abs(v) >= 1 && Math.abs(v) <= OWN_CAR_MAX * 1.1) sim.strike({ x: px, z: pz, hx: sx, hz: sz, v }, { x: e.x, z: e.z, hx, hz, v }, { len: e.model.length ?? 4.5, wid: e.model.width ?? 1.9, mass: massOf(e.kind, e.car), lift: liftOf(e.kind, e.car) }, "r" + e.rid, { peds: false });
        e.seen = true; }
      e.ph = e.h; }
  }
  function dispose() { gone = true; for (const [id, e] of live) { tags?.remove(id); e.av?.dispose(); e.model?.dispose?.(); } for (const s of [...pools.keke, ...pools.bus, ...pools.minibus]) s.model.dispose?.(); for (const s of pedSlots) s.npc?.dispose(); sim.dispose?.(); group.traverse((o) => { if (o.userData.npcMesh || o.isSkinnedMesh || o.geometry?.userData?.shared) return; o.geometry?.dispose?.(); }); disposables.forEach((g) => { if (!g.userData?.shared) g.dispose(); }); bodies.dispose(); wheelsM.dispose(); parent.remove(group); }
  /** For the sound (lib/audio/tripAudio.js): the other real players' vehicles as plain { id, kind, car, x, z, v, h } (their own drawn position and speed). The computer-driven vehicles are read straight from `sim.vehicles`. */
  function remoteVehicles() { const out = []; for (const [id, e] of live) if (e.model && !e.hide) out.push({ id: "r" + id, rid: id, kind: e.kind, car: e.car, carColor: e.carColor, x: e.x, z: e.z, v: e.sp ?? 0, h: e.h, len: e.model.length, wid: e.model.width }); return out; }
  /** Stop drawing one real player's vehicle: the player at this screen has just taken it (lib3d/tripflow.js). When that traveller is next reported as something else (on foot, say) it is drawn afresh. */
  function hideRemote(id) { const e = live.get(id); if (e) { e.hide = true; e.root.visible = false; } }
  return { update, setTravellers, dispose, sim, remoteVehicles, hideRemote, peds: pedSlots /* read-only, for tests */ };
}