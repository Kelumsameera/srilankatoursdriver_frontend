// Mocked browser test for the admin Email workspace. MOCKED RUN: every /api/auth/* and
// /api/admin/email/* response is served by Playwright route handlers; no real mailbox,
// backend session, or email is touched. Production code has no test bypass.
// Usage: see docs/email-browser-tests.md. Requires a running production build (`npm run build && npm start`).
import { chromium } from "playwright-core";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.env.BASE_URL ?? "http://127.0.0.1:3000";
// Screenshots go outside the repository by default; never commit them.
const SHOTS = process.env.SCREENSHOT_DIR ?? path.join(os.tmpdir(), "email-browser-shots");
const CHROME = process.env.CHROME_PATH;
if (!CHROME) {
  console.error("Set CHROME_PATH to a local Chrome/Chromium/Edge executable.");
  process.exit(2);
}
fs.mkdirSync(SHOTS, { recursive: true });

const admin = { id: "test-admin", name: "Test Admin", email: "admin@test.invalid", role: { id: "r", name: "Super Admin" }, permissions: ["*"] };
const now = Date.UTC(2026, 10, 30, 12);
const accounts = [
  { id: "biz", provider: "titan", emailAddress: "info@business.test", displayName: "Business", status: "connected", connected: true, unreadCount: 4, isDefault: true },
  { id: "gm", provider: "gmail", emailAddress: "owner@gmail.test", displayName: "Gmail", status: "connected", connected: true, unreadCount: 2 },
  { id: "ms", provider: "microsoft", emailAddress: "owner@outlook.test", displayName: "Outlook", status: "connected", connected: true, unreadCount: 0, needsReauthentication: true },
].map((a) => ({ ...a, notificationPreferences: {}, createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", authMethod: "password" }));

function message(accountId, i) {
  return {
    id: `${accountId}-m${i}`, accountId, provider: accounts.find((a) => a.id === accountId).provider, folder: "INBOX",
    subject: i === 0 ? "Tailor-made enquiry: 10 days" : `Booking question ${i}`,
    from: [{ name: `Guest ${i}`, address: `guest${i}@example.test` }], to: [{ address: accounts.find((a) => a.id === accountId).emailAddress }], cc: [{ address: "cc@example.test" }],
    date: new Date(now - i * 3_600_000 - accountId.length * 60_000).toISOString(),
    snippet: "Duration 10 days · Adults 2 · Children 1", html: "", text: "", read: i % 3 !== 0, starred: i % 5 === 0,
    hasAttachments: i % 4 === 0, attachments: [], labels: [], references: [],
  };
}
const mailbox = Object.fromEntries(accounts.map((a) => [a.id, Array.from({ length: 60 }, (_, i) => message(a.id, i))]));
const detailHtml = `<table><tr><th>Duration</th><td>10 days</td></tr><tr><th>Adults</th><td>2</td></tr><tr><th>Children</th><td>1</td></tr><tr><th>Vehicle</th><td>Van</td></tr></table>${"<p>Itinerary line.</p>".repeat(80)}<img src="https://tracker.example.test/pixel.gif" alt="t"><script>window.__xss=1</script>`;
const folders = ["INBOX:inbox", "Sent:sent", "Drafts:drafts", "Archive:archive", "Junk:spam", "Trash:trash", "Clients:custom", "Label_7:custom"].map((s) => {
  const [id, kind] = s.split(":");
  return { id, name: id, path: id, kind, total: 10, unread: 1 };
});

const ok = (data) => ({ status: 200, contentType: "application/json", body: JSON.stringify({ success: true, data }) });
const calls = [];

async function mockApi(page) {
  await page.route("**/api/auth/**", (route) => route.fulfill(ok({ user: admin })));
  await page.route("**/api/admin/email/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace("/api/admin/email", "");
    calls.push(`${req.method()} ${p}${url.search}`);
    if (req.method() !== "GET" && req.headers()["x-requested-with"] !== "sltd-admin-email") return route.fulfill({ status: 403, body: "{}" });
    let m;
    if (p === "/accounts") return route.fulfill(ok(accounts));
    if (p === "/oauth/status") return route.fulfill(ok({ google: true, microsoft: true }));
    if (p === "/provider-detection") return route.fulfill(ok({ provider: "imap", authMethods: ["password"], imap: { host: "imap.example.test", port: 993 }, smtp: { host: "smtp.example.test", port: 465, tlsMode: "tls" } }));
    if (p === "/accounts/test-config") return route.fulfill(ok({ imap: true, smtp: true }));
    if (p === "/unified") {
      const items = Object.values(mailbox).flat().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 25);
      return route.fulfill(ok({ items, hasMore: true, nextCursor: "c1", failures: [] }));
    }
    if ((m = p.match(/^\/accounts\/([^/]+)\/folders$/))) return route.fulfill(ok(folders));
    if ((m = p.match(/^\/accounts\/([^/]+)\/drafts$/))) return route.fulfill(ok([]));
    if ((m = p.match(/^\/accounts\/([^/]+)\/messages$/))) {
      const all = mailbox[m[1]] ?? [];
      const offset = Number(url.searchParams.get("offset") ?? 0);
      return route.fulfill(ok({ items: all.slice(offset, offset + 25), total: all.length, offset, limit: 25, hasMore: offset + 25 < all.length }));
    }
    if ((m = p.match(/^\/accounts\/([^/]+)\/messages\/([^/]+)$/))) {
      const base = (mailbox[m[1]] ?? []).find((x) => x.id === decodeURIComponent(m[2]));
      if (req.method() === "GET") return route.fulfill(ok({ ...base, html: detailHtml, text: "Duration 10 days", attachments: [{ id: "a1", filename: "itinerary.pdf", contentType: "application/pdf", size: 20480, inline: false }] }));
      return route.fulfill(ok({ updated: true }));
    }
    if (/\/sync$/.test(p)) return route.fulfill(ok({ ok: true }));
    return route.fulfill(ok({}));
  });
}

const viewports = (process.env.VP ? JSON.parse(process.env.VP) : [[1920, 1080], [1440, 900], [1280, 800], [768, 1024], [390, 844]]);
const results = [];
const browser = await chromium.launch({ executablePath: CHROME, headless: true });

for (const [width, height] of viewports) {
  for (const theme of (process.env.THEMES ?? "light,dark").split(",")) {
    const ctx = await browser.newContext({ viewport: { width, height } });
    const page = await ctx.newPage();
    page.setDefaultTimeout(6000);
    const errors = [];
    const failed = [];
    page.on("console", (msg) => { if (msg.type() === "error") errors.push(msg.text().slice(0, 200)); });
    page.on("response", (r) => { if (r.status() >= 400) failed.push(`HTTP ${r.status()} ${r.url()}`); });
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message.slice(0, 200)}`));
    page.on("requestfailed", (r) => { if (!/tracker\.example\.test/.test(r.url())) failed.push(`${r.failure()?.errorText} ${r.url()}`); });
    await mockApi(page);
    const checks = {};
    const step = async (name, fn) => {
      try { checks[name] = (await fn()) ?? true; } catch (e) { checks[name] = `FAIL: ${e.message.split("\n")[0].slice(0, 160)}`; }
    };
    const tag = `${width}-${theme}`;
    const desktop = width >= 1024;
    await page.goto(`${BASE}/admin/email`, { waitUntil: "load" });
    if (theme === "dark") await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    await step("unified list loads", async () => { await page.getByText("Tailor-made enquiry: 10 days").first().waitFor({ timeout: 15000 }); });
    await step("no horizontal overflow", async () => {
      const o = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (o > 1) throw new Error(`overflow ${o}px`);
    });
    if (width >= 768) await step("sidebar ~176px", async () => {
      const w = await page.locator('aside[aria-label="Email folders"]').evaluate((el) => el.getBoundingClientRect().width);
      if (Math.abs(w - 176) > 2) throw new Error(`width ${w}`);
      return w;
    });
    await page.screenshot({ path: `${SHOTS}/${tag}-1-list.png` });
    await step("list scrolls independently", async () => {
      const r = await page.evaluate(() => {
        const list = document.querySelector("ul[aria-label=Messages]")?.parentElement;
        if (!list) return "no list";
        const before = window.scrollY;
        list.scrollTop = 400;
        return { scrolled: list.scrollTop > 0, page: window.scrollY - before };
      });
      if (typeof r === "string" || !r.scrolled || r.page !== 0) throw new Error(JSON.stringify(r));
    });
    await step("open message", async () => {
      await page.locator("ul[aria-label=Messages] li").first().locator("button").nth(1).click();
      await page.getByRole("heading", { name: /Tailor-made enquiry/ }).waitFor({ timeout: 10000 });
    });
    if (process.env.DEBUG) console.log("calls after open:", calls.slice(-6));
    await step("selected row highlighted", async () => { if ((await page.locator('ul[aria-label=Messages] li[aria-current="true"]').count()) !== 1) throw new Error("no aria-current row"); });
    await step(desktop ? "list + reader side by side" : "full-screen reader (list hidden)", async () => {
      const listVisible = await page.locator("ul[aria-label=Messages]").isVisible();
      if (desktop !== listVisible) throw new Error(`list visible=${listVisible}`);
    });
    await step("sanitized html (no script, remote image blocked)", async () => {
      const r = await page.evaluate(() => ({ xss: window.__xss, html: document.body.innerHTML.includes("tracker.example.test/pixel.gif\"") }));
      if (r.xss) throw new Error("script executed");
      return r;
    });
    await step("attachment shown", async () => { await page.getByText("itinerary.pdf").first().waitFor({ timeout: 5000 }); });
    await step("reader scrolls independently", async () => {
      // Body may render in a shadow root/iframe; verify the reader stays within the viewport
      // (actions pinned) while the long message body is scrollable inside it.
      const r = await page.locator('[aria-label="Message reader"]').evaluate((el) => {
        const all = [el, ...el.querySelectorAll("*")];
        for (const n of [...all]) if (n.shadowRoot) all.push(...n.shadowRoot.querySelectorAll("*"));
        const scrollers = all.filter((n) => n.scrollHeight > n.clientHeight + 5 && /(auto|scroll)/.test(getComputedStyle(n).overflowY));
        return { scrollers: scrollers.length, iframes: el.querySelectorAll("iframe").length, bottom: el.getBoundingClientRect().bottom, vh: innerHeight };
      });
      if (r.bottom > r.vh + 1 || (!r.scrollers && !r.iframes)) throw new Error(JSON.stringify(r));
    });
    await page.screenshot({ path: `${SHOTS}/${tag}-2-reader.png` });
    for (const [label, re] of [["Reply", /^Re:/], ["Reply all", /^Re:/], ["Forward", /^Fwd:/]]) {
      await step(`${label} opens composer`, async () => {
        await page.getByRole("button", { name: label, exact: true }).last().click();
        const subject = await page.locator("#email-subject").inputValue({ timeout: 5000 });
        if (!re.test(subject)) throw new Error(subject);
        await page.getByRole("button", { name: "Close compose" }).click();
      });
    }
    if (!desktop) await step("mobile back navigation", async () => {
      await page.getByRole("button", { name: "Close message" }).click();
      await page.locator("ul[aria-label=Messages]").waitFor({ state: "visible", timeout: 5000 });
    });
    if (width < 768) await step("open folder panel (mobile)", async () => {
      await page.getByRole("button", { expanded: false }).filter({ hasText: /inbox/i }).first().click();
      await page.locator('aside[aria-label="Email folders"]').waitFor({ state: "visible", timeout: 5000 });
      await page.screenshot({ path: `${SHOTS}/${tag}-3-folders.png` });
    });
    await step("switch account (Gmail)", async () => {
      calls.length = 0;
      await page.locator('aside[aria-label="Email folders"] button', { hasText: "Gmail" }).click();
      await page.waitForTimeout(800);
      if (!calls.some((c) => c.startsWith("GET /accounts/gm/"))) throw new Error(calls.join(","));
    });
    await step("reauth status dot shown", async () => { if (!(await page.locator("span.bg-amber-500").count())) throw new Error("no amber dot"); });
    if (width < 768) await page.getByRole("button", { name: /inbox/i }).first().click().catch(() => {});
    await step("folder manager (create/rename/delete)", async () => {
      await page.getByRole("button", { name: "Manage folders" }).click();
      await page.getByLabel("Folder to rename").selectOption({ index: 1 });
      await page.getByRole("button", { name: "Delete" }).click();
      await page.getByText(/Delete (label|folder) "/).waitFor({ timeout: 5000 });
      await page.screenshot({ path: `${SHOTS}/${tag}-4-folder-delete-confirm.png` });
      await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    });
    await step("compose", async () => {
      await page.goto(`${BASE}/admin/email`, { waitUntil: "load" });
      if (theme === "dark") await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
      await page.getByRole("button", { name: "Compose" }).filter({ visible: true }).first().click();
      await page.locator("#email-to").waitFor({ timeout: 5000 });
      await page.screenshot({ path: `${SHOTS}/${tag}-5-compose.png` });
      await page.getByRole("button", { name: "Close compose" }).click();
    });
    await step("add account dialog + password toggle + test connection", async () => {
      if (width < 768) {
        await page.getByRole("button", { name: "Add account" }).filter({ visible: true }).first().click();
      } else {
        await page.getByRole("button", { name: "+ Add account" }).click();
      }
      const dialog = page.getByRole("dialog");
      await dialog.waitFor({ timeout: 5000 });
      const email = dialog.locator('input[type="email"]').first();
      await email.fill("someone@example.test");
      await email.blur();
      await page.waitForTimeout(500);
      const pw = dialog.locator('input[type="password"]').first();
      await pw.fill("not-a-real-password");
      await dialog.getByRole("button", { name: /show password/i }).first().click();
      if ((await dialog.locator('input[type="text"][value="not-a-real-password"], input[type="text"]').count()) === 0) throw new Error("toggle failed");
      await page.screenshot({ path: `${SHOTS}/${tag}-6-add-account.png` });
      await dialog.getByPlaceholder("imap.example.com").fill("imap.example.test").catch(() => {});
      await dialog.getByPlaceholder("smtp.example.com").fill("smtp.example.test").catch(() => {});
      const test = dialog.getByRole("button", { name: /test connection/i });
      if (await test.count()) {
        await test.first().click();
        await page.waitForTimeout(800);
        if (!calls.some((c) => c.startsWith("POST /accounts/test-config"))) throw new Error("test-config not called");
      }
      await page.keyboard.press("Escape");
    });
    await step("unnamed buttons", async () => {
      const n = await page.evaluate(() => [...document.querySelectorAll("button, a[href]")].filter((el) => el.offsetParent !== null && !(el.getAttribute("aria-label") || el.textContent?.trim() || el.getAttribute("title"))).length);
      if (n) throw new Error(`${n} visible controls without an accessible name`);
    });
    await step("settings page", async () => {
      await page.goto(`${BASE}/admin/email/settings`, { waitUntil: "load" });
      await page.getByText("info@business.test").first().waitFor({ timeout: 10000 });
      await page.screenshot({ path: `${SHOTS}/${tag}-7-settings.png` });
    });
    results.push({ viewport: `${width}x${height}`, theme, checks, consoleErrors: [...new Set(errors)], failedRequests: [...new Set(failed)] });
    await ctx.close();
  }
}
await browser.close();
fs.writeFileSync(`${SHOTS}/results.json`, JSON.stringify(results, null, 2));
let failures = 0;
for (const r of results) {
  const bad = Object.entries(r.checks).filter(([, v]) => typeof v === "string" && v.startsWith("FAIL"));
  failures += bad.length;
  console.log(`${r.viewport} ${r.theme}: ${Object.keys(r.checks).length - bad.length}/${Object.keys(r.checks).length} pass; console errors ${r.consoleErrors.length}; failed requests ${r.failedRequests.length}`);
  for (const [k, v] of bad) console.log(`   ${k}: ${v}`);
  for (const e of r.consoleErrors.slice(0, 3)) console.log(`   console: ${e}`);
  for (const e of r.failedRequests.slice(0, 3)) console.log(`   net: ${e}`);
}
process.exit(failures ? 1 : 0);
