import { googleOAuthConfig } from "@/lib/email/env";
import { microsoftOAuthConfigured } from "@/lib/email/microsoft-oauth";
import { emailRoute } from "@/lib/email/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Which OAuth sign-in options are configured on this server (booleans only; never secrets). */
export async function GET(request: Request) {
  return emailRoute(
    request,
    "email:read",
    async () => {
      const google = googleOAuthConfig();
      return { google: Boolean(google.clientId && google.clientSecret && google.redirectUri), microsoft: microsoftOAuthConfigured() };
    },
    { mutate: false },
  );
}
