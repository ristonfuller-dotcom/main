// Stores uploaded files (sub invoice PDFs). Local mode keeps them in
// .local-data/files; otherwise the private Supabase Storage bucket "documents".
import "server-only";
import { randomUUID } from "crypto";
import { createClient, isLocalMode } from "./supabase/server";

type DB = Awaited<ReturnType<typeof createClient>>;

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const ALLOWED = new Set(["application/pdf", "image/jpeg", "image/png", "image/heic"]);

/** A file from a form, or null if none was picked. Throws a friendly message if it can't be stored. */
export function pickedFile(fd: FormData, key = "file"): File | null {
  const f = fd.get(key);
  if (!(f instanceof File) || f.size === 0) return null;
  if (f.size > MAX_UPLOAD_BYTES) throw new Error("That file is over 15 MB. Save a smaller PDF and try again.");
  if (!ALLOWED.has(f.type)) throw new Error("Attach a PDF or a photo (JPG or PNG).");
  return f;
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
export async function attachToSubInvoice(supabase: DB, file: File, invoice: { id: string; project_id: string }) {
  const safe = file.name.replace(/[^\w.\- ]+/g, "_").slice(-80) || "invoice.pdf";
  const storagePath = `${invoice.project_id}/${randomUUID()}-${safe}`;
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
    project_id: invoice.project_id,
    sub_invoice_id: invoice.id,
    file_name: file.name || safe,
    content_type: file.type,
    size_bytes: file.size,
    storage_path: storagePath,
    uploaded_by: me.user?.id ?? null,
  });
  if (error) throw new Error(error.message);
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

export type DocLink = { id: string; file_name: string; sub_invoice_id: string | null };

/** File links for a set of sub invoices, grouped by invoice. */
export async function docsForInvoices(supabase: DB, invoiceIds: string[]): Promise<Map<string, DocLink[]>> {
  const out = new Map<string, DocLink[]>();
  if (!invoiceIds.length) return out;
  const { data } = await supabase.from("documents").select("id, file_name, sub_invoice_id").in("sub_invoice_id", invoiceIds);
  for (const d of (data ?? []) as DocLink[]) {
    const list = out.get(d.sub_invoice_id!) ?? [];
    list.push(d);
    out.set(d.sub_invoice_id!, list);
  }
  return out;
}
