import { syncAccount } from "@/lib/email/sync";
import { emailAccountRoute } from "@/lib/email/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request, context: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await context.params;
  return emailAccountRoute(request, "email:sync", accountId, async (access) => syncAccount(access), { rateLimit: { key: "email-sync", limit: 10, windowMs: 60_000 } });
}
