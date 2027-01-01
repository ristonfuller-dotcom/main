import { date } from "@/lib/format";
import type { Signatures } from "@/lib/contract";

const who = (name: string | null, title: string | null) => [name, title].filter(Boolean).join(", ");

/** Both signatures at the bottom of a contract. */
export function SignatureLines({ s, us, them, savedLater, needed = true }: { s: Signatures; us: string; them: string; savedLater?: string; needed?: boolean }) {
  return (
    <section>
      <h3 style={{ marginBottom: 4 }}>Signatures</h3>
      <div className="grid-2">
        <div>
          <div className="small muted">For {us}</div>
          {s.company_signed_at ? (
            <>
              <div className="signature">{s.company_signed_name}</div>
              <div className="small">{who(s.company_signed_name, s.company_signed_title)}</div>
              <div className="small muted">Signed electronically {date(s.company_signed_at)} (Alaska time)</div>
            </>
          ) : (
            <div className="small muted">{s.signed_how === "paper" ? "See the paper copy" : "Not signed yet"}</div>
          )}
        </div>
        <div>
          <div className="small muted">For {them}</div>
          {s.signed_at ? (
            <>
              <div className="signature">{s.signed_name}</div>
              <div className="small">{who(s.signed_name, s.signed_title)}</div>
              <div className="small muted">
                {s.signed_how === "paper" ? `Signed on paper, recorded ${date(s.signed_at)}` : `Signed electronically ${date(s.signed_at)} (Alaska time)`}
              </div>
            </>
          ) : (
            <div className="small muted">{needed ? "Not signed yet" : "This contract was set up before signing in the app. No signature needed here."}</div>
          )}
        </div>
      </div>
      {savedLater ? <p className="small muted">Signed before the app kept a copy at signing. This page was saved {date(savedLater)}.</p> : null}
    </section>
  );
}
