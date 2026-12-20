"use client";

// Sign-in activity. Every signed-in page checks in: when it opens, then once a
// minute while it's on screen, with the seconds it was actually on screen. The
// owner's copy also watches for subs signing in and can pop a desktop alert.
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { ScreenTimer } from "@/lib/screen-time";

const TICK_MS = 60_000;
const SEEN_KEY = "jm_seen_sub_visits";
export const ALERTS_KEY = "jm_sub_alerts";

type OnNow = { id: string; name: string; role: string; page: string | null };

function checkIn(path: string, title: string, seconds: number) {
  void fetch("/presence", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path, title, seconds: Math.round(Math.min(seconds, 60)) }),
    keepalive: true,
  }).catch(() => {});
}

export function Presence({ watch = false }: { watch?: boolean }) {
  const pathname = usePathname();

  useEffect(() => {
    const visible = () => document.visibilityState === "visible";
    let title = document.title;
    const timer = new ScreenTimer(visible());
    const flush = () => {
      // One request, at most a minute (what the server takes at once). A longer gap means the
      // computer slept or the browser paused the page, and isn't counted.
      const s = timer.take(60);
      if (s > 0) checkIn(pathname, title, s);
    };
    // Give the new page a moment to set its title, then say "I'm here".
    const arrive = setTimeout(() => {
      title = document.title;
      if (visible()) checkIn(pathname, title, 0);
    }, 600);
    const every = setInterval(flush, TICK_MS);
    const onVisibility = () => {
      timer.setShown(visible());
      if (visible()) checkIn(pathname, title, 0);
      else flush();
    };
    // Leaving the page (closing the tab, a full page load): send the time it was on screen.
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(arrive);
      clearInterval(every);
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, [pathname]);

  return watch ? <SubWatch /> : null;
}

/** Owner only: a desktop alert when a sub starts a visit, once per visit across all tabs. */
function SubWatch() {
  const busy = useRef(false);
  useEffect(() => {
    const look = async () => {
      if (busy.current || document.visibilityState !== "visible") return;
      if (localStorage.getItem(ALERTS_KEY) !== "1" || typeof Notification === "undefined" || Notification.permission !== "granted") return;
      busy.current = true;
      try {
        const res = await fetch("/presence", { cache: "no-store" });
        if (!res.ok) return;
        const { onNow } = (await res.json()) as { onNow: OnNow[] };
        const seen = new Set<string>(JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]"));
        for (const v of onNow.filter((x) => x.role === "sub" && !seen.has(x.id))) {
          seen.add(v.id);
          localStorage.setItem(SEEN_KEY, JSON.stringify([...seen].slice(-200)));
          const n = new Notification(`${v.name} signed in`, { body: v.page ? `Looking at: ${v.page}` : "On Job Manager now", tag: v.id });
          n.onclick = () => {
            window.focus();
            location.href = "/activity";
          };
        }
      } catch {
        // try again next minute
      } finally {
        busy.current = false;
      }
    };
    void look();
    const every = setInterval(look, TICK_MS);
    return () => clearInterval(every);
  }, []);
  return null;
}
