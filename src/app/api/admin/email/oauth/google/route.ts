import { requireEmailAdmin, jsonError } from "@/lib/email/auth";
import { authorizeAccountForAdmin } from "@/lib/email/account-access";
import { startGoogleOAuth } from "@/lib/email/oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const admin = await requireEmailAdmin(request, "email:credentials");
    const params = new URL(request.url).searchParams;
    const accountId = params.get("accountId") || undefined;
    // Reconnect only accounts this admin is authorized to manage.
    if (accountId) await authorizeAccountForAdmin(accountId, admin, "email:credentials");
    const url = await startGoogleOAuth(admin, { ...(accountId ? { accountId } : {}), loginHint: params.get("loginHint") ?? undefined });
    return Response.redirect(url, 302);
  } catch (error) {
    return jsonError(error);
  }
}
