import { NextResponse } from "next/server";
import { getProfile } from "@/lib/auth";
import { readCertificate, type CertificateDates } from "@/lib/certificate";
import { MAX_UPLOAD_BYTES } from "@/lib/files";
import { todayLocal } from "@/lib/format";

export const dynamic = "force-dynamic";

export type CertificateAnswer = { dates: CertificateDates | null; today: string };

/** Reads the end dates off a certificate somebody just picked. Saves nothing: they check the dates, then save the form. */
export async function POST(req: Request) {
  if (req.headers.get("sec-fetch-site") === "cross-site") return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const me = await getProfile();
  const allowed = me && (me.role === "owner" || me.role === "crew" || (me.role === "sub" && me.sub_id));
  if (!allowed) return NextResponse.json({ error: "Sign in first." }, { status: 401 });
  const answer = (dates: CertificateDates | null) => NextResponse.json({ dates, today: todayLocal() } satisfies CertificateAnswer);
  // The form's own save says why a file is too big; here it just isn't read.
  if (Number(req.headers.get("content-length") ?? 0) > MAX_UPLOAD_BYTES + 10_000) return answer(null);
  const file = await req.formData().then((fd) => fd.get("file"), () => null);
  if (!(file instanceof File) || file.type !== "application/pdf" || file.size > MAX_UPLOAD_BYTES) return answer(null);
  try {
    return answer(await readCertificate(new Uint8Array(await file.arrayBuffer())));
  } catch (e) {
    // Damaged or password-protected: they type the dates in.
    console.warn("[certificate] couldn't read a PDF:", (e as Error).message);
    return answer(null);
  }
}
