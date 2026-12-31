// QuickBooks Online link: OAuth connect, token refresh, and sending approved
// sub invoices as Bills and client invoices as Invoices. Turned on by setting
// QBO_CLIENT_ID, QBO_CLIENT_SECRET and QBO_REDIRECT_URI (from an Intuit
// developer app). QBO_ENV=sandbox for testing; production otherwise.
import "server-only";
import { seal, unseal } from "./qbo-secret";
import type { createClient } from "./supabase/server";
import { CATCH_ALL, CLIENT_JOB_ACCOUNT, JOB_ACCOUNTS, RENAMED } from "./qbo-trades";

type DB = Awaited<ReturnType<typeof createClient>>;

export const QBO_AUTH_URL = "https://appcenter.intuit.com/connect/oauth2";
export const QBO_TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
export const QBO_REVOKE_URL = "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";
const MINOR_VERSION = "75";

export function qboConfig() {
  const clientId = process.env.QBO_CLIENT_ID;
  const clientSecret = process.env.QBO_CLIENT_SECRET;
  const redirectUri = process.env.QBO_REDIRECT_URI;
  if (!clientId || !clientSecret || !redirectUri) return null;
  const sandbox = process.env.QBO_ENV === "sandbox";
  return {
    clientId,
    clientSecret,
    redirectUri,
    sandbox,
    apiBase: sandbox ? "https://sandbox-quickbooks.api.intuit.com" : "https://quickbooks.api.intuit.com",
  };
}

export function authorizeUrl(state: string): string {
  const c = qboConfig();
  if (!c) throw new Error("QuickBooks is not set up yet.");
  const q = new URLSearchParams({
    client_id: c.clientId,
    response_type: "code",
    scope: "com.intuit.quickbooks.accounting",
    redirect_uri: c.redirectUri,
    state,
  });
  return `${QBO_AUTH_URL}?${q}`;
}

/** Intuit support asks for the intuit_tid of a failed call. Never log tokens, the company id, or QuickBooks' words: they can hold names. */
function logQboError(what: string, res: Response, code: string) {
  console.error(`[qbo] ${what} failed: ${res.status} intuit_tid=${res.headers.get("intuit_tid") ?? "none"} code=${/^[\w.-]{1,40}$/.test(code) ? code : "none"}`);
}

type TokenResponse = { access_token: string; refresh_token: string; expires_in: number; x_refresh_token_expires_in?: number };

async function tokenRequest(body: Record<string, string>): Promise<TokenResponse> {
  const c = qboConfig();
  if (!c) throw new Error("QuickBooks is not set up yet.");
  const res = await fetch(QBO_TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams(body),
  });
  if (!res.ok) {
    const why = (await res.text()).slice(0, 200);
    logQboError("sign-in", res, /"error"\s*:\s*"(\w+)"/.exec(why)?.[1] ?? "");
    // The saved sign-in ran out or was turned off in QuickBooks: trying again won't help, connecting again will.
    if (body.grant_type === "refresh_token" && why.includes("invalid_grant")) {
      throw new Error(CONNECT_AGAIN);
    }
    throw new Error(`QuickBooks sign-in failed (${res.status}): ${why}`);
  }
  return (await res.json()) as TokenResponse;
}

const CONNECT_AGAIN = "QuickBooks needs you to connect again. Go to Settings, QuickBooks Online, and press Connect again.";

function tokenRow(t: TokenResponse) {
  const now = Date.now();
  return {
    access_token: t.access_token,
    refresh_token: t.refresh_token,
    access_expires_at: new Date(now + (t.expires_in - 60) * 1000).toISOString(),
    refresh_expires_at: t.x_refresh_token_expires_in ? new Date(now + t.x_refresh_token_expires_in * 1000).toISOString() : null,
  };
}

/** What goes in the database: the sign-in is stored encrypted, which Intuit requires. */
const lockTokens = <T extends { access_token: string; refresh_token: string }>(row: T, clientSecret: string): T => ({
  ...row,
  access_token: seal(row.access_token, clientSecret),
  refresh_token: seal(row.refresh_token, clientSecret),
});

/** Finish connecting: swap the code from Intuit for tokens and save them (owner only, by row-level security). */
export async function saveConnection(supabase: DB, code: string, realmId: string) {
  const c = qboConfig();
  if (!c) throw new Error("QuickBooks is not set up yet.");
  const t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: c.redirectUri });
  // A different company starts with automatic sending off, until a test bill is checked there.
  const { data: before } = await supabase.from("qbo_connection").select("realm_id").maybeSingle();
  const sameCompany = !!before && unseal(before.realm_id as string, c.clientSecret) === realmId;
  const { error } = await supabase
    .from("qbo_connection")
    .upsert(
      { id: true, realm_id: seal(realmId, c.clientSecret), ...lockTokens(tokenRow(t), c.clientSecret), connected_at: new Date().toISOString(), ...(sameCompany ? {} : { auto_send_bills: false, costs_from: null }) },
      { onConflict: "id" },
    );
  if (error) throw new Error(error.message);
}

/** Turn the link off at Intuit and here. Always forgets the saved sign-in here, even if Intuit doesn't answer. */
export async function removeConnection(supabase: DB): Promise<{ revoked: boolean }> {
  const c = qboConfig();
  const { data } = await supabase.from("qbo_connection").select("refresh_token").maybeSingle();
  let revoked = false;
  const refreshToken = c && data?.refresh_token ? unseal(data.refresh_token as string, c.clientSecret) : null;
  if (c && refreshToken) {
    try {
      const res = await fetch(QBO_REVOKE_URL, {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${c.clientId}:${c.clientSecret}`).toString("base64")}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ token: refreshToken }),
        signal: AbortSignal.timeout(10_000),
      });
      revoked = res.ok;
      if (!res.ok) logQboError("disconnect", res, "");
    } catch (e) {
      console.error("[qbo] disconnect failed:", (e as Error).message);
    }
  }
  const { error } = await supabase.from("qbo_connection").delete().eq("id", true);
  if (error) throw new Error(error.message);
  return { revoked };
}

/** Reads only: which company this is, and whether the names bills and invoices will use exist there. */
export async function checkConnection(supabase: DB): Promise<{ company: string; missing: string[]; tradesMissing: number }> {
  const qb = await qboClient(supabase);
  const r = await qb.call<{ CompanyInfo: { CompanyName: string } }>("GET", `/companyinfo/${qb.conn.realm_id}`);
  const missing: string[] = [];
  for (const [entity, name, label] of [
    ["Account", qb.conn.expense_account, "expense account"],
    ["Item", qb.conn.income_item, "product/service"],
  ] as const) {
    if (!(await qb.findByName(entity, name))) missing.push(`${label} "${name}"`);
  }
  if (qb.conn.use_locations && !(await qb.tracksLocations())) missing.push("Location tracking turned on (Account and settings, Advanced, Categories)");
  const have = await qb.accountsNamed(JOB_ACCOUNTS);
  return { company: r.CompanyInfo.CompanyName, missing, tradesMissing: JOB_ACCOUNTS.length - have.size };
}

/**
 * Adds the job accounts QuickBooks doesn't have yet. They get the same type as
 * the account picked for sub bills: "Construction in progress", a building asset,
 * because we build to keep. An account with one of our older names is renamed, so
 * what's posted there stays with it. Changes nothing else that exists.
 */
export async function addTradeAccounts(supabase: DB): Promise<{ made: number; renamed: number; wrongType: string[] }> {
  const qb = await qboClient(supabase);
  let made = 0;
  let model: Pick<QboAccount, "AccountType" | "AccountSubType"> | null = await qb.accountByName(qb.conn.expense_account);
  if (!model && qb.conn.expense_account === CATCH_ALL) {
    model = { AccountType: "Fixed Asset", AccountSubType: "OtherFixedAssets" };
    await qb.call("POST", "/account", { Name: CATCH_ALL, ...model });
    made++;
  }
  if (!model) throw new Error(`QuickBooks has no account named "${qb.conn.expense_account}". Type one it has as the account for sub bills, then try again.`);
  const have = await qb.accountsNamed(JOB_ACCOUNTS);
  const old = await qb.accountsNamed(Object.keys(RENAMED));
  let renamed = 0;
  for (const name of JOB_ACCOUNTS) {
    if (have.has(name.toLowerCase())) continue;
    const before = Object.keys(RENAMED).find((k) => RENAMED[k] === name);
    const was = before ? old.get(before.toLowerCase()) : undefined;
    // Only one we made (a building asset). A plain "Property tax" expense is someone else's.
    if (was && was.AccountType === "Fixed Asset" && was.AccountType === model.AccountType && was.AccountSubType === model.AccountSubType) {
      // QuickBooks blanks any field left out of an account update, so send it all back.
      await qb.call("POST", "/account", { ...was, Name: name });
      renamed++;
      continue;
    }
    await qb.call("POST", "/account", { Name: name, AccountType: model.AccountType, AccountSubType: model.AccountSubType });
    made++;
  }
  return { made, renamed, wrongType: [...have.values()].filter((a) => a.AccountType !== model.AccountType).map((a) => a.Name) };
}

export type QboAccount = { Id: string; Name: string; AccountType: string; AccountSubType: string };

type Conn = { realm_id: string; access_token: string; refresh_token: string; access_expires_at: string; expense_account: string; income_item: string; use_locations?: boolean };

async function connection(supabase: DB): Promise<Conn> {
  const { data } = await supabase.from("qbo_connection").select("*").maybeSingle();
  if (!data) throw new Error("QuickBooks isn't connected. The owner can connect it in Settings.");
  const c = qboConfig();
  if (!c) throw new Error("QuickBooks is not set up yet.");
  const saved = data as Conn;
  const [realm_id, access_token, refresh_token] = [saved.realm_id, saved.access_token, saved.refresh_token].map((v) => unseal(v, c.clientSecret));
  // Can't be opened: Intuit's client secret was changed since. Connecting again fixes it.
  if (!realm_id || !access_token || !refresh_token) throw new Error(CONNECT_AGAIN);
  const conn: Conn = { ...saved, realm_id, access_token, refresh_token };
  if (new Date(conn.access_expires_at).getTime() > Date.now()) return conn;
  const t = await tokenRequest({ grant_type: "refresh_token", refresh_token: conn.refresh_token });
  const row = tokenRow(t);
  const { error } = await supabase.from("qbo_connection").update(lockTokens(row, c.clientSecret)).eq("id", true);
  if (error) console.error("[qbo] could not save the renewed sign-in:", error.message);
  return { ...conn, ...row };
}

/** A small QuickBooks API client for one request cycle. */
export async function qboClient(supabase: DB) {
  const c = qboConfig();
  if (!c) throw new Error("QuickBooks is not set up yet.");
  const conn = await connection(supabase);
  const base = `${c.apiBase}/v3/company/${conn.realm_id}`;
  // requestId: QuickBooks answers a repeated id with the first result instead of making it again,
  // so a send retried after a lost answer can't make a second bill or invoice.
  const call = async <T,>(method: "GET" | "POST", path: string, body?: unknown, requestId?: string): Promise<T> => {
    const sep = path.includes("?") ? "&" : "?";
    const rid = requestId ? `&requestid=${encodeURIComponent(requestId)}` : "";
    const res = await fetch(`${base}${path}${sep}minorversion=${MINOR_VERSION}${rid}`, {
      method,
      headers: { Authorization: `Bearer ${conn.access_token}`, Accept: "application/json", "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = (await res.json().catch(() => ({}))) as { Fault?: { Error?: { Message?: string; Detail?: string; code?: string }[] } } & T;
    if (!res.ok || json.Fault) {
      const e = json.Fault?.Error?.[0];
      logQboError(`${method} /${path.split(/[/?]/)[1]}`, res, e?.code ?? "");
      throw new Error(`QuickBooks: ${e?.Message ?? res.status}${e?.Detail ? ` (${e.Detail})` : ""}`);
    }
    return json;
  };
  const query = async <T,>(entity: string, where: string): Promise<T[]> => {
    const r = await call<{ QueryResponse: Record<string, T[]> }>("GET", `/query?query=${encodeURIComponent(`select * from ${entity} where ${where}`)}`);
    return r.QueryResponse?.[entity] ?? [];
  };
  /** Every row, a page at a time. */
  const queryAll = async <T,>(entity: string, where: string): Promise<T[]> => {
    const out: T[] = [];
    for (;;) {
      const page = await query<T>(entity, `${where} ORDERBY Id STARTPOSITION ${out.length + 1} MAXRESULTS 1000`);
      out.push(...page);
      if (page.length < 1000) return out;
    }
  };
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

  /** Find a vendor or customer by name, or create it. */
  const findOrCreate = async (entity: "Vendor" | "Customer", name: string): Promise<string> => {
    const clean = name.trim().slice(0, 100);
    const found = await query<{ Id: string }>(entity, `DisplayName = '${esc(clean)}'`);
    if (found[0]) return found[0].Id;
    const made = await call<Record<string, { Id: string }>>("POST", `/${entity.toLowerCase()}`, { DisplayName: clean });
    return made[entity].Id;
  };
  /**
   * The job as a QuickBooks customer, under its client when there is one
   * (Client:Job), so bills (costs) and invoices (income) land on the same job.
   */
  const findOrCreateJob = async (job: string, client: string | null): Promise<string> => {
    const name = job.trim().slice(0, 100);
    const found = await query<{ Id: string }>("Customer", `DisplayName = '${esc(name)}'`);
    if (found[0]) return found[0].Id;
    const parent = client && client.trim().toLowerCase() !== name.toLowerCase() ? await findOrCreate("Customer", client) : null;
    const made = await call<{ Customer: { Id: string } }>("POST", "/customer", {
      DisplayName: name,
      ...(parent ? { ParentRef: { value: parent }, Job: true, BillWithParent: true } : {}),
    });
    return made.Customer.Id;
  };
  const tracksLocations = async (): Promise<boolean> =>
    (await call<{ Preferences?: { AccountingInfoPrefs?: { TrackDepartments?: boolean } } }>("GET", "/preferences")).Preferences?.AccountingInfoPrefs?.TrackDepartments === true;
  let tracking: Promise<boolean> | null = null;
  /**
   * The Location named after the job (QuickBooks' API calls it a Department), made if it isn't
   * there. Null when the owner hasn't turned Locations on in Settings. When they have, a bill
   * must never go without one: it would fall out of the job's balance sheet.
   */
  const locationFor = async (job: string): Promise<string | null> => {
    if (!conn.use_locations) return null;
    if (!(await (tracking ??= tracksLocations()))) {
      throw new Error("Location tracking is off in QuickBooks, so this wasn't sent. Turn it on there (Account and settings, Advanced, Categories), or untick Locations in Settings here.");
    }
    const name = job.trim().slice(0, 100);
    // Name is the Location's own name, so one grouped under a parent (its LLC) is found too.
    const found = await query<{ Id: string }>("Department", `Name = '${esc(name)}'`);
    if (found.length > 1) throw new Error(`QuickBooks has more than one Location named "${name}", so this wasn't sent. Rename or hide the extra one there.`);
    return found[0]?.Id ?? (await call<{ Department: { Id: string } }>("POST", "/department", { Name: name })).Department.Id;
  };
  /** Open balance of bills or invoices already sent, by QuickBooks id. */
  const balances = async (entity: "Bill" | "Invoice", ids: string[]): Promise<Map<string, { balance: number; total: number }>> => {
    const out = new Map<string, { balance: number; total: number }>();
    for (let i = 0; i < ids.length; i += 100) {
      const chunk = ids.slice(i, i + 100).map((x) => `'${esc(x)}'`).join(", ");
      for (const r of await query<{ Id: string; Balance: number; TotalAmt: number }>(entity, `Id IN (${chunk})`)) {
        out.set(r.Id, { balance: Number(r.Balance), total: Number(r.TotalAmt) });
      }
    }
    return out;
  };
  /** Whole records by QuickBooks id. One that was deleted there just isn't in the answer. */
  const byIds = async <T,>(entity: string, ids: string[]): Promise<T[]> => {
    const out: T[] = [];
    for (let i = 0; i < ids.length; i += 100) {
      out.push(...(await query<T>(entity, `Id IN (${ids.slice(i, i + 100).map((x) => `'${esc(x)}'`).join(", ")}) MAXRESULTS 1000`)));
    }
    return out;
  };
  /** The id behind each name, by lowercase name. Looks only: makes nothing. */
  const idsByName = async (entity: "Vendor" | "Customer", names: string[]): Promise<Map<string, string>> => {
    const all = [...new Set(names.map((n) => n.trim().slice(0, 100)))];
    const out = new Map<string, string>();
    for (let i = 0; i < all.length; i += 30) {
      const rows = await query<{ Id: string; DisplayName: string }>(entity, `DisplayName IN (${all.slice(i, i + 30).map((n) => `'${esc(n)}'`).join(", ")}) MAXRESULTS 1000`);
      for (const r of rows) out.set(r.DisplayName.trim().toLowerCase(), r.Id);
    }
    return out;
  };
  const findByName = async (entity: "Account" | "Item", name: string): Promise<string | null> =>
    (await query<{ Id: string }>(entity, `Name = '${esc(name)}'`))[0]?.Id ?? null;
  const byName = async (entity: "Account" | "Item", name: string): Promise<string> => {
    const id = await findByName(entity, name);
    if (!id) throw new Error(`QuickBooks has no ${entity.toLowerCase()} named "${name}". Change it in Settings or add it in QuickBooks.`);
    return id;
  };

  const accountsNamed = async (names: string[]): Promise<Map<string, QboAccount>> => {
    const rows = await query<QboAccount>("Account", `Name IN (${names.map((n) => `'${esc(n)}'`).join(", ")}) MAXRESULTS 1000`);
    return new Map(rows.map((a) => [a.Name.toLowerCase(), a]));
  };
  const accountByName = async (name: string) => (await accountsNamed([name])).get(name.trim().toLowerCase()) ?? null;
  /** The account a sub bill posts to: its trade's, or the one picked in Settings when the trade isn't known. Client jobs have their own. */
  const billAccount = async (trade: string | null, clientJob = false): Promise<string> => {
    if (clientJob) return byName("Account", CLIENT_JOB_ACCOUNT);
    if (!trade) return byName("Account", conn.expense_account);
    const found = await accountsNamed([conn.expense_account, trade]);
    const own = found.get(trade.toLowerCase());
    if (!own) throw new Error(`QuickBooks has no "${trade}" account yet. An owner can press "Set up job accounts" in Settings.`);
    const model = found.get(conn.expense_account.trim().toLowerCase());
    if (!model) throw new Error(`QuickBooks has no account named "${conn.expense_account}". Change it in Settings or add it in QuickBooks.`);
    // Same name, different kind of account (say, an office expense): the bill would land in the wrong part of the books.
    if (own.AccountType !== model.AccountType) {
      throw new Error(`"${trade}" in QuickBooks is a different type of account (${own.AccountType}) than "${conn.expense_account}" (${model.AccountType}). Fix its type or rename it in QuickBooks.`);
    }
    return own.Id;
  };

  return { conn, call, query, queryAll, findOrCreate, findOrCreateJob, locationFor, tracksLocations, balances, byIds, idsByName, findByName, byName, accountsNamed, accountByName, billAccount };
}

/** One account's part of a bill. */
export type BillLine = { description: string; amount: number };
export type BillInput = { vendor: string; job: string; client?: string | null; date: string; docNumber: string | null; amount: number; lines: BillLine[] };
export type InvoiceInput = { customer: string; client?: string | null; date: string; dueDate: string | null; docNumber: string; lines: { description: string; amount: number }[] };

export const SENT_NOTE = "Sent by Job Manager";

/** The Bill as QuickBooks wants it: one line per trade, each tagged to the job (customer) for job costing. */
export function billPayload(b: BillInput, ids: { vendorId: string; accountIds: string[]; jobCustomerId: string; locationId?: string | null }) {
  return {
    VendorRef: { value: ids.vendorId },
    // How the cost reader knows this bill is already a cost here, even if the link wasn't saved.
    PrivateNote: SENT_NOTE,
    TxnDate: b.date,
    ...(ids.locationId ? { DepartmentRef: { value: ids.locationId } } : {}),
    ...(b.docNumber ? { DocNumber: b.docNumber.slice(0, 21) } : {}),
    Line: b.lines.map((l, n) => ({
      Amount: l.amount,
      Description: l.description.slice(0, 4000),
      DetailType: "AccountBasedExpenseLineDetail",
      AccountBasedExpenseLineDetail: {
        AccountRef: { value: ids.accountIds[n] },
        CustomerRef: { value: ids.jobCustomerId },
        BillableStatus: "NotBillable",
      },
    })),
  };
}

export function invoicePayload(i: InvoiceInput, ids: { customerId: string; itemId: string; locationId?: string | null }) {
  return {
    CustomerRef: { value: ids.customerId },
    TxnDate: i.date,
    ...(ids.locationId ? { DepartmentRef: { value: ids.locationId } } : {}),
    ...(i.dueDate ? { DueDate: i.dueDate } : {}),
    DocNumber: i.docNumber.slice(0, 21),
    Line: i.lines.map((l) => ({
      Amount: l.amount,
      Description: l.description.slice(0, 4000),
      DetailType: "SalesItemLineDetail",
      SalesItemLineDetail: { ItemRef: { value: ids.itemId }, Qty: 1, UnitPrice: l.amount },
    })),
  };
}

// ---------------------------------------------------------------------------
// CSV exports for QuickBooks' own import screens (works with no connection).
// ---------------------------------------------------------------------------

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  // Keep spreadsheet formulas from running; plain numbers (credits like -12.50) stay numbers.
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export const toCsv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

const mdY = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${m}/${d}/${y}`;
};

/** QuickBooks Online "Import bills" layout: a bill with several lines repeats its own columns. */
export function billsCsv(bills: (Omit<BillInput, "lines"> & { lines: (BillLine & { account: string })[] })[]): string {
  return toCsv([
    ["Bill No", "Supplier", "Bill Date", "Due Date", "Terms", "Location", "Memo", "Account", "Line Description", "Line Amount", "Customer/Project"],
    ...bills.flatMap((b) => b.lines.map((l) => [b.docNumber ?? "", b.vendor, mdY(b.date), mdY(b.date), "", "", b.job, l.account, l.description, l.amount.toFixed(2), b.job])),
  ]);
}

/** QuickBooks Online "Import invoices" layout. */
export function invoicesCsv(invoices: (InvoiceInput & { item: string })[]): string {
  return toCsv([
    ["InvoiceNo", "Customer", "InvoiceDate", "DueDate", "Item(Product/Service)", "ItemDescription", "ItemQuantity", "ItemRate", "ItemAmount"],
    ...invoices.flatMap((i) =>
      i.lines.map((l) => [i.docNumber, i.customer, mdY(i.date), i.dueDate ? mdY(i.dueDate) : "", i.item, l.description, 1, l.amount.toFixed(2), l.amount.toFixed(2)]),
    ),
  ]);
}
