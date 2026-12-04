"use client";

import { useActionState, useState } from "react";
import { makePasswordLink, type PasswordLinkState } from "./actions";

/** Owner's "Reset password" button on a Team row. */
export function PasswordLinkButton({ id }: { id: string }) {
  const [state, action, busy] = useActionState<PasswordLinkState, FormData>(makePasswordLink, null);
  const [copied, setCopied] = useState(false);
  return (
    <form action={action} className="stack" style={{ gap: 6 }}>
      <input type="hidden" name="id" value={id} />
      <button className="btn small" disabled={busy}>{busy ? "Sending..." : "Reset password"}</button>
      {state?.ok ? <span className="small success" style={{ margin: 0 }}>{state.ok}</span> : null}
      {state?.error ? <span className="small error" style={{ margin: 0 }}>{state.error}</span> : null}
      {state?.link ? (
        <div className="row">
          <input readOnly value={state.link} style={{ flex: 1, minWidth: 160 }} onFocus={(e) => e.target.select()} aria-label="Password link" />
          <button
            type="button"
            className="btn small"
            onClick={async () => {
              await navigator.clipboard.writeText(state.link!);
              setCopied(true);
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      ) : null}
    </form>
  );
}
