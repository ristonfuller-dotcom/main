// Hey Jarvis session check (see components/JarvisTalk.tsx and lib/jarvis/wake.ts).
// A listening Today tab asks "who is signed in here now?" before it listens again,
// so it stops if the owner signed out or someone else signed in. Read-only: it says
// only the caller's own id and whether they're the owner.
//   200 { id, owner }  signed in
//   401                signed out (the middleware sends signed-out visitors to /login first)
//   503                couldn't tell (keep waiting, don't turn anything off)
import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const reply = (status: number, body: Record<string, unknown> | null = null) =>
  NextResponse.json(body ?? {}, { status, headers: { "cache-control": "no-store" } });

export async function GET() {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();
    if (!user) {
      // No session at all, or one the auth server rejected: signed out. Anything else (the auth
      // server couldn't be reached) is "couldn't tell".
      const status = (error as { status?: number } | null)?.status;
      const missing = !error || error.name === "AuthSessionMissingError" || (status !== undefined && status >= 400 && status < 500);
      return missing ? reply(401) : reply(503);
    }
    const { data, error: lookup } = await supabase.from("profiles").select("id, role").eq("id", user.id).maybeSingle();
    if (lookup) return reply(503);
    const profile = data as { id: string; role: string } | null;
    return reply(200, { id: user.id, owner: profile?.role === "owner" });
  } catch {
    return reply(503);
  }
}
