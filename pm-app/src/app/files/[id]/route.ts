import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { readStoredFile } from "@/lib/files";

/** Opens an uploaded file, if row-level security lets this person see it. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse("Not found", { status: 404 });
  const supabase = await createClient();
  const { data: doc } = await supabase
    .from("documents")
    .select("file_name, content_type, storage_path")
    .eq("id", id)
    .maybeSingle();
  if (!doc) return new NextResponse("Not found", { status: 404 });
  try {
    const bytes = await readStoredFile(supabase, doc.storage_path as string);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": doc.content_type as string,
        "Content-Disposition": contentDisposition(String(doc.file_name)),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-cache, no-store",
      },
    });
  } catch {
    return new NextResponse("File is missing", { status: 404 });
  }
}

/**
 * Header values must be plain ASCII, so a name like "AC⧸DC.mp3" or "Riston’s invoice.pdf" made the
 * response throw (and the file showed as missing). Plain-ASCII fallback, plus the real name encoded (RFC 6266).
 */
function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_") || "file";
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return `inline; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
