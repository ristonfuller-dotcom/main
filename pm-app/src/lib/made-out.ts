// Is an invoice made out to the property? The owner's name and the street
// address, however they're punctuated or shortened.

const SHORT: Record<string, string> = {
  street: "st", road: "rd", avenue: "ave", drive: "dr", lane: "ln", boulevard: "blvd", court: "ct", circle: "cir", highway: "hwy", place: "pl",
  north: "n", south: "s", east: "e", west: "w", and: "", incorporated: "inc", company: "co", corporation: "corp",
};
const plain = (s: string) =>
  ` ${s.toLowerCase().replace(/\bl\.?\s?l\.?\s?c\b\.?/g, "llc").replace(/['’.]/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ").map((w) => SHORT[w] ?? w).filter(Boolean).join(" ")} `;

/**
 * What the invoice's words don't show. Empty = it has everything we know to look
 * for. Null = it can't be told: a scan with no words, or nothing on file yet.
 */
export function madeOutMissing(invoice: string, to: { property_owner?: string | null; address?: string | null }): ("owner" | "address")[] | null {
  const words = plain(invoice);
  // The street is enough: subs write the city and zip every which way.
  const street = to.address?.split(/[,\n]/)[0].trim() ?? "";
  // A legal description isn't something a sub puts on an invoice.
  const look = [
    ["owner", to.property_owner?.trim() ?? ""] as const,
    ["address", /^\d/.test(street) ? street : ""] as const,
  ].filter(([, v]) => v);
  if (words.trim().length < 20 || !look.length) return null;
  return look.filter(([, v]) => !words.includes(plain(v))).map(([k]) => k);
}
