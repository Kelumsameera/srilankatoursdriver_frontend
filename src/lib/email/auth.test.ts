import test from "node:test";
import assert from "node:assert/strict";

process.env.EMAIL_MODULE_ENABLED = "true";

const { requireEmailAdmin, hasPermission } = await import("./auth");

test("existing hasPermission supports wildcard and module wildcard", () => {
  assert.equal(hasPermission(["*"], "email:send"), true);
  assert.equal(hasPermission(["email:*"], "email:send"), true);
  assert.equal(hasPermission(["contacts:read"], "contacts:read"), true);
  assert.equal(hasPermission(["contacts:read"], "email:send"), false);
});

test("authentication and authorization are server-side and not weakened", async () => {
  let restoreFetch: (() => void) | undefined;
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: {
            user: {
              id: "u1",
              name: "Admin",
              email: "admin@example.com",
              status: "active",
              permissions: ["contacts:read"],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    restoreFetch = () => {
      globalThis.fetch = originalFetch;
    };

    const request = new Request(
      "https://www.srilankabesttourdriverandguide.com/api/admin/email/accounts",
      { headers: { cookie: "sltd_at=token" } },
    );
    const admin = await requireEmailAdmin(request, "email:read");
    assert.equal(admin.id, "u1");
    assert.equal(admin.email, "admin@example.com");
    await assert.rejects(
      () => requireEmailAdmin(request, "email:send"),
      /Missing permission/,
    );
    const unauth = await requireEmailAdmin(
      new Request("https://x.example"),
      "email:read",
    ).catch((error) => error);
    assert.equal(unauth.status, 401);
  } finally {
    if (restoreFetch) restoreFetch();
    else globalThis.fetch = originalFetch;
  }
});

test("suspended admins and unavailable auth are rejected", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          success: true,
          data: {
            user: {
              id: "u1",
              email: "a@example.com",
              status: "suspended",
              permissions: ["*"],
            },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    await assert.rejects(
      () =>
        requireEmailAdmin(
          new Request("https://x", { headers: { cookie: "sltd_at=x" } }),
          "email:read",
        ),
      /not active/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  try {
    globalThis.fetch = async () => {
      throw new Error("down");
    };
    await assert.rejects(
      () =>
        requireEmailAdmin(
          new Request("https://x", { headers: { cookie: "sltd_at=x" } }),
          "email:read",
        ),
      /Unable to verify admin session/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("unauthorized existing admin response is rejected", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response("no", { status: 401 });
    await assert.rejects(
      () =>
        requireEmailAdmin(
          new Request("https://x", { headers: { cookie: "sltd_at=x" } }),
          "email:read",
        ),
      /expired or invalid/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
