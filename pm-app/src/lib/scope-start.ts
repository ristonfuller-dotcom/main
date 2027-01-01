// One scope of work per trade. Its lines are the package's scope_items: the sub answers
// each one with their price. Anything else a bidder should read, and what the office
// provides, is the package's description, so it reaches the contract with no extra step.
// A new package starts from the last one for that trade. Pure functions.
import { firstScope, isOldStock } from "./trades";
import { itemKey } from "./scope-map";

const HEAD = "We provide:";
const SECTION = /(?:^|\n)We provide:\n((?:- [^\n]*(?:\n|$))+)/;

/** Split a description into the notes and the list of what the office provides. */
export function readScopeText(description: string | null | undefined): { notes: string; provided: string[] } {
  const all = (description ?? "").replace(/\r\n?/g, "\n");
  const m = SECTION.exec(all);
  if (!m) return { notes: all.trim(), provided: [] };
  const notes = `${all.slice(0, m.index).trim()}\n\n${all.slice(m.index + m[0].length).trim()}`.trim();
  return { notes, provided: cleanLines(m[1].split("\n")) };
}

export function writeScopeText(notes: string, provided: string[]): string | null {
  const list = cleanLines(provided);
  return [notes.replace(/\r\n?/g, "\n").trim(), list.length ? `${HEAD}\n${list.map((l) => `- ${l}`).join("\n")}` : ""].filter(Boolean).join("\n\n") || null;
}

/** Tidy typed or pasted lines: bullets off, blanks and repeats out. */
export function cleanLines(lines: string[]): string[] {
  const seen = new Set<string>();
  return lines
    .flatMap((l) => l.split(/\r?\n/))
    .map((l) => l.replace(/^(?:[-*•]\s*)+/, "").replace(/\s+/g, " ").trim().slice(0, 1000))
    .filter((l) => l && !seen.has(l.toLowerCase()) && seen.add(l.toLowerCase()))
    .slice(0, 80);
}

/** A line taken off one job's drawings ("12 doors (A2.01)") says nothing about the next job. An R-value isn't a sheet. */
const SHEET = String.raw`(?:(?!R-?\d{2}\b)[A-Z]{1,4}-?\d[\w.-]*|p\d+)(?: \(file \d+\))?`;
const PLAN_LINE = new RegExp(String.raw`\(${SHEET}(?:, ${SHEET})*\)\.?$|counted, please confirm`);
export const isPlanLine = (label: string) => PLAN_LINE.test(label.trim());

export type EarlierPackage = { trade: string | null; title: string; status: string; job: string; description: string | null; items: { label: string; is_alternate: boolean }[] };
export type StartingScope = { lines: string[]; alternates: string[]; provided: string[]; /** The job it came from, or null for the app's plain first draft. */ from: string | null };

const key = (s: string) => s.toLowerCase().trim();

/**
 * What a new package for a trade starts with: the last scope that went out for it on
 * another job, or the last draft if none has. `earlier` is newest first.
 */
export function startingScope(trade: string, earlier: EarlierPackage[]): StartingScope {
  const usable = earlier
    .filter((p) => key(p.trade || p.title) === key(trade))
    .map((p) => {
      const mine = p.items.filter((i) => !isPlanLine(i.label));
      return { p, lines: mine.filter((i) => !i.is_alternate).map((i) => i.label), alternates: mine.filter((i) => i.is_alternate).map((i) => i.label), provided: readScopeText(p.description).provided };
    })
    // Nothing to learn from a package nobody has written in yet.
    .filter((x) => (x.lines.length || x.provided.length) && !isOldStock(x.lines) && (x.provided.length > 0 || x.alternates.length > 0 || !sameLines(x.lines, firstScope(trade))));
  const best = usable.find((x) => x.p.status !== "draft") ?? usable[0];
  return best
    ? { lines: best.lines, alternates: best.alternates, provided: best.provided, from: best.p.job }
    : { lines: firstScope(trade), alternates: [], provided: [], from: null };
}

/** The scope as a contract says it: the notes and what we provide, plus any line the sub's bid never answered (bids typed in from a call). */
export function contractScope(description: string | null, unanswered: string[]): string | null {
  return [description?.trim(), unanswered.length ? `The work:\n${unanswered.map((l) => `- ${l}`).join("\n")}` : ""].filter(Boolean).join("\n\n") || null;
}

export const sameLines = (a: string[], b: string[]) => a.map(itemKey).join("|") === b.map(itemKey).join("|");
