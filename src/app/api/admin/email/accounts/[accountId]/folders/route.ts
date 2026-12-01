import { createProviderForAccount } from "@/lib/email/provider-factory";
import { readJson } from "@/lib/email/auth";
import { emailAccountRoute } from "@/lib/email/route-helpers";
import { assertFolderManagementSupported, validateFolderName } from "@/lib/email/folder-policy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await context.params;
  return emailAccountRoute(request, "email:read", accountId, async (access) => {
    const provider = await createProviderForAccount(access);
    try {
      return await provider.listFolders();
    } finally {
      await provider.close();
    }
  }, { mutate: false });
}

export async function POST(request: Request, context: { params: Promise<{ accountId: string }> }) {
  const { accountId } = await context.params;
  return emailAccountRoute(request, "email:manage", accountId, async (access) => {
    const body = (await readJson(request)) as { name?: string };
    const provider = await createProviderForAccount(access);
    try {
      assertFolderManagementSupported(provider.capabilities);
      return await provider.createFolder(validateFolderName(body.name));
    } finally {
      await provider.close();
    }
  });
}
