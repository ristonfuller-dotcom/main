// The hourly look at each connected mailbox: find conversations with something new, have
// Claude sort them, and keep the to-do list in step through the same rules the connector
// uses (track_email and finish_email in src/lib/mcp/tools.ts).
import "server-only";
import { asAdmin } from "./local/db";
import { todayLocal } from "./format";
import { publicUrl } from "./notify";
import { finishEmail, ToolInputError, trackEmail } from "./mcp/tools";
import { accessToken, conversation, folders, messagesSince, outlookConfig, OutlookError, type Connection, type Message, type Problem } from "./outlook";
import { readConversation, type Reading } from "./outlook-read";

/** Conversations read in one check, so one busy day can't use up the month. The rest wait an hour. */
const MAX_PER_CHECK = 60;
const AT_ONCE = 4;
/** Mail can land a little out of order, so look back over the edge each time. */
const OVERLAP_MS = 15 * 60_000;
const MAX_TRIES = 3;
const KEEP_MESSAGES = 8;
const KEEP_CHARS = 2500;

const address = (p?: { emailAddress?: { address?: string } }) => (p?.emailAddress?.address ?? "").toLowerCase();
const label = (p?: { emailAddress?: { name?: string; address?: string } }) => {
  const { name, address: a } = p?.emailAddress ?? {};
  return name && a && name !== a ? `${name} <${a}>` : a || name || "";
};

/** Sent to a list or by an autoresponder: nobody is waiting for an answer to these. */
export function isBulk(m: Pick<Message, "internetMessageHeaders">): boolean {
  return (m.internetMessageHeaders ?? []).some(({ name, value }) => {
    const n = name.toLowerCase();
    const v = value.trim().toLowerCase();
    return n === "list-unsubscribe" || (n === "precedence" && ["bulk", "list", "junk", "auto_reply"].includes(v)) || (n === "auto-submitted" && v.startsWith("auto-replied"));
  });
}

type Known = { title: string; email_state: string; email_at: string; done_at: string | null };
type Result = { status: "checked"; read: number; changed: number } | { status: "stopped"; problem: Problem } | { status: "busy" | "not_connected" };

/** Check one person's mailbox. Never throws, and only one check of a mailbox runs at a time. */
export async function checkMailbox(userId: string): Promise<Result> {
  if (!outlookConfig()) return { status: "not_connected" };
  const { rows } = await asAdmin((db) =>
    db.query<Connection>(
      `update public.outlook_connections c set checking_since = now()
         from public.profiles p
        where c.user_id = $1 and p.id = c.user_id and p.role = 'owner' and (c.checking_since is null or c.checking_since < now() - interval '30 minutes')
        returning c.user_id, c.email, c.access_token, c.refresh_token, c.access_expires_at, c.connected_at, c.read_through, c.skip_property`,
      [userId],
    ),
  );
  if (!rows[0]) return { status: "busy" };
  let problem: Problem | null = null;
  let out: Result;
  try {
    out = await check(rows[0]);
  } catch (e) {
    // Only the kind of error: its words could hold something from the mail.
    if (!(e instanceof OutlookError)) console.error("[outlook] check failed:", (e as Error).name);
    problem = e instanceof OutlookError ? e.problem : "error";
    out = { status: "stopped", problem };
  }
  await asAdmin((db) =>
    // If they connected again meanwhile, the old sign-in's trouble isn't the new one's.
    db.query(
      `update public.outlook_connections set checking_since = null, problem = case when connected_at = $3 then $2 else problem end,
         checked_at = case when $2::text is null then now() else checked_at end where user_id = $1`,
      [userId, problem, rows[0].connected_at],
    ),
  );
  return out;
}

async function check(conn: Connection): Promise<Result> {
  const token = await accessToken(conn);
  const me = conn.user_id;
  const [where, found, info] = await Promise.all([
    folders(token),
    messagesSince(token, new Date(new Date(conn.read_through).getTime() - OVERLAP_MS)),
    asAdmin(async (db) => ({
      name: (await db.query<{ name: string }>("select coalesce(nullif(full_name, ''), email) as name from public.profiles where id = $1", [me])).rows[0].name,
      jobs: (await db.query<{ number: number; name: string }>("select number, name from public.projects where status not in ('done', 'lost') order by number desc limit 60")).rows,
    })),
  ]);
  const real = (m: Message) => !m.isDraft && !where.skip.has(m.parentFolderId);
  const mine = (m: Message) => m.parentFolderId === where.sent || address(m.from) === (conn.email ?? "").toLowerCase();

  // One entry per conversation, oldest first, with its newest message.
  const newest = new Map<string, Message>();
  const wrote = new Set<string>();
  for (const m of found.messages.filter(real)) {
    newest.delete(m.conversationId);
    newest.set(m.conversationId, m);
    if (mine(m)) wrote.add(m.conversationId);
  }
  const ids = [...newest.keys()];
  const { seen, known } = await asAdmin(async (db) => ({
    seen: new Map((await db.query<{ conversation_id: string; last_at: string; tries: number }>("select conversation_id, last_at, tries from public.outlook_seen where user_id = $1 and conversation_id = any($2)", [me, ids])).rows.map((r) => [r.conversation_id, r])),
    known: new Map((await db.query<Known & { email_key: string }>("select email_key, title, email_state, email_at, done_at from public.waiting_items where email_user = $1 and email_key = any($2)", [me, ids])).rows.map((r) => [r.email_key, r])),
  }));
  const todo = ids.filter((id) => {
    const m = newest.get(id)!;
    const at = Date.parse(m.receivedDateTime);
    const s = seen.get(id);
    const k = known.get(id);
    if (s && at <= Date.parse(s.last_at)) return false;
    if (k && (at <= Date.parse(k.email_at) || (k.done_at && at <= Date.parse(k.done_at)))) return false;
    return !!k || wrote.has(id) || !isBulk(m);
  });

  const now = todo.slice(0, MAX_PER_CHECK);
  let changed = 0;
  let retry = false;
  const queue = [...now];
  let stop: unknown;
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let id = queue.shift(); id && !stop; id = queue.shift()) {
        try {
          const r = await one(id);
          if (r === "changed") changed++;
          if (r === "retry") retry = true;
        } catch (e) {
          stop ??= e;
        }
      }
    }),
  );
  if (stop) throw stop;

  // Move on only once everything up to here is dealt with; what was read isn't paid for again.
  const last = found.messages.at(-1);
  if (last && !retry && now.length === todo.length) {
    await asAdmin((db) => db.query("update public.outlook_connections set read_through = greatest(read_through, $2) where user_id = $1 and connected_at = $3", [me, last.receivedDateTime, conn.connected_at]));
    await asAdmin((db) => db.query("delete from public.outlook_seen where user_id = $1 and updated_at < now() - interval '60 days'", [me]));
  }
  return { status: "checked", read: now.length, changed };

  async function one(id: string): Promise<"changed" | "same" | "retry"> {
    const thread = (await conversation(token, id)).filter(real);
    const m = thread.at(-1);
    if (!m) return "same";
    const k = known.get(id) ?? null;
    const reading = await readConversation(me, {
      today: todayLocal(),
      person: `${info.name} <${conn.email ?? ""}>`,
      tracked: k ? { state: k.done_at ? "finished" : k.email_state, title: k.title } : null,
      jobs: info.jobs,
      subject: m.subject ?? "",
      messages: thread.slice(-KEEP_MESSAGES).map((x) => ({
        mine: mine(x),
        from: label(x.from),
        to: (x.toRecipients ?? []).slice(0, 10).map(label),
        cc: (x.ccRecipients ?? []).slice(0, 10).map(label),
        at: x.receivedDateTime,
        text: (x.uniqueBody?.content ?? "").replace(/\s*\n\s*\n\s*/g, "\n\n").trim().slice(0, KEEP_CHARS),
      })),
    });
    const at = new Date(m.receivedDateTime).toISOString();
    if (!reading) {
      const tries = (seen.get(id)?.tries ?? 0) + 1;
      if (tries < MAX_TRIES) {
        await asAdmin((db) =>
          db.query(
            `insert into public.outlook_seen (user_id, conversation_id, last_at, tries) values ($1, $2, 'epoch', 1)
             on conflict (user_id, conversation_id) do update set tries = outlook_seen.tries + 1, updated_at = now()`,
            [me, id],
          ),
        );
        return "retry";
      }
    }
    const result = await apply(id, m, thread, reading ?? unread(m, mine(m)), k);
    await asAdmin((db) =>
      db.query(
        `insert into public.outlook_seen (user_id, conversation_id, last_at) values ($1, $2, $3)
         on conflict (user_id, conversation_id) do update set last_at = greatest(outlook_seen.last_at, excluded.last_at), tries = 0, updated_at = now()`,
        [me, id, at],
      ),
    );
    return result;
  }

  async function apply(id: string, m: Message, thread: Message[], r: Reading, k: Known | null): Promise<"changed" | "same"> {
    const ctx = { userId: me, origin: publicUrl(), who: "Outlook check" };
    const open = !!k && !k.done_at;
    try {
      if (r.decision === "settled") {
        if (!open) return "same";
        await finishEmail.run({ conversation_id: id, note: r.details || "The newest email shows it's finished." }, ctx);
        return "changed";
      }
      if (r.decision === "nothing") return "same";
      // Something already on the list was put there on purpose, so these two only keep new ones off.
      if (!open && (r.personal || (r.property_management && conn.skip_property))) return "same";
      // Facts come from the message itself; Claude only writes the words.
      const theirs = [...thread].reverse().find((x) => !mine(x));
      const other = theirs ? theirs.from : m.toRecipients?.[0];
      const due = /^\d{4}-\d{2}-\d{2}$/.test(r.due_date) && r.due_date >= todayLocal() && r.due_date <= todayLocal(366) ? r.due_date : undefined;
      const out = (await trackEmail.run(
        {
          conversation_id: id,
          state: r.decision,
          title: r.title.trim() || `Read the email: ${m.subject || "no subject"}`,
          from: r.who.trim() || label(other) || "Unknown sender",
          last_message_at: new Date(m.receivedDateTime).toISOString(),
          subject: m.subject || undefined,
          contact: address(other) || undefined,
          email_link: m.webLink,
          details: r.details || undefined,
          due_date: due && realDay(due) ? due : undefined,
          job: info.jobs.some((j) => j.number === r.job_number) ? String(r.job_number) : undefined,
        },
        ctx,
      )) as { status: string };
      return ["added", "updated", "reopened"].includes(out.status) ? "changed" : "same";
    } catch (e) {
      if (!(e instanceof ToolInputError)) throw e;
      // Someone else's item already covers it.
      console.error("[outlook] an email couldn't go on the list");
      return "same";
    }
  }
}

const realDay = (d: string) => {
  const t = new Date(`${d}T12:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
};

/** Claude couldn't sort it after a few tries: put it in front of the person rather than drop it. */
const unread = (m: Message, mine: boolean): Reading => ({
  decision: mine ? "nothing" : "answer",
  property_management: false,
  personal: false,
  title: `Read the email: ${m.subject || "no subject"}`.slice(0, 200),
  who: "",
  details: "This one couldn't be sorted automatically, so open it and see if it needs anything.",
  due_date: "",
  job_number: 0,
});

/** Every connected mailbox, one after the other. */
export async function checkAllMailboxes(): Promise<void> {
  if (!outlookConfig()) return;
  const { rows } = await asAdmin((db) => db.query<{ user_id: string }>("select user_id from public.outlook_connections order by checked_at nulls first"));
  for (const r of rows) await checkMailbox(r.user_id);
}

export type OutlookStatus = { email: string | null; connected_at: string; checked_at: string | null; checking: boolean; problem: Problem | null; skip_property: boolean };

export async function outlookStatus(userId: string): Promise<OutlookStatus | null> {
  if (process.env.PM_LOCAL !== "1") return null;
  const { rows } = await asAdmin((db) =>
    db.query<OutlookStatus>(
      `select email, connected_at, checked_at, coalesce(checking_since > now() - interval '30 minutes', false) as checking, problem, skip_property
         from public.outlook_connections where user_id = $1`,
      [userId],
    ),
  );
  return rows[0] ?? null;
}
