"use client";

import { useEffect, useRef } from "react";

type Field = { name: string; type: string; value: string; checked: boolean; files: File[] };
type Kept = { key: string; el: HTMLFormElement; cleared: boolean; fields: Field[] };
type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const controls = (form: HTMLFormElement) =>
  Array.from(form.elements).filter(
    (el): el is Control =>
      (el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) &&
      !!el.name && el.type !== "hidden" && el.type !== "password",
  );

/**
 * Which form this is: its hidden ids plus its button, since the page draws it fresh after an error.
 * A form that changes as it's filled in names itself with data-keep.
 */
const formKey = (form: HTMLFormElement) =>
  form.dataset.keep ?? [
    ...Array.from(form.querySelectorAll<HTMLInputElement>("input[type=hidden]"))
      .filter((h) => h.name && !h.name.startsWith("$"))
      .map((h) => `${h.name}=${h.value}`),
    form.querySelector("button")?.textContent?.trim() ?? "",
  ].join("|");

function remember(form: HTMLFormElement): Kept {
  return {
    key: formKey(form),
    el: form,
    cleared: false,
    fields: controls(form).map((el) => ({
      name: el.name,
      type: el.type,
      value: el.type === "file" ? "" : el.value,
      checked: el instanceof HTMLInputElement && el.checked,
      files: el instanceof HTMLInputElement && el.files ? Array.from(el.files) : [],
    })),
  };
}

/** Sets a value the way typing does, so React's own copy follows. */
function type(el: Control, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
  Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
}

/** The emptied form: a new one drawn after the error, or the same one once React has cleared it. */
const emptied = (kept: Kept) =>
  Array.from(document.querySelectorAll("form")).find((f) => formKey(f) === kept.key && (f !== kept.el || kept.cleared)) ?? null;

function putBack(form: HTMLFormElement, kept: Kept, ticks: boolean) {
  const seen = new Map<string, number>();
  for (const el of controls(form)) {
    const tick = el.type === "radio" || el.type === "checkbox";
    // Same name (and, for a pick, same value): match them up in order.
    const id = tick ? `${el.name}=${el.value}` : el.name;
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    const was = kept.fields.filter((f) => f.name === el.name && (!tick || f.value === el.value))[n];
    if (!was || tick !== ticks) continue;
    if (tick) {
      if ((el as HTMLInputElement).checked !== was.checked && (el.type === "checkbox" || was.checked)) el.click();
      continue;
    }
    if (el.type === "file") {
      if (!was.files.length) continue;
      try {
        const dt = new DataTransfer();
        was.files.forEach((f) => dt.items.add(f));
        (el as HTMLInputElement).files = dt.files;
      } catch {
        continue; // An old browser: they pick the file again.
      }
    } else if (el.value !== was.value) type(el, was.value);
    else continue;
    // Show what we filled back in, even if it was tucked away.
    for (let d = el.closest("details"); d; d = d.parentElement?.closest("details") ?? null) d.open = true;
  }
}

// Outside the component: a page that's drawn fresh after the error starts this over too.
const last: { kept: Kept | null; until: number } = { kept: null, until: 0 };

/**
 * When the app says no to a form (a used invoice number, a file too
 * big), everything typed and every file picked is put back. Nobody fills in a
 * long bid twice on a phone. Kept in this tab's memory only, never saved.
 */
export function KeepForm() {
  const timer = useRef(0);

  useEffect(() => {
    // From the moment a form goes out, watch for it to come back empty with an error in
    // the address. The page redraws the form or clears it, and the same error twice keeps
    // the same address, so neither one alone is a signal. Slow uploads can take a while.
    const watch = (k: Kept) => {
      if (last.kept !== k || Date.now() > last.until) return;
      const form = emptied(k);
      if (!form) {
        timer.current = window.setTimeout(() => watch(k), 50);
        return;
      }
      if (!new URLSearchParams(location.search).has("error")) {
        // Saved fine, or the address hasn't caught up with the page yet: look again for a moment.
        last.until = Math.min(last.until, Date.now() + 2000);
        timer.current = window.setTimeout(() => watch(k), 50);
        return;
      }
      last.kept = null; // Once per try.
      // Picks first: some answers open more fields.
      putBack(form, k, true);
      timer.current = window.setTimeout(() => putBack(form, k, false), 50);
    };
    const onSubmit = (e: SubmitEvent) => {
      if (!(e.target instanceof HTMLFormElement)) return;
      window.clearTimeout(timer.current);
      const k = remember(e.target);
      last.kept = k;
      last.until = Date.now() + 5 * 60_000;
      timer.current = window.setTimeout(() => watch(k), 50);
    };
    const onReset = (e: Event) => {
      if (last.kept?.el === e.target) last.kept.cleared = true;
    };
    if (last.kept) {
      const k = last.kept;
      timer.current = window.setTimeout(() => watch(k), 50);
    }
    window.addEventListener("submit", onSubmit, true);
    window.addEventListener("reset", onReset, true);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener("submit", onSubmit, true);
      window.removeEventListener("reset", onReset, true);
    };
  }, []);

  return null;
}
