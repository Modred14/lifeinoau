// buildPlot can leave the garage out (the /buy preview shows a house and a small compound only); with it left in nothing changes.
const THREE = await import("three"), { buildPlot } = await import("../lib3d/plot3d.js"), { roomFor } = await import("../lib/room.js");
let bad = 0; const chk = (n, ok, x = "") => { console.log(`${ok ? "OK  " : "FAIL"} ${n}${ok ? "" : " -> " + x}`); if (!ok) { bad++; process.exitCode = 1; } };
const mat = (c, o = {}) => new THREE.MeshBasicMaterial({ color: c }), tree = () => new THREE.Group();
const count = (g) => { let n = 0; g.traverse((o) => { if (o.isMesh) n++; }); return n; };
for (const h of ["Awo", "Off-campus", "2-Bedroom Flat", "4-Bedroom House"]) {
  const room = roomFor(h, "p"), full = buildPlot(room, { mat, tree }), bare = buildPlot(room, { mat, tree, garage: false });
  chk(`${h}: the default plot still has its garage; the preview plot has noticeably fewer parts`, count(bare.group) < count(full.group) - 20, `${count(bare.group)} vs ${count(full.group)}`);
  chk(`${h}: the plot data (bays, lane) the vehicle systems read is unchanged by the preview option`, JSON.stringify(full.plot.bays) === JSON.stringify(bare.plot.bays) && !!full.plot.garage);
}
console.log(bad ? `\n${bad} check(s) failed` : "\nAll checks passed");

// ---- the Buy mode on /home is the preview: it draws no garage and no parked vehicles; the walkable home keeps both ----
{
  const { readFileSync } = await import("node:fs"), gh = readFileSync(new URL("../components/GameHome.js", import.meta.url), "utf8"), rs = readFileSync(new URL("../lib3d/room.js", import.meta.url), "utf8");
  chk("the Buy-mode RoomStage on /home is given garage={false}", /<RoomStage[\s\S]*?garage=\{false\}/.test(gh));
  chk("the room scene draws no garage, no parked vehicles and frames only the house and a small compound when garage is false, and the walkable home (HomeWorld) never sets it", /cb\.garage === false \? \[\] : list/.test(rs) && /garage: cb\.garage !== false/.test(rs) && /noGarage/.test(rs) && !/garage=\{false\}/.test(readFileSync(new URL("../components/HomeWorld.js", import.meta.url), "utf8")));
  console.log(bad ? `\n${bad} check(s) failed` : "\nAll garage-wiring checks passed");
}

// ---- the Buy preview's compound is SMALL: the house fills the picture ----
{
  const { compactPlotFor, plotFor, reachOf } = await import("../lib/plot.js"), THREEm = await import("three"), { buildPlot } = await import("../lib3d/plot3d.js");
  for (const h of ["Awo", "Ojaja", "Off-campus", "1-Bedroom Flat", "2-Bedroom Flat", "3-Bedroom House", "4-Bedroom House"]) {
    const room = roomFor(h, "p"), full = plotFor(room), c = compactPlotFor(room, []);
    const houseShare = (room.w * room.d) / ((c.plot.x1 - c.plot.x0) * (c.plot.z1 - c.plot.z0)), fullShare = (room.w * room.d) / ((full.plot.x1 - full.plot.x0) * (full.plot.z1 - full.plot.z0));
    chk(`${h}: the preview compound is much smaller than the real plot and the house is a bigger share of it (${(fullShare * 100).toFixed(0)}% -> ${(houseShare * 100).toFixed(0)}%)`, houseShare > fullShare * 2.2 && c.plot.side < full.plot.side, `${houseShare} ${fullShare}`);
    chk(`${h}: it keeps the house, the front door's footpath, a pedestrian gate and the road, and has no driveway or vehicle gate`, c.plot.x0 <= 0 && c.plot.x1 >= room.w && c.plot.z0 <= 0 && c.plot.z1 > room.d + 3 && c.path.length > 0 && c.path.every((r) => r.z1 <= c.kerb) && c.road.z0 > c.plot.z1 && !c.gate && !c.drive && c.footGate.x0 >= c.plot.x0 && c.footGate.x1 <= c.plot.x1);
    const reach = [{ x0: room.w + 8, x1: room.w + 10, z0: 2, z1: 4 }, { x0: -3.5, x1: -2.5, z0: room.d + 7, z1: room.d + 8 }], cr = compactPlotFor(room, reach);
    chk(`${h}: it grows to hold things already standing outside, but never past the real plot`, cr.plot.x1 >= room.w + 11 && cr.plot.x0 <= Math.max(-4.5, full.plot.x0) && cr.plot.z1 >= room.d + 9 && cr.plot.x0 >= full.plot.x0 && cr.plot.z1 <= full.plot.z1);
    const mat = (c) => new THREEm.MeshBasicMaterial({ color: c }), tree = () => new THREEm.Group(), count = (g) => { let n = 0; g.traverse((o) => { if (o.isMesh) n++; }); return n; };
    const bare = buildPlot(room, { mat, tree, garage: false }), whole = buildPlot(room, { mat, tree });
    chk(`${h}: the compact plot draws far fewer parts than the real one (lighter on phones)`, count(bare.group) < count(whole.group) * 0.7, `${count(bare.group)} vs ${count(whole.group)}`);
  }
  const room = roomFor("2-Bedroom Flat", "p"), items = [{ key: "generator", x: room.w + 6, z: 3, rot: 0, placed: true }, { key: "sofa", x: 1, z: 1, rot: 0, placed: true }];
  chk("reachOf lists outdoor pieces only (a sofa inside the house is not 'outside')", (() => { const r = reachOf(room, items); return r.length === 1 && r[0].x0 === room.w + 6; })());
  console.log(bad ? `\n${bad} check(s) failed` : "\nAll compact-compound checks passed");
}
