// Jarvis is for owners only. Route handlers answer with JSON, never a redirect.
import "server-only";
import { getProfile } from "@/lib/auth";
import { json } from "@/lib/mcp/http";
import type { Profile } from "@/lib/types";

export async function ownerOrError(): Promise<{ profile: Profile } | { error: Response }> {
  const profile = await getProfile();
  if (!profile) return { error: json({ error: "Sign in first." }, 401) };
  if (profile.role !== "owner") return { error: json({ error: "Jarvis is for owners only." }, 403) };
  return { profile };
}
