// components/apps/useGroupThread.js: one open group chat, for the Messages app and the Groups app. It fetches again the moment the chat connection says
// the group changed, and on a timer: fast when there is no push, slow when there is (in case a notice was lost).
"use client";
import { useEffect, useRef } from "react";
import { chat, useChat } from "@/lib/chat";
import { groupKey } from "@/lib/chatShared";
import { useResource } from "@/lib/gameStore";

const POLL_MS = 3000; // no push
const SAFETY_MS = 20_000; // push is working
const GAP_MS = 1300; // a busy group never asks more often than this

export function useGroupThread(path) {
  const r = useResource(path), { d, load } = r;
  const key = d ? groupKey(d.kind, d.id) : null;
  const rev = useChat((s) => (key ? s.groupRev[key] ?? 0 : 0)), push = useChat((s) => s.groupPush);
  const timer = useRef(null), last = useRef(0), seenRev = useRef(null), alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; clearTimeout(timer.current); timer.current = null; }; }, [path]);

  // fetch now, or right after the gap; never skipped, so the latest change is always picked up
  const soon = useRef(() => {});
  soon.current = () => {
    if (!alive.current || timer.current || document.hidden) return; // a hidden screen fetches nothing: fetching would mark posts read
    timer.current = setTimeout(async () => {
      last.current = Date.now();
      await load(); // an answer already on its way may be older than the change: refresh() hands that one back, so ask again
      if (seenRev.current?.again) { seenRev.current.again = false; timer.current = null; return soon.current(); }
      timer.current = null;
    }, Math.max(0, GAP_MS - (Date.now() - last.current)));
  };
  useEffect(() => {
    if (!key) return;
    if (seenRev.current?.key !== key) { seenRev.current = { key, rev, again: false }; return; }
    if (seenRev.current.rev === rev) return;
    seenRev.current.rev = rev;
    if (timer.current) seenRev.current.again = true; else soon.current();
  }, [key, rev]);
  useEffect(() => {
    const every = setInterval(() => soon.current(), push ? SAFETY_MS : POLL_MS);
    const back = () => { if (!document.hidden) soon.current(); };
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(every); document.removeEventListener("visibilitychange", back); };
  }, [push, path]);

  // what is on screen is read: clear its unread number, here and on the phone's badges
  const newest = d?.messages?.at(-1)?.id ?? 0;
  useEffect(() => {
    if (!key) return;
    chat.openGroup(key);
    chat.groupRead(d.kind, d.id, newest);
    return () => chat.closeGroup(key);
  }, [key, newest]); // eslint-disable-line react-hooks/exhaustive-deps
  return r;
}
