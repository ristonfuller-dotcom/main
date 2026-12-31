"use client";

import { useEffect, useRef, useState } from "react";
import type { ScanEvent } from "./scan/route";
import type { ScanResult } from "@/lib/plan-scan";
import { tooMuch } from "@/lib/scan-limits";

/** Longest side of a photo Claude reads at full detail. Bigger only makes the upload slower. */
const PHOTO_EDGE = 2576;

/** Phone photos are far bigger than Claude reads, so they are shrunk before they're sent. */
async function shrink(f: File): Promise<File> {
  if (!f.type.startsWith("image/")) return f;
  try {
    const img = await createImageBitmap(f);
    const scale = Math.min(1, PHOTO_EDGE / Math.max(img.width, img.height));
    if (scale === 1 && /jpeg|png/.test(f.type) && f.size < 3 * 1024 * 1024) return f;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    img.close();
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/jpeg", 0.88));
    return blob ? new File([blob], f.name.replace(/\.\w+$/, "") + ".jpg", { type: "image/jpeg" }) : f;
  } catch {
    return f; // the server says so if it can't read it
  }
}

/** Sends the files and waits for the answer, which comes as one JSON object a line. */
async function scan(files: File[], signal: AbortSignal): Promise<ScanResult> {
  const ready = await Promise.all(files.map(shrink));
  const over = tooMuch(ready);
  if (over) throw new Error(over);
  const fd = new FormData();
  for (const f of ready) fd.append("plans", f);
  const res = await fetch("/ballpark/scan", { method: "POST", body: fd, signal });
  const read = (line: string): ScanResult | null => {
    const e = JSON.parse(line) as ScanEvent;
    if (e.type === "error") throw new Error(e.error);
    return e.type === "done" ? e : null;
  };
  if (!res.body || !(res.headers.get("content-type") ?? "").includes("json")) throw new Error("The scan didn't start. Reload the page and try again.");
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let waiting = "";
  for (;;) {
    const { done, value } = await reader.read();
    waiting += value ?? "";
    const lines = waiting.split("\n");
    waiting = done ? "" : lines.pop()!;
    for (const l of lines) {
      const result = l.trim() ? read(l) : null;
      if (result) return result;
    }
    if (done) throw new Error("The connection dropped before the scan finished. Try again.");
  }
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Pick a plan set and have Claude answer the questions it can. The answers go to the form through onScan. */
export function ScanPlans({ enabled, onScan }: { enabled: boolean; onScan: (r: ScanResult) => { filled: number; differ: number } }) {
  const [files, setFiles] = useState<File[]>([]);
  const [seconds, setSeconds] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const stop = useRef<AbortController | null>(null);
  const busy = seconds !== null;

  useEffect(() => {
    if (!busy) return;
    const tick = setInterval(() => setSeconds((s) => (s === null ? s : s + 1)), 1000);
    return () => clearInterval(tick);
  }, [busy]);
  useEffect(() => () => stop.current?.abort(), []);

  const run = async () => {
    if (busy || !files.length) return;
    setError("");
    setDone("");
    setSeconds(0);
    stop.current = new AbortController();
    // A phone that locks itself drops the connection, so the screen stays on until the answer is back.
    const awake = await navigator.wakeLock?.request("screen").catch(() => null);
    try {
      const r = await scan(files, stop.current.signal);
      const { filled, differ } = onScan(r);
      const cost = r.costCents >= 1 ? ` This scan cost about ${r.costCents >= 100 ? `$${(r.costCents / 100).toFixed(2)}` : `${Math.round(r.costCents)} cents`}.` : "";
      setDone(
        r.answers.length
          ? `Filled in ${filled} ${filled === 1 ? "answer" : "answers"}${differ ? `, and ${differ} ${differ === 1 ? "doesn't" : "don't"} match what was already there` : ""}. Check them below, then save.${cost}`
          : `Nothing on those sheets answers the questions. Try the floor plans and the site plan.${cost}`,
      );
    } catch (e) {
      if (!stop.current?.signal.aborted) setError(e instanceof Error && e.message && !/fetch|load failed/i.test(e.message) ? e.message : "Couldn't reach Job Manager. Check your connection and try again.");
    } finally {
      setSeconds(null);
      awake?.release().catch(() => {});
    }
  };

  return (
    <section className="card stack" aria-labelledby="scan-plans">
      <h2 id="scan-plans" style={{ margin: 0 }}>
        Scan plans
      </h2>
      {!enabled ? (
        <p className="muted small" style={{ margin: 0 }}>
          Off for now. Once an Anthropic API key is added in the server settings, Claude reads a plan set here and fills in the questions below.
        </p>
      ) : (
        <>
          <label>
            Plan set: a PDF, or photos of the sheets
            <input
              type="file"
              multiple
              accept="application/pdf,image/jpeg,image/png"
              disabled={busy}
              onChange={(e) => {
                setFiles([...(e.target.files ?? [])]);
                setDone("");
                setError("");
              }}
            />
            <span className="small muted">Include the floor plans, foundation and site plan. A PDF reads better than photos.</span>
          </label>
          <div className="row">
            <button type="button" className="btn primary" disabled={busy || !files.length} onClick={run}>
              {busy ? `Reading the plans… ${clock(seconds)}` : "Scan plans"}
            </button>
            {busy ? (
              <span className="small muted" role="status">
                Usually one to three minutes. Keep this page open.
              </span>
            ) : null}
          </div>
          {error ? (
            <p className="error" role="alert" style={{ margin: 0 }}>
              {error}
            </p>
          ) : null}
          {done ? (
            <p className="success" role="status" style={{ margin: 0 }}>
              {done}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
