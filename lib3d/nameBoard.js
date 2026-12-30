// lib3d/nameBoard.js
// The /map overview "board": flat bright ground with only the NAMED buildings that have an interior on it, each a chunky building on its own white plot.
// Positions and footprints are the real ones. It is drawing only: trips switch back to the full campus (campusReal.js setBoard).
import * as THREE from "three";
import { hasInterior } from "./interiors/registry.js";

const ROOF = { hostel: "#e0764f", block: "#e0764f", faculty: "#4d86c9", lecture: "#6aa6d8", hall: "#b8543f", admin: "#8a6fc4", library: "#8a6fc4", bank: "#2f9e8f", shop: "#e2557c", worship: "#2f8f68", sports: "#d9a62e", club: "#6b47b8", hospital: "#d9484f", jail: "#5d6b7d" };

/** What map pree shows: a place with a name, a building of its own and an inside to walk into. */
export const onBoard = (p) => p.bid != null && !p.unnamed && p.kind !== "billboard" && hasInterior(p.id, p.kind);

export function buildNameBoard(data, S) {
  const group = new THREE.Group(), meshes = [], mats = new Map();
  const mat = (c) => mats.get(c) ?? mats.set(c, new THREE.MeshStandardMaterial({ color: c, roughness: 0.85 })).get(c);
  const add = (geo, color, x = 0, y = 0, z = 0, o = group) => { const m = new THREE.Mesh(geo, Array.isArray(color) ? color.map(mat) : mat(color)); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; o.add(m); return m; };

  const b = data.bounds, w = (b.x1 - b.x0) * S, d = (b.z1 - b.z0) * S;
  const ground = add(new THREE.PlaneGeometry(w + 80, d + 80).rotateX(-Math.PI / 2), "#a6d383", (b.x0 * S) + w / 2, -0.02, (b.z0 * S) + d / 2);
  ground.castShadow = false;

  const byId = new Map(data.buildings.map((q) => [q.id, q])), trees = [];
  for (const p of data.places) {
    const bd = p.bid != null ? byId.get(p.bid) : null;
    if (!bd || !onBoard(p)) continue;
    const xs = bd.pts.map((q) => q[0] * S), zs = bd.pts.map((q) => q[1] * S);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs), cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
    const pw = maxX - minX + 0.9, pd = maxZ - minZ + 0.9, h = Math.max(bd.h, 6) * S * 1.4;
    add(new THREE.BoxGeometry(pw, 0.14, pd), "#eef0ea", cx, 0.09, cz).userData.placeId = p.id;
    const shape = new THREE.Shape(bd.pts.map(([x, z]) => new THREE.Vector2(x * S, -z * S)));
    const body = (depth, colors, y, k = 1) => { const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false }).rotateX(-Math.PI / 2).translate(-cx, 0, -cz).scale(k, 1, k); const m = add(g, colors, cx, y, cz); m.userData.placeId = p.id; meshes.push(m); };
    const roof = ROOF[p.kind] ?? "#7b8794";
    body(h, ["#f6f1e6", "#f6f1e6"], 0.16);
    body(h * 0.16, ["#51677f", "#51677f"], 0.16 + h * 0.42, 1.015); // a window band, just proud of the wall
    body(0.14, [roof, roof], 0.16 + h);
    trees.push([cx - pw / 2, cz + pd / 2], [cx + pw / 2, cz - pd / 2]);
  }
  if (trees.length) {
    const crown = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.34, 0), mat("#3f9a4c"), trees.length), o = new THREE.Object3D();
    trees.forEach(([x, z], i) => { o.position.set(x, 0.45, z); o.updateMatrix(); crown.setMatrixAt(i, o.matrix); });
    crown.castShadow = true; group.add(crown);
  }
  const dispose = () => { group.traverse((o) => o.geometry?.dispose()); mats.forEach((m) => m.dispose()); };
  return { group, meshes, dispose };
}
