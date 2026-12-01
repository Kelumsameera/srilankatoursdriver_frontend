import { createProviderForAccount } from "@/lib/email/provider-factory";
import { readJson } from "@/lib/email/auth";
import { emailAccountRoute } from "@/lib/email/route-helpers";
import { requireMutableFolder, validateFolderName } from "@/lib/email/folder-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function PATCH(request: Request, context: { params: Promise<{ accountId: string; folderId: string }> }) {
  const { accountId, folderId } = await context.params;
  return emailAccountRoute(request, "email:manage", accountId, async (access) => {
    const body = (await readJson(request)) as { name?: string };
    const provider = await createProviderForAccount(access);
    try {
      const name = validateFolderName(body.name);
      const folder = requireMutableFolder(provider.provider, provider.capabilities, await provider.listFolders(), decodeURIComponent(folderId));
      await provider.renameFolder({ id: folder.id, name });
      return { renamed: true };
    } finally {
      await provider.close();
    }
  });
}

export async function DELETE(request: Request, context: { params: Promise<{ accountId: string; folderId: string }> }) {
  const { accountId, folderId } = await context.params;
  return emailAccountRoute(request, "email:manage", accountId, async (access) => {
    const provider = await createProviderForAccount(access);
    try {
      const folder = requireMutableFolder(provider.provider, provider.capabilities, await provider.listFolders(), decodeURIComponent(folderId));
      await provider.deleteFolder(folder.id);
      return { deleted: true };
    } finally {
      await provider.close();
    }
  });
}
