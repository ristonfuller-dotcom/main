export const metadata = { title: "Privacy policy" };

/** Public page: Intuit needs a working link to it for the QuickBooks connection. */
export default function Page() {
  return (
    <main style={{ maxWidth: 720, margin: "0 auto", padding: "32px 16px" }}>
      <div className="card stack">
        <h1 style={{ margin: 0 }}>Privacy policy</h1>
        <p className="small muted" style={{ margin: 0 }}>Last updated December 31, 2026</p>
        <p>Job Manager is a private tool that Mars Investments LLC uses to run its own construction jobs. Only people we invite can sign in: our staff, our subcontractors and our clients.</p>
        <section>
          <h2>What we keep</h2>
          <p>Names, emails, phone numbers and business addresses; job records such as bids, contracts, schedules, invoices, lien waivers, photos and insurance certificates; and when people sign in and which pages they open.</p>
        </section>
        <section>
          <h2>What we use it for</h2>
          <p>Running our jobs, paying bills, keeping job records and letting people know about work that involves them. We do not sell it or use it for advertising.</p>
        </section>
        <section>
          <h2>QuickBooks</h2>
          <p>If the owner connects QuickBooks Online, Job Manager sends approved subcontractor invoices and client invoices to our own QuickBooks company and reads back the matching vendors, jobs, accounts and payments, plus expenses, bills, vendor credits and journal entries, which it keeps in our job costs. It does not share QuickBooks data with other subcontractors or clients beyond the status of their own invoices. It does not give data read from QuickBooks to the AI features. The owner can disconnect at any time, which deletes the saved QuickBooks sign-in.</p>
        </section>
        <section>
          <h2>Outlook email</h2>
          <p>An owner can connect their own Outlook mailbox. Job Manager can then read their mail but not send, move or delete it. Once an hour it gives new conversations to our AI provider to sort, and keeps a short summary, the sender, the subject line and a link for the ones that need something. It does not keep the emails themselves. Other people here don&apos;t see them unless they are handed one. The owner can disconnect at any time, which deletes the saved sign-in.</p>
        </section>
        <section>
          <h2>Bank details</h2>
          <p>Job Manager does not ask for or keep bank account numbers.</p>
        </section>
        <section>
          <h2>Who else handles it</h2>
          <p>Companies that provide our hosting, email delivery, and the AI and voice features we turn on process data for us to provide those services. We may also share records when the law requires it.</p>
        </section>
        <section>
          <h2>How it is protected</h2>
          <p>Sign-in is required, connections are encrypted, and each person sees only what their role allows. Only an owner can connect QuickBooks.</p>
        </section>
        <section>
          <h2>How long we keep it</h2>
          <p>We keep job records as long as we need them for the job, warranty, tax and legal reasons.</p>
        </section>
        <section>
          <h2>Questions or changes</h2>
          <p>Ask your contact at Mars Investments LLC to see, correct or delete your information. We may need to keep some records by law.</p>
        </section>
      </div>
    </main>
  );
}
