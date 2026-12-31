import Link from "next/link";
import { date } from "@/lib/format";
import { PROBLEM_TEXT } from "@/lib/outlook";
import { outlookStatus } from "@/lib/outlook-check";

/** Above the Emails list: when the mailbox was last checked, or why it stopped. A quiet list must not look like an empty inbox. */
export async function OutlookNote({ userId }: { userId: string }) {
  const st = await outlookStatus(userId);
  if (!st) return null;
  const last = st.checked_at ? `Outlook last checked ${date(st.checked_at)}.` : "Outlook hasn't been checked yet.";
  return st.problem ? (
    <p className="error">{PROBLEM_TEXT[st.problem]} {last} <Link href="/settings#outlook">Outlook settings</Link></p>
  ) : (
    <p className="small muted" style={{ margin: 0 }}>{st.checking ? "Checking Outlook now. " : ""}{last}</p>
  );
}
