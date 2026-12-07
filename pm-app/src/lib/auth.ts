import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "./supabase/server";
import type { Profile } from "./types";

/** The signed-in person's profile, or null when signed out. Looked up once per page view. */
export const getProfile = cache(async (): Promise<Profile | null> => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data } = await supabase
    .from("profiles")
    .select("id, email, full_name, role, client_id, sub_id")
    .eq("id", user.id)
    .single();
  return (data as Profile | null) ?? null;
});

export function homeFor(profile: Profile | null): string {
  if (!profile) return "/login";
  if (profile.role === "owner" || profile.role === "crew") return "/today";
  if (profile.role === "client") return "/portal";
  if (profile.role === "sub" && profile.sub_id) return "/sub";
  return "/pending";
}

export async function requireStaff(): Promise<Profile> {
  const profile = await getProfile();
  if (!profile) redirect("/login");
  if (profile.role !== "owner" && profile.role !== "crew") redirect(homeFor(profile));
  return profile;
}

export async function requireOwner(): Promise<Profile> {
  const profile = await requireStaff();
  if (profile.role !== "owner") redirect("/projects");
  return profile;
}

export async function requireClient(): Promise<Profile> {
  const profile = await getProfile();
  if (!profile) redirect("/login");
  if (profile.role !== "client") redirect(homeFor(profile));
  return profile;
}

export async function requireSub(): Promise<Profile & { sub_id: string }> {
  const profile = await getProfile();
  if (!profile) redirect("/login");
  if (profile.role !== "sub" || !profile.sub_id) redirect(homeFor(profile));
  return profile as Profile & { sub_id: string };
}
