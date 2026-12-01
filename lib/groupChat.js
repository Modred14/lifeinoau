// lib/groupChat.js
// The discussion of a group, faculty or custom. Private messages stay in lib/chatCore.js (one Chat row per pair, which cannot hold a group), so this
// reuses its text cleaning, send allowance and blocks, and stores group posts in GroupMessage. Callers (facultyGroupService, customGroupService) decide
// WHO may use a group and pass the result in as `room`; every write below still re-checks membership in the same statement.
//   room = { kind: "faculty" | "custom", groupId, meId, role }   (role: custom groups only)
// Ticks come from two numbers on each membership row: "delivered up to" and "read up to". A message has two grey ticks once it reached EVERY other
// member, two blue once every other member read it. The functions that move those numbers report it through `onSeen`, so the route can tell the
// realtime server (which also uses audience / postFor / sendersBetween below to push posts, ticks and typing).
import { cleanBody } from "./chatShared.js";
import { takeSendToken, blockSets, ChatError } from "./chatCore.js";

export const GROUP_CHAT = { page: 40, keep: 300, trimEvery: 25, maxLength: 1000, quote: 160 };

const column = (room) => (room.kind === "faculty" ? "facultyGroupId" : "customGroupId");
const memberModel = (db, room) => (room.kind === "faculty" ? db.facultyGroupMember : db.customGroupMember);
const memberWhere = (room) => ({ groupId: room.groupId, characterId: room.meId });
const idOf = (raw) => { if (!/^\d{1,18}$/.test(String(raw))) throw new ChatError("That message is no longer available.", 404); return BigInt(raw); };

/** May this player delete this message? Their own always; in a custom group the owner any, an administrator those of regular members. */
function mayDelete(room, senderId, senderRole) {
  if (senderId === room.meId) return true;
  if (room.kind !== "custom") return false;
  return room.role === "OWNER" || (room.role === "ADMIN" && (senderRole ?? "MEMBER") === "MEMBER");
}

async function hiddenSenders(db, meId) {
  const { byMe, byThem } = await blockSets(db, meId);
  return [...new Set([...byMe, ...byThem])];
}

const quoteOf = (m, meId) => ({
  id: Number(m.id), from: m.sender.name, mine: m.senderId === meId, deleted: !!m.deletedAt,
  body: m.deletedAt ? "This message was deleted" : m.body.slice(0, GROUP_CHAT.quote),
});

/** The quoted originals of these replies: Map(original id -> quote). An original that is gone, or written by a blocked player, is "unavailable". */
async function quotesFor(db, room, list, hidden) {
  const ids = [...new Set(list.filter((m) => m.replyToId != null && !m.deletedAt).map((m) => m.replyToId))];
  if (!ids.length) return new Map();
  const rows = await db.groupMessage.findMany({ where: { id: { in: ids }, [column(room)]: room.groupId, senderId: { notIn: hidden } }, include: { sender: { select: { name: true } } } });
  return new Map(rows.map((m) => [m.id, quoteOf(m, room.meId)]));
}

/**
 * How far everyone ELSE in the group has got: { peerDel, peerRead, since }. A post of mine is delivered when id <= peerDel and read when id <= peerRead.
 * Posts up to `since` were written before anyone who is in the group now had joined, so they stay at one tick. Blocked and archived players are not counted.
 */
export async function marks(db, room, hidden) {
  hidden ??= await hiddenSenders(db, room.meId);
  const skip = [room.meId, ...hidden];
  const [r] = room.kind === "faculty"
    ? await db.$queryRaw`SELECT MIN(GREATEST(m."lastReadId", m."joinMsgId")) AS "read", MIN(GREATEST(m."lastDeliveredId", m."lastReadId", m."joinMsgId")) AS "del", MIN(m."joinMsgId") AS "since"
        FROM "FacultyGroupMember" m JOIN "Character" c ON c."id" = m."characterId" JOIN "User" u ON u."id" = c."userId"
        WHERE m."groupId" = ${room.groupId}::int AND NOT (m."characterId" = ANY(${skip}::text[])) AND u."status"::text <> 'DELETED'`
    : await db.$queryRaw`SELECT MIN(GREATEST(m."lastReadId", m."joinMsgId")) AS "read", MIN(GREATEST(m."lastDeliveredId", m."lastReadId", m."joinMsgId")) AS "del", MIN(m."joinMsgId") AS "since"
        FROM "CustomGroupMember" m JOIN "Character" c ON c."id" = m."characterId" JOIN "User" u ON u."id" = c."userId"
        WHERE m."groupId" = ${room.groupId}::int AND NOT (m."characterId" = ANY(${skip}::text[])) AND u."status"::text <> 'DELETED'`;
  return { peerDel: Number(r?.del ?? 0), peerRead: Number(r?.read ?? 0), since: Number(r?.since ?? 0) };
}

/** Move my "read up to" or "delivered up to" forward (never back). Reports the step it made, if any. */
async function advance(db, room, field, upTo, onSeen) {
  const where = memberWhere(room), row = await memberModel(db, room).findFirst({ where, select: { [field]: true } });
  if (!row || row[field] >= upTo) return;
  const { count } = await memberModel(db, room).updateMany({ where: { ...where, [field]: { lt: upTo } }, data: { [field]: upTo } });
  if (count) onSeen?.({ kind: room.kind, groupId: room.groupId, byId: room.meId, after: Number(row[field]), upTo: Number(upTo) });
}
export const markDelivered = (db, room, upTo, onSeen) => advance(db, room, "lastDeliveredId", BigInt(upTo), onSeen);

/** The newest posts (or the page before `before`), oldest first. Reading the newest page marks the group as read. Blocked players' posts are left out. */
export async function readMessages(db, room, { before, onSeen } = {}) {
  const hidden = await hiddenSenders(db, room.meId);
  const rows = await db.groupMessage.findMany({
    where: { [column(room)]: room.groupId, senderId: { notIn: hidden }, ...(before ? { id: { lt: idOf(before) } } : {}) },
    orderBy: { id: "desc" }, take: GROUP_CHAT.page + 1, include: { sender: { select: { name: true } } },
  });
  const list = rows.slice(0, GROUP_CHAT.page).reverse();
  const roles = room.kind === "custom" && list.length
    ? new Map((await db.customGroupMember.findMany({ where: { groupId: room.groupId, characterId: { in: list.map((m) => m.senderId) } }, select: { characterId: true, role: true } })).map((r) => [r.characterId, r.role]))
    : new Map();
  if (!before && list.length) await advance(db, room, "lastReadId", list[list.length - 1].id, onSeen);
  const [quotes, seen] = await Promise.all([quotesFor(db, room, list, hidden), marks(db, room, hidden)]);
  return {
    kind: room.kind, id: room.groupId, ...seen,
    hasMore: rows.length > GROUP_CHAT.page,
    messages: list.map((m) => ({
      id: Number(m.id), from: m.sender.name, mine: m.senderId === room.meId, at: m.createdAt,
      deleted: !!m.deletedAt, body: m.deletedAt ? "This message was deleted" : m.body,
      canDelete: !m.deletedAt && mayDelete(room, m.senderId, roles.get(m.senderId)),
      ...(m.replyToId != null && !m.deletedAt ? { reply: quotes.get(m.replyToId) ?? { id: Number(m.replyToId), unavailable: true } } : {}),
    })),
  };
}

export async function sendMessage(db, room, body, { replyToId = null, onSeen } = {}) {
  const text = cleanBody(body, GROUP_CHAT.maxLength);
  if (!text) throw new ChatError("Write a message first.");
  let replyId = null;
  if (replyToId != null) { // only a post of THIS group that the sender can see may be answered
    replyId = idOf(replyToId);
    const original = await db.groupMessage.findFirst({ where: { id: replyId, [column(room)]: room.groupId, deletedAt: null, senderId: { notIn: await hiddenSenders(db, room.meId) } }, select: { id: true } });
    if (!original) throw new ChatError("The message you are replying to is no longer available.", 404);
  }
  if (!takeSendToken(room.meId)) throw new ChatError("Slow down a little. You are sending messages too fast.", 429);
  // one statement: a player removed a moment ago can no longer post. The time is written in UTC, whatever the database's time zone (the column default is local time).
  const rows = room.kind === "faculty"
    ? await db.$queryRaw`INSERT INTO "GroupMessage" ("facultyGroupId", "senderId", "body", "replyToId", "createdAt")
        SELECT "groupId", "characterId", ${text}, ${replyId}::bigint, (now() AT TIME ZONE 'UTC') FROM "FacultyGroupMember" WHERE "groupId" = ${room.groupId}::int AND "characterId" = ${room.meId} FOR SHARE
        RETURNING "id", "createdAt"`
    : await db.$queryRaw`INSERT INTO "GroupMessage" ("customGroupId", "senderId", "body", "replyToId", "createdAt")
        SELECT "groupId", "characterId", ${text}, ${replyId}::bigint, (now() AT TIME ZONE 'UTC') FROM "CustomGroupMember" WHERE "groupId" = ${room.groupId}::int AND "characterId" = ${room.meId} FOR SHARE
        RETURNING "id", "createdAt"`;
  if (!rows.length) throw new ChatError("You are not a member of this group.", 403);
  const id = rows[0].id;
  await advance(db, room, "lastReadId", id, onSeen);
  if (Number(id) % GROUP_CHAT.trimEvery === 0) await trimGroup(db, room).catch(() => {});
  return { id: Number(id), at: rows[0].createdAt };
}

export async function deleteMessage(db, room, rawId) {
  const m = await db.groupMessage.findFirst({ where: { id: idOf(rawId), [column(room)]: room.groupId }, select: { id: true, senderId: true, deletedAt: true } });
  if (!m) throw new ChatError("That message is no longer available.", 404);
  const sender = room.kind === "custom" ? await db.customGroupMember.findUnique({ where: { groupId_characterId: { groupId: room.groupId, characterId: m.senderId } }, select: { role: true } }) : null;
  if (!mayDelete(room, m.senderId, sender?.role)) throw new ChatError("You cannot delete that message.", 403);
  if (!m.deletedAt) await db.groupMessage.update({ where: { id: m.id }, data: { deletedAt: new Date(), body: "" } });
  return { ok: true, id: Number(m.id) };
}

/** Unread posts from others, counted up to 100 so a busy group stays cheap. */
export async function unreadCount(db, room, lastReadId) {
  const hidden = await hiddenSenders(db, room.meId);
  const rows = await db.groupMessage.findMany({ where: { [column(room)]: room.groupId, id: { gt: lastReadId }, deletedAt: null, senderId: { notIn: [room.meId, ...hidden] } }, select: { id: true }, take: 100 });
  return rows.length;
}

/** Keep only the newest posts of a group, so the table stops growing. */
export async function trimGroup(db, room, keep = GROUP_CHAT.keep) {
  const cut = await db.groupMessage.findMany({ where: { [column(room)]: room.groupId }, orderBy: { id: "desc" }, skip: keep, take: 1, select: { id: true } });
  if (cut.length) await db.groupMessage.deleteMany({ where: { [column(room)]: room.groupId, id: { lte: cut[0].id } } });
}

// ---------- for the realtime server: who to push to, and what (it has no request, so it is told the group and asks the database) ----------
const columnOf = (kind) => (kind === "faculty" ? "facultyGroupId" : "customGroupId");

/** The character ids of a group's members. */
export async function audience(db, kind, groupId) {
  return (await memberModel(db, { kind }).findMany({ where: { groupId }, select: { characterId: true } })).map((m) => m.characterId);
}

/** One post as it is pushed: { senderId, msg: { id, from, body, at, deleted } }, or null. */
export async function postFor(db, kind, groupId, id) {
  const m = await db.groupMessage.findFirst({ where: { id: BigInt(id), [columnOf(kind)]: groupId }, include: { sender: { select: { name: true } } } });
  return m && { senderId: m.senderId, msg: { id: Number(m.id), from: m.sender.name, body: m.deletedAt ? "This message was deleted" : m.body.slice(0, 120), at: m.createdAt, deleted: !!m.deletedAt } };
}

/** These members' devices just got a pushed post: mark it delivered for all of them in one statement. */
export async function deliveredTo(db, kind, groupId, ids, upTo) {
  if (ids.length) await memberModel(db, { kind }).updateMany({ where: { groupId, characterId: { in: ids }, lastDeliveredId: { lt: BigInt(upTo) } }, data: { lastDeliveredId: BigInt(upTo) } });
}

/** Whose ticks may have changed when someone read or received the posts in (after, upTo]: the people who wrote them. */
export async function sendersBetween(db, kind, groupId, after, upTo) {
  const rows = await db.groupMessage.groupBy({ by: ["senderId"], where: { [columnOf(kind)]: groupId, id: { gt: BigInt(after), lte: BigInt(upTo) } } });
  return rows.map((r) => r.senderId);
}
