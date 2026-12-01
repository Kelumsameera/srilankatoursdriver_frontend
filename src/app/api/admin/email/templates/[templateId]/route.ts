import { deleteTemplate, updateTemplate } from "@/lib/email/templates";
import { readJson } from "@/lib/email/auth";
import { emailRoute } from "@/lib/email/route-helpers";
import { authorizeAccountForAdmin } from "@/lib/email/account-access";
import type { EmailTemplate } from "@/lib/email/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ templateId: string }> }) {
  const { templateId } = await context.params;
  return emailRoute(request, "email:templates", async (admin) => {
    const body = (await readJson(request)) as Partial<Pick<EmailTemplate, "name" | "subject" | "html" | "text" | "shared" | "category" | "variables">> & { accountId?: string };
    if (body.accountId) await authorizeAccountForAdmin(body.accountId, admin, "email:templates");
    return updateTemplate(templateId, body.accountId, body);
  });
}

export async function DELETE(request: Request, context: { params: Promise<{ templateId: string }> }) {
  const { templateId } = await context.params;
  return emailRoute(request, "email:templates", async (admin) => {
    const url = new URL(request.url);
    const accountId = url.searchParams.get("accountId") || undefined;
    if (accountId) await authorizeAccountForAdmin(accountId, admin, "email:templates");
    return { deleted: await deleteTemplate(templateId, accountId) };
  });
}
