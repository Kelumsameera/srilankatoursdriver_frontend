import { readJson } from "@/lib/email/auth";
import { emailAccountRoute } from "@/lib/email/route-helpers";
import { resendMessage, type ResendCommand } from "@/lib/email/resend";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ accountId: string; messageId: string }> }) {
  const { accountId, messageId } = await context.params;
  return emailAccountRoute(request, "email:send", accountId, async (access, admin) => {
    const body = (await readJson(request)) as Partial<Omit<ResendCommand, "accountId" | "messageId" | "confirmed" | "idempotencyKey">> & { confirmed?: boolean; idempotencyKey?: string };
    return resendMessage(admin, {
      accountId,
      messageId: decodeURIComponent(messageId),
      folder: body.folder,
      to: body.to,
      appendSignature: body.appendSignature,
      confirmed: body.confirmed === true,
      idempotencyKey: request.headers.get("idempotency-key") || body.idempotencyKey || "",
    });
  }, { rateLimit: { key: "email-send", limit: 30, windowMs: 60_000 } });
}
