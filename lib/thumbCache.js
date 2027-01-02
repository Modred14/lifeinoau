// Shop pictures saved on the device (Cache Storage), so the Buy page opens with them already there, without loading the 3D engine.
// Raise the number whenever a furniture model or lib3d/thumbs.js changes its look; sw.js leaves this cache alone on deploys.
const NAME = "oau-thumbs-v2";
const mem = new Map();
const url = (k) => `/__thumb/${encodeURIComponent(k)}`;
let queue = Promise.resolve();

export const peekThumb = (k) => mem.get(k) ?? null;

export async function getThumb(k) {
  if (mem.has(k)) return mem.get(k);
  let cache = null;
  try {
    caches.delete("oau-thumbs-v1").catch(() => {}); // the old, badly framed pictures
    cache = await caches.open(NAME);
    const hit = await cache.match(url(k));
    if (hit) { const saved = await hit.text(); mem.set(k, saved); return saved; }
  } catch { /* no Cache Storage (private mode, plain http): render every time */ }
  const { thumbnail } = await import("../lib3d/thumbs.js");
  // one render per task, so a long list never freezes scrolling
  const src = await (queue = queue.catch(() => {}).then(() => new Promise((res, rej) => setTimeout(() => { try { res(thumbnail(k)); } catch (e) { rej(e); } }, 0))));
  mem.set(k, src);
  cache?.put(url(k), new Response(src)).catch(() => {});
  return src;
}
