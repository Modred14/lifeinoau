// lib/chatStore.js
// The chat as the player's screen sees it. No React and no browser APIs in here (the transport is handed in), so it runs the same in
// the browser and in a Node test.
//
// The rule that makes chat feel instant: a message you send is put on screen BEFORE anything is sent (one clock tick), the request
// goes out in the background, and the bubble then moves through  clock -> sent (one tick) -> delivered (two ticks) -> read (two blue).
// Nothing ever waits for the server. If the connection is down the message waits in the thread and goes out when it is back.
import { KIND, cleanBody, previewOf, moneyBody, tickOf, groupKey } from "./chatShared.js";

const lc = (n) => String(n ?? "").toLowerCase();
const STALE_MS = 5 * 60_000; // an unsent message older than this is marked "not sent" so the player can retry or delete it
const KEEP_SAVED = 40, SAVED_CHATS = 8;
// Group chats: how often (in 4-second polls) the group list is fetched again.
const GROUPS_WATCHED = 2, GROUPS_IDLE = 8; // no push: 8s with the chat list open, 32s otherwise (for the unread badge)
const GROUPS_SAFETY = 8; // push is working: a 32s check in case one notice was lost

export function createChatStore({ transport, http, storage, sound = () => {}, onIncoming = () => {}, uuid, now = () => Date.now() }) {
  const newId = uuid ?? (() => (globalThis.crypto?.randomUUID?.() ?? `${now()}-${Math.random().toString(36).slice(2)}`));
  // groups: the group conversations (null until fetched). groupRev["kind:id"] goes up whenever the server says that group changed, so an open
  // group screen knows to fetch it again. groupPush: the realtime server tells us about group posts (otherwise the screens poll).
  const blank = () => ({ link: "idle", offline: false, me: null, inbox: null, threads: {}, presence: {}, typing: {}, unread: 0, open: null, groups: null, groupUnread: 0, groupTyping: {}, groupRev: {}, groupPush: false });
  let s = blank();
  let openGroupKey = null, groupBusy = null, groupAgain = false, groupTick = 0, session = 0;
  const groupSeen = {}, groupTimers = {}; // groupSeen["kind:id"]: the newest post this screen has shown
  const subs = new Set();
  let saveTimer = null, visible = true, wantInbox = false, tick = 0;
  const typingTimers = {};
  const sentTyping = {}, asked = new Set();

  const emit = () => { s = { ...s, threads: { ...s.threads } }; subs.forEach((f) => f()); save(); };
  const save = () => {
    if (!storage || !s.me) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      const keep = Object.values(s.threads).sort((a, b) => lastAt(b) - lastAt(a)).slice(0, SAVED_CHATS);
      storage.save({ me: s.me, unread: s.unread, inbox: s.inbox, groups: s.groups, groupUnread: s.groupUnread, threads: Object.fromEntries(keep.map((t) => [lc(t.name), { ...t, msgs: t.msgs.slice(-KEEP_SAVED), loadingOlder: false }])) });
    }, 400);
  };
  const lastAt = (t) => (t.msgs.length ? new Date(t.msgs.at(-1).at).getTime() : 0);

  // ---------- helpers ----------
  const thread = (name, make = true) => {
    const k = lc(name);
    if (!s.threads[k] && make) s.threads[k] = { name, msgs: [], hasMore: false, peerRead: 0, peerDel: 0, myRead: 0, blockedByMe: false, loaded: false, loadingOlder: false };
    return s.threads[k];
  };
  const maxId = (t) => t.msgs.reduce((m, x) => (x.id != null && x.id > m ? x.id : m), 0);
  const sumUnread = () => { if (s.inbox) s.unread = s.inbox.reduce((n, c) => n + (c.unread || 0), 0); };
  const sortInbox = () => s.inbox.sort((a, b) => new Date(b.at) - new Date(a.at));

  // ---------- group chats ----------
  const sumGroups = () => { s.groupUnread = (s.groups ?? []).reduce((n, g) => n + (g.unread || 0), 0); };
  const findGroup = (key) => s.groups?.find((g) => groupKey(g.kind, g.id) === key);
  const changeGroup = (key, patch) => { if (s.groups) { s.groups = s.groups.map((g) => (groupKey(g.kind, g.id) === key ? { ...g, ...patch(g) } : g)); sumGroups(); } };
  const bump = (key) => { s.groupRev = { ...s.groupRev, [key]: (s.groupRev[key] ?? 0) + 1 }; };
  const setTyper = (key, name, on) => {
    const t = key + "|" + name, list = (s.groupTyping[key] ?? []).filter((n) => n !== name);
    clearTimeout(groupTimers[t]); delete groupTimers[t];
    if (on) { list.push(name); groupTimers[t] = setTimeout(() => { setTyper(key, name, false); emit(); }, 4500); }
    s.groupTyping = { ...s.groupTyping, [key]: list };
  };
  const forgetGroups = () => { Object.values(groupTimers).forEach(clearTimeout); for (const o of [groupTimers, groupSeen]) for (const k in o) delete o[k]; groupBusy = null; groupAgain = false; session++; };

  function touchInbox(name, m, { unreadDelta = 0, reset = false } = {}) {
    if (!s.inbox) return;
    let c = s.inbox.find((x) => lc(x.name) === lc(name));
    if (!c) { c = { name, last: "", kind: 0, mine: true, at: m.at, unread: 0, id: 0, peerRead: 0, peerDel: 0, blocked: false }; s.inbox = [c, ...s.inbox]; }
    if (!c.id || m.id == null || m.id >= c.id) { c.last = previewOf(m.kind, m.body); c.kind = m.kind; c.mine = m.mine; c.at = m.at; c.id = m.id ?? c.id; }
    c.unread = reset ? 0 : (c.unread || 0) + unreadDelta;
    sortInbox(); sumUnread();
  }

  /** Put server messages into a thread: skip ones already there, adopt a waiting "sending" bubble if it is the same message, keep order by id. */
  function merge(t, list) {
    for (const sm of list) {
      const present = t.msgs.find((x) => x.id === sm.id);
      if (present) { Object.assign(present, sm); continue; }
      const w = sm.mine && t.msgs.find((x) => x.id == null && x.mine && x.kind === sm.kind && x.body === sm.body && Math.abs(new Date(x.at) - new Date(sm.at)) < STALE_MS * 2);
      if (w) { w.id = sm.id; w.at = sm.at; w.st = "sent"; continue; }
      // newest-by-id goes last, but before any message still waiting to be sent
      const later = t.msgs.findIndex((x) => x.id != null && x.id > sm.id), waiting = t.msgs.findIndex((x) => x.id == null);
      t.msgs.splice(later >= 0 ? later : waiting >= 0 ? waiting : t.msgs.length, 0, { id: sm.id, cid: sm.cid, mine: sm.mine, kind: sm.kind ?? 0, body: sm.body, at: sm.at, st: "sent", replyToId: sm.replyToId ?? null, reply: sm.reply ?? null, deleted: !!sm.deleted });
    }
  }
  const apply = (t, r) => {
    t.peerRead = Math.max(t.peerRead, r.peerRead ?? 0); t.peerDel = Math.max(t.peerDel, r.peerDel ?? 0, t.peerRead);
    t.myRead = Math.max(t.myRead, r.myRead ?? 0);
    if (r.blockedByMe != null) t.blockedByMe = r.blockedByMe;
  };

  // ---------- talking to the server: the socket when it is up, plain HTTP when it is not ----------
  async function rpc(event, payload) {
    if (transport?.connected()) { try { return await transport.emit(event, payload); } catch { /* timed out: try the plain road */ } }
    return http(event, payload);
  }
  const bad = (r) => !r || r.failed || r.ok === false;
  const retriable = (r) => !r || r.status === 0 || r.status >= 500;

  // a notice that needs no answer ("typing"): sent without waiting, so an unanswered one can never make the connection look dead
  const cast = (event, data) => { if (transport.cast) transport.cast(event, data); else transport.emit(event, data, 1000).catch(() => {}); };

  // ---------- sending ----------
  async function dispatch(name, m) {
    if (m.kind === KIND.MONEY) return; // a money card belongs to the transfer request, which makes the ONE real card on the server. Never send it as text.
    if (m.inflight || m.st !== "sending") return;
    m.inflight = true;
    let r;
    try {
      const payload = { to: name, body: m.body, cid: m.cid, replyToId: m.replyToId ?? null };
      r = transport?.connected()
        ? await transport.emit("send", payload, 10_000).catch(() => null)
        : await http("send", payload);
    } catch { r = null; }
    m.inflight = false;
    const t = thread(name, false);
    if (!t) return;
    if (bad(r)) {
      if (!retriable(r) && r) { m.st = "failed"; m.err = r.error || "Not sent."; }
      else if (now() - new Date(m.at).getTime() > STALE_MS) { m.st = "failed"; m.err = "No connection. Not sent."; }
      // otherwise it stays "sending" (a clock) and goes out again when the connection is back
    } else {
      m.st = "sent"; m.id = r.id ?? m.id ?? null; if (r.at) m.at = r.at;
      if (r.delivered && m.id) t.peerDel = Math.max(t.peerDel, m.id);
    }
    emit();
  }
  async function flush() {
    for (const t of Object.values(s.threads)) {
      const waiting = t.msgs.filter((m) => m.kind !== KIND.MONEY && m.st === "sending" && !m.inflight);
      if (!waiting.length) continue;
      if (t.loaded) { // maybe the server already has them (the answer was lost): adopt those instead of sending twice
        const r = await rpc("thread", { with: t.name, after: maxId(t) });
        if (!bad(r)) { merge(t, r.messages); apply(t, r); emit(); }
      }
      for (const m of t.msgs.filter((x) => x.kind !== KIND.MONEY && x.st === "sending" && !x.inflight)) await dispatch(t.name, m);
    }
  }

  // ---------- the public API ----------
  const api = {
    getState: () => s,
    subscribe: (f) => { subs.add(f); return () => subs.delete(f); },

    start(me, saved) {
      if (s.me === me) return;
      forgetGroups(); openGroupKey = null;
      s = { ...blank(), link: "connecting", offline: s.offline, me };
      const d = saved ?? storage?.load();
      if (d && d.me === me) s = { ...s, inbox: d.inbox ?? null, unread: d.unread ?? 0, groups: d.groups ?? null, groupUnread: d.groupUnread ?? 0, threads: Object.fromEntries(Object.entries(d.threads ?? {}).map(([k, t]) => [k, { ...t, msgs: (t.msgs ?? []).filter((m) => !(m.kind === KIND.MONEY && m.id == null)).map((m) => ({ ...m, inflight: false })) }])) }; // an unsent money card is not resumable: if the money moved, the server's card comes back with the thread
      emit();
    },
    reset() { asked.clear(); clearTimeout(saveTimer); Object.values(typingTimers).forEach(clearTimeout); storage?.clear(); forgetGroups(); openGroupKey = null; s = blank(); subs.forEach((f) => f()); },

    // connection
    onConnected() { asked.clear(); s.link = "live"; emit(); api.loadInbox(); api.loadGroups(); if (openGroupKey) { bump(openGroupKey); emit(); } if (s.open) api.syncOpen(); flush(); },
    onDisconnected() { s.link = "connecting"; s.groupPush = false; for (const t in groupTimers) { clearTimeout(groupTimers[t]); delete groupTimers[t]; } s.groupTyping = {}; for (const k in s.presence) s.presence[k] = { ...s.presence[k], online: null, stale: true }; emit(); },
    onUnavailable() { if (s.link !== "live") { const first = s.link !== "down"; s.link = "down"; emit(); if (first) api.loadGroups(); } },
    /** The browser says the network went away or came back. */
    setNetwork(on) { if (s.offline === !on) return; s.offline = !on; emit(); },
    setVisible(v) { visible = v; if (v) api.markRead(); },
    watchInbox(on) { wantInbox = on; if (on) api.loadInbox(); },

    // server pushes
    onHello(h) { if (h.unread != null && !s.inbox) s.unread = h.unread; s.groupPush = !!h.groups; emit(); },
    onMsg(m) {
      const peer = m.mine ? m.to : m.from, k = lc(peer), t = thread(peer, !!s.threads[lc(peer)] || s.open === k);
      const isOpen = s.open === k;
      const msg = { id: m.id, cid: m.cid, mine: !!m.mine, kind: m.deleted ? 0 : m.kind ?? 0, body: m.body, at: m.at, st: "sent", replyToId: m.replyToId ?? null, reply: m.reply ?? null, deleted: !!m.deleted };
      if (t) merge(t, [msg]);
      if (!m.mine) {
        touchInbox(peer, msg, { unreadDelta: isOpen && visible ? 0 : 1 });
        delete s.typing[k];
        if (!(k in s.presence) && !asked.has(k) && transport?.connected()) { // a conversation that just appeared: find out whether they are online, and keep watching
          asked.add(k);
          transport.emit("watch", { names: [peer] }, 5000).then((r) => { const p = r?.presence?.[peer]; if (p) { s.presence[k] = { online: !!p.online, lastSeen: p.lastSeen }; emit(); } }).catch(() => asked.delete(k));
        }
        sound("receive");
        if (!(isOpen && visible)) onIncoming({ from: peer, kind: msg.kind, body: msg.body });
      } else touchInbox(peer, msg, { reset: true });
      if (s.inbox == null && !m.mine && !(isOpen && visible)) s.unread += 1;
      emit();
      if (isOpen && !m.mine) api.markRead();
    },
    onDelivered({ by, upTo }) { const t = thread(by, false), c = s.inbox?.find((x) => lc(x.name) === lc(by)); if (t) t.peerDel = Math.max(t.peerDel, upTo); if (c) c.peerDel = Math.max(c.peerDel, upTo); emit(); },
    onRead({ by, upTo }) {
      const t = thread(by, false), c = s.inbox?.find((x) => lc(x.name) === lc(by));
      if (t) { t.peerRead = Math.max(t.peerRead, upTo); t.peerDel = Math.max(t.peerDel, upTo); }
      if (c) { c.peerRead = Math.max(c.peerRead, upTo); c.peerDel = Math.max(c.peerDel, upTo); }
      emit();
    },
    onReadMe({ with: name }) { const c = s.inbox?.find((x) => lc(x.name) === lc(name)); const t = thread(name, false); if (c) { c.unread = 0; c.myRead = Math.max(c.myRead ?? 0, c.id ?? 0); sumUnread(); } if (t) t.myRead = Math.max(t.myRead, maxId(t)); emit(); },
    onTyping({ from, on }) {
      const k = lc(from); clearTimeout(typingTimers[k]);
      if (on) { s.typing[k] = true; typingTimers[k] = setTimeout(() => { delete s.typing[k]; emit(); }, 4500); } else delete s.typing[k];
      emit();
    },
    onPresence({ name, online, lastSeen }) { s.presence[lc(name)] = { online: !!online, lastSeen: lastSeen ?? s.presence[lc(name)]?.lastSeen ?? null, stale: false }; if (!online) delete s.typing[lc(name)]; emit(); },
    onBlock({ name, on }) { const t = thread(name, false), c = s.inbox?.find((x) => lc(x.name) === lc(name)); if (t) t.blockedByMe = on; if (c) c.blocked = on; emit(); },
    onDeleted({ id, mode, mine, with: name }) {
      const t = name ? thread(name, false) : null;
      const c = s.inbox?.find((x) => lc(x.name) === lc(name));
      const message = t?.msgs.find((m) => m.id === id);
      const readUpTo = Math.max(t?.myRead ?? 0, c?.myRead ?? 0);
      const wasUnreadIncoming = (message?.mine ?? mine) === false && id > readUpTo;
      if (wasUnreadIncoming && c?.unread > 0) c.unread -= 1;
      if (wasUnreadIncoming && !c && s.inbox == null) s.unread = Math.max(0, s.unread - 1);
      if (t && mode === "me") t.msgs = t.msgs.filter((m) => m.id !== id);
      else if (t) {
        if (message) { message.deleted = true; message.body = "This message was deleted"; }
        for (const reply of t.msgs) if (reply.replyToId === id && reply.reply) {
          reply.reply = { ...reply.reply, deleted: true, body: "This message was deleted" };
        }
      }
      if (c?.id === id) { c.last = "This message was deleted"; c.kind = 0; }
      sumUnread();
      emit();
    },

    /**
     * Delete a message on this screen RIGHT NOW (before the server has answered). Returns `undo()`: if the server refuses, calling it puts back
     * exactly what this delete changed (the message, the quoted previews, the inbox line, the unread count) and nothing else, so messages that
     * arrived in the meantime are untouched. Returns null when the message is not on this screen (nothing to show first; just send the request).
     */
    beginDelete({ id, mode, with: name }) {
      const t = name ? thread(name, false) : null, c = s.inbox?.find((x) => lc(x.name) === lc(name));
      const at = t ? t.msgs.findIndex((m) => m.id === id) : -1;
      if (at < 0) return null;
      const message = t.msgs[at], before = { ...message };
      const replies = t.msgs.filter((m) => m.replyToId === id && m.reply).map((m) => [m, m.reply]);
      const inboxBefore = c ? { last: c.last, kind: c.kind, unread: c.unread } : null, unreadBefore = s.unread;
      api.onDeleted({ id, mode, mine: message.mine, with: name });
      let undone = false;
      return () => {
        if (undone) return; undone = true;
        const t2 = thread(name, false); if (!t2) return;
        if (mode === "me") { if (!t2.msgs.some((m) => m.id === id)) t2.msgs.splice(Math.min(at, t2.msgs.length), 0, before); }
        else { const m = t2.msgs.find((x) => x.id === id); if (m) Object.assign(m, before); }
        for (const [m, original] of replies) if (t2.msgs.includes(m)) m.reply = original;
        const c2 = s.inbox?.find((x) => lc(x.name) === lc(name));
        if (c2 && inboxBefore) { if (c2.id === id) { c2.last = inboxBefore.last; c2.kind = inboxBefore.kind; } c2.unread = Math.max(c2.unread ?? 0, inboxBefore.unread ?? 0); sumUnread(); }
        else if (s.inbox == null) s.unread = Math.max(s.unread, unreadBefore);
        emit();
      };
    },

    // group chats
    /** The group list (and with it the unread numbers). Always over the website: it decides which groups are mine. */
    async loadGroups() {
      if (!s.me) return;
      if (groupBusy) { groupAgain = true; return groupBusy; } // asked while one is on its way: ask once more afterwards
      const mine = session;
      groupBusy = (async () => {
        const r = await http("groups", {});
        if (mine !== session || bad(r) || !Array.isArray(r.chats)) return r;
        // a group already read on this screen stays read, even if this answer left the server a moment earlier
        s.groups = r.chats.map((g) => ((g.last?.id ?? 0) <= (groupSeen[groupKey(g.kind, g.id)] ?? -1) ? { ...g, unread: 0 } : g));
        sumGroups(); emit(); return r;
      })().finally(() => { if (mine !== session) return; groupBusy = null; if (groupAgain) { groupAgain = false; api.loadGroups(); } });
      return groupBusy;
    },
    /** The group conversation on screen (a "kind:id" key, or null). */
    openGroup(key) { openGroupKey = key; },
    closeGroup(key) { if (openGroupKey === key) openGroupKey = null; },
    /** A group screen is showing posts up to `upTo` (fetching them marked them read on the server). */
    groupRead(kind, id, upTo = 0) {
      const key = groupKey(kind, id);
      groupSeen[key] = Math.max(groupSeen[key] ?? 0, upTo);
      const g = findGroup(key);
      if (g?.unread && (g.last?.id ?? 0) <= groupSeen[key]) { changeGroup(key, () => ({ unread: 0 })); emit(); }
    },
    onGroupMsg({ kind, id, msg }) {
      const key = groupKey(kind, id), g = findGroup(key);
      setTyper(key, msg.from, false);
      bump(key);
      if (!g) api.loadGroups(); // a group that is new to this screen
      else if (msg.id > (g.last?.id ?? 0)) {
        const reading = openGroupKey === key && visible;
        changeGroup(key, (x) => ({ at: msg.at, last: { id: msg.id, from: msg.from, mine: !!msg.mine, deleted: !!msg.deleted, body: msg.body }, unread: msg.mine || reading ? 0 : Math.min((x.unread || 0) + 1, 100), peerDel: x.peerDel ?? 0, peerRead: x.peerRead ?? 0 }));
        if (reading && !msg.mine) sound("receive"); // only for the group on screen: a busy faculty group must not ring all day
      }
      emit();
    },
    /** Someone received or read posts: the ticks may have changed. */
    onGroupTick({ kind, id }) { const key = groupKey(kind, id); bump(key); emit(); if (findGroup(key)?.last?.mine) api.loadGroups(); },
    onGroupDel({ kind, id }) { bump(groupKey(kind, id)); emit(); api.loadGroups(); },
    onGroupTyping({ kind, id, from, on }) { setTyper(groupKey(kind, id), from, !!on); emit(); },
    groupTyping(kind, id, on) {
      if (!s.groupPush || !transport?.connected()) return;
      const k = groupKey(kind, id), t = now();
      if (on && t - (sentTyping[k] ?? 0) < 2500) return;
      if (!on && !sentTyping[k]) return;
      sentTyping[k] = on ? t : 0; cast("gtyping", { kind, id, on });
    },

    // loading
    async loadInbox() {
      const r = await rpc("inbox", {});
      if (bad(r)) return r;
      s.inbox = r.conversations.map((c) => ({ ...c }));
      for (const n in r.online ?? {}) s.presence[lc(n)] = { online: true, lastSeen: null };
      for (const c of s.inbox) if (r.online && !r.online[c.name] && s.presence[lc(c.name)]?.stale) delete s.presence[lc(c.name)];
      sumUnread(); emit(); return r;
    },
    async openChat(name) {
      const k = lc(name); s.open = k; const t = thread(name); emit();
      const r = await rpc("thread", { with: name });
      if (s.open !== k) return;
      if (bad(r)) { t.loaded = t.loaded || t.msgs.length > 0; emit(); return r; }
      const waiting = t.msgs.filter((m) => m.id == null);
      t.msgs = waiting; merge(t, r.messages);
      t.hasMore = r.hasMore; t.loaded = true; t.name = r.with ?? t.name; apply(t, r);
      if (r.presence) s.presence[k] = { online: !!r.presence.online, lastSeen: r.presence.lastSeen };
      else if (r.presence === null) delete s.presence[k];
      emit(); api.markRead(); flush();
      return r;
    },
    closeChat() { s.open = null; emit(); },
    async syncOpen() { // after a reconnect, or on a poll: fetch only what is new
      const t = s.open && s.threads[s.open]; if (!t) return;
      const r = await rpc("thread", { with: t.name, ...(t.loaded && maxId(t) ? { after: maxId(t) } : {}) });
      if (bad(r) || s.open !== lc(t.name)) return;
      if (!t.loaded) { t.msgs = t.msgs.filter((m) => m.id == null); t.hasMore = r.hasMore; t.loaded = true; }
      merge(t, r.messages); apply(t, r); if (r.presence) s.presence[lc(t.name)] = r.presence;
      emit(); api.markRead();
    },
    async loadOlder(name) {
      const t = thread(name, false); if (!t || t.loadingOlder || !t.hasMore) return;
      const first = t.msgs.find((m) => m.id != null); if (!first) return;
      t.loadingOlder = true; emit();
      const r = await rpc("thread", { with: name, before: first.id });
      t.loadingOlder = false;
      if (!bad(r)) { merge(t, r.messages); t.hasMore = r.hasMore; }
      emit(); return r;
    },

    // actions
    send(name, body, { replyToId = null, reply = null } = {}) {
      const text = cleanBody(body); if (!text) return null;
      const t = thread(name), m = { id: null, cid: newId(), mine: true, kind: KIND.TEXT, body: text, at: new Date(now()).toISOString(), st: "sending", replyToId, reply };
      t.msgs.push(m); touchInbox(name, m, { reset: true }); sound("send"); delete sentTyping[lc(name)];
      api.typing(name, false); emit();
      dispatch(name, m);
      return m;
    },
    retry(name, cid) { const m = thread(name, false)?.msgs.find((x) => x.cid === cid); if (m && m.st === "failed") { m.st = "sending"; m.at = new Date(now()).toISOString(); emit(); dispatch(name, m); } },
    discard(name, cid) { const t = thread(name, false); if (t) { t.msgs = t.msgs.filter((x) => x.cid !== cid); emit(); } },
    /** Show a money card now. Returns a cid; call moneySent / moneyFailed when the server answers. */
    addMoney(name, { naira, note, cid = newId() }) {
      const t = thread(name), m = { id: null, cid, mine: true, kind: KIND.MONEY, body: moneyBody(naira, note), at: new Date(now()).toISOString(), st: "sending" };
      t.msgs.push(m); touchInbox(name, m, { reset: true }); emit(); return cid;
    },
    moneySent(name, cid, msg) {
      const t = thread(name, false), m = t?.msgs.find((x) => x.cid === cid); if (!m) return;
      if (msg?.id && t.msgs.some((x) => x !== m && x.id === msg.id)) t.msgs = t.msgs.filter((x) => x !== m); // the push got here first
      else { m.st = "sent"; if (msg?.id) { m.id = msg.id; m.at = msg.at ?? m.at; } }
      emit();
    },
    moneyFailed(name, cid) { const t = thread(name, false); if (t) { t.msgs = t.msgs.filter((x) => x.cid !== cid); emit(); } if (wantInbox) api.loadInbox(); if (s.open === lc(name)) api.syncOpen(); /* if the money did go (the answer was lost), its card comes back from the server */ },
    markRead() {
      const t = s.open && s.threads[s.open]; if (!t || !visible || !t.loaded) return;
      const last = t.msgs.reduce((m, x) => (!x.mine && x.id != null && x.id > m ? x.id : m), 0);
      const c = s.inbox?.find((x) => lc(x.name) === s.open);
      if (c && c.unread) { c.unread = 0; sumUnread(); emit(); }
      if (c) c.myRead = Math.max(c.myRead ?? 0, last);
      if (last > t.myRead || (c && c.id > t.myRead && !c.mine)) { t.myRead = Math.max(t.myRead, last); rpc("read", { with: t.name, upTo: last || undefined }); }
    },
    typing(name, on) {
      if (!transport?.connected()) return;
      const k = lc(name), t = now();
      if (on && t - (sentTyping[k] ?? 0) < 2500) return;
      if (!on && !sentTyping[k]) return;
      sentTyping[k] = on ? t : 0; cast("typing", { to: name, on });
    },
    patchThread(name, patch) { const t = thread(name); Object.assign(t, patch); const c = s.inbox?.find((x) => lc(x.name) === lc(name)); if (c && "blockedByMe" in patch) c.blocked = patch.blockedByMe; emit(); },

    /** Called every few seconds while the socket is down: resend, and fetch what is new over plain HTTP. */
    async poll() {
      if (!s.me) return;
      const live = !!transport?.connected();
      const every = live && s.groupPush ? GROUPS_SAFETY : wantInbox ? GROUPS_WATCHED : GROUPS_IDLE; // an older realtime server pushes nothing for groups
      if (++groupTick % every === 0 || (wantInbox && !s.groups)) api.loadGroups();
      if (live) return;
      tick++;
      await flush();
      if (s.open) await api.syncOpen();
      if (wantInbox && (tick % 4 === 0 || !s.inbox)) await api.loadInbox();
      else if (!s.open && !wantInbox && tick % 8 === 0) { const r = await http("unread", {}); if (!bad(r)) { s.unread = r.unread ?? 0; emit(); } }
    },
    flush,
  };
  api.tickOf = (m, t) => (m.st === "sending" ? "sending" : m.st === "failed" ? "failed" : tickOf(m.id, t.peerDel, t.peerRead));
  return api;
}