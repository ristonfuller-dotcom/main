"use client";

import { useEffect, useRef } from "react";

/** A button that drops down a small panel. Closes on a click outside it, on Escape, and when something in it is picked. */
export function Pop({ label, className = "", panel = "pop-panel", on, title, children }: { label: React.ReactNode; className?: string; panel?: string; on?: boolean; title?: string; children: React.ReactNode }) {
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const shut = (e: Event) => {
      const d = box.current;
      if (!d?.open) return;
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        if (d.contains(document.activeElement)) d.querySelector("summary")?.focus();
      } else if (d.contains(e.target as Node)) return;
      d.open = false;
    };
    document.addEventListener("pointerdown", shut);
    document.addEventListener("keydown", shut);
    return () => {
      document.removeEventListener("pointerdown", shut);
      document.removeEventListener("keydown", shut);
    };
  }, []);
  return (
    <details ref={box} className={`pop ${className}${on ? " on" : ""}`}>
      <summary title={title}>{label}</summary>
      <div className={panel} onClick={(e) => { if ((e.target as Element).closest("a")) box.current!.open = false; }} onSubmit={() => { box.current!.open = false; }}>{children}</div>
    </details>
  );
}
