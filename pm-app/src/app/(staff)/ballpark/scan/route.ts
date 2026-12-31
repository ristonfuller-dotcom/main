// Scan plans (Ballpark page): takes the plan files, answers with what Claude read off
// them. One JSON object a line: "working" every few seconds while it reads, so a phone or
// a proxy doesn't give up on a quiet connection, then "done" or "error". Saves nothing.
import { NextResponse, type NextRequest } from "next/server";
import { aiEnabled } from "@/lib/ai-writeup";
import { getProfile } from "@/lib/auth";
import { readPlanFiles, ScanError, scanPlans, type ScanResult } from "@/lib/plan-scan";
import { sameSite } from "@/lib/same-site";

export const maxDuration = 300;

export type ScanEvent = { type: "working" } | ({ type: "done" } & ScanResult) | { type: "error"; error: string };

const fail = (status: number, error: string) => NextResponse.json({ type: "error", error } satisfies ScanEvent, { status, headers: { "cache-control": "no-store" } });

/** People with a scan running, so a double tap can't pay for the same set twice. */
const scanning = new Set<string>();

export async function POST(req: NextRequest) {
  if (!sameSite(req)) return fail(403, "Forbidden");
  const me = await getProfile();
  if (me?.role !== "owner" && me?.role !== "crew") return fail(404, "Not found");
  if (!aiEnabled()) return fail(503, "Plan scanning is off until an ANTHROPIC_API_KEY is added in the server settings.");
  if (scanning.has(me.id)) return fail(409, "You already have a scan running. Give it a minute.");

  scanning.add(me.id);
  let plans: Awaited<ReturnType<typeof readPlanFiles>>;
  try {
    const form = await req.formData().catch(() => {
      throw new ScanError("Those files didn't all come through. Check your connection and try again.");
    });
    plans = await readPlanFiles(form.getAll("plans").filter((f): f is File => f instanceof File));
  } catch (e) {
    scanning.delete(me.id);
    if (e instanceof ScanError) return fail(400, e.message);
    throw e;
  }

  const encoder = new TextEncoder();
  const stop = new AbortController();
  const body = new ReadableStream<Uint8Array>({
    async start(out) {
      const emit = (e: ScanEvent) => {
        try {
          out.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
        } catch {}
      };
      emit({ type: "working" });
      const beat = setInterval(() => emit({ type: "working" }), 8000);
      try {
        const read = await scanPlans(plans, { signal: stop.signal });
        console.info("[scan-plans]", `${plans.length} file(s), ${read.answers.length} answers, ${read.costCents} cents`);
        emit({ type: "done", ...read });
      } catch (e) {
        if (!(e instanceof ScanError)) console.error("[scan-plans]", e);
        emit({ type: "error", error: e instanceof ScanError ? e.message : "The scan hit a problem. Try again." });
      } finally {
        clearInterval(beat);
        scanning.delete(me.id);
        try {
          out.close();
        } catch {}
      }
    },
    // The page was closed: stop reading, nobody is waiting for the answer.
    cancel() {
      stop.abort();
    },
  });
  // no-transform: compression would hold the lines back.
  return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } });
}
