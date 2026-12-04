import type { EmailOtpType } from "@supabase/supabase-js";
import type { NextRequest } from "next/server";
import { redirectTo } from "@/lib/redirect";
import { createClient } from "@/lib/supabase/server";

// The sign-in email links here. Works with both the token-hash link (any
// device) and the default code link (same browser that asked for it).
export async function GET(request: NextRequest) {
  const { searchParams } = request.nextUrl;
  const tokenHash = searchParams.get("token_hash");
  const type = (searchParams.get("type") ?? "email") as EmailOtpType;
  const code = searchParams.get("code");
  const nextParam = searchParams.get("next") ?? "/";
  const next = nextParam.startsWith("/") && !nextParam.startsWith("//") ? nextParam : "/";

  const supabase = await createClient();
  let error: { message: string } | null = null;
  if (tokenHash) {
    ({ error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash }));
  } else if (code) {
    ({ error } = await supabase.auth.exchangeCodeForSession(code));
  } else {
    error = { message: "That sign-in link is incomplete." };
  }

  if (error) {
    return await redirectTo(
      `/login?error=${encodeURIComponent("That sign-in link has expired or was already used. Ask for a new one.")}`,
      307,
    );
  }
  return await redirectTo(next, 307);
}
