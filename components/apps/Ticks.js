// components/apps/Ticks.js: the tick under your own message, the same in private and group chats.
"use client";
import { Icon } from "../Icon";

/** state: sending | sent | delivered | read | failed */
export default function Ticks({ state }) {
  const label = {
    sending: "Sending",
    sent: "Sent",
    delivered: "Delivered",
    read: "Read",
    failed: "Not sent",
  }[state];
  return (
    <span className={"ms-tick " + state} role="img" aria-label={label}>
      {state === "sending" ? (
        <Icon name="clock" size={12} />
      ) : state === "failed" ? (
        <Icon name="alert" size={13} weight="fill" />
      ) : (
        <svg viewBox="0 0 18 11" width="17" height="11" aria-hidden="true">
          <path d="M1 5.8 4.4 9.2 10.8 1.6" />
          {(state === "delivered" || state === "read") && (
            <path className="second" d="M7.2 8.6 7.9 9.2 14.3 1.6" />
          )}
        </svg>
      )}
    </span>
  );
}
