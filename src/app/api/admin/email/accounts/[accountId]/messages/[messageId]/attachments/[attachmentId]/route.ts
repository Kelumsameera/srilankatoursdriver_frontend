import { createProviderForAccount } from "@/lib/email/provider-factory";
import { MAX_ATTACHMENT_DOWNLOAD_BYTES } from "@/lib/email/send";
import { noStoreHeaders, requireEmailAdmin, jsonError, EmailModuleError } from "@/lib/email/auth";
import { authorizeAccountForAdmin } from "@/lib/email/account-access";
import { safeAttachmentFilename } from "@/lib/email/sanitize";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(request: Request, context: { params: Promise<{ accountId: string; messageId: string; attachmentId: string }> }) {
  try {
    const admin = await requireEmailAdmin(request, "email:read");
    const { accountId, messageId, attachmentId } = await context.params;
    const access = await authorizeAccountForAdmin(accountId, admin, "email:read");
    const url = new URL(request.url);
    const provider = await createProviderForAccount(access);
    try {
      const attachment = await provider.getAttachment({ folder: url.searchParams.get("folder") ?? "INBOX", messageId: decodeURIComponent(messageId), attachmentId: decodeURIComponent(attachmentId) });
      if (attachment.content.length > MAX_ATTACHMENT_DOWNLOAD_BYTES) return jsonError(new EmailModuleError(413, "Attachment exceeds safe download limit", "ATTACHMENT_TOO_LARGE"));
      return new Response(new Uint8Array(attachment.content), {
        headers: {
          ...noStoreHeaders(),
          "content-type": attachment.contentType,
          "content-length": String(attachment.size),
          "content-disposition": `attachment; filename="${sanitizeDisposition(attachment.filename)}"`,
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
        },
      });
    } finally {
      await provider.close();
    }
  } catch (error) {
    return jsonError(error);
  }
}

function sanitizeDisposition(filename: string) {
  // ASCII-only, no quotes/CR/LF/path separators: prevents header injection and traversal.
  return safeAttachmentFilename(filename).replace(/[^\x20-\x7e]/g, "_").replace(/["\\/;]/g, "_").slice(0, 180) || "attachment";
}
