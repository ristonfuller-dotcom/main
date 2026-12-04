/** Words that don't point at one job ("bldg", "the", etc). */
const SKIP = new Set(["the", "and", "bldg", "building", "unit", "units", "house", "home", "job", "project", "phase", "lot", "road", "street", "ave", "drive", "new", "old"]);

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Guess the job an item is about from its text, e.g. "Bills for hyer" -> Hyer Spur.
 * A job matches when the text has its full name or its first real word (4+ letters).
 * Returns a job only when exactly one matches, so "Pay Harbor View and hyer" stays unassigned.
 */
export function guessJob<J extends { id: string; name: string }>(text: string, jobs: J[]): J | null {
  const t = ` ${words(text).join(" ")} `;
  const hits = jobs.filter((j) => {
    const w = words(j.name);
    if (!w.length) return false;
    if (t.includes(` ${w.join(" ")} `)) return true;
    const key = w.find((x) => x.length >= 4 && !SKIP.has(x) && !/^\d+$/.test(x));
    return !!key && t.includes(` ${key} `);
  });
  return hits.length === 1 ? hits[0] : null;
}
