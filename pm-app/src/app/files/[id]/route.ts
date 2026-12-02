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
        "Content-Disposition": `inline; filename="${String(doc.file_name).replace(/["\\\r\n]/g, "_")}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  } catch {
    return new NextResponse("File is missing", { status: 404 });
  }
}
