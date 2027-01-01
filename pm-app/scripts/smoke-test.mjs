#!/usr/bin/env node
// Whole-app smoke test: starts the built app on an empty throwaway database,
// walks the main flow in a real browser as owner, sub and crew, then opens
// every page it can reach (desktop and phone size) and fails on any crash,
// server error, page that scrolls sideways on a phone, or browser error.
//
//   npm run build && node scripts/smoke-test.mjs
//
// Needs Playwright with Chromium (not a dependency of the app): set
// PLAYWRIGHT_MODULE to its path if `import("playwright")` can't find it.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { sampleCertificate } from "./sample-certificate.mjs";
import { sampleInvoice } from "./sample-invoice.mjs";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const PORT = Number(process.env.SMOKE_PORT || 3999);
const BASE = `http://localhost:${PORT}`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "jm-smoke-"));
const pdf = path.join(dataDir, "plan.pdf");
fs.writeFileSync(pdf, "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF");

// Two trades and a change order, 3,000 in all.
const invoicePdf = path.join(dataDir, "invoice.pdf");
fs.writeFileSync(invoicePdf, sampleInvoice([["Plumbing rough-in", "$2,700.00"], ["Heat and vent", "$200.00"], ["Change Order 2", "$100.00"], "Second shower. PRICE PENDING", ["Total", "$3,000.00"]]));

const certificate = path.join(dataDir, "certificate.pdf");
fs.writeFileSync(certificate, sampleCertificate({ gl: ["10/15/2029", "10/15/2030"], wc: ["3/1/2030", "3/1/2031"] }));

// SMOKE_SHOTS=folder keeps pictures of the contract screens.
const shots = process.env.SMOKE_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });
const problems = [];
const step = (msg) => console.log(`- ${msg}`);
function check(ok, msg) {
  if (!ok) problems.push(msg);
}

const server = spawn("npx", ["next", "start", "-H", "127.0.0.1", "-p", String(PORT)], {
  cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname), ".."),
  env: { ...process.env, PM_LOCAL: "1", PM_ONLINE: "", PM_MAIL_TO_LOG: "1", PM_LOCAL_DATA_DIR: path.join(dataDir, "app") },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true, // its own process group, so the whole server stops at the end
});
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch(`${BASE}/login`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("The app didn't start. Run `npm run build` first.\n" + serverLog);
}

const browser = await (async () => {
  await waitForServer();
  return chromium.launch();
})();

async function as(email, viewport = { width: 1280, height: 900 }) {
  const ctx = await browser.newContext({ viewport });
  const page = await ctx.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => problems.push(`${email}: browser error on ${page.url()}: ${e.message}`));
  page.on("response", (r) => {
    if (r.status() >= 500) problems.push(`${email}: HTTP ${r.status()} ${r.url()}`);
  });
  await page.goto(`${BASE}/login`);
  await page.fill("input[name=email]", email);
  await page.click("button[type=submit]");
  await page.waitForLoadState("networkidle");
  const go = (p) => page.goto(BASE + p, { waitUntil: "networkidle" });
  // Server actions redirect without a full page load: wait for the POST to answer.
  const submit = async (sel) => {
    const resp = page.waitForResponse((r) => r.request().method() === "POST", { timeout: 30000 });
    await page.locator(sel).first().click();
    await resp;
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(300);
  };
  const url = () => decodeURIComponent(page.url());
  return { page, ctx, go, submit, url };
}

async function crawl(who, start, viewport) {
  const s = await as(who, viewport);
  const seen = new Set();
  const queue = [start];
  const skip = (p) => /signout|\/pdf$|\/exports\/|\/files\/|\/look|\/qbo\/|\/mcp|\/oauth|\.well-known|\/auth\//.test(p);
  while (queue.length && seen.size < 400) {
    const p = queue.shift();
    if (seen.has(p)) continue;
    seen.add(p);
    const r = await s.page.goto(BASE + p, { waitUntil: "networkidle" });
    const body = await s.page.innerText("body").catch(() => "");
    check((r?.status() ?? 0) < 400, `${who}: ${p} answered ${r?.status()}`);
    check(!/Application error|Internal Server Error|This page could not be found|Something went wrong/i.test(body), `${who}: ${p} shows an error page`);
    if (viewport.width < 500 && !p.endsWith("/print")) {
      const wide = await s.page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(wide <= 2, `${who}: ${p} scrolls sideways on a phone (${wide}px)`);
    }
    for (const h of await s.page.$$eval("a[href]", (as) => as.map((a) => a.getAttribute("href")))) {
      if (!h || !h.startsWith("/") || h.startsWith("//")) continue;
      const u = new URL(h, BASE);
      const n = u.pathname + u.search;
      if (!skip(n) && !seen.has(n)) queue.push(n);
    }
  }
  await s.ctx.close();
  return seen.size;
}

try {
  // 1. Owner: job, subs, two bid packages, plans, send.
  const o = await as("owner@smoke.test");
  check(o.page.url().endsWith("/today"), "first sign-in should land the owner on Today");
  await o.go("/projects/new");
  await o.page.fill("input[name=name]", "Smoke Duplex");
  await o.submit('button:has-text("Create job")');
  const job = o.page.url().match(/projects\/([^/?]+)/)[1];
  step(`job created (${job})`);
  for (const [name, trade, email] of [["Acme Plumbing", "Plumbing", "acme@smoke.test"], ["North Plumbing", "Plumbing", "north@smoke.test"]]) {
    await o.go("/subs");
    await o.page.fill("form input[name=name]", name);
    await o.page.fill("form input[name=trade]", trade);
    await o.page.fill("form input[name=email]", email);
    await o.submit("form:has(input[name=trade]) button");
  }
  await o.go(`/projects/${job}/scopes`);
  await o.page.check('input[name=trades][value="Plumbing"]');
  await o.page.fill("input[name=bid_due]", "2030-01-15");
  await o.submit('button:has-text("Add these trades")');
  check(/Added 1 trade/.test(o.url()) && /scopes\/[0-9a-f-]{36}/.test(o.url()), "adding a bid package: " + o.url());
  await o.page.setInputFiles("input[name=files]", pdf);
  await o.submit('button:has-text("Upload")');
  await o.go(`/projects/${job}/scopes/send`);
  for (const b of await o.page.$$("main input[type=checkbox]")) await b.check();
  await o.submit("main button.primary");
  check(/Sent 1 package/.test(o.url()), "sending packages: " + o.url());
  step("bid package sent to 2 plumbers");

  // 2. Subs: paperwork, then bid.
  for (const [email, amount] of [["acme@smoke.test", "42,000"], ["north@smoke.test", "39,500"]]) {
    const s = await as(email);
    // First time in: the legal name and registration, then the page they came for.
    await s.go("/sub/bids");
    check((await s.page.locator('a[href^="/sub/scopes/"]').count()) === 0, `${email} should answer the sign-up questions first`);
    await s.page.fill("#sign-up input[name=legal_name]", email.startsWith("north") ? "North Plumbing LLC" : "Acme Plumbing Inc");
    await s.page.check(`#sign-up input[name=license][value=${email.startsWith("north") ? "yes" : "later"}]`);
    if (email.startsWith("north")) await s.page.fill("#sign-up input[name=license_no]", "000000");
    await s.submit('#sign-up button:has-text("Continue")');
    check((await s.page.locator('a[href^="/sub/scopes/"]').count()) > 0, `${email} should land on Bids after signing up`);
    await s.go("/sub");
    check(/Add your contractor registration number/.test(await s.page.innerText("main")) === email.startsWith("acme"), `${email}: only the one who said "later" gets a reminder`);
    // Only bidding so far: no red box about invoices, on any page.
    for (const p of ["/sub", "/sub/bids", "/sub/money"]) {
      await s.go(p);
      check(!/locked|Update your paperwork/i.test(await s.page.innerText("body")), `${email} is only bidding, but ${p} says invoices are locked`);
    }
    await s.go("/sub/paperwork");
    // North has no employees: one certificate and no workers comp must be enough to bill (step 4).
    const solo = email.startsWith("north");
    if (solo) {
      // A file with nothing to read: what they typed stays, and they can still save.
      await s.page.check("input[name=workers_comp][value=none]");
      await s.page.fill("input[name=insurance_expires]", "2030-12-31");
      // The date alone isn't enough: the page asks for the certificate itself.
      await s.submit('button:has-text("Save paperwork")');
      check(/send the file/.test(await s.page.innerText("main")), "a date without a certificate should still ask for the file");
      await s.page.setInputFiles("input[name=insurance_file]", pdf);
      await s.page.waitForSelector("text=Please type them in");
      check((await s.page.inputValue("input[name=insurance_expires]")) === "2030-12-31", "an unreadable certificate changed the typed date");
    } else {
      // A real certificate fills in both dates and picks "on the certificate above" by itself.
      await s.page.setInputFiles("input[name=insurance_file]", certificate);
      await s.page.waitForSelector("text=Read off the certificate");
      const read = [await s.page.inputValue("input[name=insurance_expires]"), await s.page.inputValue("input[name=workers_comp_expires]"), await s.page.inputValue("input[name=workers_comp]:checked")];
      check(read.join() === "2030-10-15,2031-03-01,same", `certificate dates read as ${read.join()}`);
    }
    await s.page.setInputFiles("input[name=w9_file]", pdf);
    await s.submit('button:has-text("Save paperwork")');
    check(/You can send invoices/.test(await s.page.innerText("main")), `${email} should be clear to bill after paperwork`);
    await s.go("/sub/bids");
    await s.go((await s.page.getAttribute('a[href^="/sub/scopes/"]', "href")).split("#")[0]);
    // Their own PDF: the app reads the total and what's left out, and they check it.
    await s.page.setInputFiles("input[name=file]", { name: "bid.pdf", mimeType: "application/pdf", buffer: Buffer.from(sampleInvoice([["Plumbing, rough and finish", `$${amount}`], ["Total", `$${amount}`], "Excludes: trenching"])) });
    await s.page.waitForSelector("text=off your PDF");
    const read = [await s.page.inputValue("input[name=amount]"), await s.page.inputValue("textarea[name=exclusions]")];
    check(read.join("|") === `${amount}|trenching`, `${email}: reading the bid PDF gave ${read.join("|")}`);
    // The app says no to a bad price: the notes and the PDF must still be there.
    await s.page.fill("input[name=amount]", "abc");
    await s.page.fill("textarea[name=notes]", "Two trips");
    await s.submit('button:has-text("Send my bid")');
    await s.page.waitForTimeout(400);
    const kept = [await s.page.inputValue("textarea[name=notes]"), await s.page.$eval("input[name=file]", (f) => f.files.length)];
    check(/error=/.test(s.url()) && kept.join() === "Two trips,1", `${email}: a refused bid lost what was typed: ${kept.join()}`);
    await s.page.fill("input[name=amount]", amount);
    await s.submit('button:has-text("Send my bid")');
    check(/sent=1/.test(s.url()), `${email} sending a bid: ${s.url()}`);
    await s.ctx.close();
  }
  step("both subs did paperwork and bid");

  // 3. Owner awards the low bid and sends the contract.
  await o.go(`/projects/${job}/scopes`);
  check(/\$39,500\.00/.test(await o.page.innerText("main")), "low bid should show on the package list");
  await o.go(await o.page.getAttribute('a:has-text("Plumbing, rough and finish")', "href"));
  await o.submit('button:has-text("Award") >> nth=0');
  check(/contracts\//.test(o.url()), "award should open the contract: " + o.url());
  const contractPath = new URL(o.page.url()).pathname;
  // Sending needs our signature.
  const builder = "form:has(textarea[name=scope_of_work])";
  await o.submit(`${builder} button:has-text("Sign and send to sub")`);
  check(/Type your name and title/.test(o.url()), "sending without our signature should be refused: " + o.url());
  await o.go(contractPath);
  await o.page.fill(`${builder} input[name=company_signed_name]`, "Sam Smoke");
  await o.page.fill(`${builder} input[name=company_signed_title]`, "Manager");
  // Nor without knowing who owns the property.
  await o.submit(`${builder} button:has-text("Sign and send to sub")`);
  check(/fill in the property owner and the address/.test(o.url()), "sending without the property owner should be refused: " + o.url());
  check((await o.page.inputValue(`${builder} input[name=company_signed_title]`)) === "Manager", "the signature should still be typed in");
  await o.page.fill(`${builder} input[name=property_owner]`, "Smoke Holdings LLC");
  await o.page.fill(`${builder} input[name=address]`, "1 Test Rd");
  if (shots) await o.page.locator(builder).screenshot({ path: path.join(shots, "contract-property.png") });
  await o.submit(`${builder} button:has-text("Sign and send to sub")`);
  check(/Sent\./.test(o.url()), "contract should be sent: " + o.url());
  await o.go(`/projects/${job}`);
  check(/Getting bids/i.test(await o.page.innerText("main")), "still getting bids until a sub signs");
  step("awarded North Plumbing, contract sent");

  // 4. Sub signs, bills, signs the waiver.
  const n = await as("north@smoke.test");
  const subContract = "/sub/contracts/" + contractPath.split("/").pop();
  await n.go(subContract);
  await n.page.check("input[name=agree]");
  await n.page.fill("#sign input[name=signed_name]", "Pat North");
  await n.page.fill("#sign input[name=signed_title]", "Owner");
  if (shots) await n.page.screenshot({ path: path.join(shots, "sub-sign.png"), fullPage: true });
  await n.submit('button:has-text("Sign contract")');
  check(/signed=1/.test(n.url()), "signing the contract: " + n.url());
  const copy = await n.ctx.request.get(`${BASE}/exports/contract/${subContract.split("/").pop()}`);
  const copyText = (await copy.body()).toString("latin1");
  check(copyText.startsWith("%PDF") && copyText.includes("Pat North, Owner") && copyText.includes("Sam Smoke, Manager"), "the signed copy should carry both signatures");
  if (shots) fs.writeFileSync(path.join(shots, "contract.pdf"), await copy.body());
  // The invoice and its conditional waiver go together. The name and title are remembered.
  const signAndSend = async (what) => {
    await n.page.click('button:has-text("Next: sign the lien waiver")');
    await n.page.waitForSelector(".sign-step");
    const box = n.page.locator(".sign-step");
    check(/Property owner: Smoke Holdings LLC/.test(await box.innerText()), `${what}: the waiver should name the property owner`);
    const who = [await box.locator("input[name=signed_name]").inputValue(), await box.locator("input[name=signed_title]").inputValue()];
    check(who.join() === "Pat North,Owner", `${what}: the signer should be filled in, not ${who.join()}`);
    await box.locator("input[name=owe][value=no]").check();
    await box.locator("input[name=agree]").check();
    await n.submit('button:has-text("Sign and send invoice")');
    check(/sent=signed/.test(n.url()), `${what}: ${n.url()}`);
  };
  await n.go(subContract);
  check(/Make your invoice out to Smoke Holdings LLC, 1 Test Rd/.test(await n.page.innerText("main")), "the sub should see who to make the invoice out to");
  for (const [no, amount] of [["N-1", "15000"], ["N-2", "5000"]]) {
    await n.page.fill("input[name=invoice_no]", no);
    await n.page.fill("input[name=amount]", amount);
    await n.page.check("input[name=extra][value=no]");
    await n.page.setInputFiles("input[name=file]", pdf);
    await signAndSend(`sending invoice ${no}`);
  }
  await o.go(`/projects/${job}`);
  check(/Planning, signed/i.test(await o.page.innerText("main")), "a signed sub means planning, not Building");
  const signWaivers = async () => {
    let count = 0;
    while (await n.page.locator('button:has-text("Sign waiver")').count()) {
      const box = n.page.locator('details:has(button:has-text("Sign waiver"))').first();
      if ((await box.getAttribute("open")) === null) await box.locator("summary").first().click();
      for (const c of await box.locator("input[type=checkbox]").all()) await c.check();
      await box.locator("input[name=owe][value=no]").check();
      check((await box.locator("input[name=signed_name]").inputValue()) === "Pat North", "the signer's name should be remembered");
      await n.submit('details[open] button:has-text("Sign waiver")');
      check(/waiver=1/.test(n.url()), "signing a waiver: " + n.url());
      count++;
    }
    return count;
  };
  check((await signWaivers()) === 0, "both conditional waivers were signed with the invoices");
  // Changing the amount after reading the waiver means reading it again. A used number is refused before anything is sent.
  await n.page.fill("input[name=invoice_no]", "N-2");
  await n.page.fill("input[name=amount]", "100");
  await n.page.check("input[name=extra][value=no]");
  await n.page.setInputFiles("input[name=file]", pdf);
  await n.page.click('button:has-text("Next: sign the lien waiver")');
  await n.page.waitForSelector("text=already sent");
  await n.page.fill("input[name=invoice_no]", "N-2b");
  await n.page.click('button:has-text("Next: sign the lien waiver")');
  await n.page.waitForSelector(".sign-step");
  await n.page.fill("input[name=amount]", "200");
  check((await n.page.locator(".sign-step").count()) === 0, "a new amount should put the old waiver away");
  step("sub signed the contract, sent 2 invoices, signed 2 conditional waivers");

  // 5. Owner approves both and pays them with one check.
  await o.go("/bills");
  for (const cb of await o.page.$$("main input[name=invoice_ids]")) if (await cb.isEnabled()) await cb.check();
  await o.submit('button:has-text("Approve ticked invoices")');
  await o.go("/bills");
  for (const cb of await o.page.$$("main input[name=invoice_ids]")) if (await cb.isEnabled()) await cb.check();
  await o.page.locator('form input[name=paid_ref]').last().fill("1001");
  await o.submit('button:has-text("Mark ticked invoices paid")');
  check(/Marked 2 invoices paid/.test(o.url()), "paying 2 bills with one check: " + o.url());
  step("owner approved and paid both bills");

  // 6. Sub signs the unconditional waivers; a change order moves the contract.
  await n.go(subContract);
  check((await signWaivers()) === 2, "2 unconditional waivers to sign early");
  check(/Not paid yet\s*\$0\.00/i.test(await n.page.innerText("main")), "sub ledger should show nothing unpaid");

  // Extra work: one bill with both parts, and one asked about first.
  await n.page.fill("input[name=invoice_no]", "N-3");
  await n.page.fill("input[name=amount]", "2,000");
  await n.page.check("input[name=extra][value=yes]");
  await n.page.fill("input[name=extra_amount]", "500");
  await n.page.fill("input[name=extra_reason]", "Hit rock at the north wall");
  await n.page.setInputFiles("input[name=file]", pdf);
  await signAndSend("sending an invoice with extra work");
  await n.page.click('summary:has-text("Ask for a change order")');
  await n.page.fill("input[name=ask_amount]", "300");
  await n.page.fill("input[name=ask_reason]", "Second hose bib");
  await n.submit('button:has-text("Send request")');
  check(/asked=1/.test(n.url()), "asking for a change order: " + n.url());
  await o.go("/bills");
  await o.submit('#extra button:has-text("Approve")');
  // One bill, two trades: the blank amount gets what's left.
  await o.page.locator('#approve ~ * summary:has-text("Split by trade")').first().click();
  const split = o.page.locator("form:has(select[name=split_account])").first();
  await split.locator("select").nth(0).selectOption("Plumbing");
  await split.locator("input[name=split_amount]").nth(0).fill("1,500");
  await split.locator("select").nth(1).selectOption("Mechanical");
  if (process.env.SPLIT_SHOT) await split.screenshot({ path: process.env.SPLIT_SHOT });
  await o.submit('button:has-text("Save split") >> visible=true');
  check(/Mechanical: \$500\.00/.test(await o.page.innerText("main")), "splitting a bill by trade");
  await o.submit('button:has-text("Approve both, $2,000.00")');
  await n.go(subContract);
  check(/Contract now\s*\$40,300\.00/.test(await n.page.innerText("main")), "both extras should raise the contract to $40,300");
  step("sub billed extra work and asked for more, owner approved both");
  await o.go(contractPath);
  await o.page.click('summary:has-text("Add a change order")');
  await o.page.fill("#change-orders input[name=title]", "Extra hose bibs");
  await o.page.fill("#change-orders input[name=amount]", "1,250");
  await o.submit('button:has-text("Ask the sub to agree")');
  check(/Contract now\s*\$40,300\.00/.test(await o.page.innerText("main")), "a change should wait for the sub");
  if (shots) await o.page.screenshot({ path: path.join(shots, "staff-contract.png"), fullPage: true });
  await n.go(subContract);
  if (shots) await n.page.screenshot({ path: path.join(shots, "sub-change.png") });
  await n.page.fill("#changes input[name=signed_name]", "Pat North");
  await n.submit('button:has-text("I agree")');
  check(/change=yes/.test(n.url()), "agreeing to a change: " + n.url());
  await o.go(contractPath);
  check(/Contract now\s*\$41,550\.00/.test(await o.page.innerText("main")), "change order should raise the contract to $41,550");

  // One sub, two trades: the sub types one total, and the app splits it from the PDF.
  await o.page.locator("#trades > summary").click();
  await o.page.locator("#trades select").nth(0).selectOption("Plumbing");
  await o.page.locator("#trades input[name=split_amount]").nth(0).fill("31,550");
  await o.page.locator("#trades select").nth(1).selectOption("Mechanical");
  await o.submit("#trades button");
  check(/Mechanical \$10,000\.00/.test(await o.page.innerText("#trades summary")), "setting prices by trade: " + o.url());
  if (shots) await o.page.locator("#trades").screenshot({ path: path.join(shots, "trade-prices.png") });
  await n.go(subContract);
  await n.page.fill("input[name=invoice_no]", "N-4");
  await n.page.fill("input[name=amount]", "3,000");
  await n.page.check("input[name=extra][value=no]");
  await n.page.setInputFiles("input[name=file]", invoicePdf);
  if (shots) await n.page.locator("#invoice").screenshot({ path: path.join(shots, "sub-invoice.png") });
  await signAndSend("sending an invoice for two trades");
  await n.ctx.close();
  await o.go("/bills");
  const bills = await o.page.innerText("main");
  check(/Plumbing: \$2,800\.00/.test(bills) && /Mechanical: \$200\.00/.test(bills), "the bill should arrive split by trade");
  check(/Check before approving/.test(bills) && /Change Order 2 \$100\.00/.test(bills), "a change order on the invoice should be pointed out");
  check(/The invoice doesn't show Smoke Holdings LLC, the property owner/.test(bills), "an invoice made out to someone else should be pointed out");
  if (shots) await o.page.screenshot({ path: path.join(shots, "bills-split.png") });
  step("a sub's bill for two trades arrived split from its PDF");
  await o.go(`/projects/${job}`);
  check(/signed papers \(1 contract/.test(await o.page.locator("details:has-text('Delete job')").last().textContent()), "a job with signed papers shouldn't offer Delete");
  step("unconditional waivers signed, change order agreed, job can't be deleted");

  // Signed papers: the contract, the agreed change and all six waivers, and one zip with a PDF of each.
  await o.go("/signed");
  check(/Lien waivers \(6\)/.test(await o.page.innerText("main")), "Signed papers should list 6 waivers");
  if (shots) await o.page.screenshot({ path: path.join(shots, "signed-papers.png"), fullPage: true });
  const zip = Buffer.from(await (await o.ctx.request.get(`${BASE}/exports/signed`)).body()).toString("latin1");
  check((zip.match(/%PDF-1\.4/g) ?? []).length === 8, "the signed papers zip should hold 8 PDFs");
  check(zip.includes("/Subcontracts/") && zip.includes("/Change orders/") && zip.includes("Pat North, Owner"), "the zip should hold the signed contract and the agreed change order");

  // The check that paid both bills bounces: both go back to unpaid, and one is paid again.
  await o.go("/bills");
  await o.page.locator('#paid ~ section summary:has-text("Payment came back")').first().click();
  await o.submit('details[open] button:has-text("Yes, it came back")');
  check(/All 2 bills/.test(o.url()), "a bounced check should put both bills back: " + o.url());
  await o.go("/signed");
  check(((await o.page.innerText("main")).match(/The payment came back/g) ?? []).length === 2, "both unconditional waivers should show as void");
  step("signed papers page and zip, bounced payment");

  // Warranty: the date, a repair for the sub, and the sub marks it done.
  await o.go(`/projects/${job}/warranty`);
  await o.page.fill("input[name=warranty_start]", new Date().toLocaleDateString("en-CA", { timeZone: "America/Anchorage" }).slice(0, 8) + "01");
  await o.submit('form:has(input[name=warranty_start]) button:has-text("Save")');
  await o.page.click('summary:has-text("Add a sale")');
  await o.page.fill('form:has(button:has-text("Add sale")) input[name=closed_on]', new Date(Date.now() + 40 * 86400000).toISOString().slice(0, 10));
  await o.submit('button:has-text("Add sale")');
  check(/before this buyer/.test(await o.page.innerText("main")), "a later closing should show the gap after the subs' year");
  check(/Ends .* days left/i.test(await o.page.innerText("main")), "the warranty should show when it ends");
  await o.page.fill("textarea[name=titles]", "Faucet drips\nSlow drain");
  await o.page.locator("form:has(textarea[name=titles]) select[name=assigned_sub_id]").selectOption({ label: "North Plumbing (Plumbing, rough and finish)" });
  await o.submit('form:has(textarea[name=titles]) button:has-text("Add")');
  check(/Added 2 repairs\. The sub was emailed/.test(o.url()), "adding warranty repairs: " + o.url());
  const w = await as("north@smoke.test");
  await w.go("/sub");
  await w.submit('li:has-text("Faucet drips") button:has-text("Done")');
  check(/done=1/.test(w.url()), "the sub marking a repair done: " + w.url());
  await w.ctx.close();
  await o.go(`/projects/${job}/warranty`);
  check(/Fixed \(1\)/.test(await o.page.innerText("main")), "a repair the sub fixed should move to Fixed");
  step("warranty date set, sub given 2 repairs and fixed one");

  // An approved bill's cost can't be deleted from the budget, and its trades count apart in Cost history.
  await o.go(`/projects/${job}/budget`);
  const billCosts = o.page.locator("#costs tr", { hasText: "North Plumbing" });
  check((await billCosts.count()) === 4, `the budget should list 4 costs from sub bills, not ${await billCosts.count()}`);
  check((await billCosts.locator('a:has-text("Sub bill")').count()) === 4 && (await billCosts.locator("button").count()) === 0, "a sub bill's cost shouldn't offer Delete");
  await o.go("/cost-history"); // The old address still lands on Pricing.
  check(/\/pricing/.test(o.url()), "Cost history should forward to Pricing: " + o.url());
  const history = await o.page.innerText("main");
  check(/Plumbing\s*\$21,500/.test(history) && /HVAC\s*\$500/.test(history), "a bill split by trade should count under each trade");
  step("sub bill costs protected, split bill counted by trade");

  // A double click saves once.
  await o.go(`/projects/${job}/budget`);
  const cost = o.page.locator('form:has(button:has-text("Add cost"))');
  await cost.locator("input[name=vendor]").fill("Double Click Lumber");
  await cost.locator("input[name=amount]").fill("$1,234.56");
  await cost.locator('button:has-text("Add cost")').dblclick();
  await o.page.waitForTimeout(2500);
  await o.go(`/projects/${job}/budget`);
  const copies = ((await o.page.innerText("main")).match(/Double Click Lumber/g) ?? []).length;
  check(copies === 1, `double-clicking Add cost saved it ${copies} times`);
  step("double click on Add cost saved once");
  // Even an old or altered page can't delete a sub bill's cost.
  const billCost = await o.page.locator("#costs tr", { hasText: "North Plumbing" }).first().locator("input[name=ids]").inputValue();
  await o.page.locator('#costs form:has(button[aria-label="Delete cost"]) input[name=id]').first().evaluate((el, id) => (el.value = id), billCost);
  await o.submit('#costs button[aria-label="Delete cost"]');
  await o.go(`/projects/${job}/budget`);
  check((await o.page.locator(`#costs input[value="${billCost}"]`).count()) === 1, "a sub bill's cost was deleted from the budget page");

  // 7. Crew login.
  const c = await as("crew@smoke.test");
  check(c.page.url().endsWith("/pending"), "a stranger should wait for access");
  await c.ctx.close();
  await o.go("/settings");
  const row = o.page.locator('tr:has-text("crew@smoke.test")');
  await row.locator("select[name=role]").selectOption("crew");
  await o.submit('tr:has-text("crew@smoke.test") button:has-text("Set")');
  check(!(await o.page.locator('tr:has-text("north@smoke.test") select[name=role]').count()), "sub logins must not get a role box in Team");
  await o.ctx.close();
  step("crew given access");

  // 8. Every page, every role, desktop and phone.
  const phone = { width: 390, height: 844 };
  const desk = { width: 1280, height: 900 };
  step(`owner pages: ${await crawl("owner@smoke.test", "/today", desk)}`);
  step(`owner pages on a phone: ${await crawl("owner@smoke.test", "/today", phone)}`);
  step(`crew pages: ${await crawl("crew@smoke.test", "/today", desk)}`);
  step(`sub pages on a phone: ${await crawl("north@smoke.test", "/sub", phone)}`);
} catch (e) {
  problems.push(`stopped: ${e.message}`);
} finally {
  await browser.close();
  try {
    process.kill(-server.pid, "SIGTERM");
  } catch {}
  fs.rmSync(dataDir, { recursive: true, force: true });
}

if (problems.length) {
  console.error(`\n${problems.length} problem(s):\n` + [...new Set(problems)].map((p) => `  ✗ ${p}`).join("\n"));
  process.exit(1);
}
console.log("\nSmoke test passed.");
process.exit(0);
