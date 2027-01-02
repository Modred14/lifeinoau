// lib3d/interiorBuild.js
// The inside of a home you can WALK about on the map: what lib/layouts.js says is a plan of separate rooms becomes real, full-height partition walls (the collision for the very same
// runs is added by lib3d/homeSite.js), doorways with a casing and a door that swings open as you come to it, skirting boards, tiled wet walls, a floor finished by room (lib/homeFinish.js:
// tile with grout, boards, terrazzo, with a bump map so the joints catch the light) and ceiling lamps. A home with no plan (a school hostel room) is one room: floor, skirting and lamp only.
// Units are cells (one cell is CELL_M = 0.9 m), the room centred on the origin, x east, z south, y up: the frame the compound already uses.
import { layoutOf, wallRuns, zoneAt } from "../lib/layouts.js";
import { tierOf, finishFor, roughnessOf } from "../lib/homeFinish.js";
import { entranceOf, HOLE_W } from "./houseShell.js";

import { lampInWorld, lampCells } from "./homeLighting.js";
export const PT = 0.16;        // an inner wall is this thick (about 14 cm)
export const DOOR_H = 2.45, DOOR_LEAF_W = 0.94, SKIRT_H = 0.12;
const OPEN_AT = 1.7, CLOSE_AT = 2.4, HEAR = 9; // cells: a door opens when someone is this near, closes when they are this far, and is heard within HEAR

const hash = (a, b, c = 0) => { let h = (a * 374761393 + b * 668265263 + c * 2147483647) | 0; h = (h ^ (h >>> 13)) * 1274126177 | 0; return ((h ^ (h >>> 16)) >>> 0) / 4294967295; };
const shade = (hex, k) => { const n = parseInt(hex.slice(1), 16), c = (s) => Math.max(0, Math.min(255, Math.round(((n >> s) & 255) * k))); return `rgb(${c(16)},${c(8)},${c(0)})`; };

/** Paints one cell of floor into a 2D context. mode "color" paints the finish, "bump" a grey height map (joints dark). (px, py): the cell's top-left in pixels, S: pixels per cell. */
export function paintCell(g, fin, mode, ci, cj, px, py, S) {
  g.save(); g.beginPath(); g.rect(px, py, S, S); g.clip();
  const bump = mode === "bump", edge = Math.max(1, Math.round(S * 0.028)), line = bump ? "#000" : fin.grout;
  if (fin.pattern === "tile") {
    const T = fin.size * S, x0 = ci * S, y0 = cj * S; // absolute pixel lattice, so tiles run on unbroken from cell to cell
    for (let a = Math.floor(x0 / T); a * T < x0 + S; a++) for (let b = Math.floor(y0 / T); b * T < y0 + S; b++) {
      const r = hash(a, b, 3), tx = px + a * T - x0, ty = py + b * T - y0;
      g.fillStyle = bump ? `rgb(${200 + Math.round(r * 30)},${200 + Math.round(r * 30)},${200 + Math.round(r * 30)})` : shade((a + b) % 2 ? fin.a : fin.b, 0.97 + r * 0.06);
      g.fillRect(tx, ty, T, T);
      if (!bump && fin.shine > 0.6) { g.fillStyle = `rgba(255,255,255,${0.03 + r * 0.05})`; g.beginPath(); g.moveTo(tx, ty + T); g.lineTo(tx + T * 0.6, ty); g.lineTo(tx + T * 0.75, ty); g.lineTo(tx, ty + T * 0.85); g.fill(); } // a faint vein in polished stone
      g.strokeStyle = line; g.lineWidth = edge; g.strokeRect(tx + edge / 2, ty + edge / 2, T - edge, T - edge);
      if (fin.nonSlip) { g.fillStyle = bump ? "#999" : "rgba(0,0,0,.08)"; for (let d = 0; d < 6; d++) g.fillRect(tx + hash(a, b, d) * (T - 2), ty + hash(b, a, d + 9) * (T - 2), 1.5, 1.5); } // a fine non-slip grain
    }
  } else if (fin.pattern === "plank") {
    const Wd = fin.size * S, y0 = cj * S;
    for (let b = Math.floor(y0 / Wd); b * Wd < y0 + S; b++) {
      const ty = py + b * Wd - y0, len = S * (1.6 + hash(b, 1) * 0.7), off = hash(b, 2) * len; // boards of about 1.4 m with staggered end joints
      for (let a = Math.floor((ci * S - off) / len); a * len + off < ci * S + S; a++) {
        const tx = px + a * len + off - ci * S, r = hash(a, b, 5);
        g.fillStyle = bump ? "#d0d0d0" : shade((a + b) % 2 ? fin.a : fin.b, 0.94 + r * 0.12); g.fillRect(tx, ty, len, Wd);
        if (!bump) { g.fillStyle = `rgba(${r > 0.5 ? "255,235,200" : "60,30,10"},0.05)`; g.fillRect(tx, ty + Wd * 0.3, len, 1); g.fillRect(tx, ty + Wd * 0.66, len, 1); } // grain
        g.strokeStyle = line; g.lineWidth = edge; g.strokeRect(tx, ty, len, Wd);
      }
    }
  } else { // speckle: terrazzo / screed, joints every cell
    g.fillStyle = bump ? "#c8c8c8" : shade((ci + cj) % 2 ? fin.a : fin.b, 1); g.fillRect(px, py, S, S);
    if (!bump) for (let d = 0; d < 26; d++) { g.fillStyle = hash(ci, cj, d) > 0.5 ? "rgba(255,255,255,.22)" : "rgba(60,55,45,.22)"; g.fillRect(px + hash(ci, cj, d + 40) * S, py + hash(cj, ci, d + 80) * S, 2, 2); }
    g.strokeStyle = line; g.lineWidth = edge; g.strokeRect(px + edge / 2, py + edge / 2, S - edge, S - edge);
  }
  g.restore();
}

/**
 * THREE: the three.js module. room: the home's room. o: { wallH, low, wall (paint of the partitions), trim, onSound(e) }.
 * Returns { group, partitions: Group[] (for the view-fading), update(dt, { cx, cz (the person, in cells), night 0..1, mix 0..1 (1 = outside) }), setCeiling(on), dispose() }.
 */
export function buildInterior(THREE, room, { wallH, low = false, wall = "#e6e0d2", trim = "#f6f2e8", onSound = null } = {}) {
  const W = room.w, D = room.d, L = layoutOf(room), tier = tierOf(room.hostel), ent = entranceOf(room);
  const group = new THREE.Group(); group.name = "home-interior-finish";
  const mats = [], geos = [], texs = [], partitions = [];
  const M = (color, o = {}) => { const m = new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, ...o }); mats.push(m); return m; };
  const box = (w, h, d) => { const x = new THREE.BoxGeometry(w, h, d); geos.push(x); return x; };
  const put = (geo, m, parent, x, y, z, shadow = false) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = shadow; o.receiveShadow = true; parent.add(o); return o; };
  const wallM = M(wall, { roughness: 0.95 }), trimM = M(trim, { roughness: 0.55 }), doorM = M("#8a6a48", { roughness: 0.55 }), brass = M("#c9a85a", { roughness: 0.3, metalness: 0.8 });
  const kindAt = (i, j) => (L ? zoneAt(L, i, j)?.kind : "bed");

  // ---- the floor: one plane, painted per room, with a bump map ----
  { const S = low ? 32 : 48, c = document.createElement("canvas"), b = document.createElement("canvas"); c.width = b.width = W * S; c.height = b.height = D * S;
    const g = c.getContext("2d"), gb = b.getContext("2d");
    for (let j = 0; j < D; j++) for (let i = 0; i < W; i++) { const k = kindAt(i, j); if (!k && L) continue; const fin = finishFor(tier, k ?? "bed"); paintCell(g, fin, "color", i, j, i * S, j * S, S); if (!low) paintCell(gb, fin, "bump", i, j, i * S, j * S, S); }
    const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = low ? 2 : 8; texs.push(map);
    let bumpMap = null; if (!low) { bumpMap = new THREE.CanvasTexture(b); bumpMap.anisotropy = 4; texs.push(bumpMap); }
    // the shine is the finish of the main room's floor; the wet rooms are matter (roughness is one value per material, so the floor gets the average of the plan's finishes)
    const kinds = L ? L.zones.map((z) => z.kind) : ["bed"], rough = kinds.reduce((a, k) => a + roughnessOf(finishFor(tier, k)), 0) / kinds.length;
    const floorM = M("#ffffff", { map, bumpMap, bumpScale: 0.6, roughness: rough, metalness: 0 });
    const fl = new THREE.Mesh(new THREE.PlaneGeometry(W, D), floorM); geos.push(fl.geometry); fl.rotation.x = -Math.PI / 2; fl.position.y = 0.004; fl.receiveShadow = true; fl.name = "home-floor-finish"; group.add(fl);
  }

  // ---- skirting boards: round the outer walls (not across the front doorway) ----
  { const sk = (len, x, z, rot) => { const m = put(box(len, SKIRT_H, 0.03), trimM, group, x, SKIRT_H / 2, z); m.rotation.y = rot; };
    const T = 0.06, ex = ent.cx, ez = ent.cz, HW = HOLE_W / 2;
    sk(W, 0, -D / 2 + T + 0.015, 0);
    if (ent.side === "S") { const a = ex - HW, b = ex + HW; sk(a + W / 2, (a - W / 2) / 2, D / 2 - T - 0.015, 0); sk(W / 2 - b, (b + W / 2) / 2, D / 2 - T - 0.015, 0); } else sk(W, 0, D / 2 - T - 0.015, 0);
    if (ent.side === "W") { const a = ez - HW, b = ez + HW; sk(a + D / 2, -W / 2 + T + 0.015, (a - D / 2) / 2, Math.PI / 2); sk(D / 2 - b, -W / 2 + T + 0.015, (b + D / 2) / 2, Math.PI / 2); } else sk(D, -W / 2 + T + 0.015, 0, Math.PI / 2);
    sk(D, W / 2 - T - 0.015, 0, Math.PI / 2);
  }

  // the view-fading (lib3d/occlusion.js) changes a piece's own materials, so every wall and door that can fade gets copies of its own
  const own = (g) => { g.traverse((o) => { if (o.isMesh) { o.material = o.material.clone(); mats.push(o.material); } }); return g; };
  const doors = [], lamps = [], lights = [];
  if (L) {
    // ---- partition walls: full height, with skirting on both faces ----
    const { walls: runs, doors: doorList } = wallRuns(L);
    for (const r of runs) {
      const horiz = r.z1 === r.z2, len = (horiz ? r.x2 - r.x1 : r.z2 - r.z1), cx = (r.x1 + r.x2) / 2 - W / 2, cz = (r.z1 + r.z2) / 2 - D / 2;
      const g = new THREE.Group(); g.position.set(cx, 0, cz); if (!horiz) g.rotation.y = Math.PI / 2;
      put(box(len + PT, wallH, PT), wallM, g, 0, wallH / 2, 0, true);
      for (const s of [-1, 1]) put(box(len, SKIRT_H, 0.03), trimM, g, 0, SKIRT_H / 2, s * (PT / 2 + 0.015));
      group.add(own(g)); partitions.push(g);
    }
    // ---- tiled wet walls: 1.4 high round every bathroom and toilet, on the faces that look into it ----
    { const c = document.createElement("canvas"); c.width = 96; c.height = 128; const g = c.getContext("2d"); g.fillStyle = "#e9eef0"; g.fillRect(0, 0, 96, 128); g.strokeStyle = "#aeb8bc"; g.lineWidth = 2;
      for (let a = 0; a < 3; a++) for (let b = 0; b < 4; b++) g.strokeRect(a * 32 + 1, b * 32 + 1, 30, 30);
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; texs.push(t);
      const tileM = M("#ffffff", { map: t, roughness: 0.28 }), TH = 1.4, geo = box(1, TH, 0.02), isDoor = (a, b, cc, d) => L.doorKeys.has(`${a},${b}|${cc},${d}`);
      for (let j = 0; j < D; j++) for (let i = 0; i < W; i++) {
        const z = zoneAt(L, i, j); if (!z || (z.kind !== "bath" && z.kind !== "toilet")) continue;
        for (const [di, dj] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) {
          const n = zoneAt(L, i + di, j + dj); if (n && n.id === z.id) continue; if (n && isDoor(i, j, i + di, j + dj)) continue;
          const inset = n ? PT / 2 + 0.01 : 0.07; // a partition's face, or the outer wall's inner face (the compound's wall panels are 0.06 thick)
          const m = put(geo, tileM, group, i + 0.5 - W / 2 + di * (0.5 - inset), TH / 2 + SKIRT_H, j + 0.5 - D / 2 + dj * (0.5 - inset));
          m.rotation.y = di ? Math.PI / 2 : 0; m.receiveShadow = true;
        }
      }
    }
    // ---- doorways: casing, the lintel wall above, and a leaf that swings into the room it serves ----
    const handleGeo = box(0.14, 0.03, 0.04), roseGeo = new THREE.CylinderGeometry(0.03, 0.03, 0.01, 10); geos.push(roseGeo);
    for (const d of doorList) {
      const ix = d.dir === "v" ? d.x : Math.floor(d.x), iz = d.dir === "h" ? d.z : Math.floor(d.z), A = d.dir === "h" ? zoneAt(L, ix, iz - 1) : zoneAt(L, ix - 1, iz), B = zoneAt(L, ix, iz);
      const room_ = (z) => z && ["bed", "bath", "toilet", "kitchen"].includes(z.kind), into = room_(A) && !room_(B) ? -1 : 1; // into the room the door belongs to (B is the +z / east side)
      const g = new THREE.Group(); g.position.set(d.x - W / 2, 0, d.z - D / 2); if (d.dir === "v") g.rotation.y = Math.PI / 2;
      put(box(1 + PT, wallH - DOOR_H, PT), wallM, g, 0, DOOR_H + (wallH - DOOR_H) / 2, 0, true);
      for (const s of [-1, 1]) put(box(0.07, DOOR_H + 0.07, PT + 0.05), trimM, g, s * 0.535, (DOOR_H + 0.07) / 2, 0);
      put(box(1.14, 0.07, PT + 0.05), trimM, g, 0, DOOR_H + 0.035, 0);
      put(box(1, 0.03, PT + 0.06), M("#b9b4a6", { roughness: 0.4, metalness: 0.5 }), g, 0, 0.012, 0); // the threshold strip where one floor meets the next
      const hinge = new THREE.Group(); hinge.position.set(-DOOR_LEAF_W / 2, 0, 0); g.add(hinge);
      put(box(DOOR_LEAF_W, DOOR_H - 0.03, 0.05), doorM, hinge, DOOR_LEAF_W / 2, (DOOR_H - 0.03) / 2 + 0.02, 0, true);
      for (const s of [-1, 1]) { put(handleGeo, brass, hinge, DOOR_LEAF_W - 0.14, 1.05, s * 0.05); put(roseGeo, brass, hinge, DOOR_LEAF_W - 0.07, 1.05, s * 0.03).rotation.x = Math.PI / 2; } // a lever handle and its rose on each face      group.add(own(g)); partitions.push(g); doors.push({ x: d.x, z: d.z, hinge, into, k: 0, want: 0, wasOpen: false, zones: [A?.id, B?.id] });
    }
  }

  // ---- ceiling lamps: one fixture in the middle of every room, lit more at night ----
  const zones = L ? L.zones.map((z) => { let x0 = 99, z0 = 99, x1 = 0, z1 = 0; for (let j = 0; j < D; j++) for (let i = 0; i < W; i++) if (zoneAt(L, i, j)?.id === z.id) { x0 = Math.min(x0, i); z0 = Math.min(z0, j); x1 = Math.max(x1, i + 1); z1 = Math.max(z1, j + 1); } return { id: z.id, kind: z.kind, x: (x0 + x1) / 2 - W / 2, z: (z0 + z1) / 2 - D / 2, w: x1 - x0, d: z1 - z0 }; }) : [{ id: "room", kind: "bed", x: 0, z: 0, w: W, d: D }];
  const lampGeo = new THREE.CylinderGeometry(1, 1, 0.05, 20); geos.push(lampGeo);
  for (const z of zones) { if (z.kind === "passage" && z.w * z.d < 6) continue;
    const spots = z.w * z.d > 70 ? [[-0.25, -0.25], [0.25, 0.25]] : [[0, 0]]; // a big living room gets two
    for (const [fx, fz] of spots) { const m = M("#fff3d6", { emissive: "#ffd9a0", emissiveIntensity: 0.2, roughness: 0.5 }), o = put(lampGeo, m, group, z.x + fx * z.w, wallH - 0.03, z.z + fz * z.d); const r = z.kind === "bath" || z.kind === "toilet" ? 0.16 : 0.26; o.scale.set(r, 1, r); lamps.push(m); }
  }
  // two real lights that follow the person to the nearest rooms (a light is never added or removed while playing: only moved and dimmed). None on a low-end phone: the lamps' glow and the fill do the work.
  if (!low) for (let i = 0; i < 2; i++) { const l = new THREE.PointLight(0xffd29a, 0, 11, 1.7); l.position.set(0, wallH - 0.5, 0); group.add(l); lights.push(l); }
  // a ceiling that casts a shadow but is not drawn: the sun cannot pour through the roof and the walls when the roof melts away for the camera
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(W + 0.2, D + 0.2), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide })); geos.push(ceil.geometry); mats.push(ceil.material);
  ceil.rotation.x = Math.PI / 2; ceil.position.y = wallH + 0.01; ceil.castShadow = true; ceil.name = "home-ceiling-shadow"; group.add(ceil);

  const nearest = (cx, cz, skip = -1) => { let best = -1, bd = 1e9; zones.forEach((z, i) => { if (i === skip) return; const d = Math.hypot(z.x - cx, z.z - cz); if (d < bd) { bd = d; best = i; } }); return best; };
  let privateOn = false; const setPrivate = (on) => { privateOn = !!on; };
  const ws = new THREE.Vector3();
  function update(dt, { cx = 0, cz = 0, night = 0, mix = 0 } = {}) {
    const here = L ? zoneAt(L, Math.floor(cx), Math.floor(cz)) : null, shut = privateOn && here && (here.kind === "bath" || here.kind === "toilet") ? here.id : null; // a shower or the toilet: the door of that room is shut for as long as it lasts
    const px = cx - W / 2, pz = cz - D / 2, inside = 1 - mix, e = 1 - Math.exp(-dt * 7);
    for (const d of doors) {
      const dist = Math.hypot(d.x - cx, d.z - cz); d.want = shut && d.zones.includes(shut) ? 0 : d.want ? (dist < CLOSE_AT ? 1 : 0) : (dist < OPEN_AT ? 1 : 0);
      if (d.want && !d.wasOpen) { d.wasOpen = true; if (dist < HEAR) onSound?.({ type: "door", kind: "open" }); }
      d.k += (d.want - d.k) * e;
      if (!d.want && d.wasOpen && d.k < 0.04) { d.wasOpen = false; if (dist < HEAR) onSound?.({ type: "door", kind: "close" }); }
      d.hinge.rotation.y = -d.into * 1.55 * d.k;
    }
    const glow = 0.15 + 0.85 * night; for (const m of lamps) m.emissiveIntensity = 0.2 + 1.3 * glow * inside;
    if (lights.length) { const s = group.getWorldScale(ws).x; const a = nearest(px, pz), b = nearest(px, pz, a); [a, b].forEach((zi, n) => { const l = lights[n]; if (zi < 0) { l.intensity = 0; return; } const z = zones[zi]; l.position.set(z.x, wallH - 0.5, z.z); const w = lampInWorld(lampCells(night, !n) * inside, s); l.distance = w.distance; l.intensity += (w.intensity - l.intensity) * e; }); }
  }
  const setCeiling = (on) => { ceil.castShadow = !!on; };
  function dispose() { for (const m of mats) m.dispose(); for (const x of geos) x.dispose(); for (const t of texs) t.dispose(); group.removeFromParent(); }
  return { group, partitions, doors, zones, update, setCeiling, setPrivate, dispose };
}
