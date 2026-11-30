import "server-only";
import { requireEmailAdmin, noStoreHeaders, safeErrorMessage } from "@/lib/email/auth";
import { readJson } from "@/lib/email/auth";
import { EmailModuleError } from "@/lib/email/auth";

export const GET = async (request: Request) => {
  try {
    const uuid = await requireEmailAdmin(request, "contacts:read");
    return new Response(JSON.stringify({ success: true, user: uuid }), {
      status: 200,
      headers: noStoreHeaders(),
    });
  } catch (error) {
    return new Response(JSON.stringify({ success: false, message: safeErrorMessage(error instanceof Error ? error.message : "Unknown error") }), {
      status: error instanceof EmailModuleError ? error.status : 500,
      headers: noStoreHeaders(),
    });
  }
};

export const POST = async (request: Request) => {
  try {
    if (request.method === "GET" || request.method === "HEAD" || request.method === "OPTIONS") {
      return new Response(null, { status: 405 });
    }
    await requireEmailAdmin(request, "contacts:update");
    const json = await readJson(request, 2_000_000);
    return new Response(JSON.stringify({ success: true, data: json }), {
      status: 200,
      headers: noStoreHeaders(),
    });
  } catch (error) {
    return new Response(JSON.stringify({ success: false, message: safeErrorMessage(error instanceof Error ? error.message : "Unknown error") }), {
      status: error instanceof EmailModuleError ? error.status : 500,
      headers: noStoreHeaders(),
    });
  }
};

export const PATCH = async (request: Request) => {
  try {
    await requireEmailAdmin(request, "contacts:update");
    const json = await readJson(request, 2_000_000);
    return new Response(JSON.stringify({ success: true, data: json }), {
      status: 200,
      headers: noStoreHeaders(),
    });
  } catch (error) {
    return new Response(JSON.stringify({ success: false, message: safeErrorMessage(error instanceof Error ? error.message : "Unknown error") }), {
      status: error instanceof EmailModuleError ? error.status : 500,
      headers: noStoreHeaders(),
    });
  }
};

export const DELETE = async (request: Request) => {
  try {
    await requireEmailAdmin(request, "contacts:update");
    return new Response(JSON.stringify({ success: true }), {
      status: 200,
      headers: noStoreHeaders(),
    });
  } catch (error) {
    return new Response(JSON.stringify({ success: false, message: safeErrorMessage(error instanceof Error ? error.message : "Unknown error") }), {
      status: error instanceof EmailModuleError ? error.status : 500,
      headers: noStoreHeaders(),
    });
  }
};
