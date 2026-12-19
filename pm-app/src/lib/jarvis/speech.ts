// Small helpers for Jarvis that run in the browser and on the server, so they
// can be tested: splitting a reply into sentences (so the first sentence can
// start playing while the rest is still being turned into sound), cleaning
// text for speaking, and reading which page the owner is looking at.

/** Turn a written reply into something that sounds right out loud. */
export function forSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|\/)[^)]*\)/g, "$1") // [label](link) -> label
    .replace(/https?:\/\/\S+/g, "")
    .replace(/[*_#`>|]/g, "")
    .replace(/^\s*[-•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Split text into sentence-sized pieces for speaking. Short sentences are
 * joined so the voice doesn't stop and start too often. "$2.5 million" and
 * "Mr. Fuller" stay in one piece.
 */
export function sentences(text: string, minLen = 40): string[] {
  const clean = forSpeech(text);
  if (!clean) return [];
  const parts = clean
    .replace(/\b(Mr|Mrs|Ms|Dr|St|No|vs|approx|est)\.\s/gi, "$1\u0000 ")
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'$(])/)
    .map((s) => s.replace(/\u0000/g, ".").trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (last !== undefined && last.length < minLen) out[out.length - 1] = `${last} ${p}`;
    else out.push(p);
  }
  // A short last bit ("Shall we?") rides along with the sentence before it.
  if (out.length > 1 && out[out.length - 1].length < minLen) out.splice(-2, 2, `${out[out.length - 2]} ${out[out.length - 1]}`);
  return out;
}

/** Said on its own, these just make Jarvis go quiet. */
export const STOP_WORDS = /^(?:(?:ok(?:ay)?|jarvis)[,.]?\s+)?(?:stand by|standby|that'?s enough|enough|stop|be quiet|quiet|never ?mind|cancel)(?:[,.]?\s+jarvis)?[.!]?$/i;

export type PageInfo = { path: string; jobId: string | null; tab: string | null; area: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const AREAS: [RegExp, string][] = [
  [/^\/today/, "the Today page"],
  [/^\/waiting/, "the Waiting on list"],
  [/^\/bills/, "Bills (sub invoices to approve and pay)"],
  [/^\/schedule\/history/, "Schedule history"],
  [/^\/schedule/, "the all-jobs Schedule"],
  [/^\/subs\/paperwork/, "the sub paperwork report"],
  [/^\/subs\/scorecard/, "the sub scorecard"],
  [/^\/subs/, "Subs"],
  [/^\/equipment/, "Equipment"],
  [/^\/cost-history/, "Cost history ($/sf by job)"],
  [/^\/bid-helper/, "the Bid helper"],
  [/^\/vendors/, "Vendor ledgers"],
  [/^\/settings/, "Settings"],
  [/^\/projects\/?$/, "the Jobs list"],
];

/** Which part of Job Manager a web address is, and which job, if any. */
export function readPage(path: string | null | undefined): PageInfo {
  const p = (path ?? "").split(/[?#]/)[0].slice(0, 300) || "/";
  const m = /^\/projects\/([^/]+)(?:\/([^/]+))?/.exec(p);
  if (m && UUID.test(m[1])) {
    const tab = m[2] ?? "overview";
    return { path: p, jobId: m[1], tab, area: `a job's ${tab.replace(/-/g, " ")} page` };
  }
  const area = AREAS.find(([re]) => re.test(p))?.[1] ?? "Job Manager";
  return { path: p, jobId: null, tab: null, area };
}
