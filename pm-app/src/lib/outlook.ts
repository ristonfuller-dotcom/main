// Outlook link through Microsoft Graph, read-only: the sign-in, its renewal, and reading
// mail. It asks Microsoft for Mail.Read and nothing that can send, move or delete, and
// every Graph call here is a GET. Off until MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET
// and MS_REDIRECT_URI are set (from an app registration in the company's Microsoft 365).
// Never log tokens, addresses, subjects or what Microsoft answered: only status codes.
import "server-only";
import { asAdmin } from "./local/db";
import { seal, unseal } from "./qbo-secret";

const SCOPES = ["offline_access", "User.Read", "Mail.Read"];

export function outlookConfig() {
  const { MS_TENANT_ID: tenant, MS_CLIENT_ID: clientId, MS_CLIENT_SECRET: clientSecret, MS_REDIRECT_URI: redirectUri } = process.env;
  if (process.env.PM_LOCAL !== "1" || !tenant || !clientId || !clientSecret || !redirectUri) return null;
  // The two addresses change only for tests.
  const login = `${process.env.MS_LOGIN_BASE_URL || "https://login.microsoftonline.com"}/${encodeURIComponent(tenant)}/oauth2/v2.0`;
  const graph = `${process.env.MS_GRAPH_BASE_URL || "https://graph.microsoft.com"}/v1.0`;
  return { clientId, clientSecret, redirectUri, login, graph };
}

/** Why the last check stopped. The words people see are in PROBLEM_TEXT. */
export type Problem = "sign_in" | "key" | "cap" | "ai_off" | "error";

export const PROBLEM_TEXT: Record<Problem, string> = {
  sign_in: "Microsoft needs you to sign in again. Until you do, new emails won't show up.",
  key: "The app's Microsoft key ran out or was changed. Make a new one in Microsoft, put it in Railway as MS_CLIENT_SECRET, then sign in again.",
  cap: "This month's spending cap for reading emails is used up. It starts again on the 1st, from where it stopped.",
  ai_off: "The Anthropic key isn't set or wasn't accepted, so emails can't be read.",
  error: "The last check didn't finish because Microsoft or Claude didn't answer properly. It tries again every hour.",
};

export class OutlookError extends Error {
  constructor(public problem: Problem) {
    super(PROBLEM_TEXT[problem]);
  }
}

export function authorizeUrl(state: string): string {
  const c = outlookConfig();
  if (!c) throw new Error("Outlook is not set up yet.");
  const q = new URLSearchParams({
    client_id: c.clientId,
    response_type: "code",
    response_mode: "query",
    redirect_uri: c.redirectUri,
    scope: SCOPES.join(" "),
    state,
    prompt: "select_account",
  });
  return `${c.login}/authorize?${q}`;
}

type Tokens = { access_token: string; refresh_token?: string; expires_in: number; scope?: string };

async function tokenRequest(body: Record<string, string>): Promise<Tokens> {
  const c = outlookConfig();
  if (!c) throw new OutlookError("key");
  let res: Response;
  try {
    res = await fetch(`${c.login}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, scope: SCOPES.join(" "), ...body }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new OutlookError("error");
  }
  if (res.ok) return (await res.json()) as Tokens;
  const code = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? "";
  console.error(`[outlook] sign-in failed: ${res.status} ${/^\w{1,40}$/.test(code) ? code : ""}`);
  if (code === "invalid_client" || code === "unauthorized_client") throw new OutlookError("key");
  if (["invalid_grant", "interaction_required", "consent_required", "login_required"].includes(code)) throw new OutlookError("sign_in");
  throw new OutlookError("error");
}

const expiry = (t: Tokens) => new Date(Date.now() + (t.expires_in - 120) * 1000).toISOString();

/** The first check looks this far back; from then on it carries on from the last one. */
const FIRST_LOOK_DAYS = 3;

/** Finish connecting: swap the one-time code for a sign-in, see whose mailbox it is, and save it locked. */
export async function saveOutlook(userId: string, code: string): Promise<void> {
  const c = outlookConfig();
  if (!c) throw new Error("Outlook is not set up yet.");
  const t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: c.redirectUri });
  const got = (t.scope ?? "").toLowerCase();
  // We promise it can't send or change mail, so refuse a sign-in that could.
  if (/mail\.(readwrite|send)/.test(got)) throw new Error("Microsoft gave this app more than reading mail. In the app registration, leave only Mail.Read and User.Read, then connect again.");
  if (!t.refresh_token || !got.includes("mail.read")) throw new Error("Microsoft didn't allow reading mail. An admin may need to approve it first.");
  const me = await graph<{ id: string; mail: string | null; userPrincipalName: string }>(t.access_token, "/me?$select=id,mail,userPrincipalName");
  await asAdmin((db) =>
    db.query(
      `insert into public.outlook_connections (user_id, ms_user_id, email, access_token, refresh_token, access_expires_at, read_through)
       values ($1, $2, $3, $4, $5, $6, now() - make_interval(days => $7))
       on conflict (user_id) do update set email = excluded.email, access_token = excluded.access_token, refresh_token = excluded.refresh_token,
         access_expires_at = excluded.access_expires_at, connected_at = now(), problem = null,
         -- The same mailbox carries on where it stopped; another one starts fresh.
         read_through = case when outlook_connections.ms_user_id = excluded.ms_user_id then outlook_connections.read_through else excluded.read_through end,
         ms_user_id = excluded.ms_user_id`,
      [userId, me.id, me.mail ?? me.userPrincipalName, seal(t.access_token, c.clientSecret), seal(t.refresh_token!, c.clientSecret), expiry(t), FIRST_LOOK_DAYS],
    ),
  );
}

/** Forget the sign-in. What's on the list stays there. */
export async function removeOutlook(userId: string): Promise<void> {
  await asAdmin((db) => db.query("delete from public.outlook_connections where user_id = $1", [userId]));
}

export type Connection = {
  user_id: string;
  email: string | null;
  access_token: string;
  refresh_token: string;
  access_expires_at: string;
  connected_at: string;
  read_through: string;
  skip_property: boolean;
};

/** A working access token, renewed first when it's about to run out. */
export async function accessToken(conn: Connection): Promise<string> {
  const c = outlookConfig();
  if (!c) throw new OutlookError("key");
  const refresh = unseal(conn.refresh_token, c.clientSecret);
  const access = unseal(conn.access_token, c.clientSecret);
  // Locked with an older client secret: signing in again fixes it.
  if (!refresh || !access) throw new OutlookError("sign_in");
  if (new Date(conn.access_expires_at).getTime() > Date.now()) return access;
  const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: refresh });
  await asAdmin((db) =>
    // Only if they haven't connected again meanwhile.
    db.query("update public.outlook_connections set access_token = $2, refresh_token = $3, access_expires_at = $4 where user_id = $1 and connected_at = $5", [
      conn.user_id,
      seal(t.access_token, c.clientSecret),
      seal(t.refresh_token ?? refresh, c.clientSecret),
      expiry(t),
      conn.connected_at,
    ]),
  );
  return t.access_token;
}

/** Read from Graph. Only ever a GET. */
export async function graph<T>(token: string, path: string): Promise<T> {
  const base = outlookConfig()!.graph;
  const url = path.startsWith("/") ? base + path : path;
  // "Next page" links come from Microsoft's answer; never send the sign-in anywhere else.
  if (!url.startsWith(`${base}/`)) throw new OutlookError("error");
  let res: Response;
  try {
    res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json", Prefer: 'outlook.body-content-type="text"' }, signal: AbortSignal.timeout(30_000) });
    if (res.ok) return (await res.json()) as T;
  } catch {
    throw new OutlookError("error");
  }
  console.error(`[outlook] reading failed: ${res.status}`);
  throw new OutlookError(res.status === 401 || res.status === 403 ? "sign_in" : "error");
}

type Person = { emailAddress?: { name?: string; address?: string } };
export type Message = {
  id: string;
  conversationId: string;
  subject: string | null;
  from?: Person;
  toRecipients?: Person[];
  ccRecipients?: Person[];
  receivedDateTime: string;
  isDraft: boolean;
  parentFolderId: string;
  webLink?: string;
  uniqueBody?: { content?: string };
  internetMessageHeaders?: { name: string; value: string }[];
};

const FIELDS = "id,conversationId,subject,from,toRecipients,ccRecipients,receivedDateTime,isDraft,parentFolderId,webLink";
const PAGE = 50;

/** Every message since a time, oldest first, in every folder. `more` is true when the page limit cut it short. */
export async function messagesSince(token: string, since: Date, maxPages = 10): Promise<{ messages: Message[]; more: boolean }> {
  const messages: Message[] = [];
  let next: string | undefined =
    `/me/messages?$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString()}`)}&$orderby=${encodeURIComponent("receivedDateTime asc")}&$top=${PAGE}&$select=${FIELDS},internetMessageHeaders`;
  for (let i = 0; next && i < maxPages; i++) {
    const page: { value: Message[]; "@odata.nextLink"?: string } = await graph(token, next);
    messages.push(...page.value);
    next = page["@odata.nextLink"];
  }
  return { messages, more: !!next };
}

/** One whole conversation, oldest first. Graph can't sort these itself. */
export async function conversation(token: string, id: string): Promise<Message[]> {
  const all: Message[] = [];
  let next: string | undefined = `/me/messages?$filter=${encodeURIComponent(`conversationId eq '${id.replace(/'/g, "''")}'`)}&$top=${PAGE}&$select=${FIELDS},uniqueBody`;
  for (let i = 0; next && i < 5; i++) {
    const page: { value: Message[]; "@odata.nextLink"?: string } = await graph(token, next);
    all.push(...page.value);
    next = page["@odata.nextLink"];
  }
  return all.sort((a, b) => Date.parse(a.receivedDateTime) - Date.parse(b.receivedDateTime));
}

/** The ids of the folders that matter: what we sent, and what to leave out. */
export async function folders(token: string): Promise<{ sent: string; skip: Set<string> }> {
  const [sent, ...skip] = await Promise.all(["sentitems", "junkemail", "deleteditems", "drafts"].map((f) => graph<{ id: string }>(token, `/me/mailFolders/${f}?$select=id`)));
  return { sent: sent.id, skip: new Set(skip.map((f) => f.id)) };
}
