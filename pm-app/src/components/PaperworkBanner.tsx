import type { PaperworkStatus } from "@/lib/sub-paperwork";

/** Shown at the top of every sub portal page, so nobody wonders why they can't bill. */
export function PaperworkBanner({ status }: { status: PaperworkStatus }) {
  if (status.blocked) {
    return (
      <div className="banner-bad no-print" role="alert">
        <div className="banner-title">🔒 Invoices are locked until your paperwork is up to date</div>
        <div>Still needed: {status.missing.join("; ")}.</div>
        <div className="small hide-sm">It takes a couple of minutes: enter the dates and upload your certificate of insurance and W-9. Invoices open up as soon as you save.</div>
        <a className="btn primary" href="/sub/paperwork">Update my paperwork</a>
      </div>
    );
  }
  if (status.warnings.length) {
    return (
      <div className="banner-warn no-print" role="status">
        <div className="banner-title">Heads up: {status.warnings.join(" ")}</div>
        <div className="small">Upload your renewed certificate before then. If it lapses, you won&apos;t be able to send invoices until it&apos;s updated.</div>
        <a className="btn" href="/sub/paperwork">Update my paperwork</a>
      </div>
    );
  }
  return null;
}

/** The short rule, for bid invites and contracts. */
export function PaperworkRule() {
  return (
    <p className="small notice paper-rule" style={{ margin: "0 0 0.75rem" }}>
      <strong>To get paid:</strong> keep your liability insurance, workers comp (unless you have no employees) and W-9 current in{" "}
      <a href="/sub/paperwork">My paperwork</a>. Invoices can&apos;t be sent while any of them is missing or expired.
    </p>
  );
}
