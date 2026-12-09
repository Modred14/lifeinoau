// components/HomeActivityPanel.js
// The Home Activity Panel: everything the player can do at home, in the same sheet as a place's activities on the map: a header (where, how many are available, Fold / Unfold),
// category pills with counts, and a row of cards you scroll sideways (icon, how long it takes, name, what it does to you). A green button above the sheet starts the first thing you can do.
// An activity whose fixture or furniture is not in the home is not shown at all (it appears when the player places it); one that is only blocked for now (tired, busy) stays, dimmed, with the reason.
// Starting one swaps the sheet for a one-line status while it runs. The furniture itself can be tapped too (HomeWorld). The panel is open by default whenever the player is inside the house.
"use client";
import { useState } from "react";
import { Icon } from "./Icon";
import { CATEGORIES } from "@/lib/homeActivities.js";
import { ACTIVITIES as CATALOGUE } from "@/lib/activities.js";
import { HOME_ACTIONS } from "@/lib/homeActions.js";

const SHORT = { rest: "Rest", kitchen: "Kitchen", bath: "Bath", care: "Care", relax: "Relax", other: "Other" };
const ORDER = ["health", "energy", "happiness", "academics", "popularity"];
const half = (d) => Object.fromEntries(Object.entries(d).map(([k, v]) => [k, Math.round(v / 2)]));

/** "15s" / "3m": how long the active part lasts. */
export const durationLabel = (secs) => (secs < 60 ? `${Math.round(secs)}s` : `${Math.round(secs / 60)}m`);

/** What an activity does, in one line ("+2 health · +10 energy · ₦800"), from the same catalogue the server uses (lib/homeActions.js), so it can never drift from what really happens. */
export function effectsLine(def) {
  if (def.server === "sleep") return "Restores your energy";
  const h = def.server?.action ? HOME_ACTIONS[def.server.action] : null, base = h ? CATALOGUE[h.from] : null;
  if (!base) return "No change to your stats";
  const d = h.free ? half(base.d ?? {}) : (base.d ?? {}), cost = h.free ? 0 : base.cost ?? 0;
  const parts = ORDER.filter((k) => d[k]).map((k) => `${d[k] > 0 ? "+" : "−"}${Math.abs(d[k])} ${k}`);
  if (cost > 0) parts.push(`₦${cost.toLocaleString("en-NG")}`);
  return parts.join(" · ") || "No change to your stats";
}

/** list: lib/homeActivities listActivities(); act: { id, stage, left, private } | null; filter: activity ids to show (a tapped piece with several uses), or null; open: the sheet is unfolded. */
export default function HomeActivityPanel({ list, act, filter = null, open, onOpen, onClose, onStart, onStop }) {
  const [cat, setCat] = useState("all");
  if (act) {
    const def = list.find((a) => a.id === act.id), walking = act.stage === "walk";
    return (
      <div className="hap hap-run" role="status" aria-live="polite" data-private={act.private ? "1" : undefined}>
        <Icon name={def?.icon ?? "home"} size={18} />
        <span className="hap-run-t">{walking ? "Going to " + (def?.label ?? "it").toLowerCase() : (def?.doing ?? def?.label ?? "Doing it")}{!walking && act.stage === "active" && !act.sleep && act.left > 0 ? ` · ${act.left}s` : ""}</span>
        <button type="button" className="hap-stop" onClick={onStop}>{act.sleep && !walking ? "Wake up" : walking ? "Cancel" : "Stop"}</button>
      </div>
    );
  }
  const offered = list.filter((a) => a.present !== false && (!filter || filter.includes(a.id))), ready = offered.filter((a) => a.available);
  const cats = CATEGORIES.map((c) => ({ ...c, n: offered.filter((a) => a.cat === c.id).length })).filter((c) => c.n > 0);
  const shown = offered.filter((a) => cat === "all" || a.cat === cat), primary = ready[0] ?? null;
  return (
    <div className="hap-wrap">
      {primary && <button type="button" className="hap-go" onClick={() => onStart(primary.id)}><Icon name="timer" size={18} weight="bold" /> {primary.label}</button>}
      <section className="hap" role="dialog" aria-label="Home activities" data-open={open ? "1" : "0"}>
        <span className="hap-grab" aria-hidden="true" />
        <header className="hap-h">
          <span className="hap-pin"><Icon name="home" size={20} weight="fill" /></span>
          <div className="hap-ht"><b>Your home</b><span>{ready.length} of {offered.length} activities available</span></div>
          <button type="button" className="hap-fold" aria-expanded={!!open} onClick={open ? onClose : onOpen}><Icon name={open ? "up" : "down"} size={16} /> {open ? "Fold" : "Unfold"}</button>
        </header>
        {open && !filter && cats.length > 1 && (
          <div className="hap-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={cat === "all"} onClick={() => setCat("all")}>All <i>{offered.length}</i></button>
            {cats.map((c) => <button key={c.id} type="button" role="tab" aria-selected={cat === c.id} onClick={() => setCat(c.id)}>{SHORT[c.id] ?? c.label} <i>{c.n}</i></button>)}
          </div>
        )}
        {open && (
          <div className="hap-grid">
            {shown.map((a) => (
              <button key={a.id} type="button" className="hap-card" data-off={a.available ? undefined : "1"} aria-disabled={!a.available} title={a.available ? a.label : a.why} onClick={() => (a.available ? onStart(a.id) : onStart(a.id, a.why))}>
                <span className="hap-top"><span className="hap-ic"><Icon name={a.icon} size={22} weight="fill" /></span><span className="hap-time"><Icon name="timer" size={13} /> {durationLabel(a.secs)}</span></span>
                <span className="hap-l">{a.label}</span>
                <span className="hap-fx">{a.available ? effectsLine(a) : a.why}</span>
              </button>
            ))}
            {!shown.length && <p className="hap-none">Nothing to do here yet. Place furniture with Buy to unlock activities.</p>}
          </div>
        )}
      </section>
    </div>
  );
}
