import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// /privacy and /terms are plain pages anyone may read (Intuit checks them for the QuickBooks link).
// /mcp, /oauth and /.well-known check their own sign-in (tokens, or the Allow screen).
const PUBLIC_PATHS = ["/login", "/auth", "/mcp", "/oauth", "/.well-known", "/privacy", "/terms"];

export const LINK_COOKIE = "pm_link";

/** Refreshes the login session on every request and sends signed-out people to /login. */
export async function updateSession(request: NextRequest) {
  const link = request.nextUrl.searchParams.get("t");
  if (request.nextUrl.pathname === "/auth/link" && link) return hideLinkToken(request, link);
  let response = NextResponse.next({ request });
  if (process.env.PM_LOCAL === "1") return localGate(request, response);
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return response;

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  return gate(request, response, !!user);
}

/** An emailed sign-in link: move its one-time code into a cookie, so the page never shows with the code in its address. */
function hideLinkToken(request: NextRequest, token: string) {
  const clean = request.nextUrl.clone();
  clean.search = "";
  const res = NextResponse.redirect(clean, 302);
  res.headers.set("Cache-Control", "no-cache, no-store");
  res.cookies.set(LINK_COOKIE, token.slice(0, 200), { httpOnly: true, sameSite: "lax", path: "/auth/link", maxAge: 3600, secure: process.env.PM_ONLINE === "1" });
  return res;
}

/** Local mode: the page itself checks the login; here we only send cookie-less visitors to /login. */
function localGate(request: NextRequest, response: NextResponse) {
  return gate(request, response, request.cookies.has("pm_local_uid"));
}

function gate(request: NextRequest, response: NextResponse, signedIn: boolean) {
  const path = request.nextUrl.pathname;
  const isPublic = PUBLIC_PATHS.some((p) => path === p || path.startsWith(p + "/"));
  if (!signedIn && !isPublic) {
    const login = request.nextUrl.clone();
    login.pathname = "/login";
    login.search = "";
    if (path !== "/") login.searchParams.set("next", path);
    return NextResponse.redirect(login);
  }
  return response;
}
