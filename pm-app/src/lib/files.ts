// Stores uploaded files (sub invoice PDFs). Local mode keeps them in
// .local-data/files; otherwise the private Supabase Storage bucket "documents".
import "server-only";
import { randomUUID } from "crypto";
import { createClient, isLocalMode } from "./supabase/server";
import { waiverHref, waiverName, type LienWaiver } from "./waivers";

type DB = Awaited<ReturnType<typeof createClient>>;

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
/** Plan sets are big. */
export const MAX_PLAN_BYTES = 95 * 1024 * 1024;
const ALLOWED = new Set(["application/pdf", "image/jpeg", "image/png", "image/heic"]);

/** Every file picked in a multi-file input. */
export function pickedFiles(fd: FormData, key = "photos", max = MAX_UPLOAD_BYTES): File[] {
  return fd
    .getAll(key)
    .filter((f): f is File => f instanceof File && f.size > 0)
    .map((f) => checkFile(f, max));
}

function checkFile(f: File, max = MAX_UPLOAD_BYTES): File {
  if (f.size > max) throw new Error(`${f.name} is over ${Math.round(max / 1024 / 1024)} MB. Save a smaller copy and try again.`);
  if (!ALLOWED.has(f.type)) throw new Error("Attach a PDF or a photo (JPG, PNG or HEIC).");
  return f;
}

/** A file from a form, or null if none was picked. Throws a friendly message if it can't be stored. */
export function pickedFile(fd: FormData, key = "file"): File | null {
  const f = fd.get(key);
  if (!(f instanceof File) || f.size === 0) return null;
  return checkFile(f);
}

async function localPath(storagePath: string) {
  const path = await import("path");
  const { localDataDir } = await import("./local/db");
  const base = path.join(localDataDir(), "files");
  const full = path.join(base, storagePath);
  if (!full.startsWith(base + path.sep)) throw new Error("Bad file path");
  return full;
}

/** Saves the file and records it against a sub invoice. Row-level security decides who may. */
export async function attachToSubInvoice(supabase: DB, file: File, invoice: { id: string; project_id: string }, kind: "invoice" | "waiver" | "supplier_waiver" = "invoice") {
  return attachDocument(supabase, file, { project_id: invoice.project_id, sub_invoice_id: invoice.id, doc_kind: kind });
}

/** The photo or PDF behind a sub's request for extra work. */
export async function attachToExtraRequest(supabase: DB, file: File, request: { id: string; project_id: string }) {
  return attachDocument(supabase, file, { project_id: request.project_id, extra_request_id: request.id, doc_kind: "file" });
}

/** A sub's insurance certificate, separate workers comp certificate, or W-9 (not tied to a job). */
export async function attachToSub(supabase: DB, file: File, subId: string, kind: "insurance" | "workers_comp" | "w9") {
  return attachDocument(supabase, file, { project_id: null, sub_id: subId, doc_kind: kind });
}

/** Plans, specs or a scope sheet for bidding: on the whole job (scopeId null) or one package. Staff only. */
export async function attachBidDoc(supabase: DB, file: File, projectId: string, scopeId: string | null) {
  return attachDocument(supabase, file, { project_id: projectId, scope_id: scopeId ?? undefined, doc_kind: "bid_doc" });
}

/** A sub's own bid PDF (or one staff got by email). */
export async function attachToBid(supabase: DB, file: File, projectId: string, bidId: string) {
  return attachDocument(supabase, file, { project_id: projectId, sub_bid_id: bidId, doc_kind: "bid" });
}

/** A scan of a contract signed on paper. Staff only; the other side can open it. */
export async function attachContractScan(supabase: DB, file: File, link: { project_id: string; subcontract_id: string } | { project_id: string; owner_contract_id: string }) {
  return attachDocument(supabase, file, { ...link, doc_kind: "file" });
}

/** A photo of a piece of company equipment (staff only). */
export async function attachToEquipment(supabase: DB, file: File, equipmentId: string) {
  return attachDocument(supabase, file, { project_id: null, equipment_id: equipmentId, doc_kind: "photo" });
}

/** Saves a photo or file against a daily log (staff only). */
export async function attachToDailyLog(supabase: DB, file: File, log: { id: string; project_id: string }) {
  return attachDocument(supabase, file, { project_id: log.project_id, daily_log_id: log.id, doc_kind: "photo" });
}

/** A file staff share with the job's owner in the owner portal (plans, photos, reports). */
export async function attachOwnerFile(supabase: DB, file: File, projectId: string, updateId?: string) {
  const kind = file.type.startsWith("image/") ? "photo" : "file";
  return attachDocument(supabase, file, { project_id: projectId, doc_kind: kind, shared_with_client: true, ...(updateId ? { owner_update_id: updateId } : {}) });
}

const AUDIO = new Set(["audio/mpeg", "audio/mp3", "audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave", "audio/mp4", "audio/x-m4a", "audio/aac", "audio/ogg", "audio/webm"]);
const AUDIO_EXT = /\.(mp3|wav|m4a|aac|ogg|webm)$/i;

/** The greeting files (Settings > Jarvis greeting): the opening music, and Jarvis's recorded morning and good night voice. */
export const GREETING_KINDS = ["greeting_audio", "greeting_voice", "greeting_night"] as const;
export type GreetingKind = (typeof GREETING_KINDS)[number];
export const isGreetingKind = (k: unknown): k is GreetingKind => GREETING_KINDS.includes(k as GreetingKind);

export type GreetingFile = { id: string; file_name: string };

/** The newest company-level file of each greeting kind (null when none was uploaded). */
export async function greetingFiles(supabase: DB): Promise<Record<GreetingKind, GreetingFile | null>> {
  const { data } = await supabase
    .from("documents")
    .select("id, file_name, doc_kind")
    .in("doc_kind", [...GREETING_KINDS])
    .is("project_id", null)
    .is("sub_invoice_id", null)
    .order("created_at", { ascending: false });
  const rows = (data ?? []) as (GreetingFile & { doc_kind: string })[];
  const pick = (k: GreetingKind) => {
    const r = rows.find((d) => d.doc_kind === k);
    return r ? { id: r.id, file_name: r.file_name } : null;
  };
  return { greeting_audio: pick("greeting_audio"), greeting_voice: pick("greeting_voice"), greeting_night: pick("greeting_night") };
}

/** The owner's own greeting sound (Settings > Jarvis greeting). MP3, WAV, M4A or OGG, up to 15 MB. */
export async function attachGreetingAudio(supabase: DB, fd: FormData, kind: GreetingKind, key = "audio") {
  const f = fd.get(key);
  if (!(f instanceof File) || f.size === 0) throw new Error("Pick a sound file first.");
  if (f.size > MAX_UPLOAD_BYTES) throw new Error(`That file is over ${MAX_UPLOAD_BYTES / 1024 / 1024} MB. Save a shorter or smaller copy and try again.`);
  if (!AUDIO.has(f.type) && !AUDIO_EXT.test(f.name)) throw new Error("Pick a sound file: MP3, WAV, M4A or OGG.");
  const typed = AUDIO.has(f.type) ? f : new File([f], f.name, { type: /\.wav$/i.test(f.name) ? "audio/wav" : /\.m4a$/i.test(f.name) ? "audio/mp4" : "audio/mpeg" });
  return attachDocument(supabase, typed, { project_id: null, doc_kind: kind });
}

async function attachDocument(
  supabase: DB,
  file: File,
  link: { project_id: string | null; sub_invoice_id?: string; daily_log_id?: string; sub_id?: string; scope_id?: string; sub_bid_id?: string; equipment_id?: string; extra_request_id?: string; subcontract_id?: string; owner_contract_id?: string; doc_kind: string; shared_with_client?: boolean },
) {
  const safe = file.name.replace(/[^\w.\- ]+/g, "_").slice(-80) || "invoice.pdf";
  const folder =
    link.project_id ?? (link.equipment_id ? `equipment/${link.equipment_id}` : isGreetingKind(link.doc_kind) ? "company/greeting" : `subs/${link.sub_id}`);
  const storagePath = `${folder}/${randomUUID()}-${safe}`;
  const bytes = Buffer.from(await file.arrayBuffer());

  if (isLocalMode()) {
    const fs = await import("fs/promises");
    const path = await import("path");
    const full = await localPath(storagePath);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, bytes);
  } else {
    const { error } = await supabase.storage.from("documents").upload(storagePath, bytes, { contentType: file.type });
    if (error) throw new Error(error.message);
  }

  const { data: me } = await supabase.auth.getUser();
  const { error } = await supabase.from("documents").insert({
    ...link,
    file_name: file.name || safe,
    content_type: file.type,
    size_bytes: file.size,
    storage_path: storagePath,
    uploaded_by: me.user?.id ?? null,
  });
  if (error) {
    // The row was refused, so nothing points at the file: delete it rather than leave it stranded.
    await removeStoredFiles(supabase, [storagePath]).catch(() => {});
    throw new Error(error.message);
  }
}

export async function readStoredFile(supabase: DB, storagePath: string): Promise<Buffer> {
  if (isLocalMode()) {
    const fs = await import("fs/promises");
    return fs.readFile(await localPath(storagePath));
  }
  const { data, error } = await supabase.storage.from("documents").download(storagePath);
  if (error || !data) throw new Error(error?.message ?? "File not found");
  return Buffer.from(await data.arrayBuffer());
}

/** A stored file to send on somewhere, without loading a big plan set into memory (local mode reads it from disk as it goes). */
export async function storedFileBlob(supabase: DB, storagePath: string, name: string, type: string): Promise<File> {
  if (isLocalMode()) {
    const fs = await import("fs");
    return new File([await fs.openAsBlob(await localPath(storagePath), { type })], name, { type });
  }
  return new File([new Uint8Array(await readStoredFile(supabase, storagePath))], name, { type });
}

/** Deletes stored files. Tries every one; throws afterwards if any couldn't be deleted. Already gone is fine. */
export async function removeStoredFiles(supabase: DB, storagePaths: string[]): Promise<void> {
  if (!storagePaths.length) return;
  if (isLocalMode()) {
    const fs = await import("fs/promises");
    const failed: string[] = [];
    for (const p of storagePaths) {
      try {
        await fs.rm(await localPath(p), { force: true });
      } catch {
        failed.push(p);
      }
    }
    if (failed.length) throw new Error(`Couldn't delete ${failed.length === 1 ? "a stored file" : `${failed.length} stored files`}.`);
    return;
  }
  const { error } = await supabase.storage.from("documents").remove(storagePaths);
  if (error) throw new Error(error.message);
}

/** href is set for things that aren't uploaded files, like a waiver signed in the portal. */
export type DocLink = { id: string; file_name: string; sub_invoice_id: string | null; doc_kind?: string; href?: string; note?: string | null };

/** File links for a set of sub invoices, grouped by invoice. */
export async function docsForInvoices(supabase: DB, invoiceIds: string[]): Promise<Map<string, DocLink[]>> {
  const out = new Map<string, DocLink[]>();
  if (!invoiceIds.length) return out;
  const [{ data }, { data: signed }] = await Promise.all([
    supabase.from("documents").select("id, file_name, sub_invoice_id, doc_kind").in("sub_invoice_id", invoiceIds),
    supabase.from("lien_waivers").select("id, kind, final, kept, signed_how, document_id, voided_at, sub_invoice_id").in("sub_invoice_id", invoiceIds).order("signed_at"),
  ]);
  // Every waiver on record, signed in the portal or on paper. Void ones stay, and say so.
  const rows = (signed ?? []) as unknown as (Pick<LienWaiver, "id" | "kind" | "final" | "kept" | "signed_how" | "document_id" | "voided_at" | "sub_invoice_id">)[];
  const waivers: DocLink[] = rows.map((w) => ({
    id: w.id,
    file_name: `${w.voided_at ? "Void: " : ""}${w.signed_how === "paper" ? "Paper " : "Signed "}${waiverName(w).toLowerCase()}`,
    sub_invoice_id: w.sub_invoice_id,
    doc_kind: "waiver",
    href: waiverHref(w),
    note: w.voided_at ? null : w.kept,
  }));
  const recorded = new Set(rows.map((w) => w.document_id));
  for (const d of [...((data ?? []) as DocLink[]).filter((x) => !recorded.has(x.id)), ...waivers]) {
    const list = out.get(d.sub_invoice_id!) ?? [];
    list.push(d);
    out.set(d.sub_invoice_id!, list);
  }
  return out;
}
