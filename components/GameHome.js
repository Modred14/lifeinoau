// components/GameHome.js
// The home screen: your room fills the whole window, with what you can do and (in Buy mode) the furniture shop on top of it.
"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { statusOf } from "@/lib/needs.js";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { call, naira, notifyError, loggedOut } from "@/lib/client";
import { toast } from "@/lib/toast";
import { playSound } from "@/lib/sound";
import { confirmAction } from "@/lib/confirm";
import { usePlayMode, setPlayMode } from "@/lib/ui";
import { setDriveHandoff } from "@/lib/driveHandoff.js";
import { game, roomStore, useStore, begin, finish, cash, canAfford } from "@/lib/gameStore";
import { ITEMS, MAX_ITEMS, ownedCount, sellKobo, priceKobo, canGoOutside, isFixture, isOutdoor } from "@/lib/furniture.js";
import { roomFor, autoPlace, isOutside } from "@/lib/room.js";
import { fmtN } from "@/lib/classes.js";
import { bailFor, HUSTLE } from "@/lib/engine.js";
import { SLEEP, wakeResult, msToFull, toMs } from "@/lib/sleep.js";
import { serverTime } from "@/lib/serverClock";
import { Icon } from "./Icon";
import BuySheet from "./BuySheet";
import CompoundDrive, { useVehicles } from "./CompoundDrive";
import "./game-home.css";

const HomeWorld = dynamic(() => import("./HomeWorld"), {
  ssr: false,
  loading: () => (
    <div className="rs-loading" aria-busy="true">
      <span className="rs-spin" />
      Opening your home
    </div>
  ),
});
const isBedKey = (k) => /(^|_)bed$/.test(String(k ?? ""));

const RoomStage = dynamic(() => import("./RoomStage"), {
  ssr: false,
  loading: () => (
    <div className="rs-loading" aria-busy="true">
      <span className="rs-spin" />
      Setting up your room
    </div>
  ),
});

export { statusOf }; // moved to lib/needs.js (the bottom bar's avatar sheet reads it too)

export default function GameHome({
  st,
  now,
  busy,
  onSleep,
  onWake,
  onHomeAct,
  onCall,
  bail,
  left,
}) {
  const router = useRouter(),
    c = st.character,
    a = st.academics,
    fz = st.floorZero && left > 0 ? st.floorZero : null, // time is up: free at once, without waiting for the server to answer
    mode = usePlayMode(),
    buying = mode === "buy";
  // The room is kept in a shared store: coming back to the home screen shows it at once and refreshes it quietly.
  const rd = useStore(roomStore),
    [selected, setSelected] = useState(null),
    [collapsed, setCollapsed] = useState(false),
    [driving, setDriving] = useState(false),
    [outdoors, setOutdoors] = useState(false), // the character is outside the house (walked out through the front door)
    [, bumpView] = useState(0); // the yard / house button reads the scene's view, so it re-renders when it is pressed
  const vehicles = useVehicles(), fleetHandlers = useRef({});
  const api = useRef(null),
    queue = useRef(Promise.resolve()),
    pendingMoves = useRef(0), // changes of mine still on their way to the server (the quiet refresh below waits for them)
    ids = useRef(new Map()); // temporary id of an item that was just bought -> its real id once the server has answered
  const real = (id) => ids.current.get(String(id)) ?? id;
  const room = useMemo(
    () => rd?.room ?? roomFor(c.hostel),
    [rd?.room, c.hostel],
  ); // eslint-disable-line react-hooks/exhaustive-deps
  const items = rd?.items ?? [];

  // ---- sleeping.
  // Tapping the bed makes the character walk over, sit, and lie down AT ONCE: nothing waits for the server. Only when the character is
  // lying down is the server told (the 15 seconds start then, on the server's clock too). If it refuses, the character gets up and
  // the reason is shown. While asleep, energy fills at a steady rate (100 in 15 seconds) and the screen shows it live; the server works
  // out the real result when you wake, from the same rule (lib/sleep.js). You wake by yourself when you are full or after 15 seconds, by
  // pressing Wake up, or by tapping the floor (you sit up, stand, and walk to where you tapped).
  const [use, setUse] = useState(null), // the bed / phone the player tapped, waiting for "Go to sleep"
    [going, setGoing] = useState(null), // id of the bed the character is walking to / lying down on, before the server has been told
    [clock, setClock] = useState(() => serverTime()),
    sleeping = !!st.sleep,
    bedItem = sleeping ? items.find((i) => String(i.id) === String(st.sleep.bedId)) : null,
    bedKey = bedItem?.key ?? "single_bed",
    since = sleeping ? toMs(st.sleep.since) : 0,
    rest = sleeping ? wakeResult(c, bedKey, since, clock) : null, // what waking right now would give
    endMs = sleeping ? msToFull(c, bedKey) : 0, // how long this sleep lasts: until full, never more than 15 seconds
    elapsedMs = sleeping ? Math.max(0, clock - since) : 0,
    secsLeft = Math.max(0, Math.ceil((endMs - elapsedMs) / 1000)),
    pct = endMs > 0 ? Math.min(100, Math.round((elapsedMs / endMs) * 100)) : 100;
  // a quick clock only while asleep, so energy climbs smoothly without the whole page ticking the rest of the time
  useEffect(() => {
    if (!sleeping) return;
    setClock(serverTime());
    const t = setInterval(() => setClock(serverTime()), 250);
    return () => clearInterval(t);
  }, [sleeping]);
  // Build the 3D models this player will need (their own vehicles, their plot, what the map shows) in idle moments, so entering the garage or the map finds them ready.
  useEffect(() => { let live = true; import("../lib3d/assets/index.js").then((a) => { if (live) a.initAssets(); }).catch(() => {}); /* saved assets are checked for freshness and the critical ones are fetched in the background (lib3d/assets) */ import("../lib3d/worldPreload.js").then((w) => { if (live) w.preloadRoad(); }).catch(() => {}); return () => { live = false; }; }, []); // the main road is prepared in idle time from the moment the world opens, so it is ready before anyone heads for it
  useEffect(() => { import("../lib/homeOption.js").then((m) => m.forgetHomeOption()).catch(() => {}); }, [rd]); // the room or its things changed: what the map would be handed is out of date
  const roomKeyForPreload = rd?.room ? `${rd.room.w}x${rd.room.d}:${rd.room.layout ?? ""}` : "";
  useEffect(() => {
    if (!vehicles && !roomKeyForPreload) return;
    let live = true;
    import("../lib3d/worldPreload.js").then((w) => { if (!live) return; if (vehicles) w.preloadOwnVehicles(vehicles, c.activeCar ?? null); if (rd?.room) w.preloadHome(rd.room); w.preloadMapBasics(); w.preloadMapArrival(c, { room: rd?.room ?? null }); }).catch(() => {});
    return () => { live = false; };
  }, [vehicles, roomKeyForPreload]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (sleeping) setGoing(null); // the server's answer (or the optimistic state) has arrived
  }, [sleeping]);

  // Sleeping happens in the walkable home itself: the character walks to the bed, lies down, and only then is the server told (onAsleep, from the home world). The room scene is for Buy mode only.
  const homeApi = useRef(null);
  const lieDown = (u) => {
    setUse(null); setGoing(u.id);
    const r = homeApi.current?.start("sleep", { itemId: u.id });
    if (!r?.ok) { setGoing(null); if (!homeApi.current) toast.error("Your home is still opening. Try again in a moment."); }
  };
  // the character is now lying on the bed: only NOW is the server told
  const onAsleep = async (id) => {
    const res = await onSleep(id);
    if (res?.failed) {
      homeApi.current?.stop("refused"); // refused: get up again (the page already showed why)
      setGoing(null);
    }
    return res;
  };
  const waking = useRef(false);
  /** Wake up. `visual` is false when the scene has already started the get-up itself (the player tapped the floor). */
  const wakeNow = async (visual = true) => {
    if (waking.current) return;
    waking.current = true;
    if (visual) homeApi.current?.stop("wake"); // sit up, stand: the screen does not wait for the server
    await onWake();
    waking.current = false;
  };
  // asleep for the whole sleep (or full): get up by yourself, once per sleep
  const autoWoke = useRef(false);
  useEffect(() => {
    if (!sleeping) {
      autoWoke.current = false;
      return;
    }
    if (!autoWoke.current && elapsedMs >= endMs) {
      autoWoke.current = true;
      wakeNow();
    }
  }, [sleeping, elapsedMs, endMs]); // eslint-disable-line react-hooks/exhaustive-deps
  const fail = useCallback(
    (r) =>
      r.status === 401
        ? loggedOut(router)
        : notifyError(r, "Something went wrong. Please try again."),
    [router],
  );

  // The room is drawn only once its data has arrived (room + furniture together). Until then the stage shows "Setting up your room";
  // if the data cannot be fetched it shows the reason and a Retry button, never an empty room. A failed fetch is retried a few times
  // on its own (a dropped connection); the furniture then appears by itself when the answer comes, with no reload.
  const [roomErr, setRoomErr] = useState(null), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const loadRoom = useCallback(async () => {
    setRoomErr(null);
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await roomStore.refresh();
      if (!alive.current) return;
      if (!r.failed || roomStore.get()) return; // loaded (or we already hold a copy and only a refresh failed)
      if (r.status === 401) return fail(r);
      if (r.aborted) return;
      if (attempt === 3 || (r.status >= 400 && r.status < 500 && r.status !== 409 && r.status !== 408 && r.status !== 429)) { setRoomErr(r.error || "Your room could not be loaded."); return; }
      await new Promise((ok) => setTimeout(ok, 800 * 2 ** attempt)); // only after a failure: wait a little longer each time
      if (!alive.current) return;
    }
  }, [fail]);
  useEffect(() => {
    loadRoom();
  }, [loadRoom]);
  const roomReady = !!(rd?.room && rd?.items);
  // Another device or tab may have moved things on the compound: every so often, while this screen is open and nothing of mine is on its way, ask the
  // server whether the room changed (one cheap request by revision) and take its copy if it did, so every device shows the same compound.
  const revRef = useRef(null);
  revRef.current = rd?.rev ?? null;
  useEffect(() => {
    const t = setInterval(async () => {
      if (document.hidden || pendingMoves.current || !revRef.current || driving) return;
      const r = await call("/api/room?rev=" + encodeURIComponent(revRef.current));
      if (alive.current && !pendingMoves.current && !r.failed && !r.same && r.room && r.items) roomStore.refresh();
    }, 20_000);
    return () => clearInterval(t);
  }, [driving]);
  // Fetch the Buy page's code while the browser is idle, so sw.js saves it and Buy mode opens without a wait.
  useEffect(() => {
    if (navigator.connection?.saveData) return;
    const t = setTimeout(() => {
      for (const load of [() => import("./RoomStage"), () => import("../lib3d/room.js"), () => import("../lib3d/thumbs.js")]) load().catch(() => {});
    }, 4000);
    return () => clearTimeout(t);
  }, []);
  useEffect(() => () => setPlayMode("home"), []); // leaving the screen always leaves Buy mode
  useEffect(() => {
    if (!buying) setSelected(null);
  }, [buying]);

  // Every change to the room goes through here. It shows on screen at ONCE; its request then runs in order behind the previous
  // ones (so quick drags never overlap). If the server refuses, only that change is taken back and the reason is shown.
  // `body` is a function so a just-bought item's temporary id can be swapped for its real one when the request actually runs.
  const send = useCallback(
    (body, { room: patch, cash: delta }) => {
      const handles = begin([
        { store: roomStore, patch, settle: (res) => (res.room && res.items ? res : null) }, // the answer is the whole room: use it, unless it is only a "done already" (then a refresh brings the room)
        delta ? { store: game, patch: cash(delta) } : null, // the top bar's cash moves too
      ]);
      const go = async () => finish(handles, await call("/api/room", body()));
      pendingMoves.current++;
      const p = queue.current.then(go, go);
      queue.current = p.catch(() => {}).finally(() => { pendingMoves.current--; });
      return p.then((res) => {
        if (res.failed) {
          fail(res);
          return null;
        }
        return res;
      });
    },
    [fail],
  );
  const patchItem = (id, change) => (v) => ({
    ...v,
    items: v.items.map((i) => (String(i.id) === String(id) ? { ...i, ...change } : i)),
  });

  const buy = async (key, chosen = null) => {
    const d = ITEMS[key],
      price = priceKobo(key);
    if (ownedCount(items) >= MAX_ITEMS)
      return toast.error("Your storage is full. Sell something first.");
    if (!canAfford(price)) return toast.error("You cannot afford that.");
    const requestId = crypto.randomUUID(),
      tmp = "tmp-" + requestId,
      spot = chosen ?? (rd?.room ? autoPlace(rd.room, items, key) : null); // same function the server uses, so it lands where the server will put it
    const msg = spot
      ? `${d.name} is in your room.`
      : `${d.name} bought. Your room is full, so it is in storage.`;
    const tid = toast.pending(`Buying ${d.name}…`); // the item appears at once, but "bought" is only said once the server has taken the money
    if (spot) setSelected(tmp);
    const r = await send(() => ({ action: "buy", key, requestId }), {
      cash: -price,
      room: (v) => ({
        ...v,
        balanceKobo: (BigInt(v.balanceKobo) - price).toString(),
        items: [
          ...v.items,
          { id: tmp, key, placed: !!spot, x: spot?.x ?? null, z: spot?.z ?? null, rot: spot?.rot ?? 0, paidKobo: price.toString() },
        ],
      }),
    });
    if (!r) {
      toast.dismiss(tid); // refused: the item is gone again
      return setSelected((s) => (s === tmp ? null : s));
    }
    if (r.duplicate && !r.replayed) {
      toast.dismiss(tid);
      return toast.info("That was already bought.");
    }
    toast.success(msg, { id: tid, sound: "coin" });
    if (r.boughtId) {
      ids.current.set(tmp, String(r.boughtId));
      setSelected((s) => (s === tmp ? String(r.boughtId) : s));
      // the server puts a purchase in a free spot of its own: move it to the one the player chose
      if (chosen) await send(() => ({ action: "place", id: String(r.boughtId), x: chosen.x, z: chosen.z, rot: chosen.rot }), { room: patchItem(tmp, { placed: true, ...chosen }) });
    }
  };
  const place = async (id) => {
    const it = items.find((i) => String(i.id) === String(id));
    if (!it) return;
    const rest = items.filter((i) => i !== it),
      spot = rd?.room
        ? autoPlace(rd.room, rest, it.key) ?? (canGoOutside(it.key) ? autoPlace(rd.room, rest, it.key, null, { outdoors: true }) : null) // a weatherproof piece with no room indoors goes out on the compound
        : null;
    if (rd?.room && !spot)
      return toast.error("There is no space left in your room.");
    setSelected(String(id));
    const r = await send(() => ({ action: "place", id: real(id) }), {
      room: spot
        ? patchItem(id, { placed: true, x: spot.x, z: spot.z, rot: spot.rot })
        : (v) => v,
    });
    if (!r) setSelected((s) => (s === String(id) ? null : s));
  };
  const sel = items.find((i) => String(i.id) === selected) ?? null;
  // carry a chair, sofa, table, lamp ... out to the compound, or back into the house: it goes to the best free spot there
  const carry = async () => {
    if (!sel || !rd?.room) return;
    const id = sel.id, out = isOutside(rd.room, sel), where = out ? "inside" : "outside",
      spot = autoPlace(rd.room, items.filter((i) => String(i.id) !== String(id)), sel.key, null, { outdoors: !out });
    if (!spot) return toast.error(out ? "There is no space left inside your home." : "There is no space left on your compound.");
    playSound("place");
    await send(() => ({ action: "place", id: real(id), where }), { room: patchItem(id, { placed: true, x: spot.x, z: spot.z, rot: spot.rot }) });
  };
  const store = async () => {
    if (!sel) return;
    const id = sel.id;
    setSelected(null);
    await send(() => ({ action: "store", id: real(id) }), {
      room: patchItem(id, { placed: false, x: null, z: null, rot: 0 }),
    });
  };
  const sell = async () => {
    if (!sel) return;
    const backKobo = sellKobo(sel.paidKobo),
      back = backKobo / 100n,
      d = ITEMS[sel.key],
      id = sel.id;
    if (
      !(await confirmAction({
        title: `Sell ${d.name}?`,
        message: `You get ${fmtN(back)} back, which is 60% of what you paid.`,
        confirmLabel: `Sell for ${fmtN(back)}`,
        tone: "danger",
      }))
    )
      return;
    setSelected(null);
    const tid = toast.pending(`Selling ${d.name}…`);
    const r = await send(() => ({ action: "sell", id: real(id) }), {
      cash: backKobo,
      room: (v) => ({
        ...v,
        balanceKobo: (BigInt(v.balanceKobo) + backKobo).toString(),
        items: v.items.filter((i) => String(i.id) !== String(id)),
      }),
    });
    if (!r) toast.dismiss(tid);
    else toast.success(`Sold ${d.name} for ${naira(backKobo.toString())}.`, { id: tid, sound: "coin" });
  };
  const onMove = useCallback(
    (id, p) => {
      playSound("place"); // the piece lands where you dropped it
      const was = itemsRef.current.find((i) => String(i.id) === String(id));
      if (was?.placed) { hist.current.past.push({ id, from: { x: was.x, z: was.z, rot: was.rot }, to: p }); hist.current.future = []; setSteps((n) => n + 1); }
      send(() => ({ action: "place", id: real(id), x: p.x, z: p.z, rot: p.rot }), {
        room: patchItem(id, { placed: true, x: p.x, z: p.z, rot: p.rot }),
      });
    },
    [send], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // ----- undo / redo of moves and turns (never of money) -----
  const itemsRef = useRef(items); itemsRef.current = items;
  const hist = useRef({ past: [], future: [] }), [, setSteps] = useState(0);
  const step = (from, to, key) => {
    let h;
    while ((h = hist.current[from].pop()) && !items.some((i) => String(i.id) === String(h.id) && i.placed)); // skip pieces since sold or stored
    if (h) { hist.current[to].push(h); const p = h[key]; send(() => ({ action: "place", id: real(h.id), ...p }), { room: patchItem(h.id, p) }); }
    setSteps((n) => n + 1);
  };

  // ----- placement mode: nothing is charged until the player confirms -----
  const [placing, setPlacing] = useState(null), confirming = useRef(false);
  const endPlacing = () => { api.current?.cancelGhost?.(); setPlacing(null); setCollapsed(false); };
  const startPlacing = async (key, id = null) => {
    const rest = items.filter((i) => String(i.id) !== String(id)),
      spot = rd?.room ? autoPlace(rd.room, rest, key) ?? (canGoOutside(key) ? autoPlace(rd.room, rest, key, null, { outdoors: true }) : null) : null;
    if (!spot || !api.current?.startGhost) { // no free spot or no 3D view: as before, but ask before spending
      if (id != null) return place(id);
      if (await confirmAction({ title: `Buy ${ITEMS[key].name}?`, message: `It costs ${fmtN(priceKobo(key) / 100n)} and may go to storage.`, confirmLabel: "Buy" })) buy(key);
      return;
    }
    setSelected(null); confirming.current = false;
    api.current.startGhost(key, spot); setPlacing({ key, id });
    if (window.matchMedia("(max-width: 899px)").matches) setCollapsed(true);
  };
  const confirmPlacing = () => {
    if (!placing || confirming.current) return; // one press, one purchase
    const p = api.current?.ghostSpot?.();
    if (!p) return toast.error("It cannot stand there. Move it to a green spot.");
    confirming.current = true;
    const { key, id } = placing;
    endPlacing();
    if (id == null) buy(key, p);
    else { playSound("place"); send(() => ({ action: "place", id: real(id), ...p }), { room: patchItem(id, { placed: true, ...p }) }); }
  };
  useEffect(() => {
    if (!placing) return;
    const key = (e) => { if (e.key === "Escape") endPlacing(); else if (e.key.toLowerCase() === "r" && e.target.tagName !== "INPUT") api.current?.rotateGhost(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [placing]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!buying) { setPlacing(null); hist.current = { past: [], future: [] }; } }, [buying]);

  // the catalogue gets the same three functions on every render, so it can skip renders it does not need
  const shop = useRef({});
  shop.current = { buy: (k) => startPlacing(k), place: (id) => { const it = items.find((i) => String(i.id) === String(id)); if (it) startPlacing(it.key, id); } };
  const shopBuy = useCallback((k) => shop.current.buy(k), []), shopPlace = useCallback((id) => shop.current.place(id), []),
    shopToggle = useCallback(() => setCollapsed((v) => !v), []);

  const movable = sel && !isFixture(sel.key),
    carryable = sel && movable && sel.placed && rd?.room && canGoOutside(sel.key) && !isOutdoor(sel.key);
  const tool = sel && (sel.placed || !isFixture(sel.key)) && {
    name: ITEMS[sel.key].name,
    locked: !movable, // the home's own fixtures (the toilet, shower, dining table) are looked at, never moved
    onRotate: () => api.current?.rotateSelected(),
    onStore: store,
    onCarry: carryable ? carry : null,
    carryLabel: carryable ? (isOutside(rd.room, sel) ? "Bring inside" : "Take outside") : null,
    onSell: sell,
    sellLabel:
      BigInt(sel.paidKobo) > 0n ? fmtN(sellKobo(sel.paidKobo) / 100n) : null,
  };
  const examToday = a.nextExamWeek === st.week && !a.satThisWeek,
    stopped = !!fz;
  const hours = fz ? left : 0;

  // The walkable home is the home screen; the room scene (components/RoomStage.js) is only for decorating (Buy mode) and sleeping.
  const showRoom = buying, world = !showRoom;
  const bed = items.find((i) => i && i.placed !== false && i.x != null && isBedKey(i.key));
  return (
    <div
      className="gx"
      data-world={world ? "1" : undefined}
      data-mode={buying ? "buy" : "home"}
      data-sheet={collapsed ? "min" : "full"}
      data-drive={driving ? "1" : undefined}
    >
      <div className="gx-bg" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
      <div className="gx-scene">
        {world && <HomeWorld apiRef={homeApi} sleepBedId={sleeping ? st.sleep.bedId : null} onAsleep={onAsleep} onWakeTap={() => wakeNow(true)} onSleepCancel={() => setGoing(null)} onHomeAction={onHomeAct} />}
        {showRoom && <><RoomStage
          room={roomReady ? rd.room : null}
          items={roomReady ? rd.items : null}
          roomError={roomReady ? null : roomErr}
          onRetry={loadRoom}
          look={c.look ?? undefined}
          gender={c.gender}
          mode={mode}
          garage={false}
          selected={selected}
          onSelect={setSelected}
          onMove={onMove}
          onBlocked={(why) => toast.error(why)}
          onUse={(u) => !buying && !sleeping && !going && setUse(u)}
          onAsleep={onAsleep}
          onWakeTap={() => wakeNow(false)}
          onSleepCancel={() => setGoing(null)}
          apiRef={api}
          tool={tool}
          vehicles={vehicles}
          onVehicle={(id) => fleetHandlers.current.onVehicle?.(id)}
          onDrive={(d) => fleetHandlers.current.onDrive?.(d)}
          onLeave={(d) => fleetHandlers.current.onLeave?.(d)}
          onPark={(d) => fleetHandlers.current.onPark?.(d)}
          onEntry={(e) => fleetHandlers.current.onEntry?.(e)}
          onPlace={(p) => setOutdoors(!!p.outdoors)}
        />
        <CompoundDrive vehicles={vehicles} api={api} handlers={fleetHandlers} onDriving={setDriving} /></>}
      </div>

      {/* top left: what needs attention */}
      <div className="gx-tl">
        {buying ? (
          <div className="gx-pill gx-pill--solid">
            <Icon name="bag" size={18} />
            <b>Buy mode</b>
            <span className="mut">Drag furniture and garden things to move them</span>
            <button
              type="button"
              className="gx-done"
              onClick={() => setPlayMode("home")}
            >
              Done
            </button>
          </div>
        ) : (
          <>
            {fz && (
              <section
                className="gx-alert"
                data-tone="bad"
                aria-labelledby="fz-h"
              >
                <span className="gx-alert-ico">
                  <Icon name="siren" size={22} />
                </span>
                <div>
                  <h2 id="fz-h">You are in Floor O (N-QRS Custody)</h2>
                  <p>
                    {Math.floor(hours / 3600000)}h{" "}
                    {String(Math.floor(hours / 60000) % 60).padStart(2, "0")}m{" "}
                    {String(Math.floor(hours / 1000) % 60).padStart(2, "0")}s
                    left · bail drops {fmtN(HUSTLE.bailPerMinute)} every minute
                  </p>
                </div>
                <button
                  type="button"
                  className="go"
                  disabled={busy}
                  onClick={bail}
                >
                  Pay {naira(bailFor(fz.releaseAt, now))}
                </button>
              </section>
            )}
            {examToday && (
              <section
                className="gx-alert"
                data-tone="warn"
                aria-labelledby="ex-h"
              >
                <span className="gx-alert-ico">
                  <Icon name="warn" size={22} />
                </span>
                <div>
                  <h2 id="ex-h">Exam week</h2>
                  <p>
                    Exams are sat in person. Go to your faculty building
                    ({c.faculty}) or a lecture theatre and use the examination
                    ring before the week ends.
                  </p>
                </div>
                <div className="gx-alert-acts">
                  <button
                    type="button"
                    className="go"
                    disabled={stopped}
                    onClick={() => router.push("/map")}
                  >
                    Open the map
                  </button>
                </div>
              </section>
            )}
          </>
        )}
      </div>

      {/* the way out: the character walks through the front door into the compound (and back in) */}
      {!buying && !sleeping && !driving && (
        <button
          type="button"
          className="gx-out"
          data-out={outdoors ? "1" : "0"}
          onClick={() => {
            const r = outdoors ? api.current?.goInside?.() : api.current?.goOutside?.();
            if (!r) toast.error(outdoors ? "You cannot go in right now." : "You cannot go outside right now.");
            else if (!outdoors) { try { router.prefetch("/map"); } catch {} import("../lib3d/worldPreload.js").then((w) => { w.preloadRoadNow(); w.preloadMapArrival(game.get()?.character, { room: rd?.room ?? null, urgent: true }); }).catch(() => {}); } // the street (route, road data, collision world) is warmed up with priority while they walk out
          }}
        >
          <Icon name={outdoors ? "home" : "farm"} size={18} />
          <span>{outdoors ? "GO INSIDE" : "GO OUTSIDE"}</span>
        </button>
      )}

      {/* from the compound on to the street: the map draws the same house, yard and parked vehicles on the same lot, so they go on walking from where they stand */}
      {!buying && !sleeping && !driving && outdoors && (
        <button type="button" className="gx-out gx-street" onClick={() => { const ch = game.get()?.character; setDriveHandoff({ modelId: ch?.activeCar ?? "", color: ch?.activeCarColor ?? "", v: 0, walk: true, pose: api.current?.getPose?.() ?? null, snap: api.current?.snapshot?.() ?? "", go: true }); router.push("/map"); }}>
          <Icon name="map" size={18} />
          <span>TO THE STREET</span>
        </button>
      )}

      {/* top right: look around */}
      {buying && placing && (
        <div className="bm-place" role="group" aria-label={`Placing ${ITEMS[placing.key].name}`}>
          <span><b>{ITEMS[placing.key].name}</b>Tap or drag to move</span>
          <button type="button" onClick={() => api.current?.rotateGhost()} title="Turn (R)">Turn</button>
          <button type="button" onClick={endPlacing} title="Cancel (Esc)">Cancel</button>
          <button type="button" className="go" onClick={confirmPlacing}>{placing.id == null ? `Buy for ${fmtN(priceKobo(placing.key) / 100n)}` : "Place"}</button>
        </div>
      )}
      <div className="gx-tr">
        {buying && <>
          {[["Undo", "undo", () => step("past", "future", "from"), !hist.current.past.length],
            ["Redo", "undo", () => step("future", "past", "to"), !hist.current.future.length],
            ["Zoom in", "plus", () => api.current?.zoomBy(0.82)],
            ["Zoom out", "minus", () => api.current?.zoomBy(1.22)],
            ["Reset camera", "reset", () => api.current?.resetView()]].map(([label, icon, run, off]) => (
            <button key={label} type="button" className="gx-round" data-redo={label === "Redo" ? "1" : undefined} aria-label={label} title={label} disabled={off} onClick={run}><Icon name={icon} size={20} /></button>
          ))}
        </>}
        <><button
          type="button"
          className="gx-round"
          aria-label="Turn the view left"
          title="Turn the view left"
          onClick={() => api.current?.rotateView(-1)}
        >
          <Icon name="rotateLeft" size={20} />
        </button>
        <button
          type="button"
          className="gx-round"
          aria-label="Turn the view right"
          title="Turn the view right"
          onClick={() => api.current?.rotateView(1)}
        >
          <Icon name="rotateRight" size={20} />
        </button></>
        {buying && (() => { const yard = api.current?.getView?.() === "yard"; return <button type="button" className="gx-round" aria-label={yard ? "Look at the house" : "Look at the yard"} title={yard ? "Look at the house" : "Look at the yard"} aria-pressed={yard} onClick={() => { api.current?.setView?.(yard ? "house" : "yard"); bumpView((n) => n + 1); }}><Icon name={yard ? "hostel" : "farm"} size={20} /></button>; })()}
      </div>

      {/* the room itself is the menu: tap your bed to sleep, tap the phone on your desk or bedside table to call home */}
      {!buying && use && !sleeping && !going && (
        <section className="gx-use" role="dialog" aria-labelledby="use-h">
          <button type="button" className="gx-use-x" aria-label="Close" onClick={() => setUse(null)}>
            <Icon name="close" size={16} />
          </button>
          {use.kind === "bed" ? (
            <>
              <h2 id="use-h"><Icon name="moon" size={18} /> {ITEMS[use.key]?.name ?? "Your bed"}</h2>
              <p>Lie down and sleep. Your energy fills up while you sleep, up to 100. Energy now {c.energy}/100.</p>
              <p className="mut">
                {c.energy < 100 ? `Full in about ${Math.ceil(msToFull(c, use.key) / 1000)} seconds.` : "You are fully rested."} Tap the floor any time to get up.
              </p>
              <button type="button" className="go" disabled={busy || stopped || c.energy >= SLEEP.stopAt - 4} onClick={() => lieDown(use)}>
                {c.energy >= SLEEP.stopAt - 4 ? "Not tired" : "Go to sleep"}
              </button>
            </>
          ) : (
            <>
              <h2 id="use-h"><Icon name="call" size={18} /> Call home</h2>
              <p>{st.calledThisWeek ? "You have already called home this week." : "Ring your parent. Once a week."}</p>
              <button type="button" className="go" disabled={busy || stopped || st.calledThisWeek} onClick={() => { setUse(null); onCall(); }}>
                {st.calledThisWeek ? "Done this week" : "Call parent"}
              </button>
            </>
          )}
        </section>
      )}
      {!buying && going && !sleeping && (
        <section className="gx-sleep" role="status" aria-live="polite">
          <h2><Icon name="moon" size={18} /> Going to bed</h2>
          <p className="mut">Tap the floor to cancel.</p>
        </section>
      )}
      {!buying && sleeping && (
        <section className="gx-sleep" role="status" aria-live="polite">
          <h2><Icon name="moon" size={18} /> Sleeping</h2>
          <p className="gx-sleep-t num">{secsLeft > 0 ? `Wakes in ${secsLeft}s` : "Waking up…"}</p>
          <p>
            Energy {c.energy} <span className="mut">→</span> <b>{rest.energy}</b> <span className="mut">/ 100</span>
          </p>
          <div
            className="gx-bar gx-bar--gold"
            role="progressbar"
            aria-label="Sleep progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <i style={{ width: pct + "%" }} />
          </div>
          <p className="mut">Tap the floor to get up and walk.</p>
          <button type="button" className="go" disabled={busy} onClick={() => wakeNow()}>Wake up</button>
        </section>
      )}

      {/* buy: the shop */}
      {buying && (
        <BuySheet
          items={items}
          balanceKobo={rd?.balanceKobo ?? st.balanceKobo}
          busy={busy || !roomReady}
          onBuy={shopBuy}
          onPlace={shopPlace}
          collapsed={collapsed}
          onToggle={shopToggle}
        />
      )}
    </div>
  );
}