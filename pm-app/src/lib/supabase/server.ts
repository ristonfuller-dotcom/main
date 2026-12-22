import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { localModeRefusal } from "../local/hosting";

export function supabaseEnv() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error(
      "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY. Copy .env.example to .env.local and fill it in.",
    );
  }
  return { url, key };
}

export function isLocalMode(): boolean {
  if (process.env.PM_LOCAL !== "1") return false;
  // On a server the built-in database must run as the online version (passwords), never the PC one.
  const refusal = localModeRefusal();
  if (refusal) throw new Error(refusal);
  return true;
}

/**
 * Supabase client for server components, server actions and route handlers.
 * In local mode this is a stand-in backed by a built-in Postgres (see lib/local).
 */
export async function createClient(): Promise<ReturnType<typeof supabaseClient>> {
  if (isLocalMode()) {
    const { createLocalClient } = await import("../local/client");
    return (await createLocalClient()) as unknown as ReturnType<typeof supabaseClient>;
  }
  return supabaseClient(await cookies());
}

function supabaseClient(cookieStore: Awaited<ReturnType<typeof cookies>>) {
  const { url, key } = supabaseEnv();
  return createServerClient(url, key, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
        } catch {
          // Called from a server component: the middleware refreshes the session instead.
        }
      },
    },
  });
}
