export const metadata = { title: "Terms of use" };

/** Public page: Intuit needs a working link to it for the QuickBooks connection. */
export default function Page() {
  return (
    <main style={{ maxWidth: 720, margin: "0 auto", padding: "32px 16px" }}>
      <div className="card stack">
        <h1 style={{ margin: 0 }}>Terms of use</h1>
        <p className="small muted" style={{ margin: 0 }}>Last updated December 30, 2026</p>
        <p>These terms cover use of Job Manager, a private tool run by Mars Investments Construction LLC. By signing in, you agree to them.</p>
        <section>
          <h2>Who can use it</h2>
          <p>Only people we invite, for work on our jobs. Keep your sign-in to yourself and tell us if you think someone else has it.</p>
        </section>
        <section>
          <h2>What you add</h2>
          <p>Only add information and files that are accurate and that you have the right to share. You keep ownership of them, and you let us use them to run the job.</p>
        </section>
        <section>
          <h2>What not to do</h2>
          <p>Do not try to see other people&apos;s records, break or overload the tool, copy it, or use it for anything illegal.</p>
        </section>
        <section>
          <h2>Contracts come first</h2>
          <p>Your signed contract with us controls the work and payment. These terms do not change it.</p>
        </section>
        <section>
          <h2>QuickBooks</h2>
          <p>The QuickBooks link is used only by our owners, with our own QuickBooks company. Intuit does not run or support Job Manager.</p>
        </section>
        <section>
          <h2>No guarantee</h2>
          <p>We provide the tool as it is. It may be down or have mistakes, so keep your own copies of important records.</p>
        </section>
        <section>
          <h2>Ending access</h2>
          <p>We may turn off access at any time. You may stop using it at any time.</p>
        </section>
        <section>
          <h2>Questions</h2>
          <p>Ask your contact at Mars Investments Construction LLC.</p>
        </section>
      </div>
    </main>
  );
}
