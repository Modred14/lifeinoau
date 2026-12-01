// components/Phone.js
"use client";
import { GAME_TIME_ZONE, gameZoneLabel, isGameNight } from "@/lib/campus-clock.js"; // the clubs open by game time (West Africa Time), so every clock here shows that time too
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { naira, call } from "@/lib/client";
import { CLASS_INFO } from "@/lib/classes.js";
import { playSound } from "@/lib/sound";
import { InPhone, PhoneLoading } from "./phoneContext";
import { serverDate } from "@/lib/serverClock";
import { applyPwaUpdate, checkPwaUpdate, usePwaUpdate } from "@/lib/pwa";
import MessagesApp from "./apps/MessagesApp";
import { chat, useChat } from "@/lib/chat";
import CareerApp from "./apps/CareerApp";
import PortalApp from "./apps/PortalApp";
import InvestApp from "./apps/InvestApp";
import BankApp from "./apps/BankApp";
import CallsApp from "./apps/CallsApp";
import RelationshipApp from "./apps/RelationshipApp";
import PartiesApp from "./apps/PartiesApp";
import SpendingApp from "./apps/SpendingApp";
import LeaderboardsApp from "./apps/LeaderboardsApp";
import AchievementsApp from "./apps/AchievementsApp";
import SettingsApp from "./apps/SettingsApp";
import HousingApp from "./apps/HousingApp";
import HireApp from "./apps/HireApp";
import RideApp from "./apps/RideApp";
import VouchersApp from "./apps/VouchersApp";
import OffishallApp from "./apps/OffishallApp";
import GuideApp from "./apps/GuideApp";
import DeveloperApp from "./apps/DeveloperApp";
import SugApp from "./apps/SugApp";
import FacultyApp from "./apps/FacultyApp";
import BetApp from "./bet/BetApp";
import GamesApp, { useGamesBadge } from "./apps/GamesApp";
import "./phone.css";

/** Every app opens inside the handset. `own` apps draw their own header (Messages has a chat bar). */
const APPS = {
  messages: { name: "Messages", icon: "chat", tone: "blue", own: true },
  jobs: { name: "Jobs", icon: "jobs", tone: "green", C: CareerApp },
  portal: { name: "E-Portal", icon: "library", tone: "portal", C: PortalApp }, // academic records: CGPA, GPA and every semester's results, from /api/portal
  invest: { name: "Invest", icon: "invest", tone: "gold", C: InvestApp },
  bank: { name: "Bank", icon: "bank", tone: "navy", C: BankApp }, // balance, savings, goals, net worth and the statement
  calls: { name: "Calls", icon: "call", tone: "green", C: CallsApp }, // call home for support, or ring an online player to ask for money; the call screens are components/CallLayer.js
  love: { name: "Love", icon: "love", tone: "rose", C: RelationshipApp },
  parties: { name: "Parties", icon: "party", tone: "violet", C: PartiesApp },
  spending: { name: "Spending", icon: "receipt", tone: "rose", C: SpendingApp }, // club spending history (0203, Royal Divas, Quantum)
  forbes: { name: "Forbes", icon: "forbes", tone: "green", C: LeaderboardsApp },
  awards: { name: "Awards", icon: "medal", tone: "orange", C: AchievementsApp },
  housing: { name: "Housing", icon: "home", tone: "sky", C: HousingApp },
  hire: { name: "Hire", icon: "driver", tone: "indigo", C: HireApp },
  ride: { name: "Ride", icon: "ride", tone: "orange", C: RideApp },
  vouchers: { name: "Vouchers", icon: "gift", tone: "green", C: VouchersApp },
  offishall: { name: "Clothing", icon: "shirt", tone: "fashion", C: OffishallApp }, // clothes shop + wardrobe
  bet: { name: "Bet", icon: "ticket", tone: "bet", own: true, C: BetApp }, // draws its own header and tab bar, like Messages
  games: { name: "Games", icon: "game", tone: "games", own: true, C: GamesApp }, // draws its own header, like Bet and Messages
  faculty: { name: "Groups", icon: "faculty", tone: "teal", C: FacultyApp }, // your faculty group (members, discussion, private chats, elections) and player-made groups
  sug: { name: "SUG", icon: "hall", tone: "navy", C: SugApp }, // the Students' Union Government: elections, government, Assembly
  settings: { name: "Settings", icon: "gear", tone: "graphite", own: true, C: SettingsApp }, // draws its own header: it has pages of its own, so Back steps out of a page before it leaves the app
  guide: { name: "OAU Guide", icon: "study", tone: "lime", C: GuideApp }, // generated from lib/features.js
  developer: { name: "Developer", icon: "code", tone: "dev", C: DeveloperApp }, // who made Life in OAU; its Message button opens the real Messages app on the developer's player
};
export const PHONE_APPS = Object.keys(APPS);
const GRID = ["messages", "calls", "bank", "jobs", "portal", "invest", "vouchers", "love", "parties", "spending", "forbes", "awards", "housing", "ride", "offishall", "hire", "bet", "games", "faculty", "sug", "guide", "developer", "settings"];
/** In Floor O (N-QRS Custody) the PHONE keeps working: custody stops you leaving, not using your phone. Only the apps that are about getting somewhere (rides, drivers, moving house) are
 *  tucked away. Every app that stays follows its own rules: the server still refuses anything custody forbids (working a shift, going out...) with a clear message. */
const CUSTODY_HIDDEN = ["ride", "hire", "housing"];

/** "Friday 16 October · Ile-Ife" */
const dateLine = (d) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-NG", { weekday: "long", day: "numeric", month: "long", timeZone: GAME_TIME_ZONE }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month} · Ile-Ife (${gameZoneLabel(+d)})`;
};
/** "10:10" for the big clock, "10:10PM" (ampm = true) for the status bar. */
const clock = (d, ampm = false) => {
  const t = d.toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: GAME_TIME_ZONE }).replace(/\s?(am|pm)/i, (m) => m.trim().toUpperCase());
  return ampm ? t : t.replace(/(AM|PM)$/, "");
};
const isNight = (d) => isGameNight(+d); // game time, never the device's own zone

function Tile({ name, icon, tone, onClick, badge, first, sound }) {
  return (
    <button type="button" className="ph-app" ref={first} data-sound={sound} onClick={onClick} aria-label={badge ? `${name}, ${badge} unread` : name}>
      <span className="ph-ico" data-tone={tone}>
        <Icon name={icon} size={28} weight="fill" />
        {badge ? <i className="ph-badge">{badge > 9 ? "9+" : badge}</i> : null}
      </span>
      <span className="ph-name">{name}</span>
    </button>
  );
}

/** The phone. A home screen with widgets, app icons and a dock. Tapping an app opens it on the same screen, nothing navigates away. */
export default function Phone({ open, onClose, st, held = false, firstApp, initialApp, initialWith = null, onShop, onLogout, loggingOut }) {
  const [now, setNow] = useState(() => serverDate());
  const [app, setApp] = useState(null);
  const [peer, setPeer] = useState(null); // the player Messages should open on when another app sends you there (the Developer app's Message button)
  const [groupId, setGroupId] = useState(null); // the custom group Groups should open on, when a group chat's info is tapped
  const unread = useChat((s) => s.unread + s.groupUnread); // private and group messages, kept current by the chat connection
  const gamesBadge = useGamesBadge(open); // challenges waiting for you, or a match where it is your move
  const updateAvailable = usePwaUpdate();
  const [appLoading, setAppLoading] = useState(false);
  const loadingSpinners = useRef(new Set());
  const wasOpen = useRef(false);
  // The handset's life: closed -> enter (mounted, still hidden) -> open -> leave (sliding away, still mounted) -> closed. phone.css animates it with CSS *transitions* between
  // these states, so closing and reopening in the middle of a move simply reverses from wherever it is: no restart, no jump. The state is adjusted while rendering (not in an
  // effect), so the very first painted frame already has the right app and the right state.
  const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [phase, setPhase] = useState(open ? "open" : "closed");
  const [wasShown, setWasShown] = useState(open);
  const [fresh, setFresh] = useState(true); // the app was asked for when the phone opened (not tapped): it is just there, it does not slide in on top of the handset
  if (open !== wasShown) {
    setWasShown(open);
    if (open) {
      setApp(APPS[initialApp] && (!held || !CUSTODY_HIDDEN.includes(initialApp)) ? initialApp : null);
      setPeer(null); setGroupId(null);
      setFresh(true);
      setPhase(phase === "leave" || reduced() ? "open" : "enter");
    } else if (phase !== "closed") setPhase(reduced() || phase === "enter" ? "closed" : "leave"); // closed before it ever showed: nothing to animate
  }
  useEffect(() => {
    if (phase !== "enter") return;
    let b; const a = requestAnimationFrame(() => { b = requestAnimationFrame(() => setPhase((p) => (p === "enter" ? "open" : p))); }); // two frames: the hidden state is painted first
    return () => { cancelAnimationFrame(a); cancelAnimationFrame(b); };
  }, [phase]);
  const finishLeave = useCallback(() => setPhase((p) => (p === "leave" ? "closed" : p)), []);
  useEffect(() => {
    if (phase !== "leave") return;
    const t = setTimeout(finishLeave, 340); // safety net: the handset normally unmounts from its own transitionend
    return () => clearTimeout(t);
  }, [phase, finishLeave]);

  const reportAppLoading = useCallback((id, active) => {
    if (active) loadingSpinners.current.add(id);
    else loadingSpinners.current.delete(id);
    setAppLoading(loadingSpinners.current.size > 0);
  }, []);

  useEffect(() => {
    // the handset slides up and away with a sound, whichever way it was opened or closed
    if (open !== wasOpen.current) playSound(open ? "open" : "close");
    wasOpen.current = open;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    void checkPwaUpdate(); // ask the browser quietly when the player opens the phone
    setPeer(null); setGroupId(null);
    setApp(APPS[initialApp] && (!held || !CUSTODY_HIDDEN.includes(initialApp)) ? initialApp : null);
    setNow(serverDate());
    const t = setInterval(() => setNow(serverDate()), 15000);
    return () => clearInterval(t);
  }, [open, initialApp, held]);
  // the chat connection lives as long as the player is in the game, so messages arrive even while the phone is closed
  const me = st?.character?.name;
  useEffect(() => { if (me) chat.begin(me); }, [me]);
  useEffect(() => {
    if (!open) return;
    const k = (e) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.body.dataset.phoneFull) return; // a game is open full screen: Escape goes back to that app's own list (the app handles it), not out of the app
      e.stopPropagation();
      app ? setApp(null) : onClose();
    };
    document.addEventListener("keydown", k, true);
    return () => document.removeEventListener("keydown", k, true);
  }, [open, app, onClose]);
  const home = useCallback(() => { setFresh(false); setApp(null); }, []);
  const openApp = useCallback((id, who = null) => { setPeer(typeof who === "string" ? who : null); setGroupId(typeof who === "number" ? who : null); setFresh(false); setApp(id); }, []); // `who` is a player name (Messages) or a custom group id (Groups), both from the server
  if (phase === "closed") return null;
  const c = st?.character, a = st?.academics, info = c && CLASS_INFO[c.class];
  const cur = app && APPS[app];
  const Cur = cur?.C;
  return (
    <InPhone.Provider value={true}>
    <PhoneLoading.Provider value={reportAppLoading}>
    <div className="ph-scrim" data-state={phase} data-fresh={fresh ? "1" : undefined} data-over={initialWith ? "1" : undefined} onClick={open ? onClose : undefined}>
      <div className="ph" onTransitionEnd={(e) => { if (e.target === e.currentTarget && e.propertyName === "transform" && phase === "leave") finishLeave(); }} role="dialog" aria-modal="true" aria-label="Phone" data-app={app ?? undefined} data-loading={appLoading ? "true" : undefined} onClick={(e) => e.stopPropagation()}>
        <div className="ph-screen">
          <div className="ph-status">
            <b className="num">{clock(now, true)}</b>
            <span className="ph-notch" aria-hidden="true" />
            <span className="ph-sys">
              <i className="ph-4g"><i /><i /><i />4G</i>
              <Icon name="battery" size={20} weight="fill" />
            </span>
          </div>

          <div className="ph-homescreen" aria-hidden={app ? true : undefined} inert={app ? true : undefined}>
            <div className="ph-body">
              <div className="ph-hero">
                <b className="ph-time num" aria-label={`Time ${clock(now, true)}`}>{clock(now)}</b>
                <p className="ph-date">{dateLine(now)}</p>
                {/* <span className="ph-mode"><Icon name={isNight(now) ? "moon" : "sun"} size={17} weight="fill" />{isNight(now) ? "Night mode" : "Day mode"}</span> */}
              </div>
              {st && (
                <div className="ph-wallet" aria-label="Wallet">
                  <span className="ph-wallet-ico"><Icon name="coins" size={22} weight="fill" /></span>
                  <span className="ph-wallet-t">
                    <b className="num">{naira(st.balanceKobo)}</b>
                    <small>{a.cgpa && `CGPA ${a.cgpa ?? "–"} · `}Energy {c.energy}%</small>
                  </span>
                  <span className="ph-wallet-wk">Week {st.week}</span>
                </div>
              )}
              {updateAvailable && (
                <div className="ph-update" role="status">
                  <span className="ph-update-mark" aria-hidden="true"><Icon name="spin" size={18} weight="bold" /></span>
                  <span className="ph-update-copy"><b>New update available</b><small>Refresh to get the latest version.</small></span>
                  <button type="button" onClick={applyPwaUpdate}>Reload</button>
                </div>
              )}
              <div className="ph-grid">
                {(held ? GRID.filter((id) => !CUSTODY_HIDDEN.includes(id)) : GRID).map((id, k) => (
                  <Tile key={id} {...APPS[id]} badge={id === "messages" ? unread : id === "games" ? gamesBadge : 0} first={k === 0 ? firstApp : undefined} onClick={() => openApp(id)} />
                ))}
                {!held && <Tile name="Shop" icon="bag" tone="mint" sound="none" onClick={onShop} />}
                <Tile name={loggingOut ? "Leaving…" : "Log out"} icon="logout" tone="slate" onClick={onLogout} />
              </div>
            </div>
            <span className="ph-city" aria-hidden="true" />
          </div>

          {cur && (
            <section className="pa" key={app + (initialWith ?? "") + (peer ?? "")} aria-label={cur.name}>
              {!cur.own && (
                <header className="pa-bar" aria-hidden={appLoading || undefined} inert={appLoading || undefined}>
                  <button type="button" className="pa-back" onClick={home} aria-label="Back to home screen">
                    <Icon name="back" size={24} weight="bold" />
                  </button>
                  <h2>{cur.name}</h2>
                </header>
              )}
              <div className="pa-body" aria-hidden={appLoading || undefined} inert={appLoading || undefined}>
                {Cur ? (cur.own ? <Cur onHome={home} onClose={onClose} onOpenApp={openApp} onLogout={onLogout} loggingOut={loggingOut} /> : <div className="pa-content"><Cur onOpenApp={openApp} onClose={onClose} initialGroup={groupId} /></div>) : <MessagesApp onHome={home} onOpenApp={openApp} initialWho={app === "messages" ? (peer ?? initialWith) : null} />}
              </div>
              {appLoading && <div className="ph-app-loading" role="status" aria-live="polite" aria-busy="true" aria-label={`Loading ${cur.name}`}><span className="ph-spin-ring" aria-hidden="true" /></div>}
            </section>
          )}

          <button type="button" className="ph-home" data-sound={app ? "home" : "none"} onClick={() => (app ? home() : onClose())} aria-label={app ? "Go to home screen" : "Close phone"}>
            <i />
          </button>
        </div>
        <button type="button" className="ph-close" data-sound="none" onClick={onClose} aria-label="Close phone">
          <Icon name="close" size={18} />
          Close
        </button>
      </div>
    </div>
    </PhoneLoading.Provider>
    </InPhone.Provider>
  );
}