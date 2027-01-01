"use client";

import { useActionState, useState } from "react";
import { signUp } from "@/app/sub/actions";

/**
 * A sub's first time in: two questions, then they land on the page they came
 * for. Nobody is stuck here: not needing a registration, or not having the
 * number on hand, are both fine answers.
 */
export function SubSignUp({ name }: { name: string }) {
  const [state, action, saving] = useActionState(signUp, {});
  const [legal, setLegal] = useState(name);
  const [has, setHas] = useState("");
  const [no, setNo] = useState("");
  const pick = (value: string, label: React.ReactNode) => (
    <label className="check">
      <input type="radio" name="license" value={value} required checked={has === value} onChange={() => setHas(value)} />
      <span>{label}</span>
    </label>
  );
  return (
    <>
      <h1>Welcome. Two quick questions first</h1>
      <p className="muted" style={{ marginTop: 0 }}>They go on your contracts. We only ask once.</p>
      <form action={action} className="card stack" id="sign-up">
        <label>
          Your company&apos;s exact legal name
          <input name="legal_name" required maxLength={200} value={legal} onChange={(e) => setLegal(e.target.value)} placeholder="e.g. Example Plumbing LLC" autoComplete="organization" />
          <span className="small muted" style={{ fontWeight: 400 }}>The way it&apos;s registered, with LLC or Inc. if it has one. No company? Use your own full name.</span>
        </label>
        <fieldset className="extra-q">
          <legend>Are you registered as a contractor with the State of Alaska?</legend>
          <p className="small muted" style={{ margin: 0 }}>
            Alaska requires it for anyone who bids on or does construction work as their own business, subs included. Your number is on the certificate the state sent you.
          </p>
          {pick("yes", "Yes")}
          {has === "yes" && (
            <label>Registration number<input name="license_no" required maxLength={40} value={no} onChange={(e) => setNo(e.target.value)} autoComplete="off" /></label>
          )}
          {pick("later", "Yes, but I don't have the number with me. I'll add it later.")}
          {pick("no", "My work doesn't need one. For example, I only supply materials.")}
        </fieldset>
        {state.error && <p className="error" role="alert" style={{ margin: 0 }}>{state.error}</p>}
        <div><button className="btn primary" disabled={saving}>{saving ? "Saving…" : "Continue"}</button></div>
      </form>
    </>
  );
}
