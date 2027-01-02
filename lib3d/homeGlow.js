// lib3d/homeGlow.js
// Cheap painted light and shade for the home: sun patches under the windows and a soft blob under a person. No extra lights or render passes.
import { windowsOf } from "./houseShell.js";

const radial = (THREE, stops) => {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d"), r = g.createRadialGradient(32, 32, 4, 32, 32, 32);
  for (const [at, col] of stops) r.addColorStop(at, col);
  g.fillStyle = r; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
};

/** Sunlight on the floor inside each window. Coordinates: cells, room centred on the origin. set(night) fades it out after dark. */
export function windowLight(THREE, room) {
  const group = new THREE.Group(), map = radial(THREE, [[0, "rgba(255,226,170,1)"], [0.55, "rgba(255,214,150,.5)"], [1, "rgba(255,200,130,0)"]]);
  if (!map) return { group, set() {}, dispose() {} };
  const W = room.w, D = room.d, geometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -1 });
  const sides = { N: [0, -D / 2, 0], S: [0, D / 2, Math.PI], W: [-W / 2, 0, Math.PI / 2], E: [W / 2, 0, -Math.PI / 2] };
  for (const w of windowsOf(room)) {
    const side = sides[w.side]; if (!side) continue;
    const wall = new THREE.Group(); wall.position.set(side[0], 0, side[1]); wall.rotation.y = side[2];
    const patch = new THREE.Mesh(geometry, material); patch.position.set(w.x, 0.03, 1.3); patch.scale.set(w.w * 1.7, 1, 2.4);
    wall.add(patch); group.add(wall);
  }
  return {
    group,
    set(night) { material.opacity = 0.28 * (1 - Math.min(1, Math.max(0, night))); group.visible = material.opacity > 0.01; },
    dispose() { geometry.dispose(); material.dispose(); map.dispose(); group.removeFromParent(); },
  };
}

/** A soft round shadow to keep a standing person on the floor. */
export function personShadow(THREE, size = 0.8) {
  const map = radial(THREE, [[0, "rgba(0,0,0,.55)"], [0.6, "rgba(0,0,0,.28)"], [1, "rgba(0,0,0,0)"]]);
  const material = new THREE.MeshBasicMaterial({ map, transparent: true, opacity: map ? 1 : 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2), material);
  return mesh;
}
