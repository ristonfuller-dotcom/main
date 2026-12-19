"use client";

import { useEffect } from "react";

/**
 * One press = one save. While a form's own request is running, a second press
 * of that form (a double click, an impatient tap on a slow phone connection)
 * is ignored, so it can't add the same cost, bill or bid twice. The form
 * frees up as soon as the request answers, or after 20 seconds at most.
 */
export function SubmitGuard() {
  useEffect(() => {
    const busy = new Set<HTMLFormElement>();
    let inFlight = 0;
    const timers = new Map<HTMLFormElement, number>();

    // Forms that send themselves when a box changes (the job picker) keep the latest
    // choice instead: it goes out once the one before it has answered.
    const again = new Set<HTMLFormElement>();
    const release = (form: HTMLFormElement) => {
      busy.delete(form);
      form.removeAttribute("aria-busy");
      const t = timers.get(form);
      if (t) window.clearTimeout(t);
      timers.delete(form);
      if (again.delete(form) && form.isConnected) form.requestSubmit();
    };
    const releaseAll = () => [...busy].forEach(release);

    const onSubmit = (e: SubmitEvent) => {
      const form = e.target;
      if (!(form instanceof HTMLFormElement)) return;
      if (busy.has(form)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.submitter) again.add(form);
        return;
      }
      busy.add(form);
      form.setAttribute("aria-busy", "true");
      timers.set(form, window.setTimeout(() => release(form), 20000));
      // If a check stopped this submit on the way (like the estimate's unsaved-changes check),
      // it never bubbles back up to the window and nothing went out: free the form again.
      // (React calls preventDefault on every action form, so that can't be the signal.)
      window.setTimeout(() => {
        if (!reached.has(e)) release(form);
      }, 0);
    };
    const reached = new WeakSet<Event>();
    const onBubble = (e: Event) => reached.add(e);

    // Server actions go out as a fetch with a Next-Action header: free the forms when it answers.
    const realFetch = window.fetch;
    const isAction = (init?: RequestInit) => {
      const h = init?.headers;
      if (!h) return false;
      if (h instanceof Headers) return h.has("next-action");
      if (Array.isArray(h)) return h.some(([k]) => k.toLowerCase() === "next-action");
      return Object.keys(h).some((k) => k.toLowerCase() === "next-action");
    };
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!isAction(init)) return realFetch(input, init);
      inFlight++;
      try {
        return await realFetch(input, init);
      } finally {
        inFlight--;
        // Give the page a moment to show the result before the buttons work again.
        if (inFlight === 0) window.setTimeout(() => inFlight === 0 && releaseAll(), 150);
      }
    };
    const onShow = () => releaseAll();

    window.addEventListener("submit", onSubmit, true);
    window.addEventListener("submit", onBubble);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("submit", onSubmit, true);
      window.removeEventListener("submit", onBubble);
      window.removeEventListener("pageshow", onShow);
      window.fetch = realFetch;
      releaseAll();
    };
  }, []);
  return null;
}
