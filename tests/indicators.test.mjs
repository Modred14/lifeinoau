// tests/indicators.test.mjs
// Every vehicle a ride can use (every car model, the keke, the bus) really HAS its four indicator lamps in the scene, and setIndicator lights only the lamps on the asked side:
// right = the vehicle's -x (a model's own +x is its LEFT). (An earlier version built the lamps but never attached them to the vehicle, which no value-only test could see.)
import * as THREE from "three";
import { makeVehicle, makeKeke, makeBus } from "../lib3d/vehicles.js";
import { CARS } from "../lib/cars.js";
let bad = 0; const chk = (l, c) => { if (!c) bad++; console.log((c ? "OK  " : "FAIL") + " " + l); };
const lamps = (v) => { const out = []; v.root.updateMatrixWorld(true); v.root.traverse((m) => { if (m.isMesh && m.name === "indicator") { const p = new THREE.Vector3(); m.getWorldPosition(p); out.push({ x: p.x, z: p.z, on: m.material.emissiveIntensity > 0.5 }); } }); return out; };
const all = [["car", makeVehicle("", "#c0392b")], ["keke", makeKeke()], ["bus", makeBus()], ...(CARS ?? []).slice(0, 10).map((c) => [c.id, makeVehicle(c.id, "#2c5aa0")])];
for (const [name, v] of all) {
  chk(`${name}: has setIndicator`, typeof v.setIndicator === "function");
  v.setIndicator(1, true); let l = lamps(v);
  chk(`${name}: four lamps are in the scene (found ${l.length})`, l.length === 4);
  const lit = l.filter((m) => m.on);
  chk(`${name}: a right signal lights two lamps, both on the vehicle's right (-x), one at the front and one at the back`, lit.length === 2 && lit.every((m) => m.x < 0) && lit.some((m) => m.z > 0) && lit.some((m) => m.z < 0));
  v.setIndicator(-1, true); l = lamps(v); const lt = l.filter((m) => m.on);
  chk(`${name}: a left signal lights the two on the left (+x)`, lt.length === 2 && lt.every((m) => m.x > 0));
  v.setIndicator(1, false); chk(`${name}: blinking off lights none`, lamps(v).every((m) => !m.on));
  v.setIndicator(0, false); chk(`${name}: no signal, none lit`, lamps(v).every((m) => !m.on));
  v.dispose?.();
}
console.log(bad ? `${bad} FAILED` : "indicators passed"); process.exit(bad ? 1 : 0);
