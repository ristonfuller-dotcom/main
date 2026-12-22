// Jarvis full screen: captions follow the voice, panels light up as he reaches them.
import { describe, expect, it } from "vitest";
import { panelsBySentence, sentenceAt, sentencesOf } from "@/components/JarvisStage";
import { briefingPanels } from "@/components/JarvisBriefing";
import type { BriefingFacts } from "@/lib/jarvis/briefing-text";

describe("captions", () => {
  const s = sentencesOf("Good morning, sir. It's 10 degrees in Wasilla. Framing at Hillside is late. Shall we begin?");
  it("splits into sentences", () => expect(s).toHaveLength(4));
  it("follows the voice by share of characters", () => {
    expect(sentenceAt(s, 0, 10)).toBe(0);
    expect(sentenceAt(s, 9.9, 10)).toBe(3);
    expect(sentenceAt(s, 5, 0)).toBe(0); // length not known yet
  });
});

describe("panels", () => {
  it("light up in order when he gets to them, never going back", () => {
    const s = ["Good morning, sir.", "It's ten degrees with gusts to 35.", "Framing is late at Hillside.", "The wind is calm later.", "Shall we begin?"];
    const p = [
      { key: "w", label: "WEATHER", value: "", match: /degree|gust|wind/i },
      { key: "d", label: "DEADLINES", value: "", match: /late/i },
      { key: "p", label: "PRIORITIES", value: "", match: /shall/i },
    ];
    expect(panelsBySentence(s, p)).toEqual([-1, 0, 1, 1, 2]);
  });
  it("spread evenly when nothing to match on", () => {
    expect(panelsBySentence(["a.", "b.", "c.", "d."], [{ key: "1", label: "1", value: "" }, { key: "2", label: "2", value: "" }])).toEqual([0, 0, 1, 1]);
  });
  it("briefing panels come only from the facts, and skip what's empty", () => {
    const f = {
      clock: { day: "2026-12-21", hour: 8 },
      name: null,
      weather: null,
      weatherConcerns: [],
      calendar: null,
      deadlines: [{ job: "Hillside Duplex", task: "Framing", due: "2026-12-18", late: true, critical: true }],
      jobFinishes: [],
      waiting: [],
      todayList: [],
      counts: { billsToApprove: 4, bidsIn: 0 },
    } as unknown as BriefingFacts;
    const p = briefingPanels(f);
    expect(p.map((x) => x.key)).toEqual(["deadlines", "priorities"]);
    expect(p[0].value).toBe("Hillside Duplex · Framing (late)");
    expect(p[1].value).toBe("4 bills to approve");
  });
});
