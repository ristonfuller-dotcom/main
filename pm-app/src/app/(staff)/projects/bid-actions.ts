"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { attachBidDoc, attachToBid, MAX_PLAN_BYTES, pickedFile, pickedFiles } from "@/lib/files";
import { TRADES, tradeMatches } from "@/lib/trades";
import { cleanLines, startingScope, writeScopeText } from "@/lib/scope-start";
import { loadEarlierPackages, syncInvites, syncLines } from "@/lib/bid-package";
import { emailInvites } from "@/lib/sub-emails";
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

/** Add several trade packages at once. Each starts from the last scope written for that trade, if there is one. */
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
    ...custom.map((c) => ({ trade: c, title: c })),
  ];
  const earlier = await loadEarlierPackages(supabase, projectId);
  let invited = 0;
  let remembered = 0;
  const made: string[] = [];
  if (sendNow) await supabase.from("projects").update({ status: "bidding" }).eq("id", projectId).eq("status", "lead");
  for (const t of rows) {
    const start = startingScope(t.trade, earlier);
    if (start.from) remembered++;
    const { data, error } = await supabase
      .from("scopes")
      .insert({
        project_id: projectId,
        title: t.title,
        trade: t.trade,
        description: writeScopeText("", start.provided),
        bid_due: text(fd, "bid_due"),
        status: sendNow ? "bidding" : "draft",
      })
      .select("id")
      .single();
    if (error || !data) go(bidsPath(projectId), { error: error?.message ?? "Could not add a package." });
    made.push((data as { id: string }).id);
    const lineErr = await syncLines(supabase, (data as { id: string }).id, start.lines, start.alternates);
    if (lineErr) go(bidsPath(projectId), { error: lineErr });
    if (invite) invited += await inviteByTrade(supabase, (data as { id: string }).id, t.trade);
  }
  if (sendNow) await emailInvites(made, { origin: await requestOrigin() });
  if (sendNow) go(bidsPath(projectId), { ok: `Added ${rows.length} package${rows.length === 1 ? "" : "s"} and sent them out for bids.` });
  const said = [
    `Added ${rows.length} trade${rows.length === 1 ? "" : "s"}.`,
    remembered ? `${remembered === rows.length ? (rows.length === 1 ? "It starts" : "They start") : `${remembered} start${remembered === 1 ? "s" : ""}`} from the scope you last used.` : "",
    invite ? `Lined up ${invited} sub${invited === 1 ? "" : "s"}.` : "",
    "Nothing is sent yet.",
  ];
  go(rows.length === 1 ? `${bidsPath(projectId)}/${made[0]}` : `${bidsPath(projectId)}/send`, { ok: said.filter(Boolean).join(" ") });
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
  // A package pulled back to draft went out before: note who already has it, so only a ticked "email again" reaches them twice.
  const { data: before } = await supabase.from("scope_invites").select("scope_id, sub_id").in("scope_id", ids).not("sent_at", "is", null);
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
  if (!n) go(bidsPath(projectId), { ok: "Those were already sent, so nothing went out twice." });
  const origin = await requestOrigin();
  const mail = await emailInvites((sent ?? []).map((r) => r.id as string), { origin });
  for (const { id } of sent ?? []) {
    if (fd.get(`again_${id}`) !== "on") continue;
    const had = (before ?? []).filter((b) => b.scope_id === id).map((b) => b.sub_id as string);
    if (had.length) mail.sent += (await emailInvites([id as string], { subIds: had, resend: "updated", origin })).sent;
  }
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

/** Plans and specs: for the whole job, or one package. */
export async function uploadBidDocs(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const scopeId = text(fd, "scope_id");
  // From a package, files still go to the whole job unless they're ticked as only for this trade.
  const only = scopeId && fd.get("only_this") === "on" ? scopeId : null;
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
    for (const f of files) await attachBidDoc(supabase, f, projectId, only);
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
      { scope_id: scopeId, sub_id: subId, amount, notes: text(fd, "notes"), exclusions: text(fd, "exclusions"), status: "submitted" },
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

/** Save a package: its name, due date and scope, and (on a draft) who gets it. Nothing is sent. */
export async function savePackage(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const scopeId = text(fd, "scope_id")!;
  const path = `${bidsPath(projectId)}/${scopeId}`;
  const title = text(fd, "title");
  if (!title) go(path, { error: "Give the package a name." });
  let fileErr: string | null = null;
  const supabase = await createClient();
  const { data: now } = await supabase.from("scopes").select("status").eq("id", scopeId).eq("project_id", projectId).maybeSingle();
  if (!now) go(bidsPath(projectId), { error: "That package isn't on this job anymore." });
  if (!["draft", "bidding"].includes(now!.status as string)) go(path, { error: "This one is awarded, so its scope is locked. Change the contract instead." });
  // Plans picked on a draft go in with any of its buttons.
  let files: File[] = [];
  try {
    files = pickedFiles(fd, "files", MAX_PLAN_BYTES);
  } catch (e) {
    fileErr = (e as Error).message;
  }
  const list = (k: string) => cleanLines(fd.getAll(k).map(String));
  const { error } = await supabase
    .from("scopes")
    .update({
      title,
      trade: text(fd, "trade"),
      bid_due: text(fd, "bid_due"),
      budget_line_id: text(fd, "budget_line_id"),
      description: writeScopeText(text(fd, "notes") ?? "", list("provided")),
    })
    .eq("id", scopeId);
  if (error) go(path, { error: error.message });
  const lines = list("lines");
  const lineErr = await syncLines(supabase, scopeId, lines, list("alternates"));
  if (lineErr) go(path, { error: lineErr });
  if (now!.status === "draft" && fd.get("with_invites") === "1") {
    const { error: invErr } = await syncInvites(supabase, scopeId, fd.getAll("sub_ids").map(String));
    if (invErr) go(path, { error: invErr });
  }
  try {
    for (const f of files) await attachBidDoc(supabase, f, projectId, fd.get("only_this") === "on" ? scopeId : null);
  } catch (e) {
    fileErr = (e as Error).message;
  }
  const gone = text(fd, "remove_doc");
  if (gone) {
    const { error: e } = await supabase.from("documents").delete().eq("id", gone).eq("scope_id", scopeId).eq("doc_kind", "bid_doc");
    fileErr ??= e?.message ?? null;
  }
  if (fileErr) go(path, { error: `The scope is saved, but not the file: ${fileErr}` });
  revalidatePath(path);
  if (fd.get("next") === "stay" && !files.length) go(path, { error: "Pick the files to upload." });
  if (fd.get("next") === "send") go(`${bidsPath(projectId)}/send`, { ok: `${title} is saved. Nothing is sent yet.` });
  go(path, { ok: now!.status === "bidding" ? "Saved. Subs see the new scope in their portal now. They aren't emailed about it." : `Saved${files.length ? `, with ${files.length} new file${files.length === 1 ? "" : "s"}` : ""}. Nothing is sent yet.` });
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
