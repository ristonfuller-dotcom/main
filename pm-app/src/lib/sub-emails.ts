// What the app tells subs, and when. Each function looks up what it needs
// with trusted access and hands the email to notify.ts, which logs it and
// sends it once the app is online.
import "server-only";
import { emailStaffOwners, emailSub } from "./notify";
import { achArrivesBy } from "./ach";
import { todayLocal } from "./format";
import { waiverJobMissing } from "./waivers";

type Row = Record<string, unknown>;

async function q<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
  if (process.env.PM_LOCAL !== "1") return [];
  const { asAdmin } = await import("./local/db");
  return asAdmin(async (db) => (await db.query(sql, params)).rows as T[]);
}

const money = (n: unknown) => Number(n ?? 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
const day = (d: unknown) =>
  d ? new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : "";

async function company(): Promise<string> {
  const [c] = await q<{ name: string }>("select name from public.company_settings limit 1");
  return c?.name && c.name !== "Your Company" ? c.name : "us";
}

type Invite = { scope_id: string; sub_id: string; project_id: string; title: string; bid_due: string | null; job: string; address: string | null; items: number; days: number | null };

const inviteSql = `
  select i.scope_id, i.sub_id, s.project_id, s.title, s.bid_due, p.name as job, p.address,
         (select count(*)::int from public.scope_items x where x.scope_id = s.id) as items,
         (s.bid_due - current_date) as days
    from public.scope_invites i
    join public.scopes s on s.id = i.scope_id
    join public.projects p on p.id = s.project_id
   where s.status = 'bidding'`;

function inviteBody(i: Invite, from: string, lead: string) {
  return [
    lead,
    "",
    `Job: ${i.job}${i.address ? `, ${i.address}` : ""}`,
    `Package: ${i.title}`,
    i.bid_due ? `Bids due: ${day(i.bid_due)}` : null,
    "",
    `The plans and what's included are in your portal. ${i.items ? `There's a short checklist to fill in with your price, so every bid covers the same scope. ` : ""}Please press "I'll bid" or "Not this time" so ${from === "us" ? "we know" : `${from} knows`} either way.`,
  ]
    .filter((l) => l !== null)
    .join("\n");
}

/**
 * Invite emails for packages that are out for bids. Each sub gets one per
 * package unless `resend` is set (the Resend button).
 */
export async function emailInvites(scopeIds: string[], opts: { subIds?: string[]; resend?: boolean; origin?: string } = {}) {
  if (!scopeIds.length) return { sent: 0, logged: 0 };
  const rows = await q<Invite>(`${inviteSql} and i.scope_id = any($1::uuid[]) ${opts.subIds ? "and i.sub_id = any($2::uuid[])" : ""}`,
    opts.subIds ? [scopeIds, opts.subIds] : [scopeIds]);
  const from = await company();
  let sent = 0;
  for (const i of rows) {
    const r = await emailSub(
      {
        kind: opts.resend ? "invite_again" : "invite",
        subId: i.sub_id,
        projectId: i.project_id,
        subject: `${opts.resend ? "Reminder: " : ""}Bid request: ${i.title} at ${i.job}${i.bid_due ? `, due ${day(i.bid_due)}` : ""}`,
        body: inviteBody(i, from, `${from === "us" ? "We'd" : `${from} would`} like your bid on this work.`),
        linkPath: `/sub/scopes/${i.scope_id}`,
        dedupeKey: opts.resend ? `invite_again:${i.scope_id}:${i.sub_id}:${Date.now()}` : `invite:${i.scope_id}:${i.sub_id}`,
      },
      opts.origin,
    );
    if (r.status === "sent") sent++;
  }
  return { sent, logged: rows.length };
}

/** The contract is filled in and sent: the sub opens it in their portal and signs. */
export async function emailContractSent(contractId: string, origin?: string) {
  const [c] = await q<{ id: string; sub_id: string; project_id: string; scope_id: string | null; title: string; amount: number; job: string; sign_required: boolean; start_date: string | null; finish_date: string | null }>(
    `select c.id, c.sub_id, c.project_id, c.scope_id, c.title, c.amount, p.name as job, c.sign_required, c.start_date, c.finish_date
       from public.subcontracts c join public.projects p on p.id = c.project_id where c.id = $1 and c.sent_at is not null`,
    [contractId],
  );
  if (!c) return;
  const dates = c.start_date ? `Start ${day(c.start_date)}${c.finish_date ? `, finish ${day(c.finish_date)}` : ""}.` : "";
  await emailSub(
    {
      kind: "awarded",
      subId: c.sub_id,
      projectId: c.project_id,
      subject: c.scope_id ? `You got it: ${c.title} at ${c.job}` : `Contract to sign: ${c.title} at ${c.job}`,
      body: [
        [
          c.scope_id
            ? `Your bid of ${money(c.amount)} for ${c.title} at ${c.job} was accepted.`
            : `Here is your contract for ${c.title} at ${c.job}: ${money(c.amount)}.`,
          dates,
        ].filter(Boolean).join(" "),
        "",
        c.sign_required
          ? "Please open your contract, read it, and sign it at the bottom. You can send invoices once it's signed."
          : "Your contract is in your portal.",
        "You can see the job schedule in your portal too.",
      ].join("\n"),
      linkPath: `/sub/contracts/${c.id}`,
      dedupeKey: `awarded:${c.id}`,
    },
    origin,
  );
}

type ContractRow = { sub_id: string; project_id: string; title: string; job: string };
const contractRow = async (id: string) =>
  (await q<ContractRow>("select c.sub_id, c.project_id, c.title, p.name as job from public.subcontracts c join public.projects p on p.id = c.project_id where c.id = $1 and c.sent_at is not null", [id]))[0];

/** We changed a contract the sub hasn't signed yet. */
export async function emailContractChanged(contractId: string, origin?: string) {
  const c = await contractRow(contractId);
  if (!c) return;
  await emailSub(
    {
      kind: "contract_changed",
      subId: c.sub_id,
      projectId: c.project_id,
      subject: `Your contract changed: ${c.title} at ${c.job}`,
      body: `We updated your contract for ${c.title} at ${c.job}. Please read the new version and sign it at the bottom. It replaces the one we sent before.`,
      linkPath: `/sub/contracts/${contractId}`,
    },
    origin,
  );
}

/** The sub signed: both sides get the signed contract as a PDF. */
export async function emailContractSigned(contractId: string, name: string, file: { filename: string; data: Buffer }, origin?: string) {
  const c = await contractRow(contractId);
  if (!c) return;
  await emailSub(
    {
      kind: "contract_signed",
      subId: c.sub_id,
      projectId: c.project_id,
      subject: `Your signed contract: ${c.title} at ${c.job}`,
      body: `Thanks for signing. Your copy of the contract for ${c.title} at ${c.job} is attached. It's also in your portal any time.`,
      linkPath: `/sub/contracts/${contractId}`,
      dedupeKey: `contract_signed:${contractId}`,
      attachments: [file],
    },
    origin,
  );
  await emailStaffOwners({
    kind: "contract_signed",
    projectId: c.project_id,
    subject: `${c.job} - contract signed: ${c.title}`,
    body: `${name} signed the contract for ${c.title} at ${c.job}. The signed copy is attached.`,
    dedupeKey: `contract_signed_staff:${contractId}`,
    attachments: [file],
  });
}

/** We ask a sub to agree to a change on their signed contract. */
export async function emailChangeToAgree(contractId: string, change: { title: string; amount: number }, origin?: string) {
  const c = await contractRow(contractId);
  if (!c) return;
  await emailSub(
    {
      kind: "change_to_agree",
      subId: c.sub_id,
      projectId: c.project_id,
      subject: `Change to agree to: ${change.title} at ${c.job}`,
      body: `We'd like to ${change.amount > 0 ? "add" : "take off"} ${money(Math.abs(change.amount))} ${change.amount > 0 ? "to" : "from"} your contract for ${c.title} at ${c.job}: ${change.title}. It counts once you agree. Please open it and say yes or no.`,
      linkPath: `/sub/contracts/${contractId}`,
    },
    origin,
  );
}

/** An approved change order may leave a sub's part waiting for their yes: tell them. */
export async function emailSubPart(changeOrderId: string, origin?: string) {
  const rows = await q<{ subcontract_id: string; title: string; sub_change: string }>(
    `select subcontract_id, title, sub_change from public.change_orders
      where (id = $1 or from_change_order_id = $1) and sub_asked_at is not null and status = 'draft'`,
    [changeOrderId],
  );
  for (const r of rows) await emailChangeToAgree(r.subcontract_id, { title: r.title, amount: Number(r.sub_change) }, origin);
}

/** The sub answered. */
export async function emailChangeAnswered(contractId: string, change: { title: string; amount: number }, agreed: boolean, note: string | null) {
  const c = await contractRow(contractId);
  if (!c) return;
  await emailStaffOwners({
    kind: "change_answered",
    projectId: c.project_id,
    subject: `${c.job} - sub ${agreed ? "agreed to" : "said no to"} a change: ${change.title}`,
    body: agreed
      ? `The sub agreed to ${change.title} (${money(change.amount)}) on ${c.title} at ${c.job}. The contract is updated.`
      : `The sub said no to ${change.title} (${money(change.amount)}) on ${c.title} at ${c.job}. Their reason: ${note}`,
  });
}

/** After an award: the others hear it went another way. The winner hears when their contract is sent. */
export async function emailAwardResults(contractId: string, origin?: string) {
  const [c] = await q<{ sub_id: string; project_id: string; scope_id: string | null; title: string; job: string }>(
    `select c.sub_id, c.project_id, c.scope_id, c.title, p.name as job
       from public.subcontracts c join public.projects p on p.id = c.project_id where c.id = $1`,
    [contractId],
  );
  if (!c) return;
  const from = await company();
  await emailContractSent(contractId, origin);
  if (!c.scope_id) return;
  const others = await q<{ sub_id: string }>(
    "select sub_id from public.sub_bids where scope_id = $1 and sub_id <> $2 and status = 'not_selected'",
    [c.scope_id, c.sub_id],
  );
  for (const o of others) {
    await emailSub(
      {
        kind: "not_selected",
        subId: o.sub_id,
        projectId: c.project_id,
        subject: `${c.title} at ${c.job}: went with another bid`,
        body: `Thanks for bidding ${c.title} at ${c.job}. ${from === "us" ? "We" : from} went with another bid this time. We'll send the next one your way.`,
        dedupeKey: `not_selected:${c.scope_id}:${o.sub_id}`,
      },
      origin,
    );
  }
}

type Inv = { id: string; sub_id: string; project_id: string; invoice_no: string | null; amount: number; status: string; paid_date: string | null; paid_ref: string | null; paid_method: string | null; reject_reason: string | null; title: string; job: string; waiver_status: string; extra_amount: number; extra_denied_amount: number | null; extra_denied_reason: string | null; retainage_held: number; is_retainage_release: boolean; is_final: boolean; payment_returns: number; payment_returned_note: string | null; property_owner: string | null; address: string | null; legal_description: string | null };

async function invoice(id: string) {
  const [i] = await q<Inv>(
    `select i.id, i.sub_id, i.project_id, i.invoice_no, i.amount, i.status, i.paid_date, i.paid_ref, i.paid_method, i.reject_reason, i.waiver_status,
            i.extra_amount, i.extra_denied_amount, i.extra_denied_reason, i.retainage_held, i.is_retainage_release, i.is_final,
            i.payment_returns, i.payment_returned_note, p.property_owner, p.address, p.legal_description,
            c.title, p.name as job
       from public.sub_invoices i join public.subcontracts c on c.id = i.subcontract_id join public.projects p on p.id = i.project_id
      where i.id = $1`,
    [id],
  );
  return i;
}

const invoiceLabel = (i: Inv) =>
  `${i.is_retainage_release ? "retainage" : `invoice${i.invoice_no ? ` #${i.invoice_no}` : ""}`} (${money(i.amount)}) for ${i.title} at ${i.job}`;

/** A payment was returned or reversed: the bill is owed again, and the waiver they signed after it is void. */
export async function emailPaymentCameBack(invoiceId: string, origin?: string) {
  const i = await invoice(invoiceId);
  if (!i) return;
  const label = invoiceLabel(i);
  await emailSub(
    {
      kind: "payment_returned",
      subId: i.sub_id,
      projectId: i.project_id,
      subject: `Payment came back: ${label}`,
      body: `Our payment for your ${label} came back${i.payment_returned_note ? `: ${i.payment_returned_note}` : ""}. We still owe it, and we'll pay it again.\n\nIf you signed an unconditional lien waiver for that payment, it's void. You'll sign a new one after the new payment clears. Nothing to do right now.`,
      linkPath: "/sub/money",
      dedupeKey: `payment_returned:${i.id}:${i.payment_returns}`,
    },
    origin,
  );
}

/** The office filled in the job's owner and address, so waivers that were waiting on that can be signed. */
export async function emailWaiversReady(projectId: string, origin?: string) {
  const waiting = await q<{ id: string }>(
    "select id from public.sub_invoices where project_id = $1 and status = 'approved' and waiver_status = 'none'",
    [projectId],
  );
  for (const { id } of waiting) {
    const i = await invoice(id);
    if (!i || waiverJobMissing(i).length) continue;
    await emailSub(
      {
        kind: "waiver_ready",
        subId: i.sub_id,
        projectId,
        subject: `Ready to sign: lien waiver for ${invoiceLabel(i)}`,
        body: `The lien waiver for your ${invoiceLabel(i)} is filled in. Open your portal, read it and sign it so we can pay you.`,
        linkPath: "/sub/money#waivers",
        dedupeKey: `waiver_ready:${id}`,
      },
      origin,
    );
  }
}

/** The sub's own copy of a waiver they just signed. */
export async function emailWaiverCopy(waiverId: string, origin?: string) {
  const [w] = await q<{ sub_id: string; project_id: string; kind: string; final: boolean; amount: number; job: string; name: string }>(
    `select w.sub_id, w.project_id, w.kind, w.final, w.amount, p.name as job, w.signed_name as name
       from public.lien_waivers w join public.projects p on p.id = w.project_id where w.id = $1`,
    [waiverId],
  );
  if (!w) return;
  await emailSub(
    {
      kind: "waiver_copy",
      subId: w.sub_id,
      projectId: w.project_id,
      subject: `Your copy: ${w.kind}${w.final ? " final" : ""} lien waiver, ${money(w.amount)}, ${w.job}`,
      body: `${w.name} signed the ${w.kind}${w.final ? " final" : ""} lien waiver for ${money(w.amount)} at ${w.job}. Open your copy below to read it or save it as a PDF.\n\nDidn't sign this? Tell us right away.`,
      linkPath: `/waivers/${waiverId}`,
      dedupeKey: `waiver_copy:${waiverId}`,
    },
    origin,
  );
}

/** Invoice approved, paid or sent back. */
export async function emailInvoiceStatus(invoiceId: string, origin?: string) {
  const i = await invoice(invoiceId);
  if (!i) return;
  const label = invoiceLabel(i);
  const lands = i.paid_date ? achArrivesBy(String(i.paid_date).slice(0, 10)) : null;
  const waiver =
    i.waiver_status !== "none"
      ? ""
      : waiverJobMissing(i).length
        ? "\n\nWe also need a lien waiver for it before it can be paid. We're still filling it in and will email you when it's ready to sign."
        : `\n\nWe still need the ${i.is_final ? "final " : ""}lien waiver for it before it can be paid. It's already filled in: open your portal and sign it (takes a minute).`;
  const extra = i.extra_denied_amount
    ? `\n\nThe extra work (${money(i.extra_denied_amount)}) wasn't approved: ${i.extra_denied_reason}\nYou billed ${money(Number(i.amount) + Number(i.extra_denied_amount))}, so this invoice is now ${money(i.amount)}.`
    : Number(i.extra_amount) > 0
      ? `\n\nThat includes ${money(i.extra_amount)} of extra work. It's a change order on your contract now.`
      : "";
  const msg =
    i.status === "approved"
      ? { subject: `Approved: ${label}`, body: `Your ${label} was approved and is lined up for payment.${extra}${waiver}` }
      : i.status === "paid"
        ? {
            subject: `Paid: ${label}`,
            body:
              (i.paid_method === "ach"
                ? `Your ${label} was paid by direct deposit (ACH)${i.paid_date ? ` on ${day(i.paid_date)}` : ""}. It should be in your bank${lands ? ` by ${day(lands)}` : " in 3 to 5 business days"}.`
                : `Your ${label} was paid${i.paid_date ? ` on ${day(i.paid_date)}` : ""}${i.paid_ref ? ` (${i.paid_ref})` : ""}.`) +
              `\n\nNothing to sign yet. Once the money has cleared your bank, sign the unconditional lien waiver in your portal. It's already filled in. Your next payment waits until it's signed.`,
          }
        : i.status === "rejected"
          ? { subject: `Sent back: ${label}`, body: `Your ${label} was sent back${i.reject_reason ? ` with this note: ${i.reject_reason}` : ""}.\n\nPlease fix it and send it again from your portal.` }
          : null;
  if (!msg) return;
  await emailSub(
    { kind: `invoice_${i.status}`, subId: i.sub_id, projectId: i.project_id, ...msg, linkPath: "/sub", // Paid again after a payment came back is new news.
      dedupeKey: `invoice_${i.status}:${i.id}${i.payment_returns ? `:${i.payment_returns}` : ""}` },
    origin,
  );
}

/** Yes or no to extra work the sub asked about before billing it. */
export async function emailExtraAnswer(requestId: string, origin?: string) {
  const [r] = await q<{ sub_id: string; project_id: string; subcontract_id: string; amount: number; reason: string; status: string; answer_note: string | null; title: string; job: string; contract: number }>(
    `select r.sub_id, r.project_id, r.subcontract_id, r.amount, r.reason, r.status, r.answer_note, c.title, c.amount as contract, p.name as job
       from public.sub_extra_requests r join public.subcontracts c on c.id = r.subcontract_id join public.projects p on p.id = r.project_id
      where r.id = $1 and r.status in ('approved', 'denied')`,
    [requestId],
  );
  if (!r) return;
  const yes = r.status === "approved";
  await emailSub(
    {
      kind: `extra_${r.status}`,
      subId: r.sub_id,
      projectId: r.project_id,
      subject: `${yes ? "Approved" : "Not approved"}: ${money(r.amount)} of extra work for ${r.title} at ${r.job}`,
      body: yes
        ? `Your extra work was approved: ${r.reason} (${money(r.amount)}).\n\nYour contract is now ${money(r.contract)}. Bill it on an invoice like the rest of your work.`
        : `Your extra work wasn't approved: ${r.reason} (${money(r.amount)}).\n\nReason: ${r.answer_note}\n\nYour contract stays at ${money(r.contract)}.`,
      linkPath: `/sub/contracts/${r.subcontract_id}`,
      dedupeKey: `extra_${r.status}:${requestId}`,
    },
    origin,
  );
}

/** Warranty repairs given to a sub: one email for the list, however many there are. */
export async function emailWarrantyRepairs(ids: string[], origin?: string): Promise<string> {
  const rows = await q<{ title: string; location: string | null; due_date: string | null; sub_id: string; project_id: string; job: string; address: string | null }>(
    `select t.title, t.location, t.due_date::text as due_date, t.assigned_sub_id as sub_id, t.project_id, p.name as job, p.address
       from public.todos t join public.projects p on p.id = t.project_id
      where t.id = any($1::uuid[]) and t.kind = 'warranty' and t.done_at is null and t.assigned_sub_id is not null
      order by t.created_at, t.id`,
    [ids],
  );
  if (!rows.length) return "skipped";
  const [r] = rows;
  const many = rows.length > 1;
  const sent = await emailSub(
    {
      kind: "warranty",
      subId: r.sub_id,
      projectId: r.project_id,
      subject: `Warranty repair${many ? "s" : ""} at ${r.job}`,
      body: [
        `${many ? "These came" : "This came"} up at ${r.job}${r.address ? `, ${r.address}` : ""}, and ${many ? "they look" : "it looks"} like your work:`,
        "",
        ...rows.map((x) => `- ${x.title}${x.location ? ` (${x.location})` : ""}${x.due_date ? `, please fix by ${day(x.due_date)}` : ""}`),
        "",
        `Please set up a time with us to fix ${many ? "them" : "it"}. When ${many ? "each one is" : "it's"} fixed, press Done in your portal.`,
      ].join("\n"),
      linkPath: "/sub",
    },
    origin,
  );
  return sent.status;
}

/**
 * The daily round: bid-due reminders (3 days and 1 day out) for subs who
 * haven't bid or declined, paperwork that expires in 30 days or has expired,
 * waivers to sign after a payment clears, and Waiting on items due or late.
 * Safe to run as often as you like: each reminder goes once. Sends nothing
 * unless "Send reminder emails" is on in Settings (off by default).
 */
export async function runDailyChecks(origin?: string) {
  const [settings] = await q<{ reminder_emails: boolean }>("select reminder_emails from public.company_settings limit 1");
  if (!settings?.reminder_emails) return { reminders: 0, paperwork: 0, waiting: 0 };
  const from = await company();
  const due = await q<Invite>(
    `${inviteSql}
       and s.bid_due is not null and (s.bid_due - current_date) in (1, 3)
       and coalesce(i.response, '') <> 'wont_bid'
       and not exists (select 1 from public.sub_bids b where b.scope_id = i.scope_id and b.sub_id = i.sub_id)`,
  );
  for (const i of due) {
    await emailSub(
      {
        kind: "bid_due",
        subId: i.sub_id,
        projectId: i.project_id,
        subject: `Bid due ${Number(i.days) === 1 ? "tomorrow" : `in ${i.days} days`}: ${i.title} at ${i.job}`,
        body: inviteBody(i, from, `Just a reminder: bids for ${i.title} are due ${day(i.bid_due)}. We don't have yours yet.`),
        linkPath: `/sub/scopes/${i.scope_id}`,
        dedupeKey: `bid_due:${i.scope_id}:${i.sub_id}:${i.days}`,
      },
      origin,
    );
  }

  // Paperwork, only for subs with work: an open bid or a contract.
  const papers = await q<{ id: string; what: string; ends: string; expired: boolean }>(
    `select s.id, x.what, x.ends, x.ends < current_date as expired
       from public.subs s
       cross join lateral (values ('liability insurance', s.insurance_expires),
                                  ('workers comp', case when s.workers_comp_exempt then null else s.workers_comp_expires end)) as x(what, ends)
      where x.ends is not null and x.ends <= current_date + 30 and x.ends >= current_date - 1
        and (exists (select 1 from public.subcontracts c where c.sub_id = s.id)
             or exists (select 1 from public.scope_invites i join public.scopes sc on sc.id = i.scope_id where i.sub_id = s.id and sc.status = 'bidding'))`,
  );
  for (const p of papers) {
    await emailSub(
      {
        kind: p.expired ? "paperwork_expired" : "paperwork_expiring",
        subId: p.id,
        subject: p.expired ? `Your ${p.what} on file has expired` : `Your ${p.what} expires ${day(p.ends)}`,
        body: p.expired
          ? `The ${p.what} we have on file ended ${day(p.ends)}. Invoices can't be paid until we have the new one. Please upload your new certificate in your portal.`
          : `The ${p.what} we have on file ends ${day(p.ends)}. When it renews, please upload the new certificate in your portal so your payments don't stop.`,
        linkPath: "/sub/paperwork",
        dedupeKey: `${p.expired ? "paper_expired" : "paper_30"}:${p.id}:${p.what}:${String(p.ends).slice(0, 10)}`,
      },
      origin,
    );
  }
  // The money should have cleared by now: one reminder per payment to sign the unconditional waiver.
  const paid = await q<{ sub_id: string; project_id: string; paid_date: string; bills: number; total: number; returns: number }>(
    `select sub_id, min(project_id::text) as project_id, to_char(paid_date, 'YYYY-MM-DD') as paid_date, count(*)::int as bills, sum(amount - retainage_held) as total, max(payment_returns) as returns
       from public.sub_invoices
      where status = 'paid' and waiver_status <> 'unconditional' and paid_date >= current_date - 30
      group by sub_id, sub_invoices.paid_date`,
  );
  const cleared = paid.filter((p) => achArrivesBy(p.paid_date) <= todayLocal());
  for (const p of cleared) {
    await emailSub(
      {
        kind: "waiver_due",
        subId: p.sub_id,
        projectId: p.project_id,
        subject: `Did our ${money(p.total)} payment clear? Please sign the lien waiver`,
        body: `We paid you ${money(p.total)} on ${day(p.paid_date)}. If it has cleared your bank, please sign the unconditional lien waiver${p.bills === 1 ? "" : "s"} in your portal so your next payment isn't held up.\n\nIf it hasn't cleared, don't sign. Tell us instead.`,
        linkPath: "/sub/money#waivers",
        dedupeKey: `waiver_due:${p.sub_id}:${p.paid_date}:${p.returns}`,
      },
      origin,
    );
  }
  // "Waiting on" items: due-tomorrow and late emails to each item's owner.
  let waiting = 0;
  try {
    const { runWaitingReminders } = await import("./waiting");
    const { publicUrl } = await import("./notify");
    waiting = (await runWaitingReminders(publicUrl(origin))).sent;
  } catch (e) {
    console.error("[mail] waiting-on reminders failed:", e);
  }
  return { reminders: due.length, paperwork: papers.length, waiting };
}

let lastRun = 0;
/** Run the daily round at most once an hour, in the background. */
export function runDailyChecksSoon() {
  if (process.env.PM_LOCAL !== "1" || Date.now() - lastRun < 60 * 60 * 1000) return;
  lastRun = Date.now();
  runDailyChecks().catch((e) => console.error("[mail] daily checks failed:", e));
}
