// tests/player-carjack.test.mjs
// Taking another PLAYER's car on the road (lib/travelService.js carjackPlayer + tripPing), server side, pure Node on an in-memory db:
//   the server decides from what it knows (the thief on foot, fresh, within reach of the car's last reported spot; the car on the road right now; not blocked); ONE atomic update makes the
//   claim, so of two thieves exactly one gets it; the victim is told on their next report and that report is not stored; nobody can be reported in a taken car without having taken it;
//   and the car's OWNERSHIP is never touched: nothing is moved, copied or rewritten, and the car stays identifiable as its owner's however many times it changes hands.
import assert from "node:assert/strict";
import { makeDb } from "./fakedb.mjs";
import { tripPing, carjackPlayer, onTheRoad } from "../lib/travelService.js";

let n = 0; const ok = (name, c) => { assert.ok(c, name); n++; };
const rejects = async (name, p, status, re) => { let e = null; try { await p; } catch (x) { e = x; } assert.ok(e, name + ": it was refused"); assert.equal(e.status, status, name + ": status " + e.status + " " + e.message); if (re) assert.match(e.message, re, name); n++; };
const row = (o = {}) => ({ id: "c_aaaaaaaa11111111", userId: "u1", name: "Ada", hostel: "Awo", transport: "", activeCar: "", activeCarColor: "", placeId: "", placeAt: null, driverName: "", driverUntilWeek: 0, jailedUntil: null, suspendedUntil: null, expelled: false, expelledUntil: null, tripX: null, tripZ: null, tripH: null, tripMode: "", tripVeh: "", tripJackedBy: "", tripJackAt: null, tripAt: null, tripSeq: null, gender: "F", look: null, ...o });
const now = () => new Date(), ago = (ms) => new Date(Date.now() - ms);
const world = () => {
  const db = makeDb(["character", "block"]), T = db.T();
  T.character.push(
    row({ tripX: 100, tripZ: 100, tripH: 0, tripMode: "trek", tripAt: now() }),                                                                            // Ada, the thief, on foot
    row({ id: "c_bbbbbbbb22222222", userId: "u2", name: "Bayo", transport: "Daddy Benz", activeCar: "camry-2014", activeCarColor: "#c0392b", tripX: 104, tripZ: 100, tripH: 1.5, tripMode: "car", tripAt: now() }),   // Bayo, driving his own car, stopped beside her
    row({ id: "c_cccccccc33333333", userId: "u3", name: "Chidi", tripX: 101, tripZ: 101, tripH: 0, tripMode: "trek", tripAt: now() }),                       // Chidi, a second thief
    row({ id: "c_dddddddd44444444", userId: "u4", name: "Dayo", tripX: 600, tripZ: 600, tripH: 0, tripMode: "trek", tripAt: now() }));                        // Dayo, far away
  return { db, T, by: (u) => T.character.find((c) => c.userId === u) };
};
const BAYO = "22222222", VEH = "pc:22222222:camry-2014:#c0392b";

// ---------- the claim, and what it does and does not change ----------
{
  const { db, T, by } = world(), before = JSON.stringify({ a: by("u2").activeCar, c: by("u2").activeCarColor, t: by("u2").transport }), rowsBefore = T.character.length;
  const r = await carjackPlayer(db, "u1", { target: BAYO });
  ok("the claim is granted, with the car's model, colour and where it was", r.ok && r.veh === VEH && r.car === "camry-2014" && r.carColor === "#c0392b" && r.from.x === 104 && r.victim === "Bayo");
  ok("the victim's row is claimed for the thief, and nothing else about their car changes", by("u2").tripJackedBy === by("u1").id && !!by("u2").tripJackAt && JSON.stringify({ a: by("u2").activeCar, c: by("u2").activeCarColor, t: by("u2").transport }) === before);
  ok("the thief is handed the car string, written on their own row", by("u1").tripVeh === VEH);
  ok("no car record is made, moved or copied (no second ownership)", T.character.length === rowsBefore && T.character.filter((c) => c.activeCar === "camry-2014").length === 1 && by("u1").activeCar === "" && by("u1").transport === "");
  ok("the car shows the thief walking until they are in it", (await onTheRoad(db, "u4")).travellers.find((t) => t.name === "Ada").mode === "trek");

  // the thief is reported driving it
  const p = await tripPing(db, "u1", { x: 104, z: 100, h: 1.5, mode: "car", seq: 1, veh: VEH });
  ok("the thief is reported driving the car they took", p.ok === true && by("u1").tripMode === "car" && by("u1").tripVeh === VEH);
  const seen = (await onTheRoad(db, "u4")).travellers.find((t) => t.name === "Ada");
  ok("others see the thief in the owner's model and colour, and it says whose car it is", seen.mode === "car" && seen.car === "camry-2014" && seen.carColor === "#c0392b" && seen.ownedBy === BAYO);

  // the victim hears of it on their next report; that report is not stored
  const x0 = by("u2").tripX, v = await tripPing(db, "u2", { x: 105, z: 100, h: 1.5, mode: "car", seq: 7 });
  ok("the victim is told who took the car", v.ok === true && v.jacked?.by === "Ada");
  ok("their report that still says car is not stored: they are on foot, off the car, and no longer claimed", by("u2").tripX === x0 && by("u2").tripMode === "trek" && by("u2").tripVeh === "" && by("u2").tripJackedBy === "" && by("u2").tripJackAt === null);
  ok("their ownership record is still exactly theirs", by("u2").activeCar === "camry-2014" && by("u2").activeCarColor === "#c0392b" && by("u2").transport === "Daddy Benz");
  const v2 = await tripPing(db, "u2", { x: 105, z: 100, h: 1.5, mode: "trek", seq: 8 });
  ok("their next report, on foot, is stored as usual and carries no second notice", v2.ok === true && v2.jacked === undefined && by("u2").tripX === 105 && by("u2").tripMode === "trek");
  ok("the victim no longer appears in the car on the road, the thief does", (await onTheRoad(db, "u4")).travellers.filter((t) => t.mode === "car").map((t) => t.name).join() === "Ada");
  const end = await tripPing(db, "u1", { mode: "", seq: 2 });
  ok("when the thief's trip ends the car string is gone from them: nothing lingers", end.ok === true && by("u1").tripVeh === "" && by("u2").activeCar === "camry-2014");
}

// ---------- two thieves, one car ----------
{
  const { db: live, by } = world();
  // each thief reads a SNAPSHOT of the road (as with a real database, where two requests both read the car as unclaimed before either writes): only the one atomic update can decide between them
  const snap = (u) => ({ ...live, character: { ...live.character, findMany: async (a) => (await live.character.findMany(a)).map((r) => ({ ...r })) } }), db = live;
  const res = await Promise.allSettled([carjackPlayer(snap(), "u1", { target: BAYO }), carjackPlayer(snap(), "u3", { target: BAYO })]);
  const won = res.filter((r) => r.status === "fulfilled"), lost = res.filter((r) => r.status === "rejected");
  ok("exactly one of two simultaneous thieves gets the car", won.length === 1 && lost.length === 1);
  ok("the other is told someone else got there first", lost[0].reason.status === 409 && /got there first/i.test(lost[0].reason.message));
  const winnerId = won[0].value.veh && (by("u1").tripVeh ? by("u1").id : by("u3").id);
  ok("the car is claimed for the winner only; the loser has no car string", by("u2").tripJackedBy === winnerId && [by("u1"), by("u3")].filter((c) => c.tripVeh).length === 1);
  await rejects("a third try after the claim", carjackPlayer(live, "u3", { target: BAYO }), 409, /got there first|already have/i);
}

// ---------- what the server refuses ----------
{
  const { db, by } = world();
  await rejects("bad target", carjackPlayer(db, "u1", { target: "../../etc" }), 400); await rejects("no target", carjackPlayer(db, "u1", {}), 400);
  await rejects("a car that is not on the road", carjackPlayer(db, "u1", { target: "zzzzzzzz" }), 404, /not there/i);
  await rejects("a player who is on foot, not in a car", carjackPlayer(db, "u1", { target: "33333333" }), 404);
  await rejects("too far from the car", carjackPlayer(db, "u4", { target: BAYO }), 409, /too far/i);
  by("u1").tripAt = ago(30_000); await rejects("a thief whose last report is old", carjackPlayer(db, "u1", { target: BAYO }), 409, /on foot/i); by("u1").tripAt = now();
  by("u1").tripMode = "car"; await rejects("a thief who is in a car already", carjackPlayer(db, "u1", { target: BAYO }), 409, /on foot/i); by("u1").tripMode = "trek";
  by("u1").tripVeh = "npc:#aabbcc"; await rejects("a thief who has a car already", carjackPlayer(db, "u1", { target: BAYO }), 409, /already have/i); by("u1").tripVeh = "";
  by("u2").tripAt = ago(60_000); await rejects("a car whose driver has left the road", carjackPlayer(db, "u1", { target: BAYO }), 404); by("u2").tripAt = now();
  db.T().block.push({ id: "b1", blockerId: by("u2").id, blockedId: by("u1").id }); await rejects("a player who has blocked the thief: as far as the thief knows nobody is there", carjackPlayer(db, "u1", { target: BAYO }), 404, /not there/i);
  db.T().block.length = 0; db.T().block.push({ id: "b2", blockerId: by("u1").id, blockedId: by("u2").id }); await rejects("a player the thief has blocked", carjackPlayer(db, "u1", { target: BAYO }), 404);
  db.T().block.length = 0; by("u1").jailedUntil = new Date(Date.now() + 86_400_000); await rejects("a jailed player", carjackPlayer(db, "u1", { target: BAYO }), 403); by("u1").jailedUntil = null;
  ok("every refusal left the victim untouched", by("u2").tripJackedBy === "" && by("u1").tripVeh === "");
  ok("and with everything in order it works", (await carjackPlayer(db, "u1", { target: BAYO })).ok);
}

// ---------- nobody can be reported in a taken car without having taken it ----------
{
  const { db, by } = world();
  await rejects("a browser claiming a player's car it never took (no car of its own)", tripPing(db, "u3", { x: 101, z: 101, h: 0, mode: "car", seq: 1, veh: VEH }), 409, /do not have a car/i);
  ok("and it is not left on the road", by("u3").tripMode === "" && by("u3").tripVeh === "");
  by("u3").activeCar = "corolla"; by("u3").transport = "Daddy Benz";
  await tripPing(db, "u3", { x: 101, z: 101, h: 0, mode: "car", seq: 2, veh: VEH });
  ok("one who owns a car may drive it, but the claim to someone else's is dropped, not shown", by("u3").tripMode === "car" && by("u3").tripVeh === "");
  await rejects("someone with no claim on their row and no car of their own cannot be put in it", tripPing(db, "u1", { x: 100, z: 100, h: 0, mode: "car", seq: 3, veh: VEH }), 409, /do not have a car/i);
  ok("and nothing of it is left on their row", by("u1").tripVeh !== VEH && by("u1").tripMode === "");
  ok("a car string with another owner or model is not accepted for a claim that named the real one", (await tripPing(db, "u3", { x: 101, z: 101, h: 0, mode: "car", seq: 4, veh: "pc:22222222:ferrari:#c0392b" })).ok && by("u3").tripVeh !== "pc:22222222:ferrari:#c0392b");
}

// ---------- changing hands again: still its owner's car ----------
{
  const { db, T, by } = world(); T.character.push(row({ id: "c_eeeeeeee55555555", userId: "u5", name: "Efe", tripX: 101, tripZ: 100, tripH: 0, tripMode: "trek", tripAt: now() }));
  const r1 = await carjackPlayer(db, "u1", { target: BAYO }); await tripPing(db, "u1", { x: 104, z: 100, h: 1, mode: "car", seq: 1, veh: r1.veh });
  by("u1").tripX = 104; by("u1").tripAt = now();
  const r2 = await carjackPlayer(db, "u5", { target: by("u1").id.slice(-8) });
  ok("a car can be taken from the one who took it, and it is still named for its first owner", r2.ok && r2.veh === VEH && r2.victim === "Ada");
  ok("the first owner's record is still the only one", T.character.filter((c) => c.activeCar === "camry-2014").length === 1 && by("u2").activeCar === "camry-2014");
}


// ---------- the claim has two steps: pending until the thief is really in the car ----------
{
  const { db, by } = world(); await carjackPlayer(db, "u1", { target: BAYO });
  const x0 = by("u2").tripX, v1 = await tripPing(db, "u2", { x: 105, z: 100, h: 1.5, mode: "car", seq: 3 });
  ok("[pending] while the claim is only pending the victim is NOT told and is NOT put out: their report is stored as usual", v1.ok === true && v1.jacked === undefined && by("u2").tripX === 105 && by("u2").tripX !== x0 && by("u2").tripMode === "car" && by("u2").tripJackedBy === by("u1").id);
  await tripPing(db, "u1", { x: 104, z: 100, h: 1.5, mode: "car", seq: 1, veh: VEH });
  const v2 = await tripPing(db, "u2", { x: 106, z: 100, h: 1.5, mode: "car", seq: 4 });
  ok("[pending] the moment the thief is reported driving it, the victim is told on their next report", v2.jacked?.by === "Ada" && by("u2").tripMode === "trek" && by("u2").tripJackedBy === "" && by("u2").tripX === 105);
}
{ // the thief walks away: the claim is released, nobody is told, the thief's car string goes
  const { db, by } = world(); await carjackPlayer(db, "u1", { target: BAYO }); by("u2").tripJackAt = ago(25_000);
  const v = await tripPing(db, "u2", { x: 107, z: 100, h: 1.5, mode: "car", seq: 5 });
  ok("[abandoned] a claim nobody confirmed is released without a word: the victim keeps driving, their report is stored", v.ok === true && v.jacked === undefined && by("u2").tripJackedBy === "" && by("u2").tripMode === "car" && by("u2").tripX === 107);
  ok("[abandoned] and the car string the thief was handed is gone, so they cannot be reported in it afterwards", by("u1").tripVeh === "");
  await rejects("[abandoned] the thief cannot slip into it late", tripPing(db, "u1", { x: 104, z: 100, h: 1.5, mode: "car", seq: 2, veh: VEH }), 409, /do not have a car/i);
  ok("[abandoned] the car can be claimed again", (await carjackPlayer(db, "u3", { target: BAYO })).ok === true);
}
{ // a live claim blocks others; a stale one does not; a confirmed one never does
  const { db, by } = world(); await carjackPlayer(db, "u1", { target: BAYO });
  await rejects("[live] a claim made seconds ago blocks a second thief", carjackPlayer(db, "u3", { target: BAYO }), 409, /got there first/i);
  by("u2").tripJackAt = ago(25_000);
  const r = await carjackPlayer(db, "u3", { target: BAYO });
  ok("[stale] a claim nobody confirmed can be taken over", r.ok === true && by("u2").tripJackedBy === by("u3").id && by("u3").tripVeh === VEH);
  ok("[stale] and the earlier thief's car string is revoked", by("u1").tripVeh === "");
  await rejects("[stale] so the earlier thief cannot also be reported in it", tripPing(db, "u1", { x: 104, z: 100, h: 1.5, mode: "car", seq: 2, veh: VEH }), 409, /do not have a car/i);
  await tripPing(db, "u3", { x: 104, z: 100, h: 1.5, mode: "car", seq: 1, veh: VEH }); by("u2").tripJackAt = ago(60_000);   // older than a pending claim lives, younger than the notice window
  Object.assign(by("u1"), { tripX: 100, tripZ: 100, tripMode: "trek", tripAt: now(), tripVeh: "" });   // (the earlier refused report took them off the road: they are on foot beside the car again)
  await rejects("[confirmed] a claim whose thief is really in the car does not expire under them, however old, while the victim has not been told", carjackPlayer(db, "u1", { target: BAYO }), 409, /got there first/i);
  const told = await tripPing(db, "u2", { x: 108, z: 100, h: 1, mode: "car", seq: 9 });
  ok("[confirmed] and the victim is still told when they next report", told.jacked?.by === "Chidi" && by("u2").tripMode === "trek" && by("u2").tripJackedBy === "");
}
// ---------- a notice that is too old is not shown ----------
{
  const { db, by } = world(); await carjackPlayer(db, "u1", { target: BAYO }); by("u2").tripJackAt = ago(10 * 60_000);
  const v = await tripPing(db, "u2", { x: 106, z: 100, h: 1, mode: "car", seq: 9 });
  ok("a claim long ago is cleared silently: no notice, the report is stored as normal", v.jacked === undefined && by("u2").tripJackedBy === "" && by("u2").tripX === 106 && by("u2").tripMode === "car");
}

// ---------- a car taken from a TRAFFIC driver, as the client now reports it (the veh that used to be dropped) ----------
{
  const { db, by } = world();
  const near = await tripPing(db, "u1", { x: 110, z: 100, h: 0, mode: "car", seq: 1, veh: "npc:#2c5aa0" });
  ok("a player with no car, just on foot beside a traffic car, is accepted driving it", near.ok === true && by("u1").tripMode === "car" && by("u1").tripVeh === "npc:#2c5aa0");
  const seen = (await onTheRoad(db, "u4")).travellers.find((t) => t.name === "Ada");
  ok("others see it in that colour", seen.mode === "car" && seen.car === "camry-2014" && seen.carColor === "#2c5aa0");
  await rejects("the same report with no veh (how it was sent before) is refused: it reads as their own car, and they have none", tripPing(db, "u3", { x: 101, z: 101, h: 0, mode: "car", seq: 1 }), 409, /do not have a car/i);
  await rejects("and from nowhere near where they were on foot, it is refused too", tripPing(db, "u4", { x: 900, z: 900, h: 0, mode: "car", seq: 1, veh: "npc:#2c5aa0" }), 409, /do not have a car/i);
}
console.log(`player carjack passed: ${n} checks`);
