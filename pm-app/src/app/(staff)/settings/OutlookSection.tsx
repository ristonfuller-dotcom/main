// Settings > Outlook: each owner connects their own mailbox, read-only, and only sees
// their own connection here.
import { date } from "@/lib/format";
import { outlookConfig, PROBLEM_TEXT } from "@/lib/outlook";
import { outlookStatus } from "@/lib/outlook-check";
import type { Profile } from "@/lib/types";
import { checkOutlookNow, disconnectOutlook, saveOutlookRules } from "./outlook-actions";

const NOTES: Record<string, { ok?: boolean; text: string }> = {
  connected: { ok: true, text: "Outlook is connected. The first look at your mail is running and can take a few minutes." },
  checking: { ok: true, text: "Checking your mail now. It can take a few minutes; reload to see when it's done." },
  saved: { ok: true, text: "Saved." },
  disconnected: { ok: true, text: "Outlook is disconnected and the sign-in is deleted here. What's on your list stays. To remove it at Microsoft too, go to myapps.microsoft.com." },
  admin: { text: "Microsoft wants an admin of your Microsoft 365 to approve this first. Ask them to grant consent for Job Manager, then connect again." },
  declined: { text: "Microsoft didn't connect it because the sign-in was cancelled or refused." },
  "too-much": { text: "Microsoft gave this app more than reading mail, so it wasn't connected. In the app registration, leave only Mail.Read and User.Read, then connect again." },
  key: { text: "Microsoft didn't accept the app's key. Check MS_CLIENT_ID and MS_CLIENT_SECRET in Railway." },
  failed: { text: "Connecting to Outlook didn't work. Try again." },
  unavailable: { text: "Outlook isn't set up on this copy of the app yet." },
};

export async function OutlookSection({ me, note }: { me: Profile; note?: string }) {
  if (me.role !== "owner" || process.env.PM_LOCAL !== "1") return null;
  const ready = !!outlookConfig();
  const st = await outlookStatus(me.id);
  const said = note ? NOTES[note] : undefined;
  return (
    <section className="card stack" id="outlook">
      <h2 style={{ margin: 0 }}>Outlook email</h2>
      {said && <p className={said.ok ? "success" : "error"}>{said.text}</p>}
      <p className="small muted" style={{ margin: 0 }}>
        Once an hour, Job Manager looks at your new mail and puts the emails that need something on your to-do list: ones to answer, ones where you
        said you&apos;d get back to them, and ones you&apos;re waiting on. When you&apos;ve answered, it checks them off. It can only read: it can&apos;t send, move
        or delete mail. Claude reads the new conversations to sort them. Only a short summary and a link are saved here, and only you see yours unless you hand one to someone.
      </p>
      {st ? (
        <>
          {st.problem && <p className="error">{PROBLEM_TEXT[st.problem]}</p>}
          <p className="small" style={{ margin: 0 }}>
            Connected to <strong>{st.email}</strong>. {st.checking ? "Checking now." : st.checked_at ? `Last checked ${date(st.checked_at)}.` : "Not checked yet."}
          </p>
          <form action={saveOutlookRules} className="row" style={{ alignItems: "center" }}>
            <label className="check">
              <input type="checkbox" name="skip_property" defaultChecked={st.skip_property} /> Leave out property management: leases, tenants and rent
            </label>
            <button className="btn small">Save</button>
          </form>
          <div className="row">
            {ready && <form action={checkOutlookNow}><button className="btn" disabled={st.checking}>Check now</button></form>}
            {ready && <a className={`btn${st.problem === "sign_in" || st.problem === "key" ? " primary" : ""}`} href="/outlook/connect">Sign in again</a>}
            <form action={disconnectOutlook}><button className="btn danger">Disconnect</button></form>
          </div>
        </>
      ) : ready ? (
        <div><a className="btn primary" href="/outlook/connect">Connect Outlook</a></div>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>Not turned on yet. It needs an app registration in your Microsoft 365, then four settings in Railway.</p>
      )}
    </section>
  );
}
