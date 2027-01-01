"use client";
// components/BuySheet.js

import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./Icon";
import { CATEGORIES, ITEMS, ITEM_KEYS, inShop } from "@/lib/furniture.js";
import { fmtN } from "@/lib/classes.js";
import { getThumb, peekThumb } from "@/lib/thumbCache.js";
import "./buy-sheet.css";

/** Picture of a piece of furniture: made only when its card comes near the screen, then saved on the device. */
function Thumb({ k }) {
  const [src, setSrc] = useState(() => peekThumb(k));
  const box = useRef(null);
  useEffect(() => {
    let on = true;
    const load = () => getThumb(k).then((s) => on && setSrc(s)).catch(() => { /* no WebGL: the card works without a picture */ });
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) { io.disconnect(); load(); } }, { rootMargin: "200px" });
    io.observe(box.current);
    return () => { on = false; io.disconnect(); };
  }, [k]);
  return (
    <span ref={box} className="cat-thumb">
      {src ? <img src={src} alt="" draggable={false} /> : <Icon name="cube" size={30} />}
    </span>
  );
}

const stars = (score) => "★".repeat(score >= 10 ? 3 : score >= 5 ? 2 : 1);
const OWNED = "__stored"; // not "storage": that is also the id of a shop category

/** The Buy mode catalogue: a side panel on wide screens, a bottom sheet on phones. */
export default function BuySheet({ items, balanceKobo, busy, onBuy, onPlace, collapsed, onToggle }) {
  const stored = items.filter((i) => !i.placed);
  const [cat, setCat] = useState("all");
  const [q, setQ] = useState("");
  const owned = useMemo(() => {
    const m = {};
    for (const i of items) m[i.key] = (m[i.key] ?? 0) + 1;
    return m;
  }, [items]);

  if (collapsed)
    return (
      <button type="button" className="cat-open" onClick={onToggle}>
        <Icon name="bag" size={20} /> Catalogue
      </button>
    );

  const tab = cat === OWNED && !stored.length ? "all" : cat;
  const bal = BigInt(balanceKobo ?? "0") / 100n;
  const term = q.trim().toLowerCase();
  const match = (k) => !term || `${ITEMS[k].name} ${ITEMS[k].blurb}`.toLowerCase().includes(term);
  // searching looks through the whole shop (or all of storage), not only the open category
  const list = tab === OWNED ? [] : ITEM_KEYS.filter((k) => inShop(k) && match(k) && (term || tab === "all" || ITEMS[k].shop === tab || (tab === "luxury" && ITEMS[k].luxury))).sort((a, b) => ITEMS[a].price - ITEMS[b].price);
  const mine = tab === OWNED ? stored.filter((i) => match(i.key)) : [];
  const tabs = [...(stored.length ? [{ id: OWNED, name: "Storage", icon: "box", n: stored.length }] : []), { id: "all", name: "All", icon: "cube" }, ...CATEGORIES];

  const card = (key, id, k, price, label, disabled, onClick) => {
    const d = ITEMS[k];
    return (
      <button key={key} type="button" className="cat-card" data-poor={!id && disabled && !busy ? "1" : "0"} disabled={disabled} aria-label={label} onClick={onClick}>
        <span className="cat-pic">
          <Thumb k={k} />
          <span className="cat-size">{d.w}×{d.d}</span>
          <span className="cat-stars" aria-hidden="true">{stars(d.score)}</span>
        </span>
        <b className="cat-name">{d.name}</b>
        <b className="cat-price">{price}</b>
        <span className="cat-tags">
          <span>+{d.score} score</span>
          {!id && owned[k] > 0 && <span>Owned {owned[k]}</span>}
        </span>
      </button>
    );
  };

  return (
    <section className="cat" aria-label="Furniture catalogue">
      <header className="cat-head">
        <h2>Catalogue</h2>
        <span className="cat-bal num">{fmtN(bal)}</span>
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search chairs, beds, fans…" aria-label="Search the catalogue" />
        <button type="button" className="cat-x" onClick={onToggle} aria-label="Close the catalogue">
          <Icon name="close" size={18} />
        </button>
      </header>
      <div className="cat-tabs" role="tablist" aria-label="Categories">
        {tabs.map((c) => (
          <button key={c.id} type="button" role="tab" aria-selected={tab === c.id} onClick={() => { setCat(c.id); setQ(""); }}>
            <Icon name={c.icon} size={20} />
            <span>{c.name}</span>
            {c.n ? <i>{c.n}</i> : null}
          </button>
        ))}
      </div>
      <div className="cat-body" role="tabpanel" key={tab}>
        {tab === OWNED && <p>Things you own that aren’t placed. Putting them back is free.</p>}
        {!list.length && !mine.length && <p>Nothing matches “{q}”. Try another word.</p>}
        {mine.map((it) => card(it.id, true, it.key, "Free", `Place ${ITEMS[it.key].name} from storage`, busy, () => onPlace(it.id)))}
        {list.map((k) => {
          const d = ITEMS[k], can = bal >= BigInt(d.price);
          return card(k, false, k, fmtN(d.price), can ? `Buy ${d.name} for ${fmtN(d.price)}` : `${d.name}, ${fmtN(d.price)}. You need ${fmtN(BigInt(d.price) - bal)} more`, busy || !can, () => onBuy(k));
        })}
      </div>
    </section>
  );
}
