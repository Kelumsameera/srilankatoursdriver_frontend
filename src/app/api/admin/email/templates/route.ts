import { createTemplate, listTemplates } from "@/lib/email/templates";
import { readJson } from "@/lib/email/auth";
import { emailRoute } from "@/lib/email/route-helpers";
import { authorizeAccountForAdmin } from "@/lib/email/account-access";
import type { EmailTemplate } from "@/lib/email/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);
  return emailRoute(request, "email:read", async (admin) => {
    const accountId = url.searchParams.get("accountId") || undefined;
    if (accountId) await authorizeAccountForAdmin(accountId, admin, "email:read");
    return listTemplates(accountId);
  }, { mutate: false });
}

export async function POST(request: Request) {
  return emailRoute(request, "email:templates", async (admin) => {
    const body = (await readJson(request)) as Omit<EmailTemplate, "id" | "createdAt" | "updatedAt" | "variables"> & { variables?: string[] };
    if (body.accountId) await authorizeAccountForAdmin(body.accountId, admin, "email:templates");
    return createTemplate(body);
  });
}
