import { beforeEach, describe, expect, it, vi } from "vitest";
import Anthropic from "@anthropic-ai/sdk";
import type { NextRequest } from "next/server";

const me = vi.hoisted(() => ({ role: "crew" as string | null }));
vi.mock("@/lib/auth", () => ({ getProfile: async () => (me.role ? { id: "u1", role: me.role } : null) }));

import { readPlanFiles, readScan, ScanError, scanPlans, type PlanFile } from "@/lib/plan-scan";
import { MAX_SCAN_BYTES } from "@/lib/scan-limits";
import type { Client } from "@/lib/jarvis/brain";
import { POST } from "@/app/(staff)/ballpark/scan/route";

const PDF = "%PDF-1.7 made-up plans";
const plans: PlanFile[] = [{ name: "plans.pdf", type: "application/pdf", bytes: Buffer.from(PDF) }];
const answer = (key: string, value: string, o: Record<string, unknown> = {}) => ({ key, value, sheet: "Sheet A1", note: "Floor plan", sure: true, ...o });

/** Stands in for Claude. */
function claude(reply: unknown, o: { tokens?: number; stop?: string; fail?: Error } = {}) {
  const stream = vi.fn((_request: { messages: { content: { type: string }[] }[]; max_tokens: number }) => ({
    finalMessage: async () => {
      if (o.fail) throw o.fail;
      return { stop_reason: o.stop ?? "end_turn", content: [{ type: "text", text: typeof reply === "string" ? reply : JSON.stringify(reply) }], usage: { input_tokens: 50_000, output_tokens: 4_000 } };
    },
  }));
  const client = { beta: { messages: { countTokens: async () => ({ input_tokens: o.tokens ?? 50_000 }), stream } } } as unknown as Client;
  return { client, stream };
}

describe("reading Claude's answers", () => {
  it("keeps good answers with their sheet, in the questionnaire's own order", () => {
    const r = readScan(JSON.stringify({ answers: [answer("bedrooms", "2"), answer("square_feet", "4,199.6", { sure: false })], sitework: [{ item: "New asphalt", quantity: "9,000 SF", sheet: "Sheet C1" }] }));
    expect(r.answers).toEqual([
      { key: "square_feet", value: "4200", sheet: "Sheet A1", note: "Floor plan", sure: false },
      { key: "bedrooms", value: "2", sheet: "Sheet A1", note: "Floor plan", sure: true },
    ]);
    expect(r.sitework).toHaveLength(1);
  });

  it("drops what the questionnaire wouldn't take instead of guessing", () => {
    const { answers } = readScan(
      JSON.stringify({
        answers: [
          answer("building_type", "Castle"),
          answer("units", "about 4"),
          answer("style", "Two story"),
          answer("baths_full", "1"),
          answer("baths_master", "2"),
          answer("finish", "High-end"),
          answer("made_up", "1"),
          answer("lot_unit", "Acres"),
          answer("island", "No"),
          answer("island_length", "6"),
          answer("garage_stalls", "0"),
        ],
        sitework: "none",
      }),
    );
    expect(answers.map((a) => [a.key, a.value])).toEqual([["garage_stalls", "0"], ["baths_full", "1"], ["island", "No"]]);
    expect(() => readScan("Sorry, no.")).toThrow(ScanError);
  });
});

describe("scanning", () => {
  it("sends the PDF as a document and reports what it cost", async () => {
    const { client, stream } = claude({ answers: [answer("units", "4")], sitework: [] });
    const r = await scanPlans(plans, { client });
    expect(r.answers[0]).toMatchObject({ key: "units", value: "4" });
    expect(r.costCents).toBeCloseTo(28, 0); // 50,000 in at $4 a million, 4,000 out at $20
    const sent = stream.mock.calls[0][0];
    expect(sent.messages[0].content[0]).toEqual({ type: "document", title: "plans.pdf", source: { type: "base64", media_type: "application/pdf", data: Buffer.from(PDF).toString("base64") } });
  });

  it("stops before spending when a set would cost too much", async () => {
    const { client, stream } = claude({}, { tokens: 600_000 });
    await expect(scanPlans(plans, { client })).rejects.toThrow("too big to scan");
    expect(stream).not.toHaveBeenCalled();
  });

  it("puts failures in plain words", async () => {
    const http = (status: number) => Anthropic.APIError.generate(status, { type: "error", error: { type: "x", message: "x" } }, "x", new Headers());
    const said = (o: Parameters<typeof claude>[1]) => scanPlans(plans, { client: claude({ answers: [], sitework: [] }, o).client }).catch((e: Error) => e.message);
    expect(await said({ fail: http(400) })).toContain("password protected");
    expect(await said({ fail: http(401) })).toContain("API key");
    expect(await said({ fail: http(429) })).toContain("Wait a minute");
    expect(await said({ fail: http(529) })).toContain("529");
    expect(await said({ stop: "max_tokens" })).toContain("fewer sheets");
    expect(await said({ stop: "refusal" })).toContain("declined");
  });

  it("goes by what a file really is, not its name", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2]);
    expect((await readPlanFiles([new File([png], "sheet.pdf"), new File([PDF], "plans")])).map((f) => f.type)).toEqual(["image/png", "application/pdf"]);
    await expect(readPlanFiles([new File(["PK made-up"], "plans.pdf")])).rejects.toThrow("isn't a PDF or a photo");
    await expect(readPlanFiles([])).rejects.toThrow("Pick the plan set");
    await expect(readPlanFiles([new File([new Uint8Array(MAX_SCAN_BYTES + 1)], "plans.pdf")])).rejects.toThrow("32 MB");
    await expect(readPlanFiles(Array.from({ length: 21 }, () => new File([PDF], "a.pdf")))).rejects.toThrow("21 files");
  });
});

describe("who can start a scan", () => {
  const post = (o: { origin?: string; files?: File[] } = {}) => {
    const body = new FormData();
    for (const f of o.files ?? []) body.append("plans", f);
    return POST(new Request("https://app.example/ballpark/scan", { method: "POST", body, headers: { host: "app.example", origin: o.origin ?? "https://app.example" } }) as unknown as NextRequest);
  };
  beforeEach(() => {
    me.role = "crew";
    process.env.ANTHROPIC_API_KEY = "test-key";
  });

  it("turns away other sites, clients, and people who aren't signed in", async () => {
    expect((await post({ origin: "https://elsewhere.example" })).status).toBe(403);
    for (const role of ["client", "sub", null]) {
      me.role = role;
      expect((await post()).status).toBe(404);
    }
  });

  it("says so when there's no key, or no files", async () => {
    const none = await post();
    expect([none.status, ((await none.json()) as { error: string }).error]).toEqual([400, "Pick the plan set first: a PDF, or photos of the sheets."]);
    delete process.env.ANTHROPIC_API_KEY;
    expect((await post()).status).toBe(503);
  });
});
