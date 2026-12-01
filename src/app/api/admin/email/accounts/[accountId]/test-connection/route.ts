import { setAccountStatus } from "@/lib/email/accounts";
import { createProviderForAccount } from "@/lib/email/provider-factory";
import { emailAccountRoute } from "@/lib/email/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request, context: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await context.params;
  return emailAccountRoute(request, "email:credentials", accountId, async (access) => {
    const provider = await createProviderForAccount(access);
    try {
      const result = await provider.testConnection();
      await setAccountStatus(accountId, result.ok ? "connected" : "error", result.ok ? undefined : result.message);
      return result;
    } finally {
      await provider.close();
    }
  });
}
