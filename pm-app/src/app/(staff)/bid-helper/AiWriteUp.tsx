"use client";

import { useActionState } from "react";
import { aiWriteUp, type WriteUpState } from "./actions";

function Rendered({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) out.push(<ul key={out.length}>{list.map((l, i) => <li key={i}>{l}</li>)}</ul>);
    list = [];
  };
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/\*\*/g, "");
    if (/^[-*] /.test(line)) { list.push(line.slice(2)); continue; }
    flush();
    if (!line) continue;
    if (line.startsWith("#")) out.push(<h3 key={out.length} style={{ marginBottom: 0 }}>{line.replace(/^#+\s*/, "")}</h3>);
    else out.push(<p key={out.length} style={{ margin: "0.25rem 0" }}>{line}</p>);
  }
  flush();
  return <div>{out}</div>;
}

export function AiWriteUp({ input, enabled }: { input: string; enabled: boolean }) {
  const [state, action, pending] = useActionState<WriteUpState, FormData>(aiWriteUp, {});
  return (
    <form action={action} className="card stack">
      <h2 style={{ margin: 0 }}>AI write-up</h2>
      {!enabled ? (
        <p className="muted small" style={{ margin: 0 }}>
          Off for now. Once an Anthropic API key is added to the app&apos;s settings file, this writes a plain-English
          summary of these numbers: which lines to double-check, what the past jobs may not cover, and a draft scope for the client.
        </p>
      ) : (
        <>
          <input type="hidden" name="input" value={input} />
          <label>Anything special about this job? (optional)
            <textarea name="notes" rows={2} placeholder="e.g. Slab on grade, winter start, long gravel driveway, 3 stories" />
          </label>
          <div><button className="btn primary" disabled={pending}>{pending ? "Writing… (about a minute)" : "Write it up"}</button></div>
          {state.error && <p className="error">{state.error}</p>}
          {state.text && <Rendered text={state.text} />}
        </>
      )}
    </form>
  );
}
