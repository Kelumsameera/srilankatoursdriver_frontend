import { requireEmailAdmin } from "@/lib/email/auth";
import { completeMicrosoftOAuth } from "@/lib/email/microsoft-oauth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const admin = await requireEmailAdmin(request, "email:credentials");
    const url = new URL(request.url);
    if (url.searchParams.get("error")) throw new Error("Microsoft sign-in was cancelled or denied");
    const result = await completeMicrosoftOAuth(admin, { state: url.searchParams.get("state") ?? "", code: url.searchParams.get("code") ?? "" });
    return Response.redirect(new URL(`/admin/email/settings?connected=microsoft&accountId=${encodeURIComponent(result.accountId)}`, request.url).toString(), 302);
  } catch {
    return Response.redirect(new URL("/admin/email/settings?oauth_error=microsoft", request.url).toString(), 302);
  }
}
