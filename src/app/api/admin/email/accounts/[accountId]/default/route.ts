import { setDefaultAccount } from "@/lib/email/accounts";
import { emailAccountRoute } from "@/lib/email/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await context.params;
  return emailAccountRoute(request, "email:manage", accountId, async (access, admin) => {
    await setDefaultAccount(access.account._id, admin);
    return { isDefault: true };
  });
}
