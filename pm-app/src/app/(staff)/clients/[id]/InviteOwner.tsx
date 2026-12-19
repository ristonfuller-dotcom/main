"use client";

import { useActionState, useState } from "react";
import { inviteOwner, type OwnerInviteState } from "../actions";

/** "Invite to owner portal" with a copyable link, like Settings > Team invites. */
export function InviteOwner({ clientId, again }: { clientId: string; again: boolean }) {
  const [state, action, busy] = useActionState<OwnerInviteState, FormData>(inviteOwner, null);
  const [copied, setCopied] = useState(false);
  return (
    <form action={action} className="stack" style={{ gap: 8 }} onSubmit={() => setCopied(false)}>
      <input type="hidden" name="client_id" value={clientId} />
      <div>
        <button className="btn primary" disabled={busy}>{busy ? "Sending..." : again ? "Send owner portal link again" : "Invite to owner portal"}</button>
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
    </form>
  );
}
