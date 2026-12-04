"use client";

import { useActionState, useState } from "react";
import { inviteUser, type InviteState } from "./actions";

export function InviteForm() {
  const [state, action, busy] = useActionState<InviteState, FormData>(inviteUser, null);
  const [copied, setCopied] = useState(false);
  return (
    <form action={action} className="stack" style={{ marginTop: 12 }} onSubmit={() => setCopied(false)}>
      <h3 style={{ margin: 0 }}>Invite someone</h3>
      <div className="row">
        <input name="email" type="email" required placeholder="their@email.com" aria-label="Email" style={{ flex: 1, minWidth: 200 }} />
        <select name="role" defaultValue="crew" aria-label="Role">
          <option value="crew">Crew</option>
          <option value="owner">Owner (full access)</option>
        </select>
        <button className="btn" disabled={busy}>{busy ? "Sending..." : "Send invite"}</button>
      </div>
      {state?.ok ? <p className="success" style={{ margin: 0 }}>{state.ok}</p> : null}
      {state?.error ? <p className="error" style={{ margin: 0 }}>{state.error}</p> : null}
      {state?.link ? (
        <div className="row">
          <input readOnly value={state.link} style={{ flex: 1 }} onFocus={(e) => e.target.select()} aria-label="Sign-in link" />
          <button
            type="button"
            className="btn"
            onClick={async () => {
              await navigator.clipboard.writeText(state.link!);
              setCopied(true);
            }}
          >
            {copied ? "Copied" : "Copy link"}
          </button>
        </div>
      ) : null}
      {state?.link ? (
        <p className="small muted" style={{ margin: 0 }}>This link lets {state.email} pick a password and sign in. It works once and expires in 7 days. Only send it to them.</p>
      ) : null}
    </form>
  );
}
