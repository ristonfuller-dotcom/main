"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { attachBidDoc, attachToBid, MAX_PLAN_BYTES, pickedFile, pickedFiles } from "@/lib/files";
import { TRADES, checklistFor, tradeMatches } from "@/lib/trades";
import { emailBidChanges, emailInvites } from "@/lib/sub-emails";
import { movesPrice } from "@/lib/bid-changes";
import { pendingBidChanges } from "@/lib/bid-changes-load";
import { requestOrigin } from "@/lib/origin";

type DB = Awaited<ReturnType<typeof createClient>>;

const go = (path: string, msg?: { error?: string; ok?: string }): never => {
  revalidatePath(path);
  const q = msg?.error ? `?error=${encodeURIComponent(msg.error)}` : msg?.ok ? `?ok=${encodeURIComponent(msg.ok)}` : "";
  redirect(`${path}${q}`);
};
const bidsPath = (projectId: string) => `/projects/${projectId}/scopes`;

async function inviteByTrade(supabase: DB, scopeId: string, trade: string | null) {
  if (!trade) return 0;
  const { data: subs } = await supabase.from("subs").select("id, trade");
  const ids = (subs ?? []).filter((s) => tradeMatches(s.trade as string | null, trade)).map((s) => s.id as string);
  if (!ids.length) return 0;
  const { error } = await supabase.from("scope_invites").upsert(ids.map((sub_id) => ({ scope_id: scopeId, sub_id })), { onConflict: "scope_id,sub_id" });
  if (error) throw new Error(error.message);
  return ids.length;
}

/** Start a new package with the usual checklist for its trade. */
async function addChecklist(supabase: DB, scopeId: string, trade: string | null) {
  const labels = checklistFor(trade);
  await supabase.from("scope_items").insert(labels.map((label, i) => ({ scope_id: scopeId, label, sort: i })));
}

/** Add several trade packages at once from the common list. */
export async function addPackages(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const picked = new Set(fd.getAll("trades").map(String));
  const custom = (text(fd, "custom") ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!picked.size && !custom.length) go(bidsPath(projectId), { error: "Tick at least one trade, or type one in." });
  const supabase = await createClient();
  const sendNow = fd.get("send_now") === "on";
  const invite = fd.get("invite_matching") === "on";
  const rows = [
    ...TRADES.filter((t) => picked.has(t.trade)),
    ...custom.map((c) => ({ trade: c, title: c, description: "" })),
  ];
  let invited = 0;
  const made: string[] = [];
  if (sendNow) await supabase.from("projects").update({ status: "bidding" }).eq("id", projectId).eq("status", "lead");
  for (const t of rows) {
    const { data, error } = await supabase
      .from("scopes")
      .insert({
        project_id: projectId,
        title: t.title,
        trade: t.trade,
        description: t.description || null,
        bid_due: text(fd, "bid_due"),
        status: "draft",
      })
      .select("id")
      .single();
    if (error || !data) go(bidsPath(projectId), { error: error?.message ?? "Could not add a package." });
    made.push((data as { id: string }).id);
    await addChecklist(supabase, (data as { id: string }).id, t.trade);
    if (invite) invited += await inviteByTrade(supabase, (data as { id: string }).id, t.trade);
  }
  // Out only once each one is complete, so the checklist isn't taken for a later change.
  if (sendNow) {
    const { error } = await supabase.from("scopes").update({ status: "bidding" }).in("id", made);
    if (error) go(bidsPath(projectId), { error: error.message });
  }
  if (sendNow) await emailInvites(made, { origin: await requestOrigin() });
  go(bidsPath(projectId), {
    ok: sendNow
      ? `Added ${rows.length} package${rows.length === 1 ? "" : "s"} and sent them out for bids.`
      : `Added ${rows.length} draft${rows.length === 1 ? "" : "s"}${invite ? ` and lined up ${invited} sub${invited === 1 ? "" : "s"} by trade` : ""}. Nothing is sent yet. Open each one to fill it out, then press Review and send.`,
  });
}

/** Copy the packages (names, trades, what's included, invited subs) from another job. */
export async function copyPackages(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const from = text(fd, "from_project_id");
  if (!from || from === projectId) go(bidsPath(projectId), { error: "Pick the job to copy from." });
  const supabase = await createClient();
  const [{ data: source }, { data: mine }] = await Promise.all([
    supabase.from("scopes").select("id, title, trade, description").eq("project_id", from!).order("created_at"),
    supabase.from("scopes").select("title").eq("project_id", projectId),
  ]);
  const have = new Set((mine ?? []).map((s) => (s.title as string).toLowerCase()));
  const todo = (source ?? []).filter((s) => !have.has((s.title as string).toLowerCase()));
  for (const s of todo) {
    const { data, error } = await supabase
      .from("scopes")
      .insert({ project_id: projectId, title: s.title, trade: s.trade, description: s.description, bid_due: text(fd, "bid_due"), status: "draft" })
      .select("id")
      .single();
    if (error || !data) go(bidsPath(projectId), { error: error?.message ?? "Could not copy." });
    const { data: items } = await supabase.from("scope_items").select("label, is_alternate, sort").eq("scope_id", s.id as string);
    if (items?.length) {
      await supabase.from("scope_items").insert(items.map((i) => ({ ...i, scope_id: (data as { id: string }).id })));
    }
    const { data: inv } = await supabase.from("scope_invites").select("sub_id").eq("scope_id", s.id as string);
    if (inv?.length) {
      await supabase.from("scope_invites").insert(inv.map((i) => ({ scope_id: (data as { id: string }).id, sub_id: i.sub_id })));
    }
  }
  go(bidsPath(projectId), { ok: todo.length ? `Copied ${todo.length} package${todo.length === 1 ? "" : "s"} with their invited subs. They're drafts: check them, then send.` : "Nothing new to copy." });
}

/** Send the draft packages ticked on the Review and send page. Nothing else goes out. */
export async function sendAllPackages(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const ids = fd.getAll("scope_ids").map(String).filter(Boolean);
  if (!ids.length) go(`${bidsPath(projectId)}/send`, { error: "Tick the packages to send." });
  if (fd.get("confirm") !== "on") go(`${bidsPath(projectId)}/send`, { error: "Tick the box to confirm you checked them." });
  const supabase = await createClient();
  const { data: sent, error } = await supabase
    .from("scopes")
    .update({ status: "bidding" })
    .eq("project_id", projectId)
    .eq("status", "draft")
    .in("id", ids)
    .select("id");
  // A job still in planning is now getting bids.
  if (!error) await supabase.from("projects").update({ status: "bidding" }).eq("id", projectId).eq("status", "lead");
  const n = (sent ?? []).length;
  if (error) go(bidsPath(projectId), { error: error.message });
  const mail = await emailInvites((sent ?? []).map((r) => r.id as string), { origin: await requestOrigin() });
  go(bidsPath(projectId), {
    ok: `Sent ${n} package${n === 1 ? "" : "s"}. The invited subs can see them and the plans in their portal now.${mail.sent ? ` Emailed ${mail.sent} invite${mail.sent === 1 ? "" : "s"}.` : mail.logged ? " Invite emails start once the app is online (see Settings > Emails)." : ""}`,
  });
}

/** Invite every sub whose trade matches the package. */
export async function inviteTrade(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const scopeId = text(fd, "id")!;
  const supabase = await createClient();
  const { data: s } = await supabase.from("scopes").select("trade, title").eq("id", scopeId).maybeSingle();
  const n = await inviteByTrade(supabase, scopeId, (s?.trade as string | null) ?? (s?.title as string | null) ?? null);
  if (n) await emailInvites([scopeId], { origin: await requestOrigin() });
  go(`${bidsPath(projectId)}/${scopeId}`, n ? { ok: `Invited ${n} sub${n === 1 ? "" : "s"}.` } : { error: "No subs have that trade yet. Set each sub's trade on the Subs page." });
}

/** Plans, specs and scope sheets: for the whole job, or one package. */
export async function uploadBidDocs(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const scopeId = text(fd, "scope_id");
  const back = scopeId ? `${bidsPath(projectId)}/${scopeId}` : bidsPath(projectId);
  let files: File[] = [];
  try {
    files = pickedFiles(fd, "files", MAX_PLAN_BYTES);
  } catch (e) {
    go(back, { error: (e as Error).message });
  }
  if (!files.length) go(back, { error: "Pick the files to upload." });
  const supabase = await createClient();
  try {
    for (const f of files) await attachBidDoc(supabase, f, projectId, scopeId);
  } catch (e) {
    go(back, { error: (e as Error).message });
  }
  go(back, { ok: `Uploaded ${files.length} file${files.length === 1 ? "" : "s"}.` });
}

export async function deleteBidDoc(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const scopeId = text(fd, "scope_id");
  const supabase = await createClient();
  const { error } = await supabase.from("documents").delete().eq("id", text(fd, "doc_id")!).eq("doc_kind", "bid_doc");
  go(scopeId ? `${bidsPath(projectId)}/${scopeId}` : bidsPath(projectId), error ? { error: error.message } : undefined);
}

/** A bid that came by phone or email, with the sub's PDF if there is one. */
export async function enterBidWithFile(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const scopeId = text(fd, "id")!;
  const subId = text(fd, "sub_id");
  const path = `${bidsPath(projectId)}/${scopeId}`;
  if (!subId) go(path, { error: "Pick the sub." });
  const amount = Number(String(fd.get("amount") ?? "").replace(/[$,\s]/g, ""));
  if (!Number.isFinite(amount) || amount < 0) go(path, { error: "Enter the price." });
  let file: File | null = null;
  try {
    file = pickedFile(fd, "file");
  } catch (e) {
    go(path, { error: (e as Error).message });
  }
  const supabase = await createClient();
  const { error: invErr } = await supabase.from("scope_invites").upsert({ scope_id: scopeId, sub_id: subId }, { onConflict: "scope_id,sub_id" });
  if (invErr) go(path, { error: invErr.message });
  const { error } = await supabase
    .from("sub_bids")
    .upsert(
      {
        scope_id: scopeId,
        sub_id: subId,
        amount,
        notes: text(fd, "notes"),
        exclusions: text(fd, "exclusions"),
        status: "submitted",
        // Which notice the price is based on. Unticked means from before the change.
        change_no: fd.get("new_plans") === "on" ? Number(text(fd, "change_no")) || 0 : 0,
        confirmed_at: null,
      },
      { onConflict: "scope_id,sub_id" },
    );
  if (error) go(path, { error: error.message });
  if (file) {
    const { data: bid } = await supabase.from("sub_bids").select("id").eq("scope_id", scopeId).eq("sub_id", subId!).maybeSingle();
    try {
      if (bid) await attachToBid(supabase, file, projectId, bid.id as string);
    } catch (e) {
      go(path, { error: `Bid saved, but the PDF didn't upload: ${(e as Error).message}` });
    }
  }
  go(path);
}

/**
 * Save the package's checklist: one item per line, alternates separately.
 * Items whose wording is unchanged keep the answers subs already gave.
 */
export async function saveChecklist(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const scopeId = text(fd, "id")!;
  const path = `${bidsPath(projectId)}/${scopeId}`;
  const lines = (k: string) =>
    [...new Set(String(fd.get(k) ?? "").split(/\r?\n/).map((l) => l.replace(/^[-*•\s]+/, "").trim()).filter(Boolean))].slice(0, 60);
  const want = [...lines("items").map((label) => ({ label, is_alternate: false })), ...lines("alternates").map((label) => ({ label, is_alternate: true }))];
  const supabase = await createClient();
  const { data: have } = await supabase.from("scope_items").select("id, label, is_alternate").eq("scope_id", scopeId);
  const key = (l: { label: string; is_alternate: boolean }) => `${l.is_alternate ? 1 : 0}:${l.label.toLowerCase()}`;
  const keep = new Map((have ?? []).map((h) => [key(h as { label: string; is_alternate: boolean }), h.id as string]));
  const wanted = new Set(want.map(key));
  const drop = (have ?? []).filter((h) => !wanted.has(key(h as { label: string; is_alternate: boolean }))).map((h) => h.id as string);
  if (drop.length) {
    const { error } = await supabase.from("scope_items").delete().in("id", drop);
    if (error) go(path, { error: error.message });
  }
  for (const [i, w] of want.entries()) {
    const id = keep.get(key(w));
    const { error } = id
      ? await supabase.from("scope_items").update({ sort: i }).eq("id", id)
      : await supabase.from("scope_items").insert({ scope_id: scopeId, label: w.label, is_alternate: w.is_alternate, sort: i });
    if (error) go(path, { error: error.message });
  }
  go(path, { ok: want.length ? `Checklist saved (${want.length} item${want.length === 1 ? "" : "s"}).` : "Checklist cleared. Subs will just send a total." });
}

/** Email the package again: to one sub, or to everyone who hasn't bid or said no. */
export async function resendInvites(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const scopeId = text(fd, "id")!;
  const path = `${bidsPath(projectId)}/${scopeId}`;
  const one = text(fd, "sub_id");
  const supabase = await createClient();
  let subIds: string[];
  if (one) subIds = [one];
  else {
    const [{ data: inv }, { data: bids }] = await Promise.all([
      supabase.from("scope_invites").select("sub_id, response").eq("scope_id", scopeId),
      supabase.from("sub_bids").select("sub_id").eq("scope_id", scopeId),
    ]);
    const bid = new Set((bids ?? []).map((b) => b.sub_id as string));
    subIds = (inv ?? []).filter((i) => i.response !== "wont_bid" && !bid.has(i.sub_id as string)).map((i) => i.sub_id as string);
  }
  if (!subIds.length) go(path, { ok: "Everyone has bid or said no. Nobody to remind." });
  const r = await emailInvites([scopeId], { subIds, resend: true, origin: await requestOrigin() });
  go(path, r.sent
    ? { ok: `Emailed ${r.sent} sub${r.sent === 1 ? "" : "s"} again.` }
    : { error: r.logged ? "Not sent: emails start once the app is online. See Settings > Emails." : "That package isn't out for bids." });
}

/** Tell every bidder on the ticked packages what changed: one notice per package, one email per sub. */
export async function sendBidChanges(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const path = `${bidsPath(projectId)}/changes`;
  const ids = new Set(fd.getAll("scope_ids").map(String));
  if (!ids.size) go(path, { error: "Tick the packages to tell bidders about." });
  const supabase = await createClient();
  const pending = (await pendingBidChanges(supabase, projectId)).filter((p) => ids.has(p.scopeId));
  if (!pending.length) go(path, { error: "Those changes were already sent." });
  const sent: string[] = [];
  const failed: string[] = [];
  for (const p of pending) {
    const { data, error } = await supabase.rpc("send_bid_change", {
      p_scope_id: p.scopeId,
      p_expected: Number(fd.get(`no_${p.scopeId}`) ?? -1),
      p_told: p.now,
      p_items: p.items,
      p_reprice: movesPrice(p.items),
      p_note: text(fd, "note"),
    });
    if (error || !data) failed.push(`${p.title}: ${error?.message ?? "couldn't send"}`);
    else sent.push(data as string);
  }
  const mail = await emailBidChanges(sent, await requestOrigin());
  if (failed.length) go(path, { error: `${sent.length ? `Sent ${sent.length}, but not all. ` : ""}${failed.join(" ")}` });
  const back = pending.length === 1 ? `${bidsPath(projectId)}/${pending[0].scopeId}` : bidsPath(projectId);
  go(back, {
    ok: `The change is in the portal for ${mail.subs} bidder${mail.subs === 1 ? "" : "s"}. ${mail.sent === mail.subs ? `Emailed ${mail.sent === 1 ? "them" : `all ${mail.sent}`}.` : `Emailed ${mail.sent} of ${mail.subs}. See Settings > Emails for the rest.`}`,
  });
}

/** A typo fix or anything else bidders don't need to hear about. */
export async function skipBidChange(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const path = `${bidsPath(projectId)}/changes`;
  let told: unknown = null;
  try {
    told = JSON.parse(String(fd.get("told") ?? ""));
  } catch {
    go(path, { error: "Couldn't read that. Try again." });
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("skip_bid_change", { p_scope_id: text(fd, "id")!, p_told: told });
  go(path, error ? { error: error.message } : undefined);
}

/** The sub said by phone or email that their price still stands after the change. */
export async function bidStillStands(fd: FormData) {
  await requireStaff();
  const path = `${bidsPath(text(fd, "project_id")!)}/${text(fd, "id")!}`;
  const supabase = await createClient();
  const { error } = await supabase
    .from("sub_bids")
    .update({ change_no: Number(text(fd, "change_no")) || 0, confirmed_at: new Date().toISOString() })
    .eq("id", text(fd, "bid_id")!)
    .eq("scope_id", text(fd, "id")!)
    .eq("status", "submitted");
  go(path, error ? { error: error.message } : { ok: "Marked: their price is good on the new plans." });
}
