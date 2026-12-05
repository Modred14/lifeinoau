// lib/parkedTakenStore.js
// The parked cars a player has taken (lib3d/tripflow.js), remembered across page reloads, so a car taken off the street is not back the moment the page is refreshed.
//
// It is a Set (add / has / delete / clear / size), so the trip flow uses it exactly as it uses its in-memory record; add() also writes it to browser storage. Three things keep it harmless:
//   - it forgets: an entry older than `ttl` (6 hours) is dropped when the store is read or written, so the street comes back over time and can never shrink for good;
//   - it is bounded: at most `max` entries are kept (the newest), so storage cannot grow without limit;
//   - it never gets in the way: no storage (server render, a browser that blocks it), a full quota, or damaged data all leave it working as a plain in-memory Set. Nothing here can throw into the game.
// One record per street seed (the same seed plans the same street), so a different street is not affected.
export const TAKEN_STORE = Object.freeze({ key: "lifeinoau:parkedTaken:v1", ttl: 6 * 3600_000, max: 400 });

export function createTakenStore({ storage = typeof localStorage !== "undefined" ? localStorage : null, seed = 1, now = Date.now, ttl = TAKEN_STORE.ttl, max = TAKEN_STORE.max, key = TAKEN_STORE.key } = {}) {
  const k = `${key}:${seed}`, at = new Map();   // id -> when it was taken
  const read = () => { try { const raw = storage?.getItem(k); if (!raw) return {}; const o = JSON.parse(raw); return o && typeof o === "object" && o.t && typeof o.t === "object" ? o.t : {}; } catch { return {}; } };
  const live = (t, t0) => Number.isFinite(t) && t0 - t < ttl && t0 - t >= -60_000;   // not too old; not from the future either (a clock that was wrong)
  const write = () => { try { storage?.setItem(k, JSON.stringify({ v: 1, t: Object.fromEntries(at) })); } catch { /* storage full or blocked: the in-memory record still works */ } };
  const trim = (t0) => { for (const [id, t] of at) if (!live(t, t0)) at.delete(id); if (at.size > max) { const keep = [...at].sort((a, b) => b[1] - a[1]).slice(0, max); at.clear(); for (const [id, t] of keep) at.set(id, t); } };
  const t0 = now(); for (const [id, t] of Object.entries(read())) if (typeof id === "string" && id.length < 80 && live(t, t0)) at.set(id, t);
  if (at.size > max) trim(t0);
  const set = new Set(at.keys());
  const { add, delete: del, clear } = set;
  set.add = (id) => { add.call(set, id); at.set(id, now()); trim(now()); for (const gone of [...set]) if (!at.has(gone)) del.call(set, gone); write(); return set; };
  set.delete = (id) => { const r = del.call(set, id); at.delete(id); write(); return r; };
  set.clear = () => { clear.call(set); at.clear(); write(); };
  return set;
}
