// components/CampusMap.js
"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ICON_OF } from "../lib3d/landmarks.js";
import { loadCampusData, loadCampusLook, placeMeta } from "../lib3d/campusData.js";
import { Icon } from "./Icon";
import OccupancyBadge from "./OccupancyBadge";
import { occupancy } from "@/lib/occupancyClient";
import { playSound } from "@/lib/sound";
import { call } from "@/lib/client";
import { selectTags } from "../lib3d/destinations.js";
import { createTripSync, poseFrom } from "@/lib/tripSync";
import { useGame } from "@/lib/gameStore";
import { lookKey } from "@/lib/look.js";
import { skyAt, minuteAt, overrideMinute, toCss } from "../lib3d/daylight.js";
import { serverTime } from "@/lib/serverClock";

const HOME_VIEW = { x: 0, z: 8, dist: 210, az: 0.7, pol: 0.95 };
// campusReal.js anchors a label ROOF_LIFT scene units (12 m) over the roof: right for the overview map, where the tag must clear the roof from far away. On a trip the camera is at street
// level, so the tag drops to TRIP_GAP (2.5 m) over the roof and sits directly on its building where the player can read it at a glance.
const ROOF_LIFT = 1.2, TRIP_GAP = 0.25;
const labelWidth = (name, tier) => Math.min(190, name.length * (tier === 1 ? 7.4 : 6.4) + 26);

/**
 * The 3D OAU campus, drawn from real footprints and roads (see lib3d/campusReal.js).
 * interactive=false gives a still backdrop (landing page); add zoomOnly to let people zoom it (wheel, pinch, + / - buttons) without rotating or
 * panning. autoRotate is off unless asked for. Every named building carries a label above its roof;
 * labels are real buttons. They thin out with distance and never overlap, and the "Labels" button hides them all.
 */
export default function CampusMap({ youId = null, trip = null, tripInput = null, getMini = null, getPreview = null, onTripState, onTripArrive, onTripEnter, onTripEnd, onTripNotice, onTripRetarget, tripGuard, tripHoldEnter, tripExit, tripApi, onTripReady, onReady, interactive = true, zoomOnly = false, pins = true, autoRotate = false, selectedId = null, onSelect, billboards = null, className = "", style, view = HOME_VIEW, board = false }) {
  const box = useRef(null), api = useRef(null), noFly = useRef(false), sel = useRef(selectedId), cb = useRef(onSelect), [mounts, setMounts] = useState([]), [failed, setFailed] = useState(false), [labels, setLabels] = useState(true), [look, setLook] = useState(false), [hint, setHint] = useState(interactive);
  sel.current = selectedId; cb.current = onSelect;
  const readyCb = useRef(onReady); readyCb.current = onReady;   // told once the map is drawn and can take a trip
  const tripCb = useRef({}); tripCb.current = { onTripState, onTripArrive, onTripEnter, onTripEnd, onTripNotice, onTripRetarget, tripGuard, tripHoldEnter, onTripReady, getMini, getPreview, tripInput }; const tripRef = useRef(null);
  const canZoom = interactive || zoomOnly, hold = () => { noFly.current = true; setTimeout(() => { noFly.current = false; }, 400); }; // a tap on the map shouldn't re-centre it

  useEffect(() => {
    let alive = true, stage = null, campus = null, lab = null, ro = null, off = [];
    if (box.current) box.current.style.background = toCss(skyAt(overrideMinute() ?? minuteAt(serverTime())).sky); // until the 3D scene draws, show the sky it will start with (not the daytime blue at night)
    (async () => {
      try {
        const [{ createStage }, { buildRealCampus, addRealLighting, S: SC }, { CSS2DRenderer, CSS2DObject }, data, look] = await Promise.all([import("../lib3d/stage.js"), import("../lib3d/campusReal.js"), import("three/addons/renderers/CSS2DRenderer.js"), loadCampusData(), loadCampusLook()]);
        if (!alive || !box.current) return;
        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches, host = box.current.querySelector("[data-canvas]");
        stage = createStage(host, { fov: 42, far: 1800, controls: { maxPolarAngle: 1.38, minPolarAngle: interactive ? 0.08 : 0.35, minDistance: interactive ? 6 : 50, maxDistance: interactive ? 520 : 360, enablePan: interactive, enableRotate: interactive, enableZoom: canZoom, autoRotate: autoRotate && !reduce, autoRotateSpeed: 0.45, screenSpacePanning: false, zoomToCursor: interactive } });
        const light = addRealLighting(stage.scene, { renderer: stage.renderer }); campus = buildRealCampus(data, placeMeta(data), look); stage.scene.add(campus.root);
        if (board) campus.setBoard(true);
        off.push(light.rig.onNight((n) => campus.setNight(n))); // lit windows and street lights follow the sky
        // the roads get their proper shape (lanes, pavements, markings) as soon as the road graph has loaded; the map is usable before then
        import("../lib3d/worldsvc.js").then((m) => m.peekServices(data) ?? m.loadServices(data)).then((svc) => { if (alive && campus) campus.setRoadGraph(svc.graph); }).catch((e) => console.warn("road graph unavailable, drawing the plain roads", e));
        stage.onFrame((t, dt) => { campus.update(t, dt); light.follow(stage.controls.target); light.update(dt); });
        const { x, z, dist, az, pol } = view; stage.controls.target.set(x, 0, z); stage.camera.position.set(x + Math.sin(az) * Math.sin(pol) * dist, Math.cos(pol) * dist, z + Math.cos(az) * Math.sin(pol) * dist); stage.controls.update();
        if (interactive) { // drag = slide the map under your hand (like any map app); right-drag or two fingers twisting still turn it. The map can't be dragged off the campus.
          const T = stage.THREE, c = stage.controls, cam = stage.camera, bd = campus.bounds, pad = 40;
          c.mouseButtons = { LEFT: T.MOUSE.PAN, MIDDLE: T.MOUSE.DOLLY, RIGHT: T.MOUSE.ROTATE }; c.touches = { ONE: T.TOUCH.PAN, TWO: T.TOUCH.DOLLY_ROTATE };
          const keep = () => { const x = Math.min(bd.x1 + pad, Math.max(bd.x0 - pad, c.target.x)), z = Math.min(bd.z1 + pad, Math.max(bd.z0 - pad, c.target.z)), dx = x - c.target.x, dz = z - c.target.z; if (dx || dz) { c.target.x += dx; c.target.z += dz; cam.position.x += dx; cam.position.z += dz; } };
          c.addEventListener("change", keep); off.push(() => c.removeEventListener("change", keep)); }
        if (!canZoom) stage.renderer.domElement.style.pointerEvents = "none";
        // click a named building to inspect it (a drag is not a click)
        if (interactive) { const el = stage.renderer.domElement, ray = new stage.THREE.Raycaster(), ndc = new stage.THREE.Vector2(); let d0 = null;
          const down = (e) => { d0 = [e.clientX, e.clientY, performance.now()]; };
          const up = (e) => { if (box.current?.dataset.trip) return; if (!d0 || Math.hypot(e.clientX - d0[0], e.clientY - d0[1]) > 5 || performance.now() - d0[2] > 500) return; const r = el.getBoundingClientRect(); ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(ndc, stage.camera); const id = campus.pick(ray); if (id) { hold(); playSound("tap"); cb.current?.(id); } };
          const plane = new stage.THREE.Plane(new stage.THREE.Vector3(0, 1, 0), 0), at = new stage.THREE.Vector3();
          const zoomIn = (e) => { if (box.current?.dataset.trip) return; /* on a trip the trip camera is in charge: a double tap must not send the map camera flying */ const r = el.getBoundingClientRect(); ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(ndc, stage.camera); if (campus.pick(ray)) return; /* a double tap on a building is two taps on it, not a request to glide to the ground behind it */ if (!ray.ray.intersectPlane(plane, at)) return; const d = stage.camera.position.distanceTo(stage.controls.target); stage.flyTo(at.x, 0, at.z, Math.max(stage.controls.minDistance + 10, d * 0.45), null); }; // double-click or double-tap: glide in on that spot
          el.addEventListener("pointerdown", down); el.addEventListener("pointerup", up); el.addEventListener("dblclick", zoomIn); off.push(() => { el.removeEventListener("pointerdown", down); el.removeEventListener("pointerup", up); el.removeEventListener("dblclick", zoomIn); }); }
        // labels: HTML buttons that follow each building's roof
        if (pins) {
          lab = new CSS2DRenderer(); lab.domElement.style.cssText = "position:absolute;inset:0;pointer-events:none;overflow:hidden"; host.appendChild(lab.domElement);
          if (board) { // a swipe that starts on a pin or name still moves the map: once it travels, the drag is handed to the map (a tap stays a tap)
            const layer = lab.domElement, canvas = stage.renderer.domElement; let start = null;
            const press = (e) => { start = box.current?.dataset.trip || e.button !== 0 ? null : e; };
            const drag = (e) => { if (!start || e.pointerId !== start.pointerId || Math.hypot(e.clientX - start.clientX, e.clientY - start.clientY) < 6) return; canvas.dispatchEvent(new PointerEvent("pointerdown", start)); start = null; };
            const release = () => { start = null; };
            layer.addEventListener("pointerdown", press); addEventListener("pointermove", drag); addEventListener("pointerup", release); addEventListener("pointercancel", release);
            off.push(() => { removeEventListener("pointermove", drag); removeEventListener("pointerup", release); removeEventListener("pointercancel", release); });
          }
          const list = campus.places.map((L) => { const el = document.createElement("div"); el.style.pointerEvents = "auto"; const o = new CSS2DObject(el); o.position.copy(L.pos); stage.scene.add(o); return { id: L.id, el, o, L, w: labelWidth(L.name, L.tier), roofY: L.pos.y - ROOF_LIFT }; });
          list.sort((a, b) => a.L.tier - b.L.tier); setMounts(list.map(({ id, el }) => ({ id, el, L: campus.places.find((p) => p.id === id) })));
          const kick = { n: 30 }; /* frames the tags are redrawn for even if the camera is still (first paint, resize, a building's head count changing) */ off.push(occupancy.subscribe(() => { kick.n = 30; })); const size = () => { const el = box.current; if (!el) return; /* React drops the ref as the screen closes, before the observer is disconnected */ lab.setSize(el.clientWidth, el.clientHeight); kick.n = 30; }; size(); ro = new ResizeObserver(size); ro.observe(box.current);
          const v = new stage.THREE.Vector3(); let frame = 0; let tagLow = false; const tagState = new Map(), items = list.map((it) => ({ id: it.id, tier: it.L.tier, x: it.L.x / SC, z: it.L.z / SC, y: (it.L.pos?.y ?? 3) / SC, bid: it.L.bid, w: it.w }));
          // on a trip: name tags of the places near the traveller (lib3d/destinations.js decides which), a click on one sends the trip there
          const tripTags = () => {
            const w = box.current.clientWidth, h = box.current.clientHeight, tv = tripRef.current.tagView(), to = tripRef.current.to, byId = new Map(list.map((it) => [it.id, it]));
            for (const i of items) { i.pinned = i.id === to; const it = byId.get(i.id); it.o.position.y = it.roofY + TRIP_GAP; i.y = it.o.position.y / SC; }
            tagLow = true;
            const shown = selectTags(items, { me: tv.me, now: performance.now(), w, h, occluded: tv.occluded, widthOf: (i) => i.w,
              project: (i) => { const it = byId.get(i.id); v.copy(it.o.position).project(stage.camera); return { x: (v.x * 0.5 + 0.5) * w, y: (-v.y * 0.5 + 0.5) * h, on: v.z < 1 && Math.abs(v.x) < 1.05 && Math.abs(v.y) < 1.05 }; } }, tagState);
            for (const it of list) { const op = shown.get(it.id); it.el.style.visibility = op ? "visible" : "hidden"; it.el.style.opacity = op ? String(op) : "0"; it.el.style.zIndex = it.id === to ? 9 : 4 - it.L.tier; }
          };
          const declutter = () => {
            if (box.current.dataset.trip) { if (box.current.dataset.tags === "1" && tripRef.current?.tagView) tripTags(); else for (const it of list) it.el.style.visibility = "hidden"; return; }
            if (tagLow) { tagLow = false; for (const it of list) it.o.position.y = it.L.pos.y; kick.n = 30; } // the trip is over: the map's labels go back up over the roofs
            for (const it of list) it.el.style.opacity = ""; // nearest-first by tier: show a label only if it is on screen, near enough for its tier, and clear of the ones already shown
            const w = box.current.clientWidth, h = box.current.clientHeight, dist = stage.camera.position.distanceTo(stage.controls.target), maxTier = box.current.dataset.labels === "off" ? 0 : dist > 300 ? 1 : dist > 120 ? 2 : 3, taken = [];
            const labelsOn = box.current.dataset.labels !== "off";
            for (const it of list) { const isSel = it.id === sel.current; if (board && !it.L.onBoard && !isSel) { it.el.style.visibility = "hidden"; continue; }
              let show = isSel || it.L.tier <= maxTier || (labelsOn && occupancy.count(it.id) > 0); // a building with somebody inside keeps its tag, so its "N people inside" can be read from afar
              v.copy(it.L.pos).project(stage.camera); if (v.z > 1 || Math.abs(v.x) > 1.08 || Math.abs(v.y) > 1.08) show = false;
              if (show) { const sx = (v.x * 0.5 + 0.5) * w, sy = (-v.y * 0.5 + 0.5) * h, r = board ? [sx - it.w / 2, sy - 34, sx + it.w / 2, sy + 32] : [sx - it.w / 2, sy - 20, sx + it.w / 2, sy + 4]; if (!isSel && taken.some((t) => r[0] < t[2] && r[2] > t[0] && r[1] < t[3] && r[3] > t[1])) show = false; else taken.push(r); }
              it.el.style.visibility = show ? "visible" : "hidden"; it.el.style.zIndex = isSel ? 9 : 4 - it.L.tier; } };
          // The name tags only need their screen positions recomputed when the camera moved or the box was resized: standing still costs nothing (before, every tag was re-projected on every frame).
          const pPos = new stage.THREE.Vector3(NaN, 0, 0), pQuat = new stage.THREE.Quaternion(); let pAsp = 0, pZoom = 0;
          stage.onAfterRender(() => {
            if (!box.current) return; // leaving the map: the ref is already gone but one more frame can still be drawn before the clean-up runs
            const cam = stage.camera, moved = cam.position.distanceToSquared(pPos) > 1e-10 || !pQuat.equals(cam.quaternion) || cam.aspect !== pAsp || cam.zoom !== pZoom;
            if (moved || kick.n > 0) { lab.render(stage.scene, cam); pPos.copy(cam.position); pQuat.copy(cam.quaternion); pAsp = cam.aspect; pZoom = cam.zoom; if (!moved) kick.n--; }
            if (frame++ % 3 === 0) declutter();
          });
        }
        api.current = { stage, campus, view, light, data, THREE: stage.THREE };
        box.current.dataset.ready = "1"; readyCb.current?.();
      } catch (e) { console.error("3D map unavailable", e); if (alive) setFailed(true); }
    })();
    return () => { alive = false; off.forEach((f) => f()); ro?.disconnect(); campus?.dispose(); lab?.domElement.remove(); stage?.dispose(); api.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { const a = api.current; if (!a) return; a.campus.setSelected(selectedId); if (selectedId && !noFly.current) { const p = a.campus.resolve(selectedId)?.pos; if (p) a.stage.flyTo(p.x, 0, p.z, 60, 1.0); } noFly.current = false; }, [selectedId, mounts]);

  useEffect(() => { const a = api.current; if (a) a.campus.setYou(youId); }, [youId, mounts]);
  // the live head count of every building ("3 people inside"): asked for while the interactive map is on screen, dropped when it leaves
  useEffect(() => (interactive ? occupancy.acquire() : undefined), [interactive]);
  // the player changed their look in Settings while on a trip: the character on the road changes with it
  const me = useGame()?.character, meKey = me ? lookKey(me.look, me.gender) : "";
  useEffect(() => { if (me) tripRef.current?.setLook?.(me.look, me.gender); }, [meKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- a trip: the travel engine takes over the camera until it ends ----
  useEffect(() => {
    const a = api.current; if (!trip || !a) return; let dead = false, handle = null, sync = null, unhook = null, entered = false, wasIn = false;
    const end = (why) => { if (dead) return; tripCb.current.onTripEnd?.(why); };
    (async () => {
      try {
        const { startTrip } = await import("../lib3d/travel.js"); if (dead) return; try { performance.mark("oau:trip-begin"); } catch {}
        box.current.dataset.trip = "1"; if (board) a.campus.setBoard(false);
        handle = await startTrip({ stage: a.stage, campus: a.campus, light: a.light, data: a.data }, { ...trip, input: tripCb.current.tripInput ?? {}, miniCanvas: () => tripCb.current.getMini?.() ?? null, previewCanvas: () => tripCb.current.getPreview?.() ?? null,
          // taking another player's car: the server decides (one thief wins; it is never retried, a second claim must not follow a first). The answer is { ok, veh, car, carColor, victim } or { ok: false, text }.
          // Skip Ride: tell the server so the fare can be accepted for a ride finished sooner than the road allows (lib/travelService.js tripSkip). A few tries: it is what the later payment rests on; the ride itself never waits for it.
          onSkip: () => { call("/api/travel", { action: "skip" }, { timeout: 6000, retries: 2 }); },
          claimPlayerCar: async (t) => { const r = await call("/api/travel", { action: "carjack", target: t.short }, { timeout: 6000, retries: 0 }); return r?.failed || !r?.ok ? { ok: false, text: r?.aborted ? "" : r?.error || "You cannot take this car." } : r; },
          onState: (st) => { const on = st.mode === "trek" ? ["trek", "walk", "door", "roam"].includes(st.phase) : !!st.ownCar && ["drive", "afoot", "roam"].includes(st.phase); if (box.current) { if (on) box.current.dataset.tags = "1"; else delete box.current.dataset.tags; } /* inside a building the player is counted there (docs/BUILDING-OCCUPANCY.md), not also standing on the road: the road reports stop at the door and start again when they come out */ if (sync && (st.phase === "inside") !== wasIn) { wasIn = st.phase === "inside"; try { if (wasIn) sync.stop({ clear: true }); else sync.start(); } catch { /* best effort */ } } tripCb.current.onTripState?.(st); }, onNotice: (m) => tripCb.current.onTripNotice?.(m), onArrive: () => tripCb.current.onTripArrive?.() ?? true, onEnter: () => { entered = true; tripCb.current.onTripEnter?.(); }, holdEnter: () => tripCb.current.tripHoldEnter?.() ?? false, onEnd: end });
        try { performance.mark("oau:trip-ready"); } catch {} if (dead) { handle?.dispose(); return; } tripRef.current = handle; if (tripExit) tripExit.current = () => handle.exitBuilding(); if (tripApi) tripApi.current = handle; tripCb.current.onTripReady?.();   // the page walks the player out of the building through here: the world stays, nothing reloads
        if (!handle) return end("error");
        // real players on the road, in the BACKGROUND: where we are goes to the server and who else is out there comes back without ever touching how the player moves (that is local and
        // immediate). lib/tripSync.js sends the latest pose only, never two requests at once, backs off when the connection is slow or down, and sends at once when it comes back.
        const quick = { timeout: 6000, retries: 0 };
        sync = createTripSync({
          getPose: () => poseFrom(handle.pos(), trip.mode),   // what is moving: the vehicle while you are in it, otherwise just you on foot
          send: (p, { signal }) => call("/api/travel", { action: "trip", x: p.x, z: p.z, h: p.h, mode: p.mode, ...(p.veh ? { veh: p.veh } : {}), ...(trip.mode === "car" && trip.driver ? { drv: true } : {}) }, { ...quick, signal }),
          fetchRoad: ({ signal }) => call("/api/travel?road=1", undefined, { ...quick, signal }),
          // the trip's end, with a report number above every report of this trip: a report that was still on its way can never put the player back on the road
          clear: (seq) => call("/api/travel", { action: "trip", seq }, quick),
          // the server will not have this player out on the road (custody, suspension): the trip stops here, and the page puts the player back where the server says they are
          onHalted: (r) => { if (dead) return; tripCb.current.onTripNotice?.(r?.error || "You cannot travel right now."); handle?.cancel(); },
          onTravellers: (list) => { if (!dead) handle?.setTravellers(list); },
          onJacked: (j) => { if (!dead) handle?.loseCar?.(j); },   // another player took the car this player was driving: the trip gets them out of it (lib3d/tripflow.js loseCar)
          isOnline: () => typeof navigator === "undefined" || navigator.onLine !== false, isHidden: () => typeof document !== "undefined" && document.hidden,
        });
        const wake = () => sync?.nudge(), leave = () => { try { fetch("/api/travel", { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "trip", seq: sync?.nextSeq?.() }) }); } catch { /* the server drops a silent traveller after a few seconds anyway */ } };
        addEventListener("online", wake); document.addEventListener("visibilitychange", wake); addEventListener("pagehide", leave);
        unhook = () => { removeEventListener("online", wake); document.removeEventListener("visibilitychange", wake); removeEventListener("pagehide", leave); };
        sync.start();
      } catch (e) { if (e?.reason && e.reason !== "error") { tripCb.current.onTripNotice?.(e.text ?? e.message); end(e.reason); } else { console.error("trip failed", e); end("error"); } }
    })();
    return () => { dead = true; // leaving the map (Home, Buy, Phone) in the middle of a drive runs this after the screen is gone: nothing here may throw, or the page falls over into the error screen
      try { if (sync) sync.stop({ clear: true }); else call("/api/travel", { action: "trip" }); } catch { /* the server drops a silent traveller after a few seconds anyway */ }
      try { unhook?.(); } catch { /* ignore */ }
      try { handle?.dispose(); } catch (e) { console.warn("trip cleanup", e); }
      tripRef.current = null; if (tripExit) tripExit.current = null; if (tripApi) tripApi.current = null; const el = box.current; if (el) { delete el.dataset.trip; delete el.dataset.tags; } const b = api.current; if (b) { if (board) b.campus.setBoard(true); const L = (entered ? b.campus.resolve(trip.to) : b.campus.resolve(trip.from)) ?? b.campus.resolve(trip.to); /* a trip that did not arrive (cancelled, refused, the fare failed) leaves the camera, like the player, where the server still has them */ if (L) b.stage.flyTo(L.x, 0, L.z, 70, 1.0); } };
  }, [trip?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { const a = api.current; if (a && billboards) a.campus.setBillboards(billboards); }, [billboards, mounts]);

  // "Look around" turns one-finger / left-button drag into orbit + tilt (to inspect a building in 3D); off, it slides the map. Two fingers or right-drag always turn and tilt.
  useEffect(() => { const c = api.current?.stage.controls; if (!c || !interactive) return; const T = api.current.THREE; c.mouseButtons = { LEFT: look ? T.MOUSE.ROTATE : T.MOUSE.PAN, MIDDLE: T.MOUSE.DOLLY, RIGHT: look ? T.MOUSE.PAN : T.MOUSE.ROTATE }; c.touches = { ONE: look ? T.TOUCH.ROTATE : T.TOUCH.PAN, TWO: T.TOUCH.DOLLY_ROTATE }; }, [look, mounts]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!hint) return; const t = setTimeout(() => setHint(false), 7000); return () => clearTimeout(t); }, [hint]);
  /** A tap on a destination tag during a trip: the trip goes there at once (nothing waits for the server), or says why it cannot. */
  const tagGo = (id) => { const h = tripRef.current; if (!h?.retarget) return; const no = tripCb.current.tripGuard?.(id); if (no) return void tripCb.current.onTripNotice?.(no); const r = h.retarget(id); if (r.ok) { playSound("tap"); tripCb.current.onTripRetarget?.(id); } else if (r.reason !== "same") tripCb.current.onTripNotice?.(r.text ?? "You cannot go there right now."); };
  const nudge = (o) => api.current?.stage.nudge(o);
  const reset = () => { const v = view; api.current?.stage.flyTo(v.x, 0, v.z, v.dist, v.pol); onSelect?.(null); };
  const onKey = (e) => { const k = e.key; if (k === "ArrowLeft") nudge(e.shiftKey ? { az: -0.25 } : { panX: -0.12 }); else if (k === "ArrowRight") nudge(e.shiftKey ? { az: 0.25 } : { panX: 0.12 }); else if (k === "ArrowUp") nudge(e.shiftKey ? { pol: -0.12 } : { panZ: 0.12 }); else if (k === "ArrowDown") nudge(e.shiftKey ? { pol: 0.12 } : { panZ: -0.12 }); else if (k === "+" || k === "=") nudge({ zoom: 0.85 }); else if (k === "-") nudge({ zoom: 1.18 }); else if (k === "Home") reset(); else return; e.preventDefault(); };

  return (
    <div ref={box} className={"stage " + className} style={style} tabIndex={interactive ? 0 : -1} role={interactive ? "group" : "img"} data-labels={labels ? "on" : "off"} data-board={board ? "" : undefined} onKeyDown={interactive ? onKey : undefined}
      aria-label={interactive ? "Interactive 3D map of the OAU campus. Drag to slide the map, pinch or scroll to zoom, right-drag to turn it. Arrow keys slide the map, shift and arrow keys turn it, plus and minus zoom, Home resets. Every place is also listed under Places." : zoomOnly ? "A 3D view of the OAU campus. Scroll, pinch or use the zoom buttons to zoom in and out." : "A 3D view of the OAU campus."}>
      <div data-canvas style={{ position: "absolute", inset: 0 }} />
      {failed && <p className="mut" style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", textAlign: "center", padding: 24 }}>The 3D map could not start on this device. You can still use Places to see everything.</p>}
      {zoomOnly && !interactive && !failed && (
        <div className="stage-ctrls stage-ctrls--zoom">
          <button type="button" aria-label="Zoom in" onClick={() => nudge({ zoom: 0.8 })}><Icon name="plus" /></button>
          <button type="button" aria-label="Zoom out" onClick={() => nudge({ zoom: 1.25 })}><Icon name="minus" /></button>
        </div>)}
      {interactive && !failed && (<>
        <div className="stage-ctrls stage-ctrls--map">
          <button type="button" aria-label={look ? "Look around is on: drag to orbit and tilt. Tap to go back to moving the map" : "Look around: drag to orbit and tilt, to see a building in 3D"} title="Look around in 3D" aria-pressed={look} className={look ? "on" : ""} onClick={() => { setLook((v) => !v); setHint(false); }}><Icon name={look ? "cube" : "move"} /></button>
          <button type="button" aria-label="Tilt up, towards a top-down view" onClick={() => nudge({ pol: -0.16 })}><Icon name="up" /></button>
          <button type="button" aria-label="Tilt down, towards a street-level view" onClick={() => nudge({ pol: 0.16 })}><Icon name="down" /></button>
          <button type="button" aria-label={labels ? "Hide building labels" : "Show building labels"} aria-pressed={labels} onClick={() => setLabels((v) => !v)}><Icon name={labels ? "eye" : "eyeOff"} /></button>
          <button type="button" aria-label="Rotate left" onClick={() => nudge({ az: -0.5 })}><Icon name="rotateLeft" /></button>
          <button type="button" aria-label="Rotate right" onClick={() => nudge({ az: 0.5 })}><Icon name="rotateRight" /></button>
          <button type="button" aria-label="Zoom in" onClick={() => nudge({ zoom: 0.8 })}><Icon name="plus" /></button>
          <button type="button" aria-label="Zoom out" onClick={() => nudge({ zoom: 1.25 })}><Icon name="minus" /></button>
          <button type="button" aria-label="Reset the view" onClick={reset}><Icon name="reset" /></button>
        </div>
        {hint && <p className="stage-hint" role="status" onClick={() => setHint(false)}>Drag to move · pinch to zoom · two fingers to turn and tilt · double-tap to zoom in</p>}
        {/* <p className="stage-credit">Map data © OpenStreetMap contributors</p> */}
      </>)}
      {mounts.map(({ id, el, L }) => createPortal(
        <button type="button" className="bl" data-kind={L.kind} data-tier={L.tier} data-approx={L.approx ? "true" : "false"} aria-pressed={selectedId === id} aria-label={L.name + (L.approx ? " (approximate position)" : "")} onClick={() => { hold(); if (box.current?.dataset.trip) tagGo(id); else onSelect?.(id); }}>
          <Icon name={ICON_OF[L.kind] ?? "town"} size={L.tier === 1 ? 16 : 13} /><span>{L.name}</span><OccupancyBadge id={id} /></button>, el, id))}
    </div>
  );
}