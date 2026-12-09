// components/HomeGarage.js
"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { call } from "@/lib/client";
import { game } from "@/lib/gameStore";
import { toast } from "@/lib/toast";
import { Icon } from "./Icon";
import DrivePad from "./DrivePad";
import "./home-garage.css";

/** Player-specific garage. /api/rides scopes ownership to the signed-in character. */
export default function HomeGarage({ character, onBack }) {
  const router = useRouter(), canvas = useRef(null), scene = useRef(null), [rides, setRides] = useState(null), [error, setError] = useState(""), [selected, setSelected] = useState(null), [near, setNear] = useState(null), [busy, setBusy] = useState(false), [drv, setDrv] = useState(null), [entering, setEntering] = useState(false), [dismissed, setDismissed] = useState(null); // drv: null, or { speed, onRoad, hit, reverse } while the player is driving
  const load = useCallback(async () => { const r = await call("/api/rides"); if (r.failed) { setError(r.error || "Your vehicles could not load."); return; } setError(""); setRides(r); }, []);
  useEffect(() => { void load(); const t = setInterval(() => { if (!document.hidden) void load(); }, 10000), focus = () => void load(), refresh = () => void load(); window.addEventListener("focus", focus); window.addEventListener("game:refresh", refresh); return () => { clearInterval(t); window.removeEventListener("focus", focus); window.removeEventListener("game:refresh", refresh); }; }, [load]);
  const vehicles = useMemo(() => { if (!rides) return []; const cars = rides.owned.map((o) => { const c = rides.cars.find((x) => x.id === o.modelId); return c ? { ...c, id: c.id, modelId: c.id, color: o.color } : null; }).filter(Boolean); if (rides.family) cars.unshift({ id: "family-car", modelId: "", name: "Family car", year: "", body: "Sedan", color: "#263647", family: true }); return cars; }, [rides]);
  const vehicleKey = vehicles.map((v) => `${v.id}:${v.color}`).join("|");
  useEffect(() => { if (!rides || !canvas.current) return; let alive = true, current = null;
    import("../lib3d/homeGarage.js").then(({ createHomeGarage }) => { if (!alive) return; current = createHomeGarage(canvas.current, vehicles, { look: character?.look, gender: character?.gender,
      onSelect: (id) => setSelected(id), onNear: (id) => setNear(id), onDrive: (d) => setDrv(d.driving ? d : null), onEnter: (d) => setEntering(!!d.entering) }); scene.current = current; }).catch((e) => { console.error("garage scene unavailable", e); if (alive) setError("The 3D garage could not start on this device."); });
    return () => { alive = false; scene.current = null; current?.dispose(); };
  }, [vehicleKey, character?.look, character?.gender]); // rebuild only when ownership or paint changes
  // The card is about the car the player tapped or, with none tapped, the car they are standing beside: Open Car shows for any car in reach (lib3d/openCar.js), tapped or not.
  const focus = selected ?? (near != null && String(near) !== String(dismissed) ? near : null);
  const car = vehicles.find((v) => String(v.id) === String(focus)) ?? null;
  useEffect(() => { if (String(near) !== String(dismissed)) setDismissed(null); }, [near]); // eslint-disable-line react-hooks/exhaustive-deps -- walking to another car shows its card again
  const atCar = !!car && near != null && String(near) === String(car.id);
  const driveRef = useRef(null);
  useEffect(() => { // E or F opens the car you are standing beside (the same keys as on the map); never while typing
    const k = (e) => { if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || !(e.code === "KeyE" || e.code === "KeyF")) return; const t = e.target; if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return; driveRef.current?.(); };
    window.addEventListener("keydown", k); return () => window.removeEventListener("keydown", k);
  }, []);
  // The car pulls out of the garage the moment the player taps (local, immediate). "This is my active vehicle" is told to the server in the background:
  // if the server refuses (not yours, a stale list), the car is parked again, the screen goes back to what it was, and the reason is shown.
  async function drive() {
    if (!car || busy || drv || entering || !atCar) return;
    const chosen = car, started = !!scene.current?.enterAndDrive(chosen.id);   // walks to the door, opens it, gets in and shuts it; the scene reports driving (onDrive) when the player has the wheel
    if (!started) setBusy(true);   // no driveway to roll down: fall back to waiting for the answer
    const patch = (x) => x ? { ...x, character: { ...x.character, activeCar: chosen.modelId, activeCarColor: chosen.color } } : x;
    const id = game.push(patch);
    const r = await call("/api/rides", { action: "use", modelId: chosen.modelId });
    if (!started) setBusy(false);
    if (r.failed) {
      game.rollback(id); game.scheduleRefresh();
      if (started) { scene.current?.stopDrive({ park: true }); setDrv(null); setEntering(false); setSelected(null); setNear(null); }
      return toast.error(r.error || "That vehicle could not be selected.");
    }
    game.done(id); game.scheduleRefresh();
    if (started) return; // already driving out along the driveway; the map is one tap away once on the road
    toast.success(`${chosen.name} is ready. Head out on the map to drive.`); onBack?.(); router.push("/map");
  }
  driveRef.current = drive;
  function park() { scene.current?.stopDrive({ park: true }); setDrv(null); setSelected(null); setNear(null); }
  function toMap() { if (!drv?.onRoad) return; const car2 = car; scene.current?.stopDrive({ park: false }); setDrv(null); toast.success(`${car2?.name ?? "Your car"} is on the road. Pick a destination on the map.`); onBack?.(); router.push("/map"); }
  return <div className="hg" aria-label="Your private home garage">
    <div ref={canvas} className="hg-canvas" role="application" aria-label="3D home garage. Tap a vehicle to walk over to it; tap the ground to walk around the parking area. When you drive, use the on-screen buttons or the arrow keys." />
    {error && <div className="hg-error" role="alert">{error}<button type="button" onClick={load}>Retry</button></div>}
    {!rides && !error && <div className="hg-loading" role="status"><i />Loading your vehicles…</div>}
    <div className="hg-label"><b>{character?.hostel || "Home"} · Private parking</b><span>{vehicles.length ? `${vehicles.length} vehicle${vehicles.length === 1 ? "" : "s"} parked` : "Your driveway is ready"}</span></div>
    {drv && <>
      <section className="hg-hud" aria-live="polite"><b>{drv.speed}<small> km/h</small></b><span>{drv.hit ? "Blocked. Reverse and steer around it." : drv.onRoad ? "You are on the road." : "Follow the driveway to the gate and out onto the road."}</span>
        <div className="hg-hud-btns"><button type="button" onClick={park}>Park</button><button type="button" className="hg-go" onClick={toMap} disabled={!drv.onRoad}>{drv.onRoad ? "Continue on the map" : "Drive to the road"}<Icon name="right" size={16} /></button></div></section>
      <DrivePad setInput={(v) => scene.current?.setInput(v)} /></>}
    {car && !drv && <section className="hg-card" aria-live="polite"><button className="hg-x" type="button" aria-label="Close vehicle details" onClick={() => { setSelected(null); setDismissed(near); scene.current?.select(null); }}><Icon name="close" size={16} /></button>
      <span className="hg-eyebrow">{atCar ? "At your vehicle" : "Walking to vehicle"}</span><b>{car.name}</b><span className="hg-meta">{car.year ? `${car.year} · ${car.body}` : "Ready for your next trip"}</span>
      <button type="button" className="hg-drive" title={atCar ? "Open Car (E)" : undefined} onClick={drive} disabled={busy || entering || !atCar}>{busy ? "Getting vehicle ready…" : entering ? "Getting in…" : atCar ? "Open Car" : "Walk closer to use"}<Icon name="right" size={16} /></button>
    </section>}
    {rides && !vehicles.length && !drv && <div className="hg-empty"><b>No vehicles parked yet</b><span>Buy a car from the Ride app and it will appear here.</span></div>}
  </div>;
}
