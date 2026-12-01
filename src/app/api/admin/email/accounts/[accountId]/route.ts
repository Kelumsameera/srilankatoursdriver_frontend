import { deleteAccount, readStoredImapSmtpPasswords, setAccountStatus, updateAccountDisplay, updateTitanAccount, updateUniversalAccount } from "@/lib/email/accounts";
import { EmailModuleError, readJson } from "@/lib/email/auth";
import { testAccountConfig, validateAccountConfig, type ManualAccountConfigInput } from "@/lib/email/account-config";
import { emailAccountRoute } from "@/lib/email/route-helpers";
import { recordEmailAudit } from "@/lib/email/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

type PatchBody = ManualAccountConfigInput & { appendSent?: boolean };

export async function PATCH(request: Request, context: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await context.params;
  return emailAccountRoute(
    request,
    "email:credentials",
    accountId,
    async (access, admin) => {
      const body = (await readJson(request)) as PatchBody;
      const { account } = access;
      if (account.provider === "titan") {
        const updated = await updateTitanAccount(account._id, { displayName: typeof body.displayName === "string" ? body.displayName : undefined, password: typeof body.password === "string" ? body.password : undefined, appendSent: body.appendSent });
        await recordEmailAudit({ accountId: account._id, action: "account.update", summary: "Email account updated" }, admin);
        return updated;
      }
      if (account.provider === "gmail" || account.provider === "microsoft") {
        if (body.password || body.imapServer || body.smtpServer) throw new EmailModuleError(400, "Sign in again to update OAuth credentials", "OAUTH_REQUIRED");
        await updateAccountDisplay(account._id, body);
        await recordEmailAudit({ accountId: account._id, action: "account.update", summary: "Email account settings updated" }, admin);
        return { updated: true };
      }
      // Generic IMAP/SMTP: merge with stored settings; edited credentials/servers must pass a live test before saving.
      const stored = readStoredImapSmtpPasswords(account);
      const newPassword = typeof body.password === "string" && body.password ? body.password : "";
      const newSmtpPassword = typeof body.smtpServer?.password === "string" && body.smtpServer.password ? body.smtpServer.password : "";
      const credentialsChanged = Boolean(newPassword || newSmtpPassword || body.imapServer || body.smtpServer);
      const merged = {
        emailAddress: account.emailAddress,
        displayName: body.displayName ?? account.displayName,
        password: newPassword || stored.password,
        imapServer: { ...account.imapServer, ...body.imapServer },
        smtpServer: { ...account.smtpServer, credentialsEncrypted: undefined, ...body.smtpServer, password: newSmtpPassword || stored.smtpPassword },
      };
      const config = validateAccountConfig(merged);
      if (credentialsChanged) {
        const test = await testAccountConfig(config);
        if (!test.ok) throw new EmailModuleError(422, test.message, "CONNECTION_FAILED");
      }
      await updateUniversalAccount(account, { ...config, password: newPassword, ...(newSmtpPassword ? { smtpPassword: newSmtpPassword } : { smtpPassword: undefined }) }, { appendSent: body.appendSent, credentialsChanged });
      if (credentialsChanged) await setAccountStatus(account._id, "connected");
      await recordEmailAudit({ accountId: account._id, action: "account.update", summary: credentialsChanged ? "Email account credentials/servers updated and verified" : "Email account settings updated" }, admin);
      return { updated: true, verified: credentialsChanged };
    },
    { rateLimit: { key: "email-account-update", limit: 10, windowMs: 60_000 } },
  );
}

export async function DELETE(request: Request, context: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await context.params;
  return emailAccountRoute(request, "email:credentials", accountId, async (access, admin) => {
      await deleteAccount(accountId);
      await recordEmailAudit({ accountId, action: "account.delete", summary: "Email account removed; provider mailbox untouched" }, admin);
      return { deleted: true };
    },
  );
}
