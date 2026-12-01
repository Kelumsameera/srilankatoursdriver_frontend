import { getSignature, upsertSignature } from "@/lib/email/signatures";
import { readJson } from "@/lib/email/auth";
import { emailAccountRoute } from "@/lib/email/route-helpers";
import type { EmailSignature } from "@/lib/email/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await context.params;
  return emailAccountRoute(request, "email:read", accountId, async () => getSignature(accountId), { mutate: false });
}

export async function POST(request: Request, context: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await context.params;
  return emailAccountRoute(request, "email:signatures", accountId, async () => {
    const body = (await readJson(request)) as Omit<EmailSignature, "accountId">;
    return upsertSignature({ ...body, accountId });
  });
}
