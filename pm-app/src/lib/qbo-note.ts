// What QuickBooks answered, for the next page to show. It can hold the company name, vendor
// names or QuickBooks' own error, and Intuit doesn't allow customer data in page addresses,
// so it travels in a one-minute cookie instead of the address.
import "server-only";
import { cookies } from "next/headers";

const COOKIE = "qbo_note";
export type QboNote = { error?: string; company?: string; missing?: string };

export async function leaveQboNote(note: QboNote) {
  const trimmed = Object.fromEntries(Object.entries(note).filter(([, v]) => v).map(([k, v]) => [k, v!.slice(0, 800)]));
  (await cookies()).set(COOKIE, JSON.stringify(trimmed), { httpOnly: true, sameSite: "lax", path: "/", maxAge: 60, secure: process.env.PM_ONLINE === "1" });
}

export async function clearQboNote() {
  (await cookies()).delete(COOKIE);
}

export async function readQboNote(): Promise<QboNote> {
  try {
    const v = JSON.parse((await cookies()).get(COOKIE)?.value ?? "{}") as Record<string, unknown>;
    const s = (k: string) => (typeof v?.[k] === "string" ? (v[k] as string) : undefined);
    return { error: s("error"), company: s("company"), missing: s("missing") };
  } catch {
    return {};
  }
}
