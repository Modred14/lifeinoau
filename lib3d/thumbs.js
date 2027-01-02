// lib3d/thumbs.js
// Small pictures of the furniture for the shop, rendered once from the same 3D models the room uses. Browser only.
// One shared renderer for every picture; it is released when the queue goes quiet. Caching is lib/thumbCache.js's job.
import * as THREE from "three";
import { buildFurniture } from "./furnitureModels.js";

const FILL = 0.9; // share of the picture the model's longer side takes
const IDLE_MS = 4000;
let kit = null, idle = 0;

function setup(size) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true }); renderer.setSize(size, size, false); renderer.setPixelRatio(1);
  renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.15; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  const scene = new THREE.Scene(), camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8a93a8, 1.6));
  const sun = new THREE.DirectionalLight(0xfff0d8, 2.4); sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024); scene.add(sun, sun.target);
  const fill = new THREE.DirectionalLight(0xdfe8ff, 0.8); fill.position.set(-2, 3, 8); scene.add(fill); // lifts the faces the sun misses
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.ShadowMaterial({ opacity: 0.2 })); ground.rotation.x = -Math.PI / 2; ground.receiveShadow = true; scene.add(ground);
  return { renderer, scene, camera, sun, ground };
}

function release() {
  if (!kit) return;
  kit.sun.shadow.dispose(); kit.ground.geometry.dispose(); kit.ground.material.dispose();
  kit.renderer.dispose(); kit.renderer.forceContextLoss(); kit = null;
}

/** The model's extent as the camera sees it, measured vertex by vertex so nothing is cut off and nothing is needlessly small. */
function viewBounds(model, camera) {
  const seen = new THREE.Box3(), v = new THREE.Vector3(), m = new THREE.Matrix4();
  model.updateMatrixWorld(true);
  model.traverse((o) => {
    const pos = o.geometry?.attributes?.position; if (!pos || !o.visible) return;
    m.multiplyMatrices(camera.matrixWorldInverse, o.matrixWorld);
    for (let i = 0; i < pos.count; i++) seen.expandByPoint(v.fromBufferAttribute(pos, i).applyMatrix4(m));
  });
  return seen;
}

/** Renders one item to an image data URL. Throws when WebGL cannot draw, so a blank picture is never saved. */
export function thumbnail(key, size = 320) {
  clearTimeout(idle);
  if (kit?.renderer.getContext().isContextLost()) release();
  kit ??= setup(size);
  const { renderer, scene, camera, sun } = kit, g = buildFurniture(key);
  try {
    scene.add(g);
    const box = new THREE.Box3().setFromObject(g), c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length() / 2 + 0.2;
    camera.position.set(6, 5.2, 7.5).setLength(r + 20).add(c); camera.lookAt(c); camera.updateMatrixWorld();
    const b = viewBounds(g, camera), x = (b.min.x + b.max.x) / 2, y = (b.min.y + b.max.y) / 2, half = Math.max(b.max.x - b.min.x, b.max.y - b.min.y) / 2 / FILL;
    Object.assign(camera, { left: x - half, right: x + half, top: y + half, bottom: y - half }); camera.updateProjectionMatrix();
    sun.position.set(c.x + r, c.y + 2 * r, c.z + 1.5 * r); sun.target.position.copy(c);
    Object.assign(sun.shadow.camera, { left: -2 * r, right: 2 * r, top: 2 * r, bottom: -2 * r, near: 0.1, far: 6 * r }); sun.shadow.camera.updateProjectionMatrix();
    renderer.render(scene, camera);
    if (renderer.getContext().isContextLost()) throw new Error("WebGL context lost");
    return renderer.domElement.toDataURL("image/webp", 0.9); // (a browser without WebP encoding gives PNG)
  } finally {
    scene.remove(g); g.traverse((o) => { o.geometry?.dispose?.(); for (const m of [].concat(o.material ?? [])) m.dispose?.(); });
    idle = setTimeout(release, IDLE_MS);
  }
}
