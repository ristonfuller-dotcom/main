# Job Manager (construction project management)

Our own web app for running construction jobs. This first part covers the
**Projects** and **Estimates** modules from the plan:

- **Projects and clients**: job record (status Lead → Bidding → Signed → Active → Punch list → Done / Lost,
  fixed price or cost-plus, sales tax, dates), clients with extra contacts.
- **Price list**: items with cost code, cost type, unit, your cost and markup. Cost codes and types are editable.
- **Estimates**: build from the price list or custom lines, groups, optional items (client picks), allowances,
  taxable lines, live cost / profit / margin, versions, branded proposal you can print or save as PDF.
- **Client login and e-sign**: the client signs in with the email on their client record, sees prices only
  (never your costs or markup), chooses options, types their name to sign or declines. You can also record an
  in-person signature.
- **Signing sets the contract and budget**: the signed total becomes the project's contract price, each included
  line becomes a budget line, and the estimate locks. Later changes go through change orders (next module).

## Sub follow-up (bids, contracts, paying)

- **Emails to subs**: bid invites, reminders 3 days and 1 day before bids are due, awarded or not, insurance about
  to expire, invoice approved / sent back / paid. Every email is listed under Settings > Emails to subs. They only
  go out when the app is online (`PM_ONLINE=1` and `RESEND_API_KEY`); on the PC they're logged as "Not sent" and
  never sent later. `PM_MAIL_TO_LOG=1` writes them to the server log instead (for testing).
- **Bid invite tracking**: each invited sub shows sent, opened, will bid, not bidding, or bid in. Resend one or all.
- **Scope checklist**: every package has items subs mark in their price, not included, or separate price, plus
  optional alternates. The bid page lines bids up item by item and flags scope gaps.
- **Signed subcontracts**: awarding makes a contract with the terms from Settings. The sub signs it in the portal
  (or you mark it signed on paper). They can't invoice until it's signed. Older contracts are left alone.
- **Pay checklist**: a bill can't be marked paid until the contract is signed, paperwork is current, there's a
  lien waiver for it, and the sub's last payment has an unconditional waiver. Switches are in Settings.

## Stack

Next.js 15 (App Router, TypeScript) · Postgres with row-level security · runs on Railway (built-in database on a
volume, the online version below). The same code also runs on Supabase.

Security lives in the database (`supabase/migrations`): row-level security decides who sees what, and signing runs
in one database function so the contract price, budget and lock can't get out of step.

## Who can do what

| Role | How they get it | Can |
|---|---|---|
| Owner | First person to sign in | Everything, plus company settings and team roles |
| Crew | Owner sets it in Settings | Everything except settings |
| Client | Signs in with the email on a client record | See their own projects and sent estimates, sign or decline |
| Sub | Signs in with the email on a sub record (Subs page) | See scopes they are invited to, send and change bids, bill their contracts, see their own ledger. Never sees budgets, job prices or other subs' bids |
| Waiting | Anyone else who signs in | Nothing until the owner gives a role |

## Run it on your own computer (no accounts)

Local mode keeps everything on your computer: a built-in database in the `.local-data` folder and sign-in
without emails (type any email; the first one becomes the owner). Nothing to sign up for.

**Windows:** install Node.js (the LTS version from nodejs.org), then double-click `Start Job Manager.bat`.
The first run installs for a few minutes. Your browser opens at http://localhost:3000. Keep the black window
open while you use it; close it to stop. To start over with an empty database, delete the `.local-data` folder.

**Mac or Linux:** `echo PM_LOCAL=1 > .env.local && npm install && npm run local`.

Local mode only listens on this computer, so clients can't reach it. For real client logins, set up Supabase
and hosting below.

## Put it online on Railway (no Supabase needed)

The online version runs the same built-in database as the PC copy, kept on a
Railway volume so it survives restarts and redeploys.

1. Service settings: Root Directory `pm-app`, branch `claude/Rep` (every merge into it deploys), and a
   volume mounted at `/data`. `railway.json` sets the build and start commands.
2. Variables:
   - `PM_LOCAL=1`, `PM_ONLINE=1`, `PM_LOCAL_DATA_DIR=/data/app`. `PM_ONLINE=1` is required: without it the
     app refuses to start on a server, because the PC version signs people in with no password
   - `OWNER_EMAIL`: the only email that can sign in before anyone else has
   - `SESSION_SECRET`: a long random string (signs the sign-in cookie)
   - `APP_URL`: the public address, e.g. `https://….up.railway.app`
   - `RESEND_API_KEY` and `MAIL_FROM`: sends the sign-in emails (resend.com). Until a domain is verified in Resend and `MAIL_FROM` uses it (e.g. `Job Manager <jobs@yourdomain.com>`), Resend only delivers to the account owner's own address
   - `STAFF_EMAILS` (optional, old way): extra people allowed to ask for a link. Easier: Settings > Team > Invite someone
3. Sign-in is by one-time email link. Subs, clients and people who already
   have a login can ask for one; strangers can't. Owners can also make a
   7-day link on a sub's page to text them.
4. Moving data: Settings > Backup > Download a full backup on the PC, then
   Settings > Backup > Restore on the online copy. Restoring sets the old data
   aside (`/data/app-before-restore-…`), it never deletes it.

## Connect Claude (read-only)

Job Manager can be added to Claude as a custom connector, so Claude can read the
Today list, what needs attention, jobs, schedules, schedule changes and daily
logs. It can't change, delete, pay or send anything.

1. In Claude, open Settings > Connectors > Add custom connector.
2. Name it Job Manager and use your app's address with `/mcp` on the end, for
   example `https://jobs.example.com/mcp`.
3. Claude opens Job Manager. Sign in as the owner or crew and press Allow.

Each connection shows in Settings > Connected apps, where the owner can
disconnect any of them (crew can disconnect their own). Every read is written to
the `mcp_audit` table. Access tokens last 1 hour and refresh on their own; a
connection unused for 60 days has to sign in again. Only the online, built-in
database setup (`PM_LOCAL=1`) serves the connector.

Claude's callback (`https://claude.ai/api/mcp/auth_callback`) and loopback
addresses (for Claude Code) are allowed by default. To allow another app's
callback, list it in `MCP_EXTRA_REDIRECT_URIS` (comma-separated).

## Outlook email (read-only)

Once an hour the app reads new mail for each owner who connected Outlook, and keeps the emails that need something on the to-do list. It asks Microsoft for `Mail.Read` only, so it can't send, move or delete mail. To turn it on:

1. As an admin of the company's Microsoft 365, open entra.microsoft.com, App registrations, New registration. Name it Job Manager, pick "this organizational directory only", and add a Web redirect address: `https://YOUR-ADDRESS/outlook/callback`.
2. API permissions: Microsoft Graph, Delegated, `Mail.Read` and `User.Read`, nothing else. Press "Grant admin consent".
3. Certificates & secrets: New client secret. It lasts at most 24 months, so put its end date on a calendar.
4. In Railway set `MS_TENANT_ID`, `MS_CLIENT_ID`, `MS_CLIENT_SECRET` (the secret's Value) and `MS_REDIRECT_URI` (the same address as in step 1). `ANTHROPIC_API_KEY` must be set too. `OUTLOOK_MONTHLY_CAP_USD` changes the $10 monthly cap for reading emails.
5. In the app: Settings, Outlook email, Connect Outlook.

## Set up for real use (Supabase)

1. Create a free Supabase project. In the SQL editor run `supabase/migrations/*.sql`, then `supabase/seed.sql`
   (or use the Supabase CLI: `supabase db push`).
2. In Supabase → Authentication → URL configuration, set the Site URL to where the app runs and add
   `<site>/auth/confirm` to the redirect URLs. For links that work on any device, change the Magic Link email
   template's link to `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email`.
3. `cp .env.example .env.local` and fill in the project URL and anon key.
4. `npm install` then `npm run dev`. Sign in first with your own email so you become the owner.

## Tests

- `npm test` runs every test, including the database rules: it builds a fresh in-memory database (PGlite) with
  the migrations and seed, and checks logins, roles, row-level security, signing, the budget and the lock.
- `npm run test:db` runs the same database tests on a full Postgres server instead (needs Postgres server binaries
  installed).
- `npm run typecheck`, `npm run lint`, `npm run build`.
- `npm run test:smoke` (after `npm run build`) starts the app on an empty throwaway database and uses a real
  browser to walk the whole sub flow: bid package, two bids, award, contract, sign, two invoices, waivers, approve,
  pay both with one check, unconditional waivers, a change order, crew access. Then it opens every page it can reach
  as owner, crew and sub, on a computer screen and a phone screen, and fails on any crash, server error or page that
  scrolls sideways on a phone. Needs Playwright with Chromium installed (it isn't an app dependency). About 2 minutes.
