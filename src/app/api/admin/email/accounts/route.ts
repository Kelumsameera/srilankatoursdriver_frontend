import { createTitanAccount, createUniversalAccount, listAccounts } from "@/lib/email/accounts";
import { EmailModuleError, hasEmailCapability, readJson } from "@/lib/email/auth";
import { authorizeAccountForAdmin } from "@/lib/email/account-access";
import { testAccountConfig, validateAccountConfig, type ManualAccountConfigInput } from "@/lib/email/account-config";
import { emailRoute } from "@/lib/email/route-helpers";
import { recordEmailAudit } from "@/lib/email/audit";
import { syncAccount } from "@/lib/email/sync";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request) {
  return emailRoute(request, "email:read", async (admin) => listAccounts(admin), { mutate: false });
}

type CreateBody = ManualAccountConfigInput & { provider?: string; authMethod?: string; appendSent?: boolean };

/**
 * Connect a password / app-password account. The connection is tested BEFORE anything is saved:
 * a failed or unverified configuration is never stored or marked connected.
 */
export async function POST(request: Request) {
  return emailRoute(
    request,
    "email:credentials",
    async (admin) => {
      const body = (await readJson(request)) as CreateBody;
      const provider = body.provider ?? "imap";
      if (provider === "gmail" || provider === "microsoft") throw new EmailModuleError(400, "Google and Microsoft accounts are connected with their sign-in buttons", "OAUTH_REQUIRED");
      const authMethod = body.authMethod === "password" ? "password" : "app-password";
      let account;
      if (provider === "titan") {
        account = await createTitanAccount({ emailAddress: String(body.emailAddress ?? ""), displayName: typeof body.displayName === "string" ? body.displayName : undefined, password: String(body.password ?? ""), appendSent: body.appendSent === true });
      } else {
        const config = validateAccountConfig(body);
        const test = await testAccountConfig(config);
        if (!test.ok) throw new EmailModuleError(422, test.message, "CONNECTION_FAILED");
        account = await createUniversalAccount(config, { admin, authMethod, appendSent: body.appendSent === true });
      }
      await recordEmailAudit({ accountId: account.id, action: "account.create", summary: "Email account created", metadata: { provider } }, admin);
      const sync = hasEmailCapability(admin, "email:sync")
        ? await syncAccount(await authorizeAccountForAdmin(account.id, admin, "email:sync"))
        : { ok: false, message: "Account saved; synchronization requires email:sync permission", unread: 0 };
      const accounts = await listAccounts(admin);
      return { account: accounts.find((item) => item.id === account.id) ?? account, sync };
    },
    { rateLimit: { key: "email-account-create", limit: 5, windowMs: 60_000 } },
  );
}
