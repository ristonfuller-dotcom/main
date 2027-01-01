import "server-only";
import { bidLists, companyName, type ContractView, type Signatures } from "./contract";
import { date, money } from "./format";
import type { OwnerContractView } from "./owner-contract";
import { AMOUNT_LABEL, KIND_LABEL } from "./owner-portal";
import { textPdf, type PdfBlock } from "./pdf";

const lines = (...x: (string | null | undefined | false)[]) => x.filter(Boolean).join("\n");
const opt = (heading: string, text: string | null | undefined): PdfBlock[] => (text?.trim() ? [{ heading, text }] : []);
const reg = (no: string | null | undefined) => (no ? `Alaska contractor registration ${no}` : null);
const planList = (p: { name: string; added: string }[]) => p.map((x) => `${x.name}, added ${date(x.added)}`).join("\n");

function signatures(s: Signatures, us: string, them: string, id: string, savedLater?: string): PdfBlock[] {
  const who = (n: string | null, t: string | null) => [n, t].filter(Boolean).join(", ");
  return [
    {
      heading: `Signed for ${us}`,
      text: s.company_signed_at
        ? `${who(s.company_signed_name, s.company_signed_title)}\nSigned electronically ${date(s.company_signed_at)} (Alaska time)`
        : s.signed_how === "paper" ? "See the paper copy" : "Not signed yet",
    },
    {
      heading: `Signed for ${them}`,
      text: s.signed_at
        ? `${who(s.signed_name, s.signed_title)}\n${s.signed_how === "paper" ? `Signed on paper, recorded ${date(s.signed_at)}` : `Signed electronically ${date(s.signed_at)} (Alaska time)`}`
        : "Not signed yet",
    },
    { text: lines(savedLater && `Signed before the app kept a copy at signing. This page was saved ${date(savedLater)}.`, `Contract ID ${id}`) },
  ];
}

/** The subcontract as a PDF: the same words as the page both sides read. */
export function subcontractPdf(c: ContractView): Buffer {
  const d = c.doc;
  const us = companyName(d.company);
  const { included, notIncluded, alternates } = bidLists(d, money);
  return textPdf({
    title: "Subcontract agreement",
    blocks: [
      { text: `Made ${date(d.created_at)}` },
      { heading: "Contractor", text: lines(us, d.company?.address, d.company?.phone, d.company?.email, reg(d.company?.license_no)) },
      { heading: "Subcontractor", text: lines(d.sub?.name, d.sub?.contact_name, d.sub?.address, d.sub?.phone, d.sub?.email, reg(d.sub?.license_no)) },
      {
        heading: "Job",
        text: lines(d.job?.name, d.job?.address, d.job?.legal_description && `Legal description: ${d.job.legal_description}`, d.job?.property_owner && `Property owner: ${d.job.property_owner}`),
      },
      {
        heading: "Work and price",
        text: lines(
          `${d.title}: ${money(d.amount)}`,
          Number(d.changes) !== 0 && `Change orders already approved: ${money(d.changes)}. Total ${money(Number(d.amount) + Number(d.changes))}.`,
          `Retainage: ${Number(d.retainage_pct) > 0 ? `${Number(d.retainage_pct)}% of each payment` : "none"}`,
          (d.start_date || d.finish_date) && `Start: ${d.start_date ? date(d.start_date) : "To be set"}. Finish: ${d.finish_date ? date(d.finish_date) : "To be set"}.`,
        ),
      },
      {
        heading: "Scope of work",
        text: lines(
          d.scope_of_work || d.scope?.description || "All work for this trade shown on the plans and specs.",
          d.bid?.notes && `Subcontractor's notes: ${d.bid.notes}`,
          included.length > 0 && `Included in the price: ${included.join("; ")}.`,
          notIncluded.length > 0 && `Not included: ${notIncluded.join("; ")}.`,
          alternates.length > 0 && `Alternates offered (not in this price; added only by change order): ${alternates.join("; ")}.`,
        ),
      },
      ...opt("Plans and specs", planList(d.plans)),
      ...opt("Your tasks on the job schedule", d.schedule.map((t) => `${t.name}: ${t.start_date ? `${date(t.start_date)} to ${date(t.end_date)}` : "dates to be set"}`).join("\n")),
      ...opt("Special conditions for this job", d.special_terms),
      { heading: "Terms", text: d.terms || "Standard terms on file." },
      ...signatures(c, us, d.sub?.name ?? "the Subcontractor", c.id, d.saved_later),
    ],
  });
}

/** The owner contract as a PDF: the same words as the page both sides read. */
export function ownerContractPdf(v: OwnerContractView): Buffer {
  const d = v.doc;
  const us = companyName(d.company);
  return textPdf({
    title: `Construction contract: ${d.job?.name ?? "Job"}`,
    blocks: [
      { text: lines(d.job?.address, d.job?.legal_description && `Legal description: ${d.job.legal_description}`) },
      { heading: "Contractor", text: lines(us, d.company?.address, d.company?.phone, d.company?.email, reg(d.company?.license_no)) },
      { heading: "Owner", text: lines(d.owner?.name ?? "Owner", d.owner?.address, d.owner?.phone, d.owner?.email) },
      {
        heading: "Price and dates",
        text: lines(
          `Contract type: ${KIND_LABEL[d.kind]}`,
          Number(d.amount) > 0 && `${AMOUNT_LABEL[d.kind]}: ${money(d.amount)}`,
          d.kind !== "fixed_price" && d.fee_percent != null && `Contractor's fee: ${Number(d.fee_percent)}% of the cost of the work`,
          (d.start_date || d.finish_date) && `Start and finish: ${date(d.start_date)} to ${date(d.finish_date)}`,
          d.kind === "cost_plus" && COST_PLUS_NOTE,
          d.kind === "gmp" && GMP_NOTE,
        ),
      },
      ...opt("Payment terms", d.payment_terms),
      ...opt("Scope of work", d.scope_of_work),
      ...opt("Not included (exclusions)", d.exclusions),
      ...opt("Allowances (included in the price)", d.allowances.map((a) => `${a.item}: ${money(a.amount)}`).join("\n")),
      ...opt("Plans and files", planList(d.plans)),
      ...opt("Special terms", d.special_terms),
      ...opt("Terms and conditions", d.terms),
      ...signatures(v, us, d.owner?.name ?? "the Owner", v.id, d.saved_later),
    ],
  });
}

export const COST_PLUS_NOTE =
  "The Owner pays the actual cost of the work (subcontractors, materials, equipment, permits and site costs) plus the Contractor's fee. Any estimated total is a budget, not a fixed price.";
export const GMP_NOTE = "The Owner pays the actual cost of the work plus the Contractor's fee, but never more than the guaranteed maximum price, as changed by signed change orders.";

export const pdfName = (...parts: (string | null | undefined)[]) =>
  `${parts.filter(Boolean).join(" - ").replace(/[^\w .()-]+/g, "_").slice(0, 100)}.pdf`;

export function pdfResponse(pdf: Buffer, name: string): Response {
  return new Response(new Uint8Array(pdf), {
    headers: { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${name}"`, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-cache, no-store" },
  });
}
