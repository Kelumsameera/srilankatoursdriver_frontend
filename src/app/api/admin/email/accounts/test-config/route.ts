import { readJson } from "@/lib/email/auth";
import { testAccountConfig, validateAccountConfig, type ManualAccountConfigInput } from "@/lib/email/account-config";
import { emailRoute } from "@/lib/email/route-helpers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Test an unsaved IMAP/SMTP configuration. Credentials are used once and never stored or echoed. */
export async function POST(request: Request) {
  return emailRoute(
    request,
    "email:credentials",
    async () => testAccountConfig(validateAccountConfig((await readJson(request)) as ManualAccountConfigInput)),
    { rateLimit: { key: "email-test-config", limit: 10, windowMs: 60_000 } },
  );
}
