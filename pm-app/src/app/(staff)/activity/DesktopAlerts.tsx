"use client";

import { useEffect, useState } from "react";
import { ALERTS_KEY } from "@/components/Presence";

/** Turn desktop alerts on (asks the browser once) or off, for this browser. */
export function DesktopAlerts() {
  const [state, setState] = useState<"on" | "off" | "blocked" | "unsupported" | null>(null);
  useEffect(() => {
    if (typeof Notification === "undefined") setState("unsupported");
    else if (Notification.permission === "denied") setState("blocked");
    else setState(localStorage.getItem(ALERTS_KEY) === "1" && Notification.permission === "granted" ? "on" : "off");
  }, []);
  if (state === null) return null;
  if (state === "unsupported") return <p className="small muted">This browser can&apos;t show desktop alerts.</p>;
  if (state === "blocked")
    return <p className="small muted">Alerts are blocked for this site. Allow notifications in the browser&apos;s site settings, then reload.</p>;
  const turnOn = async () => {
    const p = await Notification.requestPermission();
    if (p === "granted") {
      localStorage.setItem(ALERTS_KEY, "1");
      setState("on");
      new Notification("Desktop alerts are on", { body: "You'll see one when a sub signs in, while Job Manager is open." });
    } else setState(p === "denied" ? "blocked" : "off");
  };
  const turnOff = () => {
    localStorage.removeItem(ALERTS_KEY);
    setState("off");
  };
  return state === "on" ? (
    <p className="small">
      Desktop alerts are <strong>on</strong> in this browser.{" "}
      <button type="button" className="btn small" onClick={turnOff}>Turn off</button>
    </p>
  ) : (
    <p className="small">
      <button type="button" className="btn small" onClick={turnOn}>Turn on desktop alerts</button>{" "}
      <span className="muted">A pop-up when a sub signs in, while Job Manager is open in this browser.</span>
    </p>
  );
}
