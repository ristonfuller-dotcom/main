import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";

// /mcp, /oauth and /.well-known check their own sign-in (tokens, or the Allow screen).
const PUBLIC_PATHS = ["/login", "/auth", "/mcp", "/oauth", "/.well-known"];

/** Refreshes the login session on every request and sends signed-out people to /login. */
// While the owner is looking at a portal as a sub or client, nothing may be
// saved, signed or sent: every form post (server actions included) is refused.
const PREVIEW_ALLOWED_POSTS = ["/auth/signout", "/view-as", "/mcp", "/oauth"];

export async function updateSession(request: NextRequest) {
  if (request.cookies.has("pm_view_as") && request.method !== "GET" && request.method !== "HEAD") {
    const path = request.nextUrl.pathname;
    if (!PREVIEW_ALLOWED_POSTS.some((p) => path === p || path.startsWith(p + "/"))) {
      // A button (server action): reload the page instead of running it, and
      // let the banner say the button was blocked.
      if (request.headers.has("next-action")) {
        const res = new NextResponse(null, { status: 200, headers: { "content-type": "text/plain", "x-action-redirect": `${path}${request.nextUrl.search};replace` } });
        res.cookies.set("pm_view_as_blocked", "1", { path: "/", maxAge: 15, httpOnly: true, sameSite: "lax" });
        return res;
      }
      return new NextResponse("Look-only view: nothing was saved or sent. Use \"Exit and go back\" at the top to return to your own view.", {
        status: 403,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
  }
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
