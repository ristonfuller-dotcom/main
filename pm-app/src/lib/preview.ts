import "server-only";
import { isLocalMode } from "./supabase/server";

export type Preview = { kind: "sub" | "client"; name: string; id: string };

/** The sub or owner (client) the owner is looking as right now, or null. */
export async function getPreview(): Promise<Preview | null> {
  if (!isLocalMode()) return null;
  const { localPreview } = await import("./local/client");
  const p = await localPreview();
  if (!p) return null;
  return p.role === "sub" ? { kind: "sub", name: p.name, id: p.subId! } : { kind: "client", name: p.name, id: p.clientId! };
}

/** "Look at their portal" works with the built-in database (how the app runs online). */
export function previewAvailable(): boolean {
  return process.env.PM_LOCAL === "1";
}
