// tests/ride-server.test.mjs
// The server's side of rides (lib/travelService.js): where and when a ride began is recorded from the road reports, Skip Ride is recorded once and only for a ride really under way, and a fare is refused
// for a trip that could not honestly have finished (rideStillToGo, the check travel() makes before it records or charges anything). Pure Node, in-memory db, real place positions from the campus map.
import assert from "node:assert/strict";
import fs from "node:fs";
import { makeDb } from "./fakedb.mjs";
import { GameError } from "../lib/gameService.js";
import { tripPing, tripSkip, rideStillToGo, placePosition } from "../lib/travelService.js";
import { minTravelMs, TRAVEL_LIMITS, SKIP_AFTER } from "../lib/travel.js";

const places = JSON.parse(fs.readFileSync(new URL("../public/data/oau-campus.json", import.meta.url), "utf8")).places.filter((p) => p.x != null);
// two places a good way apart (over 2 km), and two close together (under 400 m)
let far = null, near = null;
for (const a of places) for (const b of places) { const d = Math.hypot(a.x - b.x, a.z - b.z); if (!far && d > 2000) far = { a, b, d }; if (!near && a !== b && d < 400 && d > 50) near = { a, b, d }; }
assert.ok(far && near, "the map has near and far places");
assert.deepEqual(placePosition(far.b.id), { x: far.b.x, z: far.b.z }, "the server knows where a place is");
assert.equal(placePosition("nowhere"), null);
assert.ok(placePosition("bld_" + JSON.parse(fs.readFileSync(new URL("../public/data/oau-campus.json", import.meta.url), "utf8")).buildings[0].id), "and where a building is");

// ---- the fare check ----
const NOW = 2_000_000_000_000, ago = (s) => new Date(NOW - s * 1000);
const ride = (o = {}) => ({ tripStartAt: ago(5), tripStartX: far.a.x, tripStartZ: far.a.z, tripSkipAt: null, activeCar: "", ...o });
const need = minTravelMs(far.d, "keke") / 1000;
assert.ok(need > 100, `a ${Math.round(far.d)} m keke ride cannot honestly take less than about ${Math.round(need)} s`);
assert.ok(rideStillToGo(ride(), { to: far.b.id, mode: "keke", now: NOW }) > 0, "paid for 5 s after it began: refused");
assert.ok(rideStillToGo(ride({ tripStartAt: ago(need * 0.5) }), { to: far.b.id, mode: "keke", now: NOW }) > 0, "half way through the quickest it can be done: refused");
assert.equal(rideStillToGo(ride({ tripStartAt: ago(need + 2) }), { to: far.b.id, mode: "keke", now: NOW }), 0, "after the quickest it can be done: fine");
assert.equal(rideStillToGo(ride({ tripStartAt: ago(600) }), { to: far.b.id, mode: "keke", now: NOW }), 0, "a long ride: fine");
const togo = rideStillToGo(ride({ tripStartAt: ago(10) }), { to: far.b.id, mode: "keke", now: NOW }); assert.ok(Math.abs(togo - (need * 1000 - 10_000)) < 50, "it says how long is left");
assert.ok(rideStillToGo(ride({ tripStartAt: ago(5) }), { to: far.b.id, mode: "bus", now: NOW }) > 0, "a bus ride is checked too");
// a skipped ride may finish sooner, but never instantly
assert.equal(rideStillToGo(ride({ tripSkipAt: ago(1), tripStartAt: ago(SKIP_AFTER + 10) }), { to: far.b.id, mode: "keke", now: NOW }), 0, "a skipped ride that has had time for the skip: fine");
assert.ok(rideStillToGo(ride({ tripSkipAt: ago(0.5), tripStartAt: ago(3) }), { to: far.b.id, mode: "keke", now: NOW }) > 0, "a skipped ride paid for 3 s in: refused");
// what is not judged
assert.equal(rideStillToGo({ tripStartAt: null, tripStartX: null, tripStartZ: null }, { to: far.b.id, mode: "keke", now: NOW }), 0, "a trip the server never saw begin is not refused");
assert.equal(rideStillToGo(ride(), { to: far.b.id, mode: "trek", now: NOW }), 0, "walking has no fare to refuse");
assert.equal(rideStillToGo(ride(), { to: "nowhere", mode: "keke", now: NOW }), 0, "an unknown place is not judged here (the destination is validated separately)");
assert.equal(rideStillToGo(ride({ tripStartAt: ago(3 * 3600) }), { to: far.b.id, mode: "keke", now: NOW }), 0, "an old ride record says nothing about this trip");
assert.equal(rideStillToGo(ride({ tripStartX: near.a.x, tripStartZ: near.a.z }), { to: near.b.id, mode: "keke", now: NOW }), 0, "a short hop is within the slack (" + TRAVEL_LIMITS.rideSlackM + " m): never refused");
assert.equal(rideStillToGo(ride({ tripStartAt: ago(1) }), { to: far.b.id, mode: "car", now: NOW }) <= minTravelMs(far.d, "car") + 5, true, "your own car (or one with a hired driver) is held to the car's lenient bound");

// ---- the ride record, from the road reports ----
const db = makeDb(["character", "block"]), T = db.T();
const row = (o = {}) => ({ id: "c_aaaaaaaa11111111", userId: "u1", name: "Ada", hostel: "Awo", transport: "", activeCar: "", placeId: "", placeAt: null, driverName: "", driverUntilWeek: 0, jailedUntil: null, suspendedUntil: null, expelled: false, expelledUntil: null, tripX: null, tripZ: null, tripH: null, tripMode: "", tripAt: null, tripSeq: null, tripStartAt: null, tripStartX: null, tripStartZ: null, tripSkipAt: null, gender: "F", look: null, ...o });
T.character.push(row());
const me = () => T.character.find((c) => c.userId === "u1");
const reject = async (p, code) => { try { await p; } catch (e) { assert.ok(e instanceof GameError, "a GameError: " + e); assert.equal(e.status, code); return e; } assert.fail("expected a refusal"); };
let seq = 1;

await reject(tripSkip(db, "u1"), 409);   // nothing under way
await tripPing(db, "u1", { x: 100, z: 100, h: 0, mode: "trek", seq: seq++ });
assert.equal(me().tripStartAt, null, "walking is not a ride: nothing is recorded");
await reject(tripSkip(db, "u1"), 409);

await tripPing(db, "u1", { x: 110, z: 100, h: 0, mode: "keke", seq: seq++ });
const began = me().tripStartAt; assert.ok(began instanceof Date, "the first report of a ride records when it began"); assert.equal(me().tripStartX, 110); assert.equal(me().tripStartZ, 100);
await tripPing(db, "u1", { x: 118, z: 100, h: 0, mode: "keke", seq: seq++ });
assert.equal(+me().tripStartAt, +began, "later reports of the same ride leave it alone"); assert.equal(me().tripStartX, 110);
await reject(tripSkip(db, "u1"), 409);   // it has only just started
assert.equal(me().tripSkipAt, null, "a skip asked for too early is not recorded");

me().tripStartAt = new Date(Date.now() - (SKIP_AFTER + 1) * 1000);
assert.deepEqual(await tripSkip(db, "u1"), { ok: true }); assert.ok(me().tripSkipAt instanceof Date, "recorded once the ride has been travelling");
const skippedAt = +me().tripSkipAt;
assert.deepEqual(await tripSkip(db, "u1"), { ok: true, duplicate: true }); assert.equal(+me().tripSkipAt, skippedAt, "asking again changes nothing");

await tripPing(db, "u1", { x: 130, z: 100, h: 0, mode: "trek", seq: seq++ });   // walking to the door after the ride
assert.ok(me().tripStartAt && me().tripSkipAt, "walking to the door keeps the ride record: the fare is paid after the ride");
await tripPing(db, "u1", { x: 140, z: 100, h: 0, mode: "keke", seq: seq++ });
assert.equal(me().tripSkipAt, null, "boarding again after walking is a new ride, so the old skip is forgotten");

// a ride after a long silence (a refresh, a dropped connection) is a new ride: its skip is forgotten
me().tripAt = new Date(Date.now() - 60_000);
await tripPing(db, "u1", { x: 150, z: 100, h: 0, mode: "keke", seq: seq++ });
assert.equal(me().tripSkipAt, null, "a new ride starts without a skip"); assert.ok(+me().tripStartAt > Date.now() - 5000, "and with its own start");
// a different kind of ride is a new ride
me().tripSkipAt = new Date(); await tripPing(db, "u1", { x: 160, z: 100, h: 0, mode: "bus", seq: seq++ }); assert.equal(me().tripSkipAt, null, "a bus after a keke is a new ride");
// the trip ends: the record goes with it
await tripPing(db, "u1", { seq: seq++ });
assert.deepEqual([me().tripStartAt, me().tripStartX, me().tripStartZ, me().tripSkipAt, me().tripMode], [null, null, null, null, ""], "the end of the trip clears the ride record");
await reject(tripSkip(db, "u1"), 409);
const needD = minTravelMs(far.d, "car", true) / 1000, needOwn = minTravelMs(far.d, "car", false) / 1000; assert.ok(needD > needOwn * 1.2, `a hired driver (${Math.round(needD)} s) is slower than driving yourself (${Math.round(needOwn)} s)`);
// a hired-driver ride is held to the driver's pace, and only while a driver is really hired
assert.ok(rideStillToGo(ride({ tripDriven: true, tripStartAt: ago(needD * 0.9) }), { to: far.b.id, mode: "car", now: NOW }) > 0, "a hired-driver car ride that took less than the driver can drive it: refused");
assert.equal(rideStillToGo(ride({ tripDriven: false, tripStartAt: ago(needD * 0.9) }), { to: far.b.id, mode: "car", now: NOW }), 0, "driving yourself is held to the car's own pace");
await tripPing(db, "u1", { seq: seq++ });
db.gameClock = { findUnique: async () => ({ startedAt: new Date(Date.now() - 20 * 7 * 864e5), campusEpoch: new Date(), campusStartWeek: 1, energyRefilledAt: null }) };
me().transport = "Daddy Benz";
await tripPing(db, "u1", { x: 10, z: 10, h: 0, mode: "car", seq: seq++, drv: true });
assert.equal(me().tripDriven, false, "a browser cannot claim a hired driver when none is hired");
await tripPing(db, "u1", { seq: seq++ }); Object.assign(me(), { driverName: "Mr Bayo", driverUntilWeek: 9999 });
await tripPing(db, "u1", { x: 10, z: 10, h: 0, mode: "car", seq: seq++, drv: true });
assert.equal(me().tripDriven, true, "with a driver really hired, the ride is held to the driver's pace");
await tripPing(db, "u1", { seq: seq++ }); await tripPing(db, "u1", { x: 10, z: 10, h: 0, mode: "car", seq: seq++ });
assert.equal(me().tripDriven, false, "and a ride you drive yourself is not");
console.log("ride server passed: ride start recorded from reports, skip recorded once and only for a ride under way, fares refused for trips that could not have finished");
