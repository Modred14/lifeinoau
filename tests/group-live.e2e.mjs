// tests/group-live.e2e.mjs
// Group chat ticks, replies, typing, unread numbers and live delivery: a real Postgres, the REAL route handlers, the real realtime server, real
// Socket.IO clients and the browser's chat store (lib/chatStore.js) wired the way lib/chat.js wires it.
// Run: DATABASE_URL=... node tests/group-live.e2e.mjs   (migrations applied; use a DISPOSABLE database. PRISMA_CLIENT / PRISMA_ADAPTER as in tests/chat.e2e.mjs.)
import { register } from "node:module";
import { io as connect } from "socket.io-client";
register("./_route-loader.mjs", import.meta.url);
const { PrismaClient } = await import(process.env.PRISMA_CLIENT ?? "@prisma/client");
let db;
if (process.env.PRISMA_ADAPTER) { const { PrismaPg } = await import(process.env.PRISMA_ADAPTER); db = new PrismaClient({ adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL, max: 20 }), transactionOptions: { maxWait: 15_000, timeout: 60_000 } }); }
else db = new PrismaClient({ transactionOptions: { maxWait: 15_000, timeout: 60_000 } });
globalThis.db = db;
const SECRET = (process.env.SESSION_SECRET = "e2e-secret-e2e-secret-e2e-secret-0123456789");
const { createRealtime } = await import("../realtime/server.js");
const { signChatPass } = await import("../lib/chatAuth.js");
const { createChatStore } = await import("../lib/chatStore.js");
const { groupTickOf } = await import("../lib/chatShared.js");
const groups = await import("../src/app/api/groups/route.js");
const one = await import("../src/app/api/groups/[id]/route.js");
const msgs = await import("../src/app/api/groups/[id]/messages/route.js");
const fmsgs = await import("../src/app/api/faculty-groups/messages/route.js");
const chats = await import("../src/app/api/groups/chats/route.js");

let passed = 0, failed = 0;
const ok = (c, name, extra = "") => { c ? passed++ : failed++; console.log(`${c ? "PASS" : "FAIL"}  ${name}${c ? "" : "  " + JSON.stringify(extra)}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = await f(); if (v) return v; await sleep(20); } return false; };

const rt = createRealtime({ db, secret: SECRET, graceMs: 100, log: { error: (...a) => console.log("  server error:", ...a) } });
const port = await rt.listen(0, "127.0.0.1"), url = `http://127.0.0.1:${port}`;
process.env.REALTIME_URL = url;

const req = (path, body) => new Request("http://x" + path, body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
/** Call a route as a player, then run what it left for after() (the notices to the realtime server). */
const as = async (p, fn, path, body, id) => {
  globalThis.__uid = p?.userId ?? null;
  const res = await fn(req(path, body), { params: Promise.resolve({ id: String(id) }) });
  const out = { status: res.status, json: await res.json().catch(() => null) };
  for (const f of (globalThis.__after ?? []).splice(0)) await f();
  return out;
};

const tag = "gl" + Math.random().toString(36).slice(2, 6);
const facA = await db.faculty.create({ data: { name: `Faculty of ${tag}A` } }), facB = await db.faculty.create({ data: { name: `Faculty of ${tag}B` } });
await db.gameClock.upsert({ where: { id: 1 }, update: {}, create: { id: 1, startedAt: new Date() } });
const mk = async (n, facultyId = facA.id) => {
  const u = await db.user.create({ data: { email: `${tag}_${n}@x.test`, passwordHash: "x", isAdult: true } });
  const c = await db.character.create({ data: { userId: u.id, name: `${tag}_${n}`, gender: "F", class: "MAPO", facultyId, luck: 50, riskTolerance: 50, hostel: "Off-campus", lastTickWeek: 99999 } });
  return { userId: u.id, id: c.id, name: c.name };
};
const ann = await mk("ann"), ben = await mk("ben"), cat = await mk("cat"), out = await mk("out", facB.id);
const g = (await as(ann, groups.POST, "/g", { name: `${tag} Club`, privacy: "PUBLIC" })).json.id;
for (const p of [ben, cat]) await as(p, one.POST, "/g", { action: "join" }, g);
const send = (p, body, replyToId) => as(p, msgs.POST, "/m", { body, replyToId }, g);
const read = async (p) => (await as(p, msgs.GET, "/m", undefined, g)).json;
const row = async (p) => (await as(p, chats.GET, "/c")).json.chats.find((c) => c.kind === "custom" && c.id === g);
const tickFor = async (p, id) => groupTickOf(id, await read(p));

console.log("\n== ticks ==");
const first = (await send(ann, "first")).json.id;
ok((await tickFor(ann, first)) === "sent", "nobody has received it: one tick");
await row(ben);
ok((await tickFor(ann, first)) === "sent", "one of two received it: still one tick");
await row(cat);
ok((await tickFor(ann, first)) === "delivered", "everyone received it: two grey ticks");
ok((await row(ann)).peerDel >= first, "the chat list carries the ticks of my latest post");
await read(ben);
ok((await tickFor(ann, first)) === "delivered", "one of two read it: still grey");
await read(cat);
ok((await tickFor(ann, first)) === "read", "everyone read it: blue");
const late = await mk("late");
await as(late, one.POST, "/g", { action: "join" }, g);
ok((await tickFor(ann, first)) === "read", "a newcomer does not turn old ticks grey");
const second = (await send(ann, "second")).json.id;
await read(ben); await read(cat);
ok((await tickFor(ann, second)) === "delivered" || (await tickFor(ann, second)) === "sent", "but a newer post waits for them too");
await read(late);
ok((await tickFor(ann, second)) === "read", "and turns blue when they read it");
await db.block.create({ data: { blockerId: ann.id, blockedId: late.id } });
const third = (await send(ann, "third")).json.id;
await read(ben); await read(cat);
ok((await tickFor(ann, third)) === "read", "a blocked player is not waited for");
await db.block.deleteMany({ where: { blockerId: ann.id } });
await as(late, one.POST, "/g", { action: "leave" }, g);
const alone = (await as(out, groups.POST, "/g", { name: `${tag} Solo` })).json.id;
const solo = (await as(out, msgs.POST, "/m", { body: "anyone?" }, alone)).json.id;
ok(groupTickOf(solo, (await as(out, msgs.GET, "/m", undefined, alone)).json) === "sent", "alone in a group: one tick");
await as(ben, one.POST, "/g", { action: "join" }, alone);
ok(groupTickOf(solo, (await as(out, msgs.GET, "/m", undefined, alone)).json) === "sent", "someone joining later does not make an older post look read");
const faculty = (await as(ann, fmsgs.POST, "/f", { body: "faculty post" })).json.id;
for (const p of [ben, cat, late]) await as(p, fmsgs.GET, "/f");
ok(groupTickOf(faculty, (await as(ann, fmsgs.GET, "/f")).json) === "read", "faculty group ticks work the same way");

console.log("\n== replies ==");
const answer = await send(ben, "answering you", first);
ok(answer.status === 200, "a member replies to a post", answer);
let seen = (await read(cat)).messages.find((m) => m.id === answer.json.id);
ok(seen.reply?.id === first && seen.reply.from === ann.name && seen.reply.body === "first" && !seen.reply.mine, "the reply carries the quote", seen);
ok((await read(ann)).messages.find((m) => m.id === answer.json.id).reply.mine === true, "my own post is quoted as mine");
ok((await send(ben, "wrong group", faculty)).status === 404, "a post of another group cannot be quoted");
ok((await send(ben, "nonsense", "1 OR 1=1")).status === 404, "a malformed reply id is refused");
await db.block.create({ data: { blockerId: cat.id, blockedId: ann.id } });
ok((await read(cat)).messages.find((m) => m.id === answer.json.id).reply.unavailable === true, "a blocked player's words are not shown through a quote");
ok((await send(cat, "reply to blocked", first)).status === 404, "nor can they be replied to");
await db.block.deleteMany({ where: { blockerId: cat.id } });
await as(ann, msgs.POST, "/m", { action: "delete", id: first }, g);
seen = (await read(cat)).messages.find((m) => m.id === answer.json.id);
ok(seen.reply.deleted && !JSON.stringify(seen.reply).includes('"first"'), "a deleted original is not shown in the quote", seen);
ok((await send(cat, "too late", first)).status === 404, "a deleted post cannot be replied to");

console.log("\n== live, through the realtime server and the browser store ==");
async function browser(p) {
  let sock;
  const transport = {
    connected: () => !!sock?.connected,
    cast: (ev, d) => sock.emit(ev, d),
    emit: (ev, d, ms = 4000) => new Promise((res, rej) => sock.timeout(ms).emit(ev, d, (e, r) => (e ? rej(e) : res(r)))),
  };
  const http = async (ev) => (ev === "groups" ? (await as(p, chats.GET, "/c")).json : ev === "inbox" ? { conversations: [] } : { failed: true, status: 0 });
  const sounds = [];
  const store = createChatStore({ transport, http, sound: (n) => sounds.push(n) });
  store.start(p.name);
  sock = connect(url, { auth: { token: await signChatPass(SECRET, { id: p.id, name: p.name }) }, transports: ["websocket"], reconnection: false });
  const events = [];
  for (const [ev, fn] of [["hello", "onHello"], ["gmsg", "onGroupMsg"], ["gtick", "onGroupTick"], ["gdel", "onGroupDel"], ["gtyping", "onGroupTyping"]]) sock.on(ev, (d) => { events.push([ev, d]); store[fn](d); });
  await new Promise((r, j) => { sock.on("connect", r); sock.on("connect_error", j); });
  await until(() => events.some(([e]) => e === "hello"));
  store.onConnected();
  await until(() => store.getState().groups);
  return { store, sock, events, sounds, got: (e) => events.filter(([x]) => x === e).map(([, d]) => d) };
}
for (const p of [ann, ben, cat]) await read(p);
await as(ben, msgs.GET, "/m", undefined, alone);
const A = await browser(ann), B = await browser(ben), O = await browser(out);
const key = `custom:${g}`;
const mine = (X) => X.store.getState().groups.find((c) => c.kind === "custom" && c.id === g);
await B.store.loadGroups();
ok(B.store.getState().groupPush === true, "the server announces group push");
ok(B.store.getState().groupUnread === 0, "everything read: no unread number");
const live = (await send(ann, "live one")).json.id;
ok(await until(() => mine(B)?.last?.id === live), "a member sees the post at once", mine(B));
ok(mine(B).unread === 1 && B.store.getState().groupUnread === 1, "the unread number (and so the Messages badge) counts it", B.store.getState().groupUnread);
ok(B.sounds.length === 0, "no sound for a group that is not on screen");
ok(!O.got("gmsg").length, "a player outside the group is told nothing");
ok(await until(() => A.got("gtick").length), "the sender is told the ticks changed");
ok((await tickFor(ann, live)) !== "read", "cat is offline and has not read it");
await read(cat);
await A.store.loadGroups();
const before = A.got("gtick").length;
await read(ben);
ok(await until(() => A.got("gtick").length > before), "reading tells the sender");
ok((await tickFor(ann, live)) === "read", "all read: blue");
ok(await until(() => mine(A)?.peerRead >= live), "and the sender's chat list shows blue", mine(A));
B.store.groupRead("custom", g, live);
ok(B.store.getState().groupUnread === 0, "showing the chat clears the badge");
B.store.openGroup(key);
const heard = (await send(ann, "while you look")).json.id;
ok(await until(() => mine(B)?.last?.id === heard) && mine(B).unread === 0 && B.sounds.includes("receive"), "the group on screen counts nothing as unread and plays the sound", mine(B));
B.store.closeGroup(key);
const rev = B.store.getState().groupRev[key];
A.store.groupTyping("custom", g, true);
ok(await until(() => B.store.getState().groupTyping[key]?.includes(ann.name)), "members see who is typing", B.store.getState().groupTyping);
ok(!A.got("gtyping").length && !O.got("gtyping").length, "not the typist, and nobody outside the group");
O.sock.emit("gtyping", { kind: "custom", id: g, on: true });
await sleep(250);
ok(!B.store.getState().groupTyping[key]?.includes(out.name), "an outsider cannot appear to type in a group");
A.store.groupTyping("custom", g, false);
ok(await until(() => !B.store.getState().groupTyping[key]?.length), "and when they stop");
for (const bad of [null, {}, { kind: "custom", id: "1" }, { kind: "x", id: 1 }]) A.sock.emit("gtyping", bad);
ok((await new Promise((r) => A.sock.timeout(1000).emit("typing", { to: ben.name, on: true }, (e, x) => r(!e && x.ok)))), "typing notices are answered (an unanswered one used to restart the connection)");
await db.block.create({ data: { blockerId: ben.id, blockedId: ann.id } });
rt.io.in("u:" + ben.id).disconnectSockets(true); await sleep(250);
const B2 = await browser(ben);
const A2gone = B2.got("gmsg").length;
await send(ann, "you should not see this");
await sleep(250);
ok(B2.got("gmsg").length === A2gone, "a blocked pair gets no pushes from each other");
await db.block.deleteMany({ where: { blockerId: ben.id } });
rt.io.in("u:" + ben.id).disconnectSockets(true); await sleep(250);
const B3 = await browser(ben);
await as(ann, msgs.POST, "/m", { action: "delete", id: heard }, g);
ok(await until(() => B3.got("gdel").some((d) => d.messageId === heard)), "a deletion reaches members at once");
await as(cat, one.POST, "/g", { action: "leave" }, g);
const C = await browser(cat);
await send(ann, "after cat left");
await sleep(250);
ok(!C.got("gmsg").length, "someone who left gets nothing");
ok(rev > 0, "an open screen is told to fetch again");
const hook = await fetch(url + "/internal", { method: "POST", body: JSON.stringify({ type: "gmsg", kind: "custom", groupId: g, id: live }) });
ok(hook.status === 401, "group notices must be signed by the website");

for (const x of [A, B, B2, B3, C, O]) { x.sock.close(); x.store.reset(); }
console.log(`\n${passed} passed, ${failed} failed`);
await rt.close();
await db.$disconnect();
process.exit(failed ? 1 : 0);
