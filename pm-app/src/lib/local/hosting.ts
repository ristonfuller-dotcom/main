// Sign-in with no password (type any email) is only for the copy that runs on
// your own computer. These checks keep it from ever working on a server.

/** Environment variables that hosting services set. Any one means "this is a server". */
const HOSTED_MARKERS = [
  "VERCEL",
  "RAILWAY_ENVIRONMENT",
  "RAILWAY_ENVIRONMENT_NAME",
  "RAILWAY_PROJECT_ID",
  "RAILWAY_SERVICE_ID",
  "RENDER",
  "FLY_APP_NAME",
  "K_SERVICE",
  "DYNO",
  "NETLIFY",
  "AWS_LAMBDA_FUNCTION_NAME",
  "WEBSITE_SITE_NAME",
];

type Env = Record<string, string | undefined>;

/** The hosting variable found, or null when this looks like a personal computer. */
export function hostedMarker(env: Env = process.env): string | null {
  return HOSTED_MARKERS.find((k) => (env[k] ?? "") !== "") ?? null;
}

/**
 * Why the built-in database mode must refuse to start, or null if it may.
 * On a server it has to run as the online version (PM_ONLINE=1, passwords);
 * without that, anyone could type the owner's email and walk in.
 */
export function localModeRefusal(env: Env = process.env): string | null {
  if (env.PM_LOCAL !== "1") return null;
  if (env.VERCEL) return "Local mode (PM_LOCAL=1) must not run on Vercel.";
  const marker = hostedMarker(env);
  if (marker && env.PM_ONLINE !== "1") {
    return `This is a hosted server (${marker} is set) but PM_ONLINE=1 is missing, so sign-in would need no password. Set PM_ONLINE=1.`;
  }
  return null;
}

/** True for addresses that only reach this computer: localhost, 127.x, ::1, *.localhost. */
export function isLoopbackHost(hostHeader: string | null | undefined): boolean {
  if (!hostHeader) return false;
  let host = hostHeader.trim().toLowerCase();
  if (host.startsWith("[")) host = host.slice(1, host.indexOf("]"));
  else host = host.replace(/:\d+$/, "");
  return host === "localhost" || host.endsWith(".localhost") || /^127(\.\d{1,3}){3}$/.test(host) || host === "::1";
}
