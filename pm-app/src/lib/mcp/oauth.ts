// The sign-in (OAuth 2.1) side of the Claude connector. Claude registers
// itself, sends the person to /oauth/authorize, where they sign in to Job
// Manager as usual and tap Allow, then swaps the one-time code for tokens.
// Built-in database (PM_LOCAL=1) only, which is what runs online.
import "server-only";
import crypto from "crypto";
import { asAdmin } from "../local/db";

export const ACCESS_TTL_SECONDS = 60 * 60; // 1 hour
export const REFRESH_TTL_DAYS = 60; // unused this long, the connection has to sign in again
const CODE_TTL_MINUTES = 10;

/**
 * jobs:read reads everything the tools show. list:write adds to the shared
 * list, marks items done and moves them, and nothing else: no deletes, no
 * schedules, money, bills or subs. An app that asks for nothing gets read-only.
 */
export const SCOPES = ["jobs:read", "list:write"] as const;
export const DEFAULT_SCOPE = "jobs:read";
export const LIST_WRITE = "list:write";

/** Whether a connection's scope lets it change list items. */
export const canWriteList = (scope: string) => scope.split(/\s+/).includes(LIST_WRITE);

const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

const sha = (v: string) => crypto.createHash("sha256").update(v).digest("hex");
const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");

export class OAuthError extends Error {
  constructor(
    public code: "invalid_request" | "invalid_client" | "invalid_grant" | "unsupported_grant_type" | "invalid_scope" | "invalid_redirect_uri" | "invalid_client_metadata",
    message: string,
  ) {
    super(message);
  }
}

function isLoopback(u: URL): boolean {
  return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1");
}

/**
 * Where an app may send people back to after Allow: Claude's own page, a
 * loopback address on this computer (Claude Code, testing tools), and anything
 * listed in MCP_EXTRA_REDIRECT_URIS. Nothing else, so a look-alike app can't
 * collect codes.
 */
export function redirectAllowed(uri: string): boolean {
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (u.hash || u.username || u.password) return false;
  if (uri === CLAUDE_CALLBACK) return true;
  if (isLoopback(u)) return true;
  const extra = (process.env.MCP_EXTRA_REDIRECT_URIS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return extra.includes(uri);
}

/** Does this redirect match one the app registered? Loopback ones match on any port. */
export function redirectMatches(registered: string[], uri: string): boolean {
  if (registered.includes(uri)) return true;
  let u: URL;
  try {
    u = new URL(uri);
  } catch {
    return false;
  }
  if (!isLoopback(u)) return false;
  return registered.some((r) => {
    try {
      const x = new URL(r);
      return isLoopback(x) && x.hostname === u.hostname && x.pathname === u.pathname && x.search === u.search;
    } catch {
      return false;
    }
  });
}

/** The scopes to grant: the ones asked for that we offer, or read-only. offline_access is always on. */
export function pickScope(asked: string | null | undefined): string {
  const want = (asked ?? "").split(/\s+/).filter(Boolean);
  const ok = want.filter((s) => (SCOPES as readonly string[]).includes(s));
  return (ok.length ? ok : [DEFAULT_SCOPE]).join(" ");
}

export function s256(verifier: string): string {
  return crypto.createHash("sha256").update(verifier).digest("base64url");
}

// ---- Clients ---------------------------------------------------------------

export type RegisteredClient = { client_id: string; client_name: string | null; redirect_uris: string[] };

/** Dynamic client registration (RFC 7591). Public clients only: no secret. */
export async function registerClient(meta: Record<string, unknown>): Promise<RegisteredClient> {
  const uris = meta.redirect_uris;
  if (!Array.isArray(uris) || !uris.length || uris.length > 10 || !uris.every((u) => typeof u === "string")) {
    throw new OAuthError("invalid_redirect_uri", "redirect_uris must be a list of addresses.");
  }
  const bad = (uris as string[]).find((u) => !redirectAllowed(u));
  if (bad) throw new OAuthError("invalid_redirect_uri", `This address isn't allowed: ${bad}`);
  const name = typeof meta.client_name === "string" ? meta.client_name.slice(0, 100) : null;
  const id = `jm_${randomToken(18)}`;
  await asAdmin((db) =>
    db.query("insert into public.oauth_clients (client_id, client_name, redirect_uris) values ($1, $2, $3)", [id, name, uris]),
  );
  return { client_id: id, client_name: name, redirect_uris: uris as string[] };
}

export async function getClient(clientId: string): Promise<RegisteredClient | null> {
  if (!/^jm_[A-Za-z0-9_-]{10,}$/.test(clientId)) return null;
  const { rows } = await asAdmin((db) =>
    db.query<RegisteredClient>("select client_id, client_name, redirect_uris from public.oauth_clients where client_id = $1", [clientId]),
  );
  return rows[0] ?? null;
}

// ---- The Allow step ----------------------------------------------------------

export type AuthorizeRequest = {
  client: RegisteredClient;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scope: string;
};

/**
 * Check what an app sent to /oauth/authorize. Returns the request, or an
 * error to show on the page. Errors are never sent back to an address we
 * haven't checked.
 */
export async function checkAuthorize(q: Record<string, string | undefined>): Promise<AuthorizeRequest | { error: string }> {
  if (q.response_type !== "code") return { error: "This sign-in request isn't one Job Manager understands." };
  const client = q.client_id ? await getClient(q.client_id) : null;
  if (!client) return { error: "The app asking for access isn't registered here. Start again from Claude." };
  if (!q.redirect_uri || !redirectMatches(client.redirect_uris, q.redirect_uri) || !redirectAllowed(q.redirect_uri)) {
    return { error: "The app asked to send you somewhere Job Manager doesn't allow." };
  }
  if (!q.code_challenge || q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(q.code_challenge)) {
    return { error: "The app didn't send the security check Job Manager needs (PKCE S256)." };
  }
  return { client, redirectUri: q.redirect_uri, state: q.state ?? null, codeChallenge: q.code_challenge, scope: pickScope(q.scope) };
}

/** After Allow: a one-time code for the app to swap for tokens. */
export async function createCode(req: AuthorizeRequest, userId: string): Promise<string> {
  const code = randomToken();
  await asAdmin((db) =>
    db.query(
      `insert into public.oauth_codes (code_hash, client_id, user_id, redirect_uri, code_challenge, scope, expires_at)
       values ($1, $2, $3, $4, $5, $6, now() + make_interval(mins => $7))`,
      [sha(code), req.client.client_id, userId, req.redirectUri, req.codeChallenge, req.scope, CODE_TTL_MINUTES],
    ),
  );
  return code;
}

/** The address to send the person back to, with the code (or the refusal) on it. */
export function returnAddress(redirectUri: string, params: Record<string, string | null>): string {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
}

// ---- Tokens ----------------------------------------------------------------

export type TokenResponse = {
  access_token: string;
  token_type: "Bearer";
  expires_in: number;
  refresh_token: string;
  scope: string;
};

async function issueTokens(grantId: string, scope: string): Promise<TokenResponse> {
  const access = randomToken();
  const refresh = randomToken();
  await asAdmin(async (db) => {
    await db.query(
      `insert into public.oauth_tokens (token_hash, grant_id, kind, expires_at)
       values ($1, $2, 'access', now() + make_interval(secs => $3)), ($4, $2, 'refresh', now() + make_interval(days => $5))`,
      [sha(access), grantId, ACCESS_TTL_SECONDS, sha(refresh), REFRESH_TTL_DAYS],
    );
    // Old, expired tokens for this connection aren't needed any more.
    await db.query("delete from public.oauth_tokens where grant_id = $1 and expires_at < now() - interval '1 day'", [grantId]);
  });
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_SECONDS, refresh_token: refresh, scope };
}

/** grant_type=authorization_code: the code, checked against the PKCE verifier. Works once. */
export async function exchangeCode(p: { code?: string; verifier?: string; clientId?: string; redirectUri?: string }): Promise<TokenResponse> {
  if (!p.code || !p.verifier || !p.clientId) throw new OAuthError("invalid_request", "code, code_verifier and client_id are required.");
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(p.verifier)) throw new OAuthError("invalid_grant", "The code_verifier isn't valid.");
  const row = await asAdmin(async (db) => {
    const { rows } = await db.query<{ client_id: string; user_id: string; redirect_uri: string; code_challenge: string; scope: string }>(
      `update public.oauth_codes set used_at = now()
        where code_hash = $1 and used_at is null and expires_at > now()
        returning client_id, user_id, redirect_uri, code_challenge, scope`,
      [sha(p.code!)],
    );
    return rows[0] ?? null;
  });
  if (!row) throw new OAuthError("invalid_grant", "That code has expired or was already used.");
  if (row.client_id !== p.clientId) throw new OAuthError("invalid_grant", "That code belongs to another app.");
  if (p.redirectUri && p.redirectUri !== row.redirect_uri) throw new OAuthError("invalid_grant", "redirect_uri doesn't match.");
  if (s256(p.verifier) !== row.code_challenge) throw new OAuthError("invalid_grant", "The code_verifier doesn't match.");
  if (!(await isStaff(row.user_id))) throw new OAuthError("invalid_grant", "Only the owner and crew can connect apps.");
  const grantId = await asAdmin(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      "insert into public.oauth_grants (client_id, user_id, scope) values ($1, $2, $3) returning id",
      [row.client_id, row.user_id, row.scope],
    );
    return rows[0].id;
  });
  return issueTokens(grantId, row.scope);
}

/**
 * grant_type=refresh_token. Each refresh token works once and comes back as a
 * new one. If an old one is used again, someone may have copied it, so the
 * whole connection is cut off and has to sign in again.
 */
export async function refreshTokens(p: { refreshToken?: string; clientId?: string }): Promise<TokenResponse> {
  if (!p.refreshToken) throw new OAuthError("invalid_request", "refresh_token is required.");
  const found = await asAdmin(async (db) => {
    const { rows } = await db.query<{ grant_id: string; used_at: string | null; expired: boolean; client_id: string; user_id: string; scope: string; revoked_at: string | null }>(
      `select t.grant_id, t.used_at, t.expires_at < now() as expired, g.client_id, g.user_id, g.scope, g.revoked_at
         from public.oauth_tokens t join public.oauth_grants g on g.id = t.grant_id
        where t.token_hash = $1 and t.kind = 'refresh'`,
      [sha(p.refreshToken!)],
    );
    return rows[0] ?? null;
  });
  if (!found || found.expired || found.revoked_at) throw new OAuthError("invalid_grant", "Sign in again.");
  if (p.clientId && p.clientId !== found.client_id) throw new OAuthError("invalid_grant", "That token belongs to another app.");
  if (found.used_at) {
    await revokeGrant(found.grant_id);
    throw new OAuthError("invalid_grant", "That token was already used, so this connection was closed. Sign in again.");
  }
  const claimed = await asAdmin(async (db) => {
    const { rows } = await db.query("update public.oauth_tokens set used_at = now() where token_hash = $1 and used_at is null returning 1", [sha(p.refreshToken!)]);
    return rows.length === 1;
  });
  if (!claimed) {
    await revokeGrant(found.grant_id);
    throw new OAuthError("invalid_grant", "Sign in again.");
  }
  if (!(await isStaff(found.user_id))) {
    await revokeGrant(found.grant_id);
    throw new OAuthError("invalid_grant", "Only the owner and crew can connect apps.");
  }
  return issueTokens(found.grant_id, found.scope);
}

async function isStaff(userId: string): Promise<boolean> {
  const { rows } = await asAdmin((db) =>
    db.query<{ ok: boolean }>("select role in ('owner', 'crew') as ok from public.profiles where id = $1", [userId]),
  );
  return !!rows[0]?.ok;
}

export type Caller = { grantId: string; userId: string; scope: string; email: string; name: string | null };

/**
 * Who an access token is for, or null. Checked on every call: the token, the
 * connection, and that the person is still owner or crew.
 */
export async function verifyAccessToken(token: string | null): Promise<Caller | null> {
  if (!token || !/^[A-Za-z0-9_-]{20,}$/.test(token)) return null;
  const { rows } = await asAdmin((db) =>
    db.query<{ grant_id: string; user_id: string; scope: string; email: string; full_name: string | null; last_used_at: string | null }>(
      `select g.id as grant_id, g.user_id, g.scope, p.email, p.full_name, g.last_used_at
         from public.oauth_tokens t
         join public.oauth_grants g on g.id = t.grant_id
         join public.profiles p on p.id = g.user_id
        where t.token_hash = $1 and t.kind = 'access' and t.expires_at > now()
          and g.revoked_at is null and p.role in ('owner', 'crew')`,
      [sha(token)],
    ),
  );
  const r = rows[0];
  if (!r) return null;
  if (!r.last_used_at || Date.parse(r.last_used_at) < Date.now() - 5 * 60 * 1000) {
    await asAdmin((db) => db.query("update public.oauth_grants set last_used_at = now() where id = $1", [r.grant_id]));
  }
  return { grantId: r.grant_id, userId: r.user_id, scope: r.scope, email: r.email, name: r.full_name };
}

/** Who a connection belongs to, so only they or the owner can cut it off. */
export async function grantOwner(grantId: string): Promise<string | null> {
  const { rows } = await asAdmin((db) => db.query<{ user_id: string }>("select user_id from public.oauth_grants where id = $1", [grantId]));
  return rows[0]?.user_id ?? null;
}

export async function revokeGrant(grantId: string): Promise<void> {
  await asAdmin(async (db) => {
    await db.query("update public.oauth_grants set revoked_at = coalesce(revoked_at, now()) where id = $1", [grantId]);
    await db.query("delete from public.oauth_tokens where grant_id = $1", [grantId]);
  });
}

// ---- Settings ----------------------------------------------------------------

export type Connection = { id: string; user_id: string; app: string; person: string; scope: string; created_at: string; last_used_at: string | null; calls_7d: number };

/** Open connections, for Settings > Connected apps. */
export async function listConnections(): Promise<Connection[]> {
  const { rows } = await asAdmin((db) =>
    db.query<Connection>(
      `select g.id, g.user_id, coalesce(c.client_name, 'An app') as app, coalesce(p.full_name, p.email, 'Someone') as person, g.scope,
              g.created_at, g.last_used_at,
              (select count(*)::int from public.mcp_audit a where a.grant_id = g.id and a.at > now() - interval '7 days') as calls_7d
         from public.oauth_grants g
         join public.oauth_clients c on c.client_id = g.client_id
         left join public.profiles p on p.id = g.user_id
        where g.revoked_at is null
          and exists (select 1 from public.oauth_tokens t where t.grant_id = g.id and t.expires_at > now())
        order by coalesce(g.last_used_at, g.created_at) desc`,
    ),
  );
  return rows;
}
