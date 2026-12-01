import test from "node:test";
import assert from "node:assert/strict";
import { MicrosoftGraphProvider, graphFolderSegment } from "./microsoft-graph-provider";

interface Call { method: string; url: string; body?: string; headers: Record<string, string> }

function makeProvider(responder: (call: Call) => Response) {
  const calls: Call[] = [];
  let unauthorized = false;
  const provider = new MicrosoftGraphProvider({
    accountId: "acc-ms",
    emailAddress: "owner@outlook.com",
    displayName: "Owner",
    getAccessToken: async () => "token-abc",
    onUnauthorized: async () => { unauthorized = true; },
    fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
      const call = { method: init?.method ?? "GET", url: String(input), body: typeof init?.body === "string" ? init.body : undefined, headers: (init?.headers ?? {}) as Record<string, string> };
      calls.push(call);
      return responder(call);
    }) as typeof fetch,
  });
  return { provider, calls, wasUnauthorized: () => unauthorized };
}

test("listMessages pages with $top/$skip, orders by date and maps filters", async () => {
  const { provider, calls } = makeProvider(() => new Response(JSON.stringify({ value: [{ id: "m1", subject: "Hi", from: { emailAddress: { address: "A@x.com", name: "A" } }, receivedDateTime: "2026-01-01T00:00:00Z", isRead: false, flag: { flagStatus: "flagged" }, hasAttachments: true }], "@odata.count": 30, "@odata.nextLink": "next" }), { status: 200 }));
  const result = await provider.listMessages({ folder: "INBOX", offset: 25, limit: 25, unreadOnly: true, starredOnly: true, hasAttachment: true });
  const url = new URL(calls[0]!.url);
  assert.ok(url.pathname.endsWith("/me/mailFolders/inbox/messages"));
  assert.equal(url.searchParams.get("$skip"), "25");
  assert.equal(url.searchParams.get("$orderby"), "receivedDateTime desc");
  assert.equal(url.searchParams.get("$filter"), "isRead eq false and flag/flagStatus eq 'flagged' and hasAttachments eq true");
  assert.equal(calls[0]!.headers.authorization, "Bearer token-abc");
  assert.equal(result.items[0]!.from[0]!.address, "a@x.com");
  assert.equal(result.items[0]!.starred, true);
  assert.equal(result.items[0]!.html, "", "list previews never include bodies");
  assert.equal(result.hasMore, true);
  assert.equal(result.nextOffset, 26);
});

test("OData injection in filters is escaped", async () => {
  const { provider, calls } = makeProvider(() => new Response(JSON.stringify({ value: [] }), { status: 200 }));
  await provider.listMessages({ folder: "INBOX", subject: "x') or true or ('" });
  const filter = new URL(calls[0]!.url).searchParams.get("$filter") ?? "";
  assert.equal(filter, "contains(subject, 'x'') or true or (''')");
});

test("message and folder ids are validated before reaching the Graph URL path", async () => {
  const { provider, calls } = makeProvider(() => new Response("{}", { status: 200 }));
  await assert.rejects(() => provider.setRead({ folder: "INBOX", id: "../../users/other/messages/x?", read: true }), /Invalid message id/);
  await assert.rejects(() => provider.setRead({ folder: "INBOX", id: "../me", read: true }), /Invalid message id/);
  assert.throws(() => graphFolderSegment("a b"), /Invalid folder id/);
  assert.throws(() => graphFolderSegment("../../users"), /Invalid folder id/);
  assert.equal(calls.length, 0);
});

test("getMessage sanitizes HTML bodies (no script / javascript: URLs)", async () => {
  const { provider } = makeProvider((call) => {
    if (call.url.includes("/attachments")) return new Response(JSON.stringify({ value: [{ id: "a1", name: "../../evil.pdf", contentType: "application/pdf", size: 10 }] }), { status: 200 });
    return new Response(JSON.stringify({ id: "m1", subject: "S", body: { contentType: "html", content: '<p onclick="x()">Hi</p><script>alert(1)</script><a href="javascript:alert(1)">l</a>' }, internetMessageHeaders: [{ name: "References", value: "<a@x> <b@x>" }] }), { status: 200 });
  });
  const message = await provider.getMessage({ folder: "INBOX", id: "m1" });
  assert.ok(!/script|onclick|javascript:/i.test(message.html), message.html);
  assert.ok(!message.attachments[0]!.filename.includes("/"));
  assert.deepEqual(message.references, ["<a@x>", "<b@x>"]);
});

test("sendMail posts base64 MIME, enforces the account identity, and reports acceptance not delivery", async () => {
  const { provider, calls } = makeProvider(() => new Response(null, { status: 202 }));
  await assert.rejects(() => provider.sendMail({ from: { address: "spoof@other.com" }, to: [{ address: "g@x.com" }], subject: "s", text: "t" }), /identity/);
  assert.equal(calls.length, 0);
  const result = await provider.sendMail({ from: { address: "owner@outlook.com" }, to: [{ address: "g@x.com" }], subject: "Re: s", text: "t", inReplyTo: "<orig@x>", references: ["<orig@x>"] });
  assert.equal(calls[0]!.method, "POST");
  assert.ok(calls[0]!.url.endsWith("/me/sendMail"));
  const mime = Buffer.from(calls[0]!.body ?? "", "base64").toString("utf8");
  assert.match(mime, /In-Reply-To: <orig@x>/i);
  assert.equal(result.providerAccepted, true);
  assert.equal(result.sentSync, "provider");
});

test("401 from Graph flags reauthentication; testConnection reports it without leaking details", async () => {
  const { provider, wasUnauthorized } = makeProvider(() => new Response("{}", { status: 401 }));
  const result = await provider.testConnection();
  assert.equal(result.ok, false);
  assert.match(result.message, /reconnected/);
  assert.equal(wasUnauthorized(), true);
});

test("system folders cannot be deleted", async () => {
  const { provider } = makeProvider(() => new Response(null, { status: 204 }));
  await assert.rejects(() => provider.deleteFolder("INBOX"), /System folders/);
  await assert.rejects(() => provider.deleteFolder("deleteditems"), /System folders/);
});
