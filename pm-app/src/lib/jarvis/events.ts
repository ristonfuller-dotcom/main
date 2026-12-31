// What the server tells the page while Jarvis answers, one JSON object a line.
import type { Mood } from "./report";

export type JarvisDone = {
  type: "done";
  question: string;
  screen: string;
  spoken: string;
  /** What he changed on the Today list. */
  did: string[];
  /** A page to open, when the owner asked for one. */
  open: string | null;
  mood: Mood | null;
  /** Open the morning briefing instead of answering. */
  briefing: boolean;
  /** Null when the voice already went out with "voice", or there isn't one (see voiceError). */
  audio: string | null;
  voiceError: string | null;
};
export type JarvisEvent =
  | { type: "heard"; question: string }
  | { type: "voice"; question: string; spoken: string; audio: string }
  | JarvisDone
  | { type: "error"; status: number; error: string };

/** Read a one-object-a-line response, handing over each object as it arrives. */
export async function readEvents(body: ReadableStream<Uint8Array>, on: (e: JarvisEvent) => void): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = rest.split("\n");
    rest = done ? "" : lines.pop()!;
    for (const l of lines) if (l.trim()) on(JSON.parse(l) as JarvisEvent);
    if (done) return;
  }
}

/** Is this the "status report" code word ("Jarvis, status report", "give me a status report")? */
export function isStatusReport(question: string): boolean {
  const q = question
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^a-z' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return /^(?:(?:hey|ok|okay) )?(?:jarvis )?(?:(?:give me|let's have|let's get|i need|i'll take) (?:a |the |my )?)?status report(?: please)?(?: jarvis)?(?: please)?$/.test(q);
}
