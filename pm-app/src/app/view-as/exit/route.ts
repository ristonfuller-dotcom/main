import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { redirectTo } from "@/lib/redirect";

const UUID = /^[0-9a-f-]{36}$/i;

/** Leave the portal look and go back to the owner's own view (the sub or client page). */
export async function GET(request: NextRequest) {
  (await cookies()).delete("pm_view_as");
  const kind = request.nextUrl.searchParams.get("kind");
  const id = request.nextUrl.searchParams.get("id") ?? "";
  const back = UUID.test(id) ? (kind === "sub" ? `/subs/${id}` : kind === "client" ? `/clients/${id}` : "/today") : "/today";
  return await redirectTo(back);
}
