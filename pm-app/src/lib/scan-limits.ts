// How much one plan scan takes. Checked on the page, before anything is sent, and again on the server.
// Reading a set takes the server several times its size in memory, so this is kept well under what it can hold.
export const MAX_SCAN_FILES = 20;
export const MAX_SCAN_BYTES = 32 * 1024 * 1024;

/** Why these files can't be scanned together, or null. */
export function tooMuch(files: { size: number }[]): string | null {
  if (files.length > MAX_SCAN_FILES) return `That's ${files.length} files. Scan ${MAX_SCAN_FILES} or fewer at a time.`;
  if (files.reduce((t, f) => t + f.size, 0) <= MAX_SCAN_BYTES) return null;
  return `Those files are over ${MAX_SCAN_BYTES / 1024 / 1024} MB together. Scan just the floor plans, foundation and site plan.`;
}
