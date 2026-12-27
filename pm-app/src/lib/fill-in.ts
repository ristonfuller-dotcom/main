// Puts found answers (a plan scan, the maps) in the blanks of the Ballpark questionnaire.
// It never writes over an answer that's already there: when they don't match, the found
// one is offered next to it instead. Pure functions, used by the form.

export type Found = {
  key: string;
  value: string;
  /** "Sheet A1.1", PLANS or MAPS. */
  from: string;
  note: string;
  /** False when it was worked out or measured, not read. */
  sure: boolean;
};

/** Where an answer came from, shown under its question. */
export type Source = Omit<Found, "key" | "value"> & {
  /** It filled a blank. Nobody typed it. */
  filled?: boolean;
  /** The found answer, when it isn't what was already there. */
  suggest?: string;
  /** Only a word of advice: the question is still the person's to answer. */
  hint?: boolean;
};

export type Answers = { values: Record<string, string>; sources: Record<string, Source> };

export const MAPS = "the maps";
export const PLANS = "the plans";

/** "2,400" and "2400.0" are the same answer. */
function same(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => (v.trim() ? Number(v.replace(/,/g, "")) : NaN));
  return Number.isNaN(x) || Number.isNaN(y) ? a.trim() === b.trim() : x === y;
}

/** An acre figure in square feet, or the other way around. */
const converted = (value: string, to: string) => String(to === "Acres" ? Math.round((Number(value) / 43_560) * 1000) / 1000 : Math.round(Number(value) * 43_560));

export function fillIn(form: Answers, found: Found[], hints: { key: string; note: string }[] = []): Answers & { filled: number; differ: number } {
  const values = { ...form.values };
  const sources = { ...form.sources };
  let filled = 0;
  let differ = 0;
  // A lot's size and its unit are one answer. A size that's already there keeps its unit, and the found one is put in it.
  const unit = found.find((f) => f.key === "lot_unit")?.value;
  if (unit && !values.lot_size?.trim()) values.lot_unit = unit;
  for (const { key, value: raw, ...source } of found) {
    if (key === "lot_unit") continue;
    const value = key === "lot_size" && unit && values.lot_unit && unit !== values.lot_unit ? converted(raw, values.lot_unit) : raw;
    const now = values[key]?.trim() ?? "";
    if (!now) {
      values[key] = value;
      sources[key] = { ...source, filled: true };
      filled++;
    } else if (same(now, value)) {
      sources[key] = { ...source, filled: sources[key]?.filled };
    } else {
      sources[key] = { ...source, suggest: value };
      differ++;
    }
  }
  for (const { key, note } of hints) sources[key] ??= { from: MAPS, note, sure: true, hint: true };
  return { values, sources, filled, differ };
}

/** The form without what the maps filled in, for looking up another lot or taking this one off. */
export function withoutMaps(form: Answers): Answers {
  const values = { ...form.values };
  const sources = { ...form.sources };
  for (const [key, s] of Object.entries(sources)) {
    if (s.from !== MAPS) continue;
    if (s.filled) values[key] = "";
    delete sources[key];
  }
  return { values, sources };
}

/** One answer typed, or picked, by a person. */
export function typed(form: Answers, key: string, value: string): Answers {
  const sources = { ...form.sources };
  delete sources[key];
  return { values: { ...form.values, [key]: value }, sources };
}
