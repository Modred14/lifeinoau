// lib/groupNotify.js: the group routes tell the realtime server what changed, after the player has their answer. Without a realtime server this does
// nothing and the screens refresh themselves (lib/chatStore.js).
import { after } from "next/server";
import { pingRealtime } from "./realtimeNotify.js";

const tell = (event) => after(() => pingRealtime(event));
/** Someone's "read up to" or "delivered up to" moved. */
export const onSeen = (step) => tell({ type: "gtick", ...step });
export const posted = (room, id) => tell({ type: "gmsg", kind: room.kind, groupId: room.groupId, id });
export const removed = (room, id) => tell({ type: "gdel", kind: room.kind, groupId: room.groupId, id });
