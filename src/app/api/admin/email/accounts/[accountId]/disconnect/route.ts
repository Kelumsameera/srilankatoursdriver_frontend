import { disconnectAccount } from "@/lib/email/accounts";
import { revokeGoogleToken } from "@/lib/email/oauth";
import { emailAccountRoute } from "@/lib/email/route-helpers";
import { recordEmailAudit } from "@/lib/email/audit";
import { getGmailRefreshToken } from "@/lib/email/accounts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await context.params;
  return emailAccountRoute(request, "email:credentials", accountId, async (access, admin) => {
    const { account } = access;
    if (account.provider === "gmail") {
      const refreshToken = await getGmailRefreshToken(account).catch(() => undefined);
      await disconnectAccount(accountId, refreshToken ? revokeGoogleToken : undefined);
    } else {
      await disconnectAccount(accountId);
    }
    await recordEmailAudit({ accountId, action: "account.disconnect", summary: "Email account disconnected; credentials removed" }, admin);
    return { disconnected: true };
  });
}
