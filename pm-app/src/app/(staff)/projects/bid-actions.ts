"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/lib/auth";
import { text } from "@/lib/form";
import { createClient } from "@/lib/supabase/server";
import { attachBidDoc, attachToBid, MAX_PLAN_BYTES, pickedFile, pickedFiles } from "@/lib/files";
import { TRADES, tradeMatches } from "@/lib/trades";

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
        status: sendNow ? "bidding" : "draft",
      })
      .select("id")
      .single();
    if (error || !data) go(bidsPath(projectId), { error: error?.message ?? "Could not add a package." });
    if (invite) invited += await inviteByTrade(supabase, (data as { id: string }).id, t.trade);
  }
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
  go(bidsPath(projectId), error ? { error: error.message } : { ok: `Sent ${n} package${n === 1 ? "" : "s"}. The invited subs can see them and the plans in their portal now.` });
}

/** Invite every sub whose trade matches the package. */
export async function inviteTrade(fd: FormData) {
  await requireStaff();
  const projectId = text(fd, "project_id")!;
  const scopeId = text(fd, "id")!;
  const supabase = await createClient();
  const { data: s } = await supabase.from("scopes").select("trade, title").eq("id", scopeId).maybeSingle();
  const n = await inviteByTrade(supabase, scopeId, (s?.trade as string | null) ?? (s?.title as string | null) ?? null);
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
