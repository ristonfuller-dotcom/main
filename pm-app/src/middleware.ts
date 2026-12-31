import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

// The app only reads and posts; other apps connecting (Claude) also use OPTIONS and DELETE on their own paths.
const METHODS = ["GET", "HEAD", "POST"];
const CONNECTOR = /^\/(mcp|oauth|\.well-known)(\/|$)/;

export async function middleware(request: NextRequest) {
  if (!METHODS.includes(request.method) && !CONNECTOR.test(request.nextUrl.pathname)) {
    return new NextResponse(null, { status: 405, headers: { Allow: METHODS.join(", ") } });
  }
  return updateSession(request);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon.svg|manifest.webmanifest).*)"],
};
