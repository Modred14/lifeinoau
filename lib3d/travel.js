// lib3d/travel.js
// One trip across the campus, in 3D. It takes over the map's camera, then runs the whole story:
//   keke / bus / a car with a driver:  the vehicle is sent to the kerb nearest you, you WALK to its right-hand door round whatever is in the way, step in, it drives the
//                                      road route at its own speed (nothing is timed: the journey takes distance / speed), you step out at the kerb and walk to the door.
//   trek / your own car:               you steer (stick, keys or buttons); a mini map shows the way; your car stays on the road; when you reach the building you go in.
// What happens is decided by lib3d/tripflow.js (the state machine) on top of lib3d/tripplan.js (the plan and the estimate), lib3d/walker.js (people), lib3d/trafficsim.js
// (vehicles) and lib3d/collide.js (what is solid). This file draws it: the camera, the avatar, the vehicle models, the guide ribbon, the door, the mini map.
// The fare is settled with the server in the background the moment the ride stops (o.onArrive); you do not wait for it to step out and walk. Everything you do is local and immediate;
// what is sent to the server (lib/tripSync.js) never moves you. Metres everywhere inside; the world group scales them to scene units.
import { createTakenStore } from "../lib/parkedTakenStore.js";
import { drawTumble, endTumble } from "./tumbleDraw.js";
import * as THREE from "three";
import { S, EX } from "./campusReal.js";
import { buildRoadNet, isRoad, walkable, Path } from "./roadnet.js";
import { makeKeke, makeBus, makeVehicle, rollWheels, addDriver, CAR_COLORS } from "./vehicles.js";
import { createNpc, npcSpec } from "./avatar/npc.js";
import { KINDS, seatOf } from "./trafficsim.js";
import { loadServices } from "./worldsvc.js";
import { planTrip } from "./tripplan.js";
import { planRetarget, RETARGET_WHY } from "./tripretarget.js";
import { sightBlocked } from "./destinations.js";
import { SWING } from "./doorway.js";
import { createTripFlow } from "./tripflow.js";
import { preloadRoadNow } from "./worldPreload.js";   // Skip Ride holds the dark screen until the road and what stands on it are ready (lib3d/tripflow.js)
import { portalFor } from "./buildingPortals.js";
import { createHomeCompound } from "./homeCompound.js";
import { compoundRing } from "./homeLot.js";
import { gateStand, poseOnSite, cellsPose, nearestParkedSlot, pinnedVehicles, indoorSpawn } from "./homeSite.js";
import { ROAD_TOP } from "./roadsurface.js";
import { wheelContacts } from "./vehiclepose.js";
import { rigSuspension, leanBody } from "./suspension.js";
import { createTraffic, makeWalker, densityFor, DENSITY_LOW } from "./traffic.js";
import { playSound } from "../lib/sound.js";
import { createPlayerTags, isTaggable } from "./playerTags.js";
import { createAvatar } from "./avatar/loadAvatar.js";
import { lookKey } from "../lib/look.js";
import { paintBase, drawMini, drawPreview } from "./minimap.js";
import { createGuide } from "./tripguide.js";
import { CAM, PITCH, clamp, ease, frame, clearBack, followBack, zoomByPinch, zoomByWheel, angDiff, followYaw } from "./tripcam.js";
import { attachVehicleKeys, createVehicleReader } from "./vehicleInput.js";
import { poseRotation } from "./heading.js";
import { attachTripPointer } from "./tripinput.js";
import { createHomeActivity } from "./homeActivity.js";
import { chooseSpot } from "../lib/homeActivities.js";
import { createIndoorRouter } from "./homeRoute.js";
import { WALK_R } from "./walker.js";
import { onFootPhase } from "./openCar.js";
import { stepSoundAt } from "../lib/homeFinish.js";

let netCache = null;
/** The road net for this campus data, built once (about a tenth of a second). */
export function getNet(data) { if (netCache?.data !== data) netCache = { data, net: buildRoadNet(data) }; return netCache.net; }
/** A place id to something with a position: named places come from the data; "bld_12" is building 12 with no name. */
export function resolvePlace(data, id) {
  if (id?.startsWith("bld_")) { const bd = data.buildings.find((b) => b.id === Number(id.slice(4))); if (!bd) return null; const n = bd.pts.length; return { id, bid: bd.id, x: bd.pts.reduce((t, p) => t + p[0], 0) / n, z: bd.pts.reduce((t, p) => t + p[1], 0) / n }; }
  const p = data.places.find((q) => q.id === id); return p && !p.offmap ? p : null;
}

const smoothK = (x) => x * x * (3 - 2 * x);
const yawOf = (hx, hz) => Math.atan2(hx, hz);
const lerp = (a, b, k) => a + (b - a) * k;

/**
 * A ribbon of chevrons lying on the ground along a route. Made once; `set(pts, s0, width, color)` rebuilds only its shape (from the live route, which starts under the traveller), so a
 * new route never leaves an old one on screen. `s0` is how far along the whole route the first point is, so the chevrons keep their place as the start moves. Returns { mesh, tex, set, dispose }.
 */
function makeRibbon() {
  const c = document.createElement("canvas"); c.width = 64; c.height = 128; const g = c.getContext("2d");
  g.fillStyle = "rgba(255,255,255,0.28)"; g.fillRect(8, 0, 48, 128); g.fillStyle = "#fff"; g.beginPath(); g.moveTo(10, 100); g.lineTo(32, 56); g.lineTo(54, 100); g.lineTo(54, 118); g.lineTo(32, 76); g.lineTo(10, 118); g.closePath(); g.fill();
  const tex = new THREE.CanvasTexture(c); tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.colorSpace = THREE.SRGBColorSpace;
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ map: tex, color: "#4aa8ff", transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -8 }));
  mesh.position.y = 0.22; mesh.renderOrder = 5; mesh.frustumCulled = false; mesh.visible = false;
  const p = {};
  function set(pts, s0, width, color) {
    const path = new Path(pts.length > 1 ? pts : [pts[0], [pts[0][0] + 0.1, pts[0][1]]]), n = Math.max(2, Math.floor(path.len / 2)), pos = [], uv = [], idx = [];
    for (let i = 0; i <= n; i++) { const d = (path.len * i) / n; path.at(d, p); const rx = -p.hz * width / 2, rz = p.hx * width / 2, v = (s0 + d) / (width * 1.6); pos.push(p.x - rx, 0, p.z - rz, p.x + rx, 0, p.z + rz); uv.push(0, v, 1, v); if (i) { const k = (i - 1) * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); } }
    const old = mesh.geometry, g2 = new THREE.BufferGeometry(); g2.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g2.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g2.setIndex(idx); mesh.geometry = g2; old.dispose(); mesh.material.color.set(color);
  }
  return { mesh, tex, set, dispose() { mesh.geometry.dispose(); mesh.material.dispose(); tex.dispose(); } };
}

/**
 * The door of a building: a frame, a leaf that swings open, and a dark doorway behind it. The leaf is hinged on the left or the right (as seen from outside) and swings out into the
 * street, or (only when the street has no room for it) in. Returns { group, open(k, hinge), dispose }. k is how far it is open: 0 shut, 1 fully open.
 */
function buildDoor(door) {
  const w = door.width, group = new THREE.Group(), wood = new THREE.MeshStandardMaterial({ color: "#6b3f26", roughness: 0.7 }), dark = new THREE.MeshBasicMaterial({ color: "#0b0d12" }), frame = new THREE.MeshStandardMaterial({ color: "#efe9d8", roughness: 0.8 }), glow = new THREE.MeshBasicMaterial({ color: "#ffe29a" });
  const add = (geo, m, x, y, z, parent = group) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); parent.add(o); return o; };
  add(new THREE.PlaneGeometry(w, 2.5), dark, 0, 1.25, 0.06);
  add(new THREE.BoxGeometry(0.18, 2.7, 0.3), frame, -w / 2 - 0.09, 1.35, 0.1); add(new THREE.BoxGeometry(0.18, 2.7, 0.3), frame, w / 2 + 0.09, 1.35, 0.1); add(new THREE.BoxGeometry(w + 0.5, 0.22, 0.34), frame, 0, 2.62, 0.1);
  add(new THREE.BoxGeometry(w + 0.6, 0.06, 0.06), glow, 0, 2.8, 0.2); add(new THREE.BoxGeometry(w * 0.9, 0.04, 1.4), new THREE.MeshStandardMaterial({ color: "#9b2f2f" }), 0, 0.04, 0.8); // a light above the door and a red mat
  const hinge = new THREE.Group(), leaf = new THREE.Group(); hinge.position.set(-w / 2, 0, 0.1); hinge.add(leaf); group.add(hinge);
  add(new THREE.BoxGeometry(w, 2.45, 0.08), wood, 0, 1.225, 0, leaf); const knob = add(new THREE.BoxGeometry(0.08, 0.08, 0.14), glow, w / 2 - 0.2, 1.1, 0.07, leaf);
  group.position.set(door.x + door.nx * 0.04, 0.1, door.z + door.nz * 0.04); group.rotation.y = yawOf(door.nx, door.nz);
  let cur = "left", sign = -1;
  // left: hinge on the left post, swings out (turning the wrong way would swing it into the wall); right: the mirror image; in: the left hinge, the other way round
  const side = (h) => { cur = h; const L = h === "right" ? -1 : 1; hinge.position.x = -L * w / 2; leaf.position.x = L * w / 2; knob.position.x = L * (w / 2 - 0.2); sign = h === "right" ? 1 : h === "in" ? 1 : -1; };
  return { group, open: (k, h = "left") => { if (h !== cur) side(h); hinge.rotation.y = sign * k * SWING; }, dispose() { group.traverse((o) => { o.geometry?.dispose?.(); o.material?.dispose?.(); }); group.removeFromParent(); } };
}

/** Why a trip could not be planned, in words for the player (the page shows it). */
const WHY = { noroad: "No road reaches that place, so no ride can take you there. You can trek.", noroute: "No road route leads there from here. You can trek.", unreachable: "There is no clear way on foot between the road and that place." };

/**
 * Starts a trip. env: { stage, campus, light, data }. o: {
 *   from, to: place ids, mode: "trek"|"keke"|"bus"|"car", driver: boolean, car, carColor (the player's own car model and paint), look, gender, people: [{ name, gender, look }] or a Promise of that list (real players at the destination; the trip does not wait for it),
 *   input: { jx, jy, steer, gas, brake, run } (mutable; the on-screen controls write to it), miniCanvas(): canvas|null, previewCanvas(): canvas|null,
 *   onState(s), onArrive(): Promise<boolean>, onEnter(), onEnd(reason), onNotice(text) }.
 * o.selfName: your own character (it never gets a name tag). o.pollPeople(): optional, asked again every few seconds for the players at the destination.
 * Returns { setTravellers(list), pos(), route(), plan, dispose(), horn() }. Resolves once the scene is set up. Throws an Error with .reason when the trip cannot be planned.
 */
export async function startTrip(env, o) {
  const mk = (n) => { try { performance.mark("oau:st-" + n); } catch { /* no timing */ } }; mk("begin");
  const { stage, campus, light, data } = env, cam = stage.camera, ctl = stage.controls;
  const fromP = resolvePlace(data, o.from) ?? resolvePlace(data, "senate"), toP = resolvePlace(data, o.to);
  if (!toP) throw Object.assign(new Error("That place has no position on the map yet."), { reason: "error" });
  const svc = await loadServices(data), net = svc.net, base = paintBase(data, net, svc.graph), input = o.input ?? {}; let mode = o.mode;   // (mode becomes "car" when a car is taken from its driver on foot: see makeStolen)
  mk("services");
  let plan = planTrip(svc, { from: fromP, to: toP, mode, driver: !!o.driver }), curTo = toP.id, enterable = o.isEnterable ? !!o.isEnterable(toP.id) : true;
  if (!plan.ok) { const e = Object.assign(new Error(WHY[plan.reason] ?? "That trip cannot be planned."), { reason: plan.reason === "unreachable" ? "unreachable" : "noroad", text: WHY[plan.reason] }); throw e; }
  let B = plan.B; const driven = !!plan.driven, auto = driven;
  const world = new THREE.Group(); world.scale.setScalar(S); stage.scene.add(world);
  let exposureSky = stage.renderer.toneMappingExposure, exposureSet = null;
  const saved = { near: cam.near, fov: cam.fov, shadow: { l: light.sun.shadow.camera.left, r: light.sun.shadow.camera.right, t: light.sun.shadow.camera.top, b: light.sun.shadow.camera.bottom } };
  stage.setManual(true); campus.setTripMode(true); campus.setSelected(null); cam.near = 0.03; cam.updateProjectionMatrix();
  Object.assign(light.sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14 }); light.sun.shadow.camera.updateProjectionMatrix();
  const disposers = []; let alive = true;

  // ---- the player's own home compound, standing on its lot beside a real road: one world, so the door, the yard, the garage and the street need no loading between them ----
  let home = null, homeView = "chase";
  if (o.home) {
    try { home = createHomeCompound({ parent: world, svc, room: o.home.room, items: o.home.items ?? [], vehicles: o.home.vehicles ?? [], anchor: fromP, seed: o.home.seed ?? "", activeId: o.home.activeId ?? null, interior: !!o.homeInterior, low: densityFor() === DENSITY_LOW, onSound: (e) => audio?.homeSound?.(e) }); } catch (e) { console.warn("home compound", e); home = null; }
    if (home) { campus.clearScenery?.([compoundRing(o.home.room, home.lot)]); disposers.push(() => campus.clearScenery?.([])); }   // no tree or bush stands in the yard, the house or the driveway
    if (home) { disposers.push(() => { home.dispose(); if (exposureSet != null) stage.renderer.toneMappingExposure = exposureSky; }); const e = home.portal.exit; plan = { ...plan, B: home.B, goal: { x: e.x, z: e.z }, start: { x: e.x, z: e.z } }; B = plan.B; }
  }

  // ---- the guide: a ribbon of chevrons on the way to go, and the beam over the destination ----
  // The route is NEVER the one planned when the trip began: lib3d/tripguide.js works it out from where the traveller is now to where they are going, again whenever the leg changes
  // (on foot -> in the vehicle -> on foot) or they leave the route, and shows only the part still ahead. This block only draws it.
  let guide = createGuide({ nav: svc.nav, graph: svc.graph, plan }); const rb = makeRibbon(); world.add(rb.mesh); disposers.push(() => rb.dispose());
  let gd = guide.update(0, { phase: "intro", x: plan.start.x, z: plan.start.z }), rbRev = -1, rbAt = -9;
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 1.4, 70, 16, 1, true), new THREE.MeshBasicMaterial({ color: "#3fd08a", transparent: true, opacity: 0.28, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })); beam.position.set(B.front.x, 35, B.front.z); world.add(beam);
  const ring = new THREE.Mesh(new THREE.RingGeometry(2.2, 2.8, 40), new THREE.MeshBasicMaterial({ color: "#3fd08a", transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false })); ring.rotation.x = -Math.PI / 2; ring.position.set(B.front.x, 0.25, B.front.z); world.add(ring);
  disposers.push(() => { beam.geometry.dispose(); beam.material.dispose(); ring.geometry.dispose(); ring.material.dispose(); });
  // the door is drawn only for a place with a door to open (an enterable building): never for an open-air place, a statue or a gate
  let door = null; const setDoor = () => { door?.dispose(); door = B.building && enterable && !home ? buildDoor(B.door) : null; if (door) world.add(door.group); }; setDoor(); disposers.push(() => door?.dispose());
  // where to stop your own car: a green bay on the kerb at the drop-off (drawn only while you drive)
  const bay = new THREE.Group(), bayMesh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 5.2).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: "#3fd08a", transparent: true, opacity: 0.32, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }));
  bay.add(bayMesh); bay.position.y = 0.2; bay.visible = false; world.add(bay); disposers.push(() => { bayMesh.geometry.dispose(); bayMesh.material.dispose(); });
  const setBay = () => { if (plan.drop) { bay.position.set(plan.drop.x, 0.2, plan.drop.z); bay.rotation.y = Math.atan2(plan.drop.hx, plan.drop.hz); } };

  mk("home");
  // ---- the person and the vehicle ----
  let avatar = null; const mkAvatar = async () => { try { return await createAvatar(o.look, o.gender); } catch { const w = makeWalker("#7f5236", "#1f2f55", "#a8946a"); return { root: w.root, play: () => false, has: () => false, setSpeed() {}, update: () => {}, dispose() {}, walker: w }; } };
  avatar = await mkAvatar(); if (!alive) { avatar.dispose(); return null; } world.add(avatar.root); disposers.push(() => { world.remove(avatar.root); avatar.dispose(); });
  mk("avatar");
  let vehicle = null;
  if (mode !== "trek") { const m = mode === "keke" ? makeKeke() : mode === "bus" ? makeBus() : makeVehicle(o.car, o.carColor); if (plan.driven && (m.driver ?? KINDS[plan.kind].driver)) addDriver(m, m.driver ?? KINDS[plan.kind].driver, mode === "bus" ? "#c0762b" : "#3b6ea5"); m.root.visible = false; rigSuspension(m); vehicle = m; world.add(m.root); disposers.push(() => { world.remove(m.root); if (m.dispose) m.dispose(); else m.root.traverse((x) => x.geometry?.dispose?.()); }); }

  mk("vehicle");
  // name tags for real players (the ones waiting at the destination and the ones on the road); never for you, never for NPCs
  const tags = createPlayerTags({ container: stage.renderer.domElement.parentElement, camera: stage.camera, selfName: o.selfName ?? "", unit: S, maxDist: 45, fadeFrom: 30 });
  disposers.push(() => tags.dispose());

  // real players waiting around the destination: kept in step with the server's list, so one who leaves loses their avatar and name at once
  const there = new Map(); // public id -> { av, anchor, key } (null while the avatar is still loading)
  const dropThere = (id) => { const t = there.get(id); there.delete(id); tags.remove(id); if (t) { world.remove(t.av.root); t.av.dispose(); } };
  const spotFor = (id) => { let h = 7; for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; const a0 = (h % 628) / 100, r = 2.5 + ((h >>> 10) % 60) / 10;
    for (let k = 0; k < 14; k++) { const a = a0 + k * 0.9, x = B.front.x + Math.cos(a) * r, z = B.front.z + Math.sin(a) * r; if ((walkable(net, x, z) && !isRoad(net, x, z) && !svc.world.blockedAt(x, z, 0.6)) || k === 13) return { x, z, yaw: (h % 360) * Math.PI / 180 }; } };
  const addThere = async (p) => {
    if (!alive || there.has(p?.id) || there.size >= 8 || !isTaggable(p, { name: o.selfName })) return;
    there.set(p.id, null);
    try { const av = await createAvatar(p.look, p.gender); if (!alive || !there.has(p.id)) { av.dispose(); return; }
      const sp = spotFor(p.id), anchor = new THREE.Object3D(); anchor.position.set(0, 2.2, 0); av.root.add(anchor); av.root.position.set(sp.x, 0.1, sp.z); av.root.rotation.y = sp.yaw; av.play("idle"); world.add(av.root);
      there.set(p.id, { av, anchor, key: lookKey(p.look, p.gender) }); tags.set(p.id, { name: p.name, anchor, meta: { level: p.level, faculty: p.faculty } });
    } catch { there.delete(p.id); /* a player whose model fails to load is simply not drawn */ } };
  const syncThere = (list) => { const ids = new Set((list ?? []).map((p) => p?.id)); for (const id of [...there.keys()]) if (!ids.has(id)) dropThere(id); for (const p of (list ?? []).slice(0, 8)) { const t = there.get(p?.id); if (t && t.key !== lookKey(p.look, p.gender)) dropThere(p.id); /* changed their look: rebuilt below */ addThere(p); } };
  // `epoch` rises whenever the destination changes: an answer that was asked about an EARLIER destination (it arrives late) is dropped, never drawn over the new one
  let epoch = 0;
  (async () => { const e = epoch, l = await (o.people ?? []); if (alive && e === epoch) syncThere(l); /* an array, or a promise of one: the trip never waits for it */ })();
  const pollThere = o.pollPeople ? setInterval(async () => { const e = epoch; try { const l = await o.pollPeople(); if (alive && e === epoch && Array.isArray(l)) syncThere(l); } catch { /* try again next time */ } }, 5000) : null;
  disposers.push(() => { clearInterval(pollThere); for (const id of [...there.keys()]) dropThere(id); });

  const camPt = { x: plan.start.x, z: plan.start.z };
  const traffic = createTraffic({ parent: world, svc, focus: () => camPt, tags }); disposers.push(() => traffic.dispose());
  // ---- the sound of the trip: engines, horns, traffic, the town (lib/audio/tripAudio.js). Loaded on its own so a sound problem can never stop a trip: without it the trip is silent but works. ----
  let audio = null;
  try { const { createTripAudio } = await import("../lib/audio/tripAudio.js"); audio = createTripAudio({ places: (data.places ?? []).filter((p) => p.x != null && !p.offmap).map((p) => ({ x: p.x, z: p.z, kind: p.kind })), low: densityFor() === DENSITY_LOW }); disposers.push(() => audio.dispose()); } catch (e) { console.warn("trip sound unavailable", e); }
  let hornWas = false; const sndPrev = { x: 0, z: 0 };
  let indoorCam = 0, homeNow = false; // the person is inside their house (set every frame from the position)

  mk("audio");
  // ---- the journey ----
  const inLot = (site, c) => { const pl = site.cw.P.plot; return c.x >= pl.x0 && c.x <= pl.x1 && c.z >= pl.z0 && c.z <= pl.z1; };   // the car was left inside the player's own plot
  const startPose = home && o.homeInterior && !o.pose && !o.spawn ? indoorSpawn(home.portal) : home && o.pose ? poseOnSite(home.site, o.pose, { car: !!o.spawn }) : null; // the exact place the home screen ended on, when it is a valid one on this lot (else the doorstep or the gate)
  // ---- taking a car from its driver (lib3d/carjack.js, run by lib3d/tripflow.js) ----
  // The traffic draws every NPC car as one shared low-detail body with no doors and nobody at the wheel. The moment a car is taken, the flow asks for its real model: the same body, the same
  // paint (traffic gives each car a colour by its tint), with doors that open, built here, and the driver is drawn as a real character in the seat, then at the door, then running.
  const TRAFFIC_CAR = "camry-2014";
  let stolen = null;   // { color, veh } once the player has taken a car: veh is the server's name for a car taken from another player ("pc:..."), else null (a traffic car is reported as "npc:" + its colour)
  // The car the player takes: a traffic or parked car is the ordinary car in its paint; a car taken from another PLAYER is that player's model in that player's colour, as the server said it is.
  // A car the player stood beside when they took another (`leave`: their own, or one taken before) keeps its model, parked where it is, under that id in leftMeshes; taking it again
  // (`left`: its id) brings that same model back as the car being driven. One model per car, always: nothing is drawn twice, nothing that is still standing there disappears.
  const leftMeshes = new Map();   // id -> { m, stolen }
  const dimsOf = (m) => ({ len: m.length, wid: m.width, id: m.id, seat: m.seat, driver: m.driver, wheels: wheelContacts(m) });
  const makeStolen = ({ tint, color: given, model: modelId, veh, leave = null, left = null }) => {
    let m = null, st = null;
    if (left && leftMeshes.has(left)) { ({ m, stolen: st } = leftMeshes.get(left)); leftMeshes.delete(left); }
    else {
      const color = /^#[0-9a-fA-F]{6}$/.test(given ?? "") ? given : CAR_COLORS[Math.floor((tint ?? 0) * CAR_COLORS.length) % CAR_COLORS.length];   // (only a real #rrggbb: it is also what the server is told)
      try { m = makeVehicle(modelId || TRAFFIC_CAR, color); } catch { m = makeVehicle(TRAFFIC_CAR, color); }
      m.root.rotation.order = "YXZ"; m.root.visible = false; rigSuspension(m); world.add(m.root); const mm = m; disposers.push(() => { world.remove(mm.root); if (mm.dispose) mm.dispose(); else mm.root.traverse((x) => x.geometry?.dispose?.()); });
      st = { color, veh: veh ?? null };
    }
    if (leave && vehicle && vehicle !== m) { if (vehicle.doors) { vehicle.setDoor(1, 0); vehicle.setDoor(-1, 0); } vehicle.setBrake?.(true); vehicle.root.visible = true; leftMeshes.set(leave, { m: vehicle, stolen }); }   // stays exactly where it stands, doors shut
    vehicle = m; mode = "car"; stolen = st; lastVx = lastVz = lastYaw = lastSpeed = null; steerShown = 0;
    return dimsOf(m);
  };
  let victimAv = null, victimLoading = false, victimK = 1, victimGait = "";
  const standIn = () => { const w = makeWalker("#7f5236", "#2a3550", "#a8946a"); return { root: w.root, play: () => false, has: () => false, setSpeed() {}, update() {}, dispose() {}, walker: w }; };
  const loadVictim = async () => {   // loaded as soon as someone could be robbed, so the driver is there when the door opens
    if (victimAv || victimLoading) return; victimLoading = true; let av = null;
    try { av = await createNpc(npcSpec((Math.random() * 1e6) | 0, { role: "student" })); } catch { av = null; }
    victimLoading = false; if (!alive) { av?.dispose(); return; }
    victimAv = av ?? standIn(); victimAv.root.visible = false; world.add(victimAv.root); disposers.push(() => { world.remove(victimAv.root); victimAv.dispose?.(); });
  };
  const homeParked = () => { const d = vehicle && mode === "car" ? { len: vehicle.length, wid: vehicle.width } : { len: 4.5, wid: 1.85 }; if (o.spawn) return { ...(startPose ?? gateStand(home.site)), ...d }; const a = home.activeSlot; return a ? { x: a.x, z: a.z, hx: a.hx, hz: a.hz, len: a.len, wid: a.wid } : null; };
  // the cars other real players are in, as the flow needs them to offer "Open Car": where each is drawn, which way it points, how fast it goes (the page names the car; the server decides if it can be taken)
  const othersOf = () => traffic.remoteVehicles().filter((q) => q.kind === "car").map((q) => ({ id: "pl" + q.rid, short: q.rid, role: "player", kind: "car", x: q.x, z: q.z, hx: Math.sin(q.h), hz: Math.cos(q.h), len: q.len ?? KINDS.car.len, wid: q.wid ?? KINDS.car.wid, v: q.v, y: 0, tint: 0, color: q.carColor, car: q.car }));
  const flow = createTripFlow({ svc, sim: traffic.sim }, { plan, enterable, makeStolen, others: othersOf, claimPlayerCar: (t) => o.claimPlayerCar?.(t), onPlayerCarTaken: (t) => traffic.hideRemote(t.short), parkedTaken: createTakenStore({ seed: 1 }),   /* parked cars taken stay gone across reloads (for six hours) */ dims: vehicle && mode === "car" ? { len: vehicle.length, wid: vehicle.width, id: vehicle.id, seat: vehicle.seat, driver: vehicle.driver, wheels: wheelContacts(vehicle) } : null, rnd: Math.random, free: !!o.free, spawn: o.spawn ?? null, onArrive: () => o.onArrive?.() ?? true, preload: (to) => (o.preload ? o.preload(to) : preloadRoadNow()), onSkip: (info) => o.onSkip?.(info), onEnter: () => o.onEnter?.(), holdEnter: () => !!o.holdEnter?.(), roam: o.roam ? (home ? home.portal : portalFor(svc, toP)) : null, roamPose: o.roam && !o.spawn ? startPose : null, autoEnter: !!o.autoEnter, otherCar: home ? (x, z) => nearestParkedSlot(home.site, x, z, 3.2, o.home?.activeId ?? null) : undefined, onEnterOther: home && o.onSwitchCar ? (slot, at) => o.onSwitchCar({ id: slot.id, pose: cellsPose(home.site, at), pinned: pinnedVehicles(home.site, o.home.room, o.home.vehicles ?? []) }) : undefined, onParked: home && o.onHomePark ? (p) => { const c = cellsPose(home.site, p); if (inLot(home.site, c)) o.onHomePark(c); } : undefined, drivable: home?.drivable ?? null, parked: home ? homeParked() : (mode === "car" && !plan.driven ? o.parked ?? null : null), onCarLeft: home ? undefined : (pose, info) => o.onCarLeft?.(pose, { ...info, placeId: curTo }), onEnd: (why) => { if (alive) o.onEnd?.(why); }, onNotice: (m) => o.onNotice?.(m) });
  disposers.push(() => flow.dispose()); setBay();
  // ---- empty cars parked at the roadside (lib3d/parkedCars.js) ----
  // The flow says which are near the player (flow.parked): each is drawn as the real car model, with doors, nose the way the traffic beside it flows. The moment one is taken the flow drops it
  // from that list and it is removed here, where the taken car's own model (makeStolen) already stands, in the same place. At most two are built a frame, so walking into a street never stalls.
  const parkedMeshes = new Map(), groundAt = {};
  const dropParked = (id) => { const m = parkedMeshes.get(id); if (!m) return; world.remove(m.root); if (m.dispose) m.dispose(); else m.root.traverse((x) => x.geometry?.dispose?.()); parkedMeshes.delete(id); };
  const updateParked = () => {
    const near = flow.parked; let built = 0;
    if (parkedMeshes.size && (near.length !== parkedMeshes.size || near.some((c) => !parkedMeshes.has(c.id)))) { const want = new Set(near.map((c) => c.id)); for (const id of [...parkedMeshes.keys()]) if (!want.has(id)) dropParked(id); }
    for (const c of near) {
      if (parkedMeshes.has(c.id) || built >= 2) continue; built++;
      const m = makeVehicle(TRAFFIC_CAR, CAR_COLORS[Math.floor(c.tint * CAR_COLORS.length) % CAR_COLORS.length]), h = svc.graph.surfaceAt(c.x, c.z, groundAt).h;
      m.root.rotation.order = "YXZ"; m.root.position.set(c.x, Number.isFinite(h) ? h : 0, c.z); m.root.rotation.y = Math.atan2(c.hx, c.hz); rigSuspension(m); world.add(m.root); parkedMeshes.set(c.id, m);
    }
  };
  disposers.push(() => { for (const id of [...parkedMeshes.keys()]) dropParked(id); });
  const P = flow.person, F = flow.state, WK = flow.walker;
  let camYaw = Math.atan2(-(plan.start.x - (plan.doorIn?.x ?? plan.goal.x)), -(plan.start.z - (plan.doorIn?.z ?? plan.goal.z))), userYaw = 0, userPitch = 0, userAt = -9, time = 0, hornT = 0, lastState = 0, camBack = CAM.walk.back, zoomW = 1, zoomV = 1, leadX = 0, leadZ = 0;
  camPt.x = P.x; camPt.z = P.z; WK.hx = Math.sin(camYaw + Math.PI); WK.hz = Math.cos(camYaw + Math.PI);
  if (flow.own) { camYaw = Math.atan2(flow.own.hx, flow.own.hz) + Math.PI; camPt.x = flow.own.x; camPt.z = flow.own.z; }   // a drive that starts at the wheel: the camera is already behind the car

  // ---- controls: keys (cleared when the window loses focus, so a key never sticks), and dragging the picture to look around ----
  // lib3d/tripkeys.js: keys are told apart by where they are on the keyboard (so W A S D work on any layout), a shortcut such as Cmd+D is never a control, letting go of Cmd drops everything
  // held (a Mac sends no key-up for the others while it is down), and losing focus or hiding the tab clears the lot, so a key can never stay "pressed" and steer the car by itself.
  // lib3d/vehicleInput.js is the one keyboard binding for every vehicle (this map trip, the home compound, the garage): it also drops every key when focus moves into a text box, a context menu opens,
  // or a modal dialog (the Phone, the travel sheet) opens over the game, so a held W never keeps the car accelerating under a screen.
  const vin = attachVehicleKeys(), kb = vin.keys; disposers.push(() => vin.detach());
  // Looking round, zooming and (on a touch screen, while driving) swiping to steer all come through lib3d/tripinput.js: every finger is tracked by its own id on the canvas only, so a finger on
  // the on-screen stick or a button is never also read as a camera drag, a second finger pinches instead of rotating, and the orbit controls are switched off for the whole trip (stage.setManual).
  const inVehNow = () => !!vehicle && ["ride", "drive", "paying"].includes(F.phase);
  // the camera frames the vehicle while you are in it, and eases between the two framings (never a jump): 0 = on foot, 1 = in the vehicle
  let vehMix = flow.own ? 1 : 0, vehH = 0;   // vehH: how high above the ground the camera's world is (your car on the expressway), eased so a ramp is a smooth climb
  // ---- life at home: walking to a piece of furniture and using it (lib3d/homeActivity.js); the page decides what each tap means (o.onHomeTap) and is told how it goes (o.onHomeAct)
  let act = null, homeEnv = null; const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
  if (home && o.homeInterior) {
    const router = createIndoorRouter(home.site, o.home.room, o.home.items ?? [], svc.world), env = homeEnv = { toWorld: (x, z) => home.site.F.toWorld(x, z), dirOf: (x, z) => home.site.dirOf(x, z) };
    act = createHomeActivity({ walker: flow.walker, router, env, room: o.home.room, getItems: () => o.home.items ?? [], height: () => avatar?.height ?? 1.76,
      free: (x, z) => !svc.world.blockedAt(x, z, WALK_R + 0.04) && home.site.insideHouse(x, z) && !!router.route({ x: flow.walker.x, z: flow.walker.z }, { x, z }),
      hooks: { onStart: (sp) => o.onHomeAct?.({ type: "start", id: sp.id, itemId: sp.item?.id, def: sp.def }), onActive: (sp) => o.onHomeAct?.({ type: "active", id: sp.id, itemId: sp.item?.id, def: sp.def }),
        onExitStart: (sp, why) => o.onHomeAct?.({ type: "exit", id: sp.id, itemId: sp.item?.id, def: sp.def, why }), onEnd: (sp, why) => o.onHomeAct?.({ type: "end", id: sp?.id ?? null, itemId: sp?.item?.id, why }) } });
    disposers.push(() => act?.abort());
  }
  const el = stage.renderer.domElement, pointer = attachTripPointer(el, {
    tap: (x, y) => {
      if (!act || !home || F.phase !== "roam") return; const r = el.getBoundingClientRect(); ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1); ray.setFromCamera(ndc, cam);
      const hit = home.pick(ray); o.onHomeTap?.(hit ? { itemId: String(hit.item.id), key: hit.item.key } : { floor: true });
    },
    mode: () => (!alive || F.phase === "inside" ? "none" : "look"),
    look: (dYaw, dPitch) => { if (inVehNow()) userYaw = clamp(userYaw - dYaw, -1.7, 1.7); else camYaw -= dYaw; userPitch = clamp(userPitch + dPitch, PITCH.min, PITCH.max); userAt = time; },
    zoom: (scale) => { if (inVehNow()) zoomV = zoomByPinch(zoomV, scale, "veh"); else zoomW = zoomByPinch(zoomW, scale, "walk"); },
    wheel: (dy) => { if (inVehNow()) zoomV = zoomByWheel(zoomV, dy, "veh"); else zoomW = zoomByWheel(zoomW, dy, "walk"); },
  });
  disposers.push(() => pointer.detach());
  const driving = () => F.phase === "drive";
  // One-shot buttons (the HUD buttons and the E / F keys) are read once and cleared every frame, so a press is never seen twice and never lingers into a later phase.
  const taken = (n) => { const v = !!input[n]; input[n] = false; return v; };
  // The keys steer through lib3d/keysteer.js: a key moves the steering towards full lock at a limited rate and lets it back to straight, like a wheel, instead of throwing it to full lock.
  const vreader = createVehicleReader({ vin, input });   // keys + on-screen controls -> what the vehicle is asked (lib3d/vehicleInput.js): eased key steering, zero under a dialog, cleared when you leave the vehicle
  let hornNow = false;
  const read = (dt = 0) => {
    const vr = vreader.read(driving(), dt), kk = vr.kk, drive = vr.drive, afoot = F.phase === "afoot", act = vin.take("act"), exitBtn = taken("exit"), enterBtn = taken("enter"), closeBtn = taken("close"), flyBtn = taken("fly"), flyKey = vin.take("fly"), jackBtn = taken("jack"), openBtn = taken("openCar"), doorBtn = taken("door"), goInBtn = taken("goin"), stopBtn = taken("stop"), skipBtn = taken("skip"), atDoor = F.phase === "door";
    hornNow = vr.horn;
    const open = openBtn || act ? F.openCar ?? "" : "", onFoot = onFootPhase(F.phase);   // Open Car (the button, or E / F): exactly one way in, as lib3d/openCar.js chose it
    return { fwd: Math.max(kk.up, input.jy > 0 ? input.jy : 0), back: Math.max(kk.down, input.jy < 0 ? -input.jy : 0), right: Math.max(kk.right, input.jx > 0 ? input.jx : 0) - Math.max(kk.left, input.jx < 0 ? -input.jx : 0), run: !!kk.run || !!input.run,
      gas: vr.gas, brake: vr.brake, steer: vr.steer, fly: drive && (flyBtn || flyKey), climb: vr.climb,
      jack: onFoot && (jackBtn || open === "jack"),
      exit: drive && (exitBtn || act), enter: (afoot || F.phase === "roam") && (enterBtn || open === "enter" || open === "enterOther"), close: afoot && (closeBtn || (act && !open && F.canClose)),
      door: atDoor && (doorBtn || (act && F.door === "closed")), goIn: atDoor && (goInBtn || (act && F.door === "open")), stop: stopBtn, skip: F.phase === "ride" && skipBtn };   // Open Door / Go in / stop the automatic walk: the buttons, and E or F for the door
  };

  // ---- drawing what the journey says ----
  let gait = "", lastPhase = "", posed = false;
  // Your saved look changed while you are travelling (Settings): swap the body, keep everything else. Only the newest request counts.
  let selfTicket = 0, selfKey = lookKey(o.look, o.gender);
  const setLook = async (look, gender) => {
    const k = lookKey(look, gender); if (k === selfKey) return; selfKey = k; const mine = ++selfTicket;
    try { const av = await createAvatar(look, gender); if (!alive || mine !== selfTicket) { av.dispose(); return; } world.remove(avatar.root); avatar.dispose(); avatar = av; world.add(av.root); gait = ""; } catch { /* the old body stays */ }
  };
  const yawOf2 = (hx, hz) => Math.atan2(hx, hz);
  let wasDown = false;
  function drawPerson(dt) {
    // struck by a vehicle: thrown, sliding, lying, getting up (lib3d/impact.js). The body is the same character, rotated about its centre of mass.
    if (WK.tumble) { wasDown = true; avatar.root.visible = true; drawTumble(avatar.root, WK.tumble, 0.1); if (gait !== "idle") { gait = "idle"; avatar.play("idle"); avatar.setSpeed?.(1); } return; }
    if (wasDown) { wasDown = false; endTumble(avatar.root, yawOf2(P.hx, P.hz)); }
    // doing something at home: the controller says where the body is (on the bed, at the cooker...) and which clip plays
    const ap = act?.pose();
    if (ap) {
      posed = true; avatar.root.visible = true; avatar.root.rotation.order = "YXZ"; avatar.root.position.set(ap.x, 0.1 + ap.lift, ap.z); avatar.root.rotation.set(-ap.th, ap.yaw, 0);
      const want = ap.clip ?? "idle", key = "act:" + want; if (gait !== key) { gait = key; if (!(avatar.has?.(want) && avatar.play(want))) avatar.play("idle"); avatar.setSpeed?.(1); } return;
    }
    if (posed) { posed = false; avatar.root.rotation.order = "XYZ"; avatar.root.rotation.x = 0; gait = ""; }
    const veh = flow.vehicle, doors = !!vehicle?.doors, sk = doors ? F.seatK ?? 0 : P.seated && veh ? 1 : 0, sp = WK.speed, vehYaw = veh ? veh.yaw ?? veh.ang ?? yawOf2(veh.hx, veh.hz) : 0, onFootYaw = yawOf2(P.hx, P.hz);
    // hidden only while sitting inside a closed car (its glass is dark); visible the whole time the door is open and while stepping in or out
    const inside = sk >= 0.98 && !vehicle?.open && !(doors && F.vehDoorK > 0.03) && ["ride", "drive", "paying"].includes(F.phase);
    avatar.root.visible = P.visible && !inside;
    const seat = P.seat ?? seatOf(plan.kind), k = smoothK(sk);   // a trek (on foot) has no vehicle kind: nobody sits, so the seat only has to exist (it used to throw every frame, which stopped the camera and the picture)
    const rd = flow.own?.road, tilt = rd ? seat.z * Math.sin(rd.pitch) + seat.x * Math.sin(rd.roll) : 0, lean = flow.own ? seat.z * Math.sin(-(flow.own.pitch ?? 0)) + seat.x * Math.sin(flow.own.roll ?? 0) : 0;   // the seat rises with the road's tilt and the body's lean
    avatar.root.position.set(P.x, 0.1 + ((flow.own?.h ?? 0) + tilt + lean) * k + (seat.y - 0.55) * k, P.z); avatar.root.rotation.y = onFootYaw + angDiff(onFootYaw, vehYaw) * k;
    if (F.phase === "jack") { if (gait !== "jackReach") { gait = "jackReach"; if (!(avatar.has?.("jackReach") && avatar.play("jackReach"))) avatar.play("idle"); avatar.setSpeed?.(1); } return; }   // reaching in for the driver (the clip exists only if the character has it: lib3d/avatar/jackClips.js)
    if (sk >= 0.5) { if (gait !== "sit") { gait = "sit"; if (!(avatar.has?.("sit") && avatar.play("sit"))) avatar.play("idle"); avatar.setSpeed?.(1); } }
    else {
      // the gait matches the speed: standing, a walk, or a run, played at the pace the feet really cover
      // with a margin each way, so slowing to a stop against a wall or a doorway never flickers between idle and walk, nor walk and run
      const want = gait === "idle" ? (sp > 0.28 ? "walk" : "idle") : gait === "walk" ? (sp < 0.12 ? "idle" : sp > (homeNow ? 2.5 : 3.5) ? "run" : "walk") : (sp < 0.12 ? "idle" : sp < (homeNow ? 2.1 : 2.9) ? "walk" : "run");
      if (want !== gait) { gait = want; if (!(avatar.has?.(want) && avatar.play(want))) avatar.play(want === "idle" ? "idle" : "walk"); }
      if (want !== "idle") avatar.setSpeed?.(Math.max(0.6, Math.min(3, sp / (want === "walk" ? 1.4 : homeNow ? 2.6 : 3.6)))); else avatar.setSpeed?.(1);
      if (avatar.walker) avatar.walker.pose((avatar.walker._p = (avatar.walker._p ?? 0) + sp * dt * 2.4), Math.min(1, sp / 1.2));
    }
  }
  function drawVictim(dt) {
    const V = flow.victim; if (F.canJack || F.phase === "jackwalk") loadVictim();
    if (!V || !victimAv) { if (victimAv?.root.visible) { victimAv.root.visible = false; victimGait = ""; victimK = 1; } if (V && !victimAv) loadVictim(); return; }
    const own = flow.own, seat = own ? (own.seat ?? vehicle?.driver ?? KINDS.car.driver) : KINDS.car.driver, want = V.seated ? 1 : 0; victimK += (want - victimK) * Math.min(1, dt * 7);
    const rd = own?.road, tilt = rd ? seat.z * Math.sin(rd.pitch) + seat.x * Math.sin(rd.roll) : 0;
    victimAv.root.visible = true; victimAv.root.position.set(V.x, 0.1 + ((own?.h ?? 0) + tilt) * victimK + (seat.y - 0.55) * victimK, V.z); victimAv.root.rotation.y = yawOf2(V.hx, V.hz);
    // seated: startled, hands up on the wheel; out of the seat: hands up; then he runs. Each falls back to a plain pose if the character has no such clip.
    const g = V.seated ? "sit" : V.gait, fb = V.seated ? "idle" : g === "run" ? "walk" : "idle";
    if (g !== victimGait) { victimGait = g; if (!(victimAv.has?.(g) && victimAv.play(g))) { if (!(victimAv.has?.(fb) && victimAv.play(fb))) victimAv.play?.("idle"); } }
    if (g === "run") victimAv.setSpeed?.(Math.max(0.8, Math.min(2.2, V.speed / 3.4))); else victimAv.setSpeed?.(1);
    if (victimAv.walker) victimAv.walker.pose((victimAv.walker._p = (victimAv.walker._p ?? 0) + V.speed * dt * 2.4), Math.min(1, V.speed / 1.2));
  }
  let fanK = 0, lastVx = null, lastVz = null, lastYaw = null, lastSpeed = null, steerShown = 0;
  vehicle?.root && (vehicle.root.rotation.order = "YXZ");
  function drawVehicle(dt) {
    if (!vehicle) return; const v = flow.vehicle; vehicle.root.visible = !!v && !(flow.hero?.done) && !F.carLost;
    if (!v) return;
    const own = !!flow.own, yaw = own ? v.ang : v.yaw ?? yawOf2(v.hx, v.hz), moved = lastVx == null ? 0 : Math.hypot(v.x - lastVx, v.z - lastVz); lastVx = v.x; lastVz = v.z;
    const road = own ? v.road : null;
    // the root carries the RIDE (it puts the tyres on the road: height, pitch and roll from the wheels' contacts, lib3d/vehiclepose.js); the body leans on its own, about the tyres' ground level (lib3d/suspension.js)
    vehicle.root.position.set(v.x, ROAD_TOP + (road ? road.y : 0), v.z); vehicle.root.rotation.set(...poseRotation(yaw, road ? road.pitch : 0, road ? road.roll : 0));   // one pose for every vehicle, on the road or in the air (lib3d/heading.js)
    if (own && vehicle.flight) { const want = flow.state?.airborne ? 1 : 0; fanK += Math.max(-dt / 1.2, Math.min(dt / 1.4, want - fanK)); vehicle.flight.deploy(fanK); vehicle.flight.spin(dt, flow.state?.fanSpin ?? 0); }   // the lift fans fold out for flight and away again after landing
    if (own) leanBody(vehicle, v.pitch ?? 0, v.roll ?? 0); // the front wheels: your own car shows its steering; every other vehicle steers by how fast it is turning (the bicycle model, from its heading change)
    let steer = 0, braking = false;
    if (own) { steer = v.steer; braking = (v.brk ?? 0) > 0.08 || (v.reversing && Math.abs(v.v) < 0.5); }
    else { const dy = lastYaw == null || dt <= 0 ? 0 : angDiff(lastYaw, yaw) / dt, sp = Math.abs(v.v ?? 0); steer = sp > 0.4 ? Math.max(-0.6, Math.min(0.6, Math.atan((vehicle.wheelbase ?? 2.7) * dy / sp))) : 0; braking = lastSpeed != null && dt > 0 && (sp - lastSpeed) / dt < -0.9 || sp < 0.15; steerShown += (steer - steerShown) * Math.min(1, dt * 8); steer = steerShown; lastSpeed = sp; }
    lastYaw = yaw; vehicle.setBrake?.(braking);
    { const sig = own ? 0 : flow.signal(); vehicle.setIndicator?.(sig, sig !== 0 && Math.floor(time * 3) % 2 === 0); }   // the indicator flashes about 1.5 times a second while the driver signals (a turn ahead, or pulling in at the kerb)
    rollWheels(vehicle, (v.v >= 0 ? 1 : -1) * moved, steer);
    // the doors: the one in use swings by how open it is, the other stays shut
    if (vehicle.doors) { const side = F.vehDoorSide ?? -1; vehicle.setDoor(side, F.vehDoorK ?? 0); vehicle.setDoor(-side, 0); }
  }

  // ---- camera: follows the person, or the vehicle while you ride in it; never ends up inside a wall; every smoothing step depends on elapsed time, not on frames ----
  function follow(dt) {
    const inVeh = inVehNow(), v = flow.vehicle, sp = Math.abs(F.speed ?? 0);
    // the framing eases between "on foot" and "in the vehicle" (about half a second), so getting in or out never makes the camera jump
    vehMix = ease(vehMix, inVeh && v ? 1 : 0, 2.6, dt); const m = vehMix, tgt = v ? { x: lerp(P.x, v.x, m), z: lerp(P.z, v.z, m) } : P;
    const headYaw = v ? yawOf2(v.hx, v.hz) + Math.PI : camYaw; // camera yaw: the direction from the target back to the camera
    if (inVeh && v) camYaw = followYaw(camYaw, headYaw, sp, dt, F.phase === "ride");   // behind the car, following its turns a moment late rather than snapping with them (tripcam.js: always the short way round, never wound up)
    else if (["alight", "exit", "door", "enter", "leave", "intro", "board", "approach", "reenter"].includes(F.phase) && WK.mode !== "manual" && !pointer.active) { const want = yawOf2(P.hx, P.hz) + Math.PI, d = angDiff(camYaw, want); camYaw += d * (1 - Math.exp(-dt * 1.6)); }
    // in a vehicle, looking round springs back to the road ahead; on foot the view stays exactly where the player put it (it never swings by itself while they steer)
    if (inVeh && !pointer.active && time - userAt > 1.2) { userYaw *= Math.exp(-dt * 2.2); userPitch *= Math.exp(-dt * 1.4); }
    if (!inVeh) userYaw *= Math.exp(-dt * 6);
    const fw = frame({ inVeh: false, speed: 0, zoom: zoomW, pitch: userPitch }), fv = frame({ inVeh: true, speed: sp, zoom: zoomV, pitch: userPitch }), fr = { back: lerp(fw.back, fv.back, m), height: lerp(fw.height, fv.height, m), aim: lerp(fw.aim, fv.aim, m), fov: lerp(fw.fov, fv.fov, m) };
    // inside the house the camera comes closer and higher (and back to the street framing as you step out, eased: never a cut), sized to the house so a small room is not all wall
    indoorCam = ease(indoorCam, homeNow && !inVeh ? 1 : 0, 2.2, dt);
    // indoors: a steady three-quarter view over the player's shoulder, the same distance in every room. Walls in the way are cut down (lib3d/homeCompound.js), so the camera is never pushed in.
    if (indoorCam > 0.001) { const back = 4.6 * zoomW * (cam.aspect < 0.9 ? 1.3 : 1); fr.back = lerp(fr.back, back, indoorCam); fr.height = lerp(fr.height, 1 + back * clamp(0.78 + userPitch, 0.45, 1.5), indoorCam); fr.aim = lerp(fr.aim, 1, indoorCam); fr.fov = lerp(fr.fov, 46, indoorCam); }
    const cut = homeView === "cutaway" && !!home && !inVeh; if (cut) { fr.back = Math.min(fr.back, 4.5); fr.height = Math.max(fr.height, 12); fr.aim = 0.4; }   // the house seen from above, roof off: the whole inside in view
    const yaw = camYaw + userYaw, bx = Math.sin(yaw), bz = Math.cos(yaw);
    camPt.x = tgt.x; camPt.z = tgt.z;
    // a wall between the person and the camera (centre and either side, so corners too) pulls the camera in at once; it eases back out when the wall is gone
    vehH = ease(vehH, v && flow.own ? (v.h ?? 0) * m : 0, 5, dt);
    const wantBack = clearBack(vehH > 2.5 || cut || (homeNow && !inVeh) ? null : svc.world, tgt.x, tgt.z, bx, bz, fr.back, 0.7, homeNow ? 0.28 : 0.5);
    camBack = homeNow && !inVeh ? (wantBack < camBack ? ease(camBack, wantBack, 7, dt) : ease(camBack, wantBack, 1.8, dt)) : followBack(camBack, wantBack, dt);   // indoors a wall pulls the camera in smoothly (and a doorway's jambs never make it flutter); it eases out slowly   // high on the deck the walls below are not in the camera's way
    const hgt = fr.height * (0.7 + 0.3 * Math.min(1, camBack / fr.back)), cx = tgt.x + bx * camBack, cz = tgt.z + bz * camBack, k = 1 - Math.exp(-dt * (time < 1.4 ? 3.2 : 12)), ky = 1 - Math.exp(-dt * (time < 1.4 ? 3.2 : 7));
    cam.position.x += (cx * S - cam.position.x) * k; cam.position.z += (cz * S - cam.position.z) * k; cam.position.y += ((hgt + vehH) * S - cam.position.y) * ky;
    // look a little ahead of a walking person, so where they are going stays in view; smoothed so a change of direction never snaps the view
    const leadWant = !inVeh && !homeNow && WK.speed > 0.3 ? Math.min(CAM.walk.lead, WK.speed * 0.8) : 0; leadX = ease(leadX, P.hx * leadWant, 2.5, dt); leadZ = ease(leadZ, P.hz * leadWant, 2.5, dt);
    const ahead = m * Math.min(10, sp * 0.1); ctl.target.set((tgt.x + leadX - bx * ahead) * S, (fr.aim + vehH) * S, (tgt.z + leadZ - bz * ahead) * S); cam.lookAt(ctl.target);
    if (Math.abs(cam.fov - fr.fov) > 0.05) { cam.fov += (fr.fov - cam.fov) * (1 - Math.exp(-dt * 4)); cam.updateProjectionMatrix(); }
  }

  /** For the driver: which way the road to the destination goes, as an angle from straight ahead (positive = to the right), about 22 m along the guide. */
  function turnTo() {
    const v = flow.own; if (!v || !gd?.pts?.length) return null; let acc = 0, tx = gd.pts.at(-1)[0], tz = gd.pts.at(-1)[1];
    for (let i = 1; i < gd.pts.length; i++) { acc += Math.hypot(gd.pts[i][0] - gd.pts[i - 1][0], gd.pts[i][1] - gd.pts[i - 1][1]); if (acc >= 22) { tx = gd.pts[i][0]; tz = gd.pts[i][1]; break; } }
    const dx = tx - v.x, dz = tz - v.z, l = Math.hypot(dx, dz) || 1; return Math.atan2((dx * -v.hz + dz * v.hx) / l, (dx * v.hx + dz * v.hz) / l);
  }
  // what the destination tags need to know: where the traveller is, where the camera is, and whether a building hides a tag
  const heights = new Map(data.buildings.map((b) => [b.id, campus.drawnHeight?.(b) ?? b.h * EX])), camM = { x: 0, y: 0, z: 0 };
  /** Sends the trip to another place (a tapped name tag). Nothing changes unless it works: { ok: true } or { ok: false, reason, text }. */
  function retarget(toId) {
    if (!alive) return { ok: false, reason: "phase", text: RETARGET_WHY.phase };
    if (toId === curTo) return { ok: false, reason: "same", text: RETARGET_WHY.same };
    const toP2 = resolvePlace(data, toId); if (!toP2) return { ok: false, reason: "nopos", text: RETARGET_WHY.nopos };
    const at = F.phase === "drive" && flow.vehicle ? flow.vehicle : P, r = planRetarget(svc, flow.plan, { at: { x: at.x, z: at.z }, to: toP2 }); if (!r.ok) return { ok: false, reason: r.reason, text: RETARGET_WHY[r.reason] };
    const en = o.isEnterable ? !!o.isEnterable(toId) : true, res = flow.retarget(r.plan, en); if (!res.ok) return res;
    plan = flow.plan; B = plan.B; curTo = toId; enterable = en; epoch++;
    guide = createGuide({ nav: svc.nav, graph: svc.graph, plan }); rbRev = -1; gd = guide.update(0, { phase: F.phase, x: at.x, z: at.z, goal: flow.approachDoor });   // a new trip's guide: nothing of the old route is kept
    beam.position.set(B.front.x, 35, B.front.z); ring.position.set(B.front.x, 0.25, B.front.z); setDoor(); setBay(); syncThere([]);
    if (o.pollPeople) { const e = epoch; Promise.resolve(o.pollPeople()).then((l) => { if (alive && e === epoch && Array.isArray(l)) syncThere(l); }).catch(() => {}); }   // who is at the new door, in the background
    return { ok: true };
  }

  const off = stage.onFrame((tm, dt0) => {
    if (!alive) return; const dt = Math.min(dt0, 0.1); time += dt;
    // what the person is asking for: a direction in the world from the stick / keys and where the camera looks (the same for walking and for steering the car)
    const inp = read(dt), viewYaw = camYaw + (inVehNow() ? userYaw : 0), f = { x: Math.sin(viewYaw + Math.PI), z: Math.cos(viewYaw + Math.PI) }, // the stick is relative to the view the player SEES
       r = { x: -f.z, z: f.x }, ax = (inp.fwd - inp.back) * f.x + inp.right * r.x, az = (inp.fwd - inp.back) * f.z + inp.right * r.z, m = Math.min(1, Math.hypot(ax, az));
    updateParked();
    traffic.update(dt);
    let ax2 = ax, az2 = az, m2 = m;
    if (act) { // the person is walking to, or doing, something at home: steering ignores the stick unless it is a real push (which gets them up / stops the walk), and a sleeper is only woken by the page
      const own = act.update(dt), sleeper = act.state?.def?.server === "sleep" && act.state.stage !== "walk";
      if (m > 0.3 && act.busy && !sleeper) act.stop(); if (own) { ax2 = az2 = 0; m2 = 0; } }
    // a vehicle hit somebody (an NPC, you, another player): the sound by how hard, and the page told (o.onHit), for a message or a log
    for (const ev of traffic.sim.takeEvents()) { if (Math.hypot(ev.x - camPt.x, ev.z - camPt.z) < 70) playSound(ev.kind === "launch" ? "crash" : ev.kind === "knockdown" ? "thump" : "bump"); try { o.onHit?.(ev); } catch { /* the page's handler must never stop the trip */ } }
    if (inp.stop) flow.stopAuto(); if (inp.door) flow.pressDoor(); if (inp.goIn) flow.enterNow();
    home?.update(dt, flow.walker.x, flow.walker.z, cam.position);
    // indoors the camera exposes for a room, not for open sky. The sky rig only rewrites exposure when the clock moves, so remember its value.
    if (home) { const r = stage.renderer; if (r.toneMappingExposure !== exposureSet) exposureSky = r.toneMappingExposure; r.toneMappingExposure = exposureSet = exposureSky * home.exposureK; }
    homeNow = !!(o.homeInterior && home?.inside); flow.walker.indoor = homeNow; home?.setPrivate?.(!!act?.state?.private && act.state.stage !== "walk");
    flow.update(dt, { dx: ax2, dz: az2, mag: m2, run: inp.run, gas: inp.gas, brake: inp.brake, steer: inp.steer, exit: inp.exit, enter: inp.enter, close: inp.close, jack: inp.jack, fly: inp.fly, climb: inp.climb, skip: inp.skip });   // (jack: Open Car on a car that is not yours. It was read above and never handed on, so the button did nothing)
    lastPhase = F.phase;
    // sound: where the listener is and which way the view faces, what you are riding or driving, who is near. The horn is the held HUD button / H key (input.horn).
    { const vv = inVehNow() ? flow.vehicle : null, who = vv ?? P, sp = vv ? (vv.v ?? 0) : WK.speed, hx = who.hx ?? 0, hz = who.hz ?? 1, horn = hornNow;
      const indoorsNow = !!(o.homeInterior && home?.inside), moved = Math.hypot(who.x - sndPrev.x, who.z - sndPrev.z); sndPrev.x = who.x; sndPrev.z = who.z;   // where the listener REALLY is: inside the walls of the house, from the position, not from the page or the route
      if (audio) audio.update(dt, { indoors: indoorsNow, moved, run: !!inp.run, floor: indoorsNow ? stepSoundAt(o.home.room, o.home.items, ...home.site.toCell(who.x, who.z)) : null, actId: indoorsNow && act?.state?.stage === "active" ? act.state.id : null, phase: F.phase, mode, carId: vehicle?.id ?? o.car ?? null, ego: flow.vehicle ?? null, own: flow.own ?? null, pos: { x: who.x, z: who.z, vx: hx * sp, vz: hz * sp }, fwd: f, horn, onDeck: ((flow.own ? flow.own.h : flow.vehicle?.y) ?? 0) > 2, sim: traffic.sim.vehicles, peds: traffic.sim.peds, remote: traffic.remoteVehicles });
      else if (horn && !hornWas) playSound("horn");   // no trip sound (it failed to load): the old single beep
      hornWas = horn; }
    drawPerson(dt); drawVehicle(dt); drawVictim(dt); door?.open(F.doorK, F.hinge); bay.visible = driving() && !!plan.drop && !flow.free; if (bay.visible) bay.scale.set(1, 1, 1 + Math.sin(time * 3) * 0.02);
    beam.visible = ring.visible = !flow.free; if (door) door.group.visible = !flow.free;   // a free drive has no destination to point at
    beam.material.opacity = 0.2 + Math.sin(time * 3) * 0.08; ring.scale.setScalar(1 + Math.sin(time * 3) * 0.08); hornT = Math.max(0, hornT - dt);
    avatar.update?.(time, dt); victimAv?.update?.(time, dt); follow(dt); tags.update();
    // the route, from where the traveller is NOW (the vehicle while riding in it, the person otherwise) to where they are going
    const pos = inVehNow() && flow.vehicle ? flow.vehicle : P, hero = flow.hero;
    gd = guide.update(dt, { phase: F.phase, x: pos.x, z: pos.z, goal: flow.approachDoor, ride: hero && ["board", "ride"].includes(F.phase) ? { s: hero.s, path: hero.route?.path } : null });
    if (gd.show && !flow.free) { rb.mesh.visible = true; if (gd.rev !== rbRev || time - rbAt > (gd.kind === "drive" ? 0.12 : 0.2)) { rbRev = gd.rev; rbAt = time; rb.set(gd.pts, gd.s, gd.kind === "walk" ? 1.3 : 2.4, gd.kind === "walk" ? "#4aa8ff" : "#2fe38a"); } rb.tex.offset.y -= dt * 1.6; } else rb.mesh.visible = false;
    const live = { x: pos.x, z: pos.z, hx: pos.hx, hz: pos.hz, route: { pts: gd.pts, len: gd.len }, mode: gd.kind === "walk" ? "trek" : "drive", dest: { x: B.front.x, z: B.front.z } }, mini = o.miniCanvas?.(), prev = o.previewCanvas?.();
    if (mini) drawMini(mini, base, live); if (prev) drawPreview(prev, base, live);
    if (time - lastState > 0.1) { lastState = time; o.onState?.({ phase: F.phase, mode, auto, free: flow.free, eta: flow.free ? null : F.eta, left: flow.free ? null : F.eta, remain: Math.round(flow.remainMetres()), speed: Math.round(Math.abs(F.speed ?? 0) * 3.6), canHorn: mode === "car" && F.phase === "drive", ownCar: mode === "car" && !plan.driven, canExit: !!F.canExit, exiting: !!F.exiting, canFly: !!F.canFly, airborne: !!F.airborne, alt: F.alt ?? 0, canEnter: !!F.canEnter, canClose: !!F.canClose, canJack: !!F.canJack, jackSide: F.jackSide ?? 0, canEnterOther: !!F.canEnterOther, openCar: F.openCar ?? "", openSide: F.openSide ?? 0, jackStage: F.jackStage ?? "", steerAngle: flow.own ? flow.own.steer : 0, gear: flow.own ? (flow.own.reversing || flow.own.v < -0.05 ? "R" : "D") : "", estimate: plan.secs, notice: F.notice, routeKind: gd.kind, routeLen: Math.round(gd.len), settling: F.pay === "pending" && ["door", "enter"].includes(F.phase), walking: F.phase === "approach" && WK.mode, autoWalk: WK.mode === "auto", parts: plan.parts,
        act: act?.state ? { id: act.state.id, stage: act.state.stage, left: Math.ceil(act.state.left), private: act.state.private, sleep: act.state.def?.server === "sleep" } : null, indoors: !!home?.inside, door: F.door, hasDoor: !!(B.building && enterable), canOpen: !!F.canOpen, canGoIn: !!F.canGoIn, auto: !!F.auto, skipReady: !!F.skipReady, skipFade: F.skipFade ?? 0, to: curTo, turn: F.phase === "drive" && !flow.free ? turnTo() : null }); }
  });

  const api = {
    traffic, get plan() { return plan; }, get to() { return curTo; }, retarget, setLook,
    tagView: () => { camM.x = cam.position.x / S; camM.y = cam.position.y / S; camM.z = cam.position.z / S; return { me: { x: P.x, z: P.z }, cam: camM, occluded: (it) => sightBlocked(svc.world, heights, camM, it, it.bid) }; }, setTravellers: (l) => traffic.setTravellers(l), loseCar: (i) => flow.loseCar(i), pos: () => { const inV = !!flow.vehicle && ["ride", "drive", "paying"].includes(F.phase), p = inV ? flow.vehicle : P; return { x: p.x, z: p.z, h: Math.atan2(p.hx, p.hz), mode: inV ? mode : "trek", veh: inV && stolen ? (stolen.veh ?? "npc:" + stolen.color) : "" }; }, route: () => gd, cancel: () => flow.cancel(),
    /** Walk out of the building the trip went into, through its own door onto its own exit spot (lib3d/buildingPortals.js); the world, traffic and trip carry on. { ok } or { ok: false, reason } */
    exitBuilding() { if (!alive) return { ok: false, reason: "phase" }; const pl = resolvePlace(data, curTo); return flow.exitBuilding(pl ? portalFor(svc, pl) : null); },
    /** The home's view: "chase" (third person) or "cutaway" (from above, roof off). Only for a trip that has a home compound. */
    setHomeView(v) { homeView = v === "cutaway" ? "cutaway" : "chase"; home?.setView(homeView); return homeView; }, get homeView() { return homeView; }, get insideHome() { return !!home?.inside; },
    /** Start a home activity (lib/homeActivities.js) on the tapped piece. { ok } or { ok: false, why } */
    startActivity(id, { itemId = null } = {}) {
      if (!act || !alive) return { ok: false, why: "You can only do that at home." }; if (F.phase !== "roam") return { ok: false, why: "Not right now." }; if (!home.inside) return { ok: false, why: "Go inside first." };
      const item = itemId != null ? (o.home.items ?? []).find((i) => String(i.id) === String(itemId)) ?? null : null; return act.start(id, { item });
    },
    /** The page opened while the player is already asleep (the server says so): lie in that bed at once. */
    resumeActivity(id, { itemId = null } = {}) {
      if (!act || !alive || act.busy) return false; const item = itemId != null ? (o.home.items ?? []).find((i) => String(i.id) === String(itemId)) ?? null : null;
      const spot = chooseSpot(id, { items: o.home.items ?? [], room: o.home.room, from: { x: flow.walker.x, z: flow.walker.z }, env: homeEnv, item, free: () => true }); return !!spot && !spot.why && act.resume(id, spot);
    },
    /** Stop what is being done: walking there stops, otherwise the person gets up. */
    stopActivity(why = "cancel") { return !!act?.stop(why); }, get activity() { return act?.state ?? null; },
    get phase() { return F.phase; },
    horn() { if (hornT > 0) return; hornT = 0.4; o.onHorn?.(); },
    dispose() { if (!alive) return; alive = false; off?.(); for (const d of disposers.reverse()) { try { d(); } catch { /* clean up as much as possible */ } } /* the map may already be torn down (the player tapped Home mid-drive): put the shared scene back as far as it still exists, and never throw */
      const safe = (f) => { try { f(); } catch { /* the stage or campus is already disposed */ } };
      safe(() => stage.scene.remove(world)); safe(() => stage.setManual(false)); safe(() => campus.setTripMode(false));
      safe(() => { cam.near = saved.near; cam.fov = saved.fov; cam.updateProjectionMatrix(); });
      safe(() => { Object.assign(light.sun.shadow.camera, { left: saved.shadow.l, right: saved.shadow.r, top: saved.shadow.t, bottom: saved.shadow.b }); light.sun.shadow.camera.updateProjectionMatrix(); }); },
  };
  return api;
}