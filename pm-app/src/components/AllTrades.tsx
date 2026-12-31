"use client";

import { useEffect, useRef } from "react";

/** One box that ticks or clears every trade in its form (inputs marked data-trade). Trades that can't be picked are left alone. */
export function AllTrades() {
  const ref = useRef<HTMLInputElement>(null);
  const boxes = () => [...(ref.current?.form?.querySelectorAll<HTMLInputElement>("input[data-trade]:not(:disabled)") ?? [])];

  // Follow the trades as they're ticked one at a time: some ticked shows a dash.
  useEffect(() => {
    const form = ref.current?.form;
    const sync = () => {
      const all = boxes();
      const on = all.filter((b) => b.checked).length;
      ref.current!.checked = all.length > 0 && on === all.length;
      ref.current!.indeterminate = on > 0 && on < all.length;
    };
    sync();
    form?.addEventListener("change", sync);
    return () => form?.removeEventListener("change", sync);
  }, []);

  return (
    <label className="check" style={{ fontWeight: 600 }}>
      <input ref={ref} type="checkbox" onChange={(e) => boxes().forEach((b) => (b.checked = e.currentTarget.checked))} />
      All trades
    </label>
  );
}
