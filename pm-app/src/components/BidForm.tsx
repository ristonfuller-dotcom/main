"use client";

import { useRef, useState } from "react";
import { readMyBid, sendBid } from "@/app/sub/actions";

const typed = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
const dollars = (s: string) => {
  const n = Number(s.replace(/[$,\s]/g, ""));
  return s.trim() && Number.isFinite(n) && n > 0 ? `$${typed(n)}` : null;
};

/**
 * A sub's bid: they pick their own PDF, the app reads the total and what's left
 * out, and they check it. A photo or no file at all just means typing the total.
 */
export function BidForm({ scopeId, bid }: { scopeId: string; bid: { amount: number; notes: string; exclusions: string } | null }) {
  const [amount, setAmount] = useState(bid ? typed(bid.amount) : "");
  const [out, setOut] = useState(bid?.exclusions ?? "");
  const [notes, setNotes] = useState(bid?.notes ?? "");
  const [reading, setReading] = useState(false);
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null);
  // What the app last filled in. Anything the sub typed over it is theirs, and stays.
  const filled = useRef({ amount, out });
  const now = useRef({ amount, out });
  now.current = { amount, out };
  const turn = useRef(0);

  async function read(file: File | undefined) {
    const mine = ++turn.current;
    setSaid(null);
    setReading(false);
    if (!file) return;
    if (file.type !== "application/pdf") return setSaid({ ok: false, text: "Got it. We can't read a photo, so type your total below." });
    setReading(true);
    const fd = new FormData();
    fd.set("file", file);
    const r = await readMyBid(fd).catch(() => null);
    if (mine !== turn.current) return;
    setReading(false);
    const left = r?.leftOut.join("\n") ?? "";
    if (left && (!now.current.out.trim() || now.current.out === filled.current.out)) {
      setOut(left);
      filled.current.out = left;
    }
    if (r?.total == null) return setSaid({ ok: false, text: "Got it. We couldn't tell which number is your total, so type it below." });
    const total = typed(r.total);
    if (!now.current.amount.trim() || now.current.amount === filled.current.amount) {
      setAmount(total);
      filled.current.amount = total;
      setSaid({ ok: true, text: `We read $${total} off your PDF. Check it, and fix it if it's wrong.` });
    } else if (dollars(now.current.amount) !== `$${total}`) {
      setSaid({ ok: false, text: `We read $${total} off your PDF, but you typed ${now.current.amount}. Make sure the total below is right.` });
    } else setSaid({ ok: true, text: `That matches the $${total} we read off your PDF.` });
  }

  const price = dollars(amount);
  return (
    <form action={sendBid} className="stack">
      <input type="hidden" name="scope_id" value={scopeId} />
      <label>
        Your bid (PDF or photo)
        <input type="file" name="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => read(e.target.files?.[0])} />
      </label>
      <div aria-live="polite">
        {reading && <p className="muted" style={{ margin: 0 }}>Reading your PDF…</p>}
        {said && <p className={said.ok ? "success" : "notice"} style={{ margin: 0 }}>{said.text}</p>}
        {!reading && !said && <p className="small muted" style={{ margin: 0 }}>Use your own bid form. We read the total off it. No PDF? Just type your total.</p>}
      </div>
      <label style={{ maxWidth: 260 }}>
        Your total price
        <input name="amount" inputMode="decimal" placeholder="$" required value={amount} onChange={(e) => setAmount(e.target.value)} style={{ fontSize: "1.25rem", fontWeight: 700 }} />
      </label>
      <label>
        Not in your price (if anything)
        <textarea name="exclusions" rows={Math.min(8, Math.max(2, out.split("\n").length))} placeholder="Anything you're leaving out or pricing separately" value={out} onChange={(e) => setOut(e.target.value)} />
      </label>
      <label>
        Notes (optional)
        <textarea name="notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </label>
      <div><button className="btn primary" disabled={reading}>{bid ? "Update my bid" : "Send my bid"}{price ? `: ${price}` : ""}</button></div>
    </form>
  );
}
