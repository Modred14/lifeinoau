// lib/travelService.js
// Server side of travelling: paying the fare when you arrive, where each player is, who else is at a place, and the Hire app's driver.
// Money moves through the ledger like everything else (the fare goes to the TRANSPORT account), once per trip, whatever happens to the request.
import fs from "node:fs";
import path from "node:path";
import { currentWeek, serverNow } from "./clock.js";
import { isJailed, isRestricted, jailedMessage, suspendedMessage, expelledMessage, isSuspended, CUSTODY_PLACE, CUSTODY_NAME } from "./discipline.js";
import { transferInTx, InsufficientFunds } from "./ledger.js";
import { GameError, loadLocked, start, needReq } from "./gameService.js";
import { cached, scopeOf } from "./cache.js";
import { withExtras } from "../lib3d/mapExtras.js";
import { shapePeople } from "./playerPresence.js";
import { busyIds, busyConfig, ROAD_FRESH_MS } from "./busyPlaces.js";
import { interiorOf } from "./activityService.js";
import { cellsOf, cellFor, cellSpot } from "./custodyCells.js";
import { isClub, clubOf, isNightTime, closedMessage } from "./clubs.js";
import { MODES, FARE_NAIRA, FARE_MEMO, fareKobo, isMode, clampPing, minTravelMs, SKIP_AFTER, ownsCar, driverPlan, DRIVER_PLANS, driverNameFor, driverActive, homePlace, placeOf, isPlaceId, PRESENCE_MINUTES, PRESENCE_MAX } from "./travel.js";

// ---- which places exist ----
let known; // { places: Set, buildings: Set } or null when the map file cannot be read (then only the shape of the id is checked)
function knownPlaces() {
  if (known !== undefined) return known;
  try {
    const d = withExtras(JSON.parse(fs.readFileSync(path.join(process.cwd(), "public", "data", "oau-campus.json"), "utf8")));
    known = { places: new Set(d.places.map((p) => p.id)), buildings: new Set(d.buildings.map((b) => b.id)), info: new Map(d.places.map((p) => [p.id, { name: p.name, kind: p.kind, offmap: !!p.offmap, x: p.x, z: p.z }])),
      at: new Map([...d.places.filter((p) => p.x != null && p.z != null).map((p) => [p.id, { x: p.x, z: p.z }]), ...d.buildings.filter((b) => b.pts?.length).map((b) => ["bld_" + b.id, { x: b.pts.reduce((a, q) => a + q[0], 0) / b.pts.length, z: b.pts.reduce((a, q) => a + q[1], 0) / b.pts.length }])]) };
  } catch { known = null; }
  return known;
}
/** Is this a place on the map a player can go to? Places the map has no position for yet (some faculties, the town areas) are not. */
export function placeExists(id) {
  if (!isPlaceId(id)) return false;
  const k = knownPlaces(); if (!k) return true;
  return id.startsWith("bld_") ? k.buildings.has(Number(id.slice(4))) : k.places.has(id);
}

/** Where a place (or building) is on the map, { x, z } in metres; null when the map file cannot be read or the place has no position. */
export const placePosition = (id) => knownPlaces()?.at.get(id) ?? null;

const me = async (db, userId) => {
  const c = await db.character.findUnique({ where: { userId }, select: { id: true, name: true, hostel: true, transport: true, activeCar: true, placeId: true, placeAt: true, driverName: true, driverUntilWeek: true, jailedUntil: true, suspendedUntil: true, expelled: true, expelledUntil: true, tripX: true, tripZ: true, tripMode: true, tripVeh: true, tripJackedBy: true, tripJackAt: true, tripAt: true, tripSeq: true, tripStartAt: true, tripDriven: true, tripStartX: true, tripStartZ: true, tripSkipAt: true } });
  if (!c) throw new GameError("Create a character first.", 404);
  return c;
};
// Players serving a sentence are held at Floor O, so they are only ever seen THERE (never "out and about"), and for as long as the sentence lasts
// whether or not their screen is open: a prisoner does not drop off the list when a browser tab closes.
const free = (now) => [{ OR: [{ jailedUntil: null }, { jailedUntil: { lte: now } }, { placeId: CUSTODY_PLACE }] }];
const heldAt = (now) => ({ jailedUntil: { gt: now } });
/** Where this player is: Floor O for as long as they are in custody, whatever else is stored. */
const whereIs = (c, now) => (isJailed(c, now) ? CUSTODY_PLACE : placeOf(c));

/** The cell a prisoner is held in: { id, name, x0, z0, x1, z1, cx, cz, floor } (the scene puts them there and keeps them in). */
const cellInfo = (c) => { const cell = cellFor(cellsOf(interiorOf(CUSTODY_PLACE)?.compiled), c.id); return cell ? { ...cell, spot: cellSpot(cell) } : null; };

/** Where the player is, what they can use to get around, and (with `at`) who else is at that place right now. */
export async function getTravel(db, userId, { at } = {}) {
  const c = await me(db, userId), week = await currentWeek(db), now = serverNow(), here = whereIs(c, now);
  const out = { serverNow: now, placeId: here, custody: isJailed(c, now) ? { place: CUSTODY_PLACE, name: CUSTODY_NAME, releaseAt: c.jailedUntil, cell: cellInfo(c) } : null, home: homePlace(c.hostel), hasCar: ownsCar(c), driver: driverActive(c, week) ? { name: c.driverName, untilWeek: c.driverUntilWeek, weeksLeft: c.driverUntilWeek - week + 1 } : null,
    fares: Object.fromEntries(MODES.map((m) => [m, fareKobo(m).toString()])), week };
  if (at != null) {
    if (!isPlaceId(at)) throw new GameError("No such place.", 404);
    out.people = await peopleAt(db, c, at);
  }
  return out;
}

/**
 * Real players seen at a place in the last few minutes, without anyone who has blocked you or whom you have blocked. Public details only.
 * Players who have reported a fresh position inside this building also carry x, z, floor (and anim while they are doing an activity), so the
 * building can draw them. Never lists you, and only ever lists characters (real players), never NPCs.
 */
async function peopleAt(db, c, placeId) {
  const now = new Date(), since = new Date(now.getTime() - PRESENCE_MINUTES * 60_000);
  const [rows, blocks] = await Promise.all([
    db.character.findMany({ where: { placeId, OR: [{ placeAt: { gte: since } }, heldAt(now)], id: { not: c.id }, AND: free(now), user: { status: { not: "DELETED" } } }, orderBy: { placeAt: "desc" }, take: PRESENCE_MAX + 20,
      select: { id: true, name: true, gender: true, level: true, look: true, jailedUntil: true, inPlace: true, inX: true, inZ: true, inFloor: true, inAt: true, danceStyle: true, danceUntil: true, faculty: { select: { name: true } } } }),
    db.block.findMany({ where: { OR: [{ blockerId: c.id }, { blockedId: c.id }] }, select: { blockerId: true, blockedId: true } }),
  ]);
  const standing = rows.filter((r) => r.inPlace === placeId && r.inAt && +now - +r.inAt <= 60_000).map((r) => r.id);
  const runs = standing.length ? await db.activityRun.findMany({ where: { characterId: { in: standing }, status: "RUNNING", endsAt: { gt: now } }, select: { characterId: true, activityId: true, status: true, endsAt: true } }) : [];
  const cells = placeId === CUSTODY_PLACE ? cellsOf(interiorOf(placeId)?.compiled) : [];
  return shapePeople({ rows, blocks, runs, selfId: c.id, placeId, now: +now, max: PRESENCE_MAX, cells });
}

/** How many players are at each place right now (you not counted), for the little numbers on the map. Shared for a few seconds between everyone who asks. */
export async function placeCounts(db, userId) {
  const c = await me(db, userId), now = new Date();
  const all = await cached(`pc:${scopeOf(db)}`, 8_000, async () => {
    const rows = await db.character.groupBy({ by: ["placeId"], where: { placeId: { not: "" }, OR: [{ placeAt: { gte: new Date(Date.now() - PRESENCE_MINUTES * 60_000) } }, heldAt(new Date())], AND: free(new Date()), user: { status: { not: "DELETED" } } }, _count: { _all: true } });
    return Object.fromEntries(rows.map((r) => [r.placeId, r._count._all]));
  });
  const counts = { ...all };
  if (c.placeId && counts[c.placeId] && ((c.placeAt && now - c.placeAt < PRESENCE_MINUTES * 60_000) || isJailed(c, now))) counts[c.placeId] -= 1;
  for (const k of Object.keys(counts)) if (counts[k] <= 0) delete counts[k];
  return { counts };
}

/**
 * Which named places are busy right now, for the "a lot of people are at ..." notice. Answers { places: [{ id, name }] }, busiest first, and NOTHING else: no head
 * counts, no players, no positions (the rules are in lib/busyPlaces.js).
 *
 * Only players who are really gathered are counted, from the same presence the map already keeps (nothing new is stored or polled): a character standing at a
 * place whose last report is under PRESENCE_MINUTES old (so a closed tab or a dropped connection stops counting within minutes), not held in custody, not
 * deleted, and not on the road (a trip reported in the last few seconds means passing by). Each character is one row, so nobody is counted twice. The
 * count is one grouped query shared between everybody for a few seconds. The place you are standing in is never named to you, and a place the map has no
 * name for (an unnamed building, a billboard, Floor O) is never named at all. If the map file cannot be read nothing can be named, so nothing is said.
 */
export async function busyPlaces(db, userId) {
  const c = await me(db, userId), now = serverNow(), k = knownPlaces();
  if (!k?.info) return { places: [] };
  const counts = await cached(`busy:${scopeOf(db)}`, 15_000, async () => {
    const t = new Date(), fresh = new Date(+t - PRESENCE_MINUTES * 60_000), onRoad = new Date(+t - ROAD_FRESH_MS);
    const rows = await db.character.groupBy({ by: ["placeId"], where: { placeId: { notIn: ["", CUSTODY_PLACE] }, placeAt: { gte: fresh },
      AND: [{ OR: [{ jailedUntil: null }, { jailedUntil: { lte: t } }] }, { OR: [{ tripAt: null }, { tripAt: { lt: onRoad } }] }], user: { status: { not: "DELETED" } } }, _count: { _all: true } });
    return Object.fromEntries(rows.map((r) => [r.placeId, r._count._all]));
  });
  if (isJailed(c, now)) return { places: [] }; // a prisoner is told nothing about the world outside
  const eligible = (id) => { const p = k.info.get(id); return !!p?.name && !p.offmap && p.kind !== "billboard" && id !== CUSTODY_PLACE; };
  const ids = busyIds(counts, { cfg: busyConfig(), exclude: [whereIs(c, now)], eligible });
  return { places: ids.map((id) => ({ id, name: k.info.get(id).name })) };
}

/** The map pings this every minute while it is open, so other players keep seeing you where you are. A player in custody is always at Floor O: the ping can only confirm that. */
export async function ping(db, userId) {
  const c = await me(db, userId), now = new Date(serverNow()), here = whereIs(c, +now);
  // A ping that was read just before an arrest must not move the prisoner back out of Floor O: only a player who is still free can be placed anywhere else.
  const where = here === CUSTODY_PLACE ? { id: c.id } : { id: c.id, OR: [{ jailedUntil: null }, { jailedUntil: { lte: now } }] };
  await db.character.updateMany({ where, data: { placeId: here, placeAt: now } });
  return { ok: true, placeId: here };
}

/**
 * You stepped out of a building: forget where you stood inside it, so other players stop seeing you in there at once (instead of after a few seconds).
 * Walking back in starts at the door again, exactly as arriving does.
 */
export async function leaveBuilding(db, userId) {
  const c = await me(db, userId);
  await db.character.updateMany({ where: { id: c.id }, data: { inPlace: "", inX: null, inZ: null, inAt: null } });
  return { ok: true };
}

/**
 * You have arrived: pay the fare and be at the new place. Called once per trip when the vehicle stops (or when a trekker reaches the door).
 * `requestId` makes a repeated request harmless. Trek is free and only moves you.
 */
// ---- rides are checked on the server ----
/** A ride report after a gap longer than this is a new ride (a refresh or a dropped connection in between). */
const RIDE_GAP_MS = 30_000;
/** A ride that began longer ago than this says nothing about the trip being paid for. */
const RIDE_RECORD_MAX_MS = 2 * 60 * 60_000;
const isRide = (m) => m === "keke" || m === "bus" || m === "car";
const RIDE_RECORD_CLEARED = { tripStartAt: null, tripStartX: null, tripStartZ: null, tripSkipAt: null, tripDriven: false };

/**
 * Could this trip honestly have finished by now? From where the ride began to the place being paid for, at the fastest the vehicle is ever driven (lib/travel.js minTravelMs), or, for a ride the player
 * skipped (recorded by tripSkip, which only accepts it once the ride has really been travelling), at the quickest a skip allows. Judged only when the server saw the ride begin and knows both places:
 * a trip it never saw (no road reports) is not refused. Your own car, or one with a hired driver (the server cannot tell which), is held to the car's own top speed, which is the lenient bound.
 * Returns the milliseconds still to go (0 when the trip is fine).
 */
export function rideStillToGo(c, { to, mode, now = Date.now() }) {
  if (!isRide(mode) || !c.tripStartAt || c.tripStartX == null || c.tripStartZ == null) return 0;
  const began = +new Date(c.tripStartAt), dest = placePosition(to);
  if (!dest || now - began > RIDE_RECORD_MAX_MS || now < began) return 0;
  const need = minTravelMs(Math.hypot(dest.x - c.tripStartX, dest.z - c.tripStartZ), mode, !!c.tripDriven, c.activeCar || null, { skipped: !!c.tripSkipAt });
  return Math.max(0, need - (now - began));
}

/**
 * Skip Ride: the player asks to skip the rest of this ride. The server records it once, and only for a ride in progress that has been travelling for at least SKIP_AFTER seconds (a second of leeway for
 * report timing). The record is what lets travel() accept a ride finished sooner than the road allows; asking again changes nothing, and it is never a way to pay less (the fare is the fare).
 */
export async function tripSkip(db, userId) {
  const c = await me(db, userId), now = Date.now();
  if (!isRide(c.tripMode) || !c.tripAt || now - +new Date(c.tripAt) > RIDE_GAP_MS || !c.tripStartAt) throw new GameError("There is no ride to skip.", 409);
  if (c.tripSkipAt) return { ok: true, duplicate: true };
  if (now - +new Date(c.tripStartAt) < (SKIP_AFTER - 1) * 1000) throw new GameError("The ride has only just started.", 409);
  const r = await db.character.updateMany({ where: { id: c.id, tripSkipAt: null, tripStartAt: c.tripStartAt }, data: { tripSkipAt: new Date(now) } });
  return r.count === 0 ? { ok: true, duplicate: true } : { ok: true };
}

export async function travel(db, userId, { to, mode, requestId }) {
  needReq(requestId);
  if (!isMode(mode)) throw new GameError("Pick how you want to travel.");
  if (!placeExists(to)) throw new GameError("That place is not on the map yet.", 404);
  if (isClub(to) && !isNightTime(serverNow())) throw new GameError(closedMessage(clubOf(to), serverNow()), 403); // the clubs only open at night: no trip, and no fare, to a shut club
  const week = await start(db, userId), fare = fareKobo(mode);
  try {
    return await db.$transaction(async (tx) => {
      const c = await loadLocked(tx, userId);
      if (mode === "car" && !ownsCar(c)) throw new GameError("You do not have a car.", 409);
      const togo = rideStillToGo(c, { to, mode });
      if (togo > 0) throw new GameError("You have not reached there yet.", 409);   // before anything is recorded or charged: the same request can be made again once the ride could have finished
      await tx.actionLog.create({ data: { characterId: c.id, requestId, action: "trip", gameWeek: week } }); // P2002 on replay
      if (fare > 0n) {
        const sink = await tx.account.findUnique({ where: { systemName: "TRANSPORT" } });
        await transferInTx(tx, { fromId: c.account.id, toId: sink.id, amount: fare, memo: FARE_MEMO[mode], key: `trip:${c.id}:${requestId}`, week });
      }
      await tx.character.update({ where: { id: c.id }, data: { placeId: to, placeAt: new Date(), inPlace: "", inX: null, inZ: null, inAt: null, ...RIDE_RECORD_CLEARED } }); // arriving starts a new visit: the first position inside must be at the door
      return { ok: true, placeId: to, mode, paidKobo: fare.toString() };
    });
  } catch (e) {
    if (e.code === "P2002") return { ok: true, duplicate: true };
    if (e instanceof InsufficientFunds) throw new GameError(`You cannot afford the ₦${FARE_NAIRA[mode].toLocaleString("en-NG")} fare.`, 402);
    throw e;
  }
}

// ---- the Hire app ----
export async function getHire(db, userId) {
  const c = await me(db, userId), week = await currentWeek(db), on = driverActive(c, week);
  return { week, hasCar: ownsCar(c), driver: on ? { name: c.driverName, untilWeek: c.driverUntilWeek, weeksLeft: c.driverUntilWeek - week + 1 } : null,
    plans: DRIVER_PLANS.map((p) => ({ weeks: p.weeks, priceKobo: (BigInt(p.naira) * 100n).toString() })) };
}

/** Pay a driver for 1, 4 or 12 weeks. Hiring again while the driver is still on the payroll adds the weeks on to the end. */
export async function hireDriver(db, userId, { weeks, requestId }) {
  needReq(requestId);
  const plan = driverPlan(Number(weeks)); if (!plan) throw new GameError("Pick one of the plans.");
  const week = await start(db, userId);
  try {
    return await db.$transaction(async (tx) => {
      const c = await loadLocked(tx, userId);
      if (!ownsCar(c)) throw new GameError("You need a car before you can hire a driver.", 409);
      await tx.actionLog.create({ data: { characterId: c.id, requestId, action: "hire", gameWeek: week } }); // P2002 on replay
      const sink = await tx.account.findUnique({ where: { systemName: "TRANSPORT" } }), price = BigInt(plan.naira) * 100n;
      await transferInTx(tx, { fromId: c.account.id, toId: sink.id, amount: price, memo: "Driver wages", key: `driver:${c.id}:${requestId}`, week });
      const name = c.driverName || driverNameFor(c.id), until = (driverActive(c, week) ? c.driverUntilWeek : week - 1) + plan.weeks;
      await tx.character.update({ where: { id: c.id }, data: { driverName: name, driverUntilWeek: until } });
      return { ok: true, driver: { name, untilWeek: until, weeksLeft: until - week + 1 }, paidKobo: price.toString() };
    });
  } catch (e) {
    if (e.code === "P2002") return { ok: true, duplicate: true };
    if (e instanceof InsufficientFunds) throw new GameError("You cannot afford that plan.", 402);
    throw e;
  }
}

// ---- players on the road ----
// A position older than this and the player is gone from the road. It must comfortably outlast the longest quiet gap a healthy client can leave between two reports
// (the idle heartbeat plus one slow tick, and one failed request's back-off: see DEFAULTS in lib/tripSync.js), or players blink off other people's screens while they stand still or the network hiccups.
const ROAD_SECONDS = 14;
/**
 * While travelling, the map sends the player's spot every couple of seconds, in the background (lib/tripSync.js). mode "" (or no x) means the trip is over.
 * `seq` is the sender's own counter, rising with every report: a report is stored only if its seq is higher than the stored one (decided inside the one UPDATE, so two reports
 * that overtake each other on the way can never put an older spot over a newer one, and a report that lands after the trip's end cannot bring the player back onto the road).
 * A stale report is answered { ok, stale, seq } (the highest seq stored, so the sender can carry on above it). A spot further than the mode could have travelled since the last
 * report is not refused: it is stored as far as the mode could have got towards it, and answered { ok, corrected, pose } so the sender knows what other players see.
 * No seq at all (an older screen) works as before, without the ordering.
 */
const STOLEN_VEH = /^npc:#[0-9a-fA-F]{6}$/, STOLEN_NEAR_M = 40;
// A car taken from another player: "pc:<the owner's short id>:<model>:<#colour>". The owner is named in it, so the car stays identifiable as theirs.
const PLAYER_VEH = /^pc:[0-9a-z]{8}:[a-z0-9-]{1,40}:#[0-9a-fA-F]{6}$/, JACK_PLAYER_NEAR_M = 12, JACK_FRESH_MS = 15_000, JACK_NOTICE_MS = 120_000;
// A claim has two steps. The thief CLAIMS the car (pending): nobody is told, nobody is put out. It becomes real when the thief is reported driving it (their first road report in that car, which only they can
// make: it needs the car string the claim wrote on their row). A claim that is not confirmed within this long is released without a word, so a thief who walks away, or whose game fails, costs nobody a car.
const JACK_PENDING_MS = 20_000;
/** Is this thief now actually in a taken car (the car string the server gave them, and reported as driving)? */
const inTakenCar = (t) => !!t && t.tripMode === "car" && PLAYER_VEH.test(t.tripVeh ?? "");
const FALLBACK_CAR = { model: "camry-2014", color: "#8a8f98" };
/** The model and colour of the car a road row is in: its own car, a car taken from a traffic driver, or one taken from a player. */
function carOfRow(r) {
  const v = r.tripVeh ?? "";
  if (PLAYER_VEH.test(v)) { const [, owner, model, color] = v.split(":"); return { car: model, carColor: color, ownedBy: owner }; }
  if (v) return { car: FALLBACK_CAR.model, carColor: v.slice(4) };
  return { car: r.activeCar || "", carColor: r.activeCarColor || "" };
}
export async function tripPing(db, userId, { x, z, h, mode, seq, veh, drv } = {}) {
  const c = await me(db, userId), now = serverNow();
  // Nobody in custody, suspended or expelled can be out on the road: refuse, and make sure no old road position lingers for others to see.
  if (isRestricted(c, now)) {
    await db.character.update({ where: { id: c.id }, data: { tripAt: null, tripMode: "", tripVeh: "", tripX: null, tripZ: null, tripH: null } });
    throw new GameError(isJailed(c, now) ? jailedMessage(c, now) : isSuspended(c, now) ? suspendedMessage(c, now) : expelledMessage(c, now), 403);
  }
  // Someone claimed this player's car (carjackPlayer). While the claim is only pending nothing happens to them: their report is stored as usual. Once the thief is really in the car they are told once, and the
  // report that still says "car" is not stored. A claim that is never confirmed is released silently. Their car record is untouched either way; the car is the thief's only for as long as they keep it.
  if (c.tripJackedBy) {
    const thiefId = c.tripJackedBy, age = Date.now() - (c.tripJackAt ? +new Date(c.tripJackAt) : 0), was = c.tripMode === "car";   // read before any update clears them
    const thief = await db.character.findUnique({ where: { id: thiefId }, select: { id: true, name: true, tripMode: true, tripVeh: true } });
    if (inTakenCar(thief)) {
      await db.character.updateMany({ where: { id: c.id, tripJackedBy: thiefId }, data: { tripJackedBy: "", tripJackAt: null, tripVeh: "", ...(was ? { tripMode: "trek" } : {}) } });
      if (age <= JACK_NOTICE_MS && was) return { ok: true, jacked: { by: thief.name ?? "Someone" } };
    } else if (age > JACK_PENDING_MS) {   // never confirmed: let go of the car, and of the car string the thief was handed
      await db.character.updateMany({ where: { id: c.id, tripJackedBy: thiefId }, data: { tripJackedBy: "", tripJackAt: null } });
      if (thief?.tripVeh && PLAYER_VEH.test(thief.tripVeh) && thief.tripMode !== "car") await db.character.updateMany({ where: { id: thiefId, tripVeh: thief.tripVeh }, data: { tripVeh: "" } });
    }
  }
  const s = Number.isFinite(seq) && seq > 0 && seq < 1e15 ? seq : null, guard = s == null ? {} : { OR: [{ tripSeq: null }, { tripSeq: { lt: s } }] }, mark = s == null ? {} : { tripSeq: s };
  const stale = async () => ({ ok: true, stale: true, seq: (await db.character.findUnique({ where: { id: c.id }, select: { tripSeq: true } }))?.tripSeq ?? c.tripSeq ?? null });
  if (!isMode(mode) || ![x, z, h].every(Number.isFinite) || Math.abs(x) > 6000 || Math.abs(z) > 6000) { // the trip is over
    const r = await db.character.updateMany({ where: { id: c.id, ...guard }, data: { tripAt: null, tripMode: "", tripVeh: "", ...RIDE_RECORD_CLEARED, ...mark } });   // the trip is over: so is its ride record
    return r.count === 0 && s != null ? stale() : { ok: true };
  }
  // Only someone who owns a car can be reported driving one (a hired driver needs a car too), whatever the browser says: refuse it and drop the road position.
  // A car taken from a traffic driver on the way (veh "npc:#colour") is the one exception: it is accepted only for someone who was just on foot within reach of where it is first reported,
  // or who is already reported in that same car, so a browser cannot put a player in a car that is not theirs from anywhere.
  const takenNpc = mode === "car" && typeof veh === "string" && STOLEN_VEH.test(veh) ? veh : "", takenPc = mode === "car" && typeof veh === "string" && PLAYER_VEH.test(veh) ? veh : "", taken = takenNpc || takenPc, prevAt = c.tripAt && c.tripX != null && c.tripZ != null ? +new Date(c.tripAt) : 0, recent = Date.now() - prevAt <= 15_000 && Date.now() >= prevAt - 2000;
  // a car taken from another PLAYER is accepted only if it is the very one carjackPlayer handed this player (it wrote it on their row): nobody can say they have someone's car without having taken it
  const mayTake = !!taken && recent && (c.tripVeh === taken || (!!takenNpc && (c.tripMode === "trek" || c.tripMode === "roam" || c.tripMode === "") && Math.hypot(x - c.tripX, z - c.tripZ) <= STOLEN_NEAR_M));
  if (mode === "car" && !ownsCar(c) && !mayTake) { await db.character.updateMany({ where: { id: c.id, ...guard }, data: { tripAt: null, tripMode: "", tripVeh: "", tripX: null, tripZ: null, tripH: null, ...mark } }); throw new GameError("You do not have a car.", 409); }
  const t = Date.now(), keepVeh = mode === "car" && (mayTake || (takenNpc && ownsCar(c))) ? taken : "", p = clampPing(c.tripAt && c.tripX != null && c.tripZ != null ? { x: c.tripX, z: c.tripZ, mode: c.tripMode === "car" || !keepVeh ? c.tripMode : "car", at: +new Date(c.tripAt) } : null, { x, z }, mode, t);
  // the first report of a ride (a new kind of ride, or one after a gap) records when and where it began; a report of walking never touches it, so walking to the door after the ride keeps it
  const sameRide = isRide(mode) && c.tripMode === mode && c.tripAt && t - +new Date(c.tripAt) <= RIDE_GAP_MS && c.tripStartAt, began = isRide(mode) && !sameRide ? { tripStartAt: new Date(t), tripStartX: p.x, tripStartZ: p.z, tripSkipAt: null, tripDriven: mode === "car" && !!drv && driverActive(c, await currentWeek(db)) } : {};
  const r = await db.character.updateMany({ where: { id: c.id, ...guard }, data: { tripX: p.x, tripZ: p.z, tripH: h, tripMode: mode, tripVeh: keepVeh, tripAt: new Date(t), ...began, ...mark } });
  if (r.count === 0) return stale();
  return p.corrected ? { ok: true, corrected: true, pose: { x: p.x, z: p.z, h } } : { ok: true };
}

/** Real players on the road right now (positions in map metres), minus anyone blocked either way. A handful at most, so the road stays calm. */
export async function onTheRoad(db, userId, { max = 8 } = {}) {
  const c = await me(db, userId), since = new Date(Date.now() - ROAD_SECONDS * 1000);
  const [rows, blocks] = await Promise.all([
    db.character.findMany({ where: { tripAt: { gte: since }, id: { not: c.id }, user: { status: { not: "DELETED" } } }, orderBy: { tripAt: "desc" }, take: max + 10,
      select: { id: true, name: true, gender: true, look: true, tripX: true, tripZ: true, tripH: true, tripMode: true, tripVeh: true, activeCar: true, activeCarColor: true } }),
    db.block.findMany({ where: { OR: [{ blockerId: c.id }, { blockedId: c.id }] }, select: { blockerId: true, blockedId: true } }),
  ]);
  const hidden = new Set(blocks.flatMap((b) => [b.blockerId, b.blockedId]));
  return { travellers: rows.filter((r) => !hidden.has(r.id) && r.tripX != null).slice(0, max).map((r) => ({ id: r.id.slice(-8), name: r.name, gender: r.gender, look: r.look ?? null, x: r.tripX, z: r.tripZ, h: r.tripH, mode: r.tripMode, ...(r.tripMode === "car" ? carOfRow(r) : {}) })) };
}
/**
 * Take another player's car off them, on the road ("Open Car" beside a car a real player is in). The server decides, from what it knows (never from what the browser says it saw):
 *   - the thief is on foot, reported within the last 15 s, and within 12 m of where the other player's car was last reported; the car is one a player is reported driving right now;
 *   - neither has blocked the other; the car has not already been claimed;
 *   - ONE atomic update on the victim's row (only if tripJackedBy is still "") makes the claim, so of two players going for the same car exactly one gets it and the other is told so.
 * The claim is PENDING until the thief is reported driving the car; only then does the victim hear of it (their next road report is answered { jacked: { by } }) and get out. A claim nobody confirms within 20 s is released. The car's OWNERSHIP is never touched: no car record is changed, moved or copied. The thief is
 * handed a car string ("pc:owner:model:colour"), written on their own row, which is the only thing that lets them be reported driving it. Answers { ok, veh, car, carColor, from, victim }.
 */
export async function carjackPlayer(db, userId, { target } = {}) {
  const c = await me(db, userId), now = Date.now();
  if (isRestricted(c, serverNow())) throw new GameError(isJailed(c, serverNow()) ? jailedMessage(c, serverNow()) : isSuspended(c, serverNow()) ? suspendedMessage(c, serverNow()) : expelledMessage(c, serverNow()), 403);
  if (typeof target !== "string" || !/^[0-9a-z]{8}$/.test(target)) throw new GameError("That car is not there.", 400);
  const onFoot = c.tripAt && c.tripX != null && c.tripZ != null && now - +new Date(c.tripAt) <= JACK_FRESH_MS && (c.tripMode === "trek" || c.tripMode === "roam");
  if (!onFoot) throw new GameError("You have to be on foot, beside the car.", 409);
  if (c.tripVeh) throw new GameError("You already have a car.", 409);
  const since = new Date(now - ROAD_SECONDS * 1000);
  const rows = await db.character.findMany({ where: { tripAt: { gte: since }, tripMode: "car", id: { not: c.id } }, select: { id: true, name: true, tripX: true, tripZ: true, tripH: true, tripVeh: true, activeCar: true, activeCarColor: true, tripJackedBy: true, tripJackAt: true } });
  const v = rows.find((r) => r.id.slice(-8) === target && r.tripX != null);
  const gone = () => new GameError("That car is not there any more.", 404);
  if (!v) throw gone();
  const blocks = await db.block.findMany({ where: { OR: [{ blockerId: c.id, blockedId: v.id }, { blockerId: v.id, blockedId: c.id }] }, select: { blockerId: true } });
  if (blocks.length) throw gone();   // as far as they know there is nobody there
  if (Math.hypot(c.tripX - v.tripX, c.tripZ - v.tripZ) > JACK_PLAYER_NEAR_M) throw new GameError("You are too far from that car.", 409);
  let expect = "", old = null;   // what the claim field must still hold for ours to win: empty, or the stale claim we are taking over (and the earlier thief, whose car string is then revoked)
  if (v.tripJackedBy) {
    const age = now - (v.tripJackAt ? +new Date(v.tripJackAt) : 0), cl = age > JACK_PENDING_MS ? await db.character.findUnique({ where: { id: v.tripJackedBy }, select: { tripMode: true, tripVeh: true } }) : null;
    if (age <= JACK_PENDING_MS || inTakenCar(cl)) throw new GameError("Someone else got there first.", 409);   // a live claim, or one whose thief is really in the car
    expect = v.tripJackedBy; old = cl;   // an old claim nobody confirmed: the car is free again
  }
  const own = carOfRow(v), model = /^[a-z0-9-]{1,40}$/.test(own.car) ? own.car : FALLBACK_CAR.model, color = /^#[0-9a-fA-F]{6}$/.test(own.carColor) ? own.carColor : FALLBACK_CAR.color, owner = own.ownedBy ?? v.id.slice(-8);
  const claim = await db.character.updateMany({ where: { id: v.id, tripMode: "car", tripJackedBy: expect }, data: { tripJackedBy: c.id, tripJackAt: new Date(now) } });
  if (claim.count === 0) throw new GameError("Someone else got there first.", 409);
  if (expect && old?.tripVeh && PLAYER_VEH.test(old.tripVeh)) await db.character.updateMany({ where: { id: expect, tripVeh: old.tripVeh }, data: { tripVeh: "" } });   // the earlier thief can no longer be reported in this car
  const veh = `pc:${owner}:${model}:${color}`;
  await db.character.updateMany({ where: { id: c.id }, data: { tripVeh: veh } });
  return { ok: true, veh, car: model, carColor: color, from: { x: v.tripX, z: v.tripZ, h: v.tripH }, victim: v.name };
}
