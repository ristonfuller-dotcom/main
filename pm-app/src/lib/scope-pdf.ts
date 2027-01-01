import "server-only";
import { date } from "./format";
import { textPdf, type PdfBlock } from "./pdf";
import { readScopeText } from "./scope-start";

export type ScopeSheet = {
  title: string;
  bidDue: string | null;
  description: string | null;
  items: { label: string; is_alternate: boolean }[];
  job: { name: string; address: string | null } | null;
  company: { name: string | null; phone: string | null; email: string | null } | null;
  plans: string[];
};

const bullets = (l: string[]) => l.map((x) => `- ${x}`).join("\n");
const opt = (heading: string, text: string): PdfBlock[] => (text ? [{ heading, text }] : []);

/** The scope of work as a PDF to print or hand around: the same words as the portal, made fresh each time. */
export function scopePdf(s: ScopeSheet): Buffer {
  const { notes, provided } = readScopeText(s.description);
  const from = s.company?.name && s.company.name !== "Your Company" ? s.company.name : null;
  return textPdf({
    title: `Scope of work: ${s.title}`,
    blocks: [
      {
        text: [
          s.job && `Job: ${[s.job.name, s.job.address].filter(Boolean).join(", ")}`,
          s.bidDue && `Bids due: ${date(s.bidDue)}`,
          [from, s.company?.phone, s.company?.email].filter(Boolean).join(", ") || null,
        ].filter(Boolean).join("\n"),
      },
      ...opt("Your work", bullets(s.items.filter((i) => !i.is_alternate).map((i) => i.label)) || "Everything for this trade shown on the plans."),
      ...opt("We provide", bullets(provided)),
      ...opt("Alternates, priced separately", bullets(s.items.filter((i) => i.is_alternate).map((i) => i.label))),
      ...opt("Notes", notes),
      ...opt("Plans and files in your portal", bullets(s.plans)),
    ],
  });
}
