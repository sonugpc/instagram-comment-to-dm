import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/db/client";
import { hashPublishingToken } from "@/lib/instagram-publishing-token";
import { decryptToken, encryptToken } from "@/lib/meta/oauth";
import { canManageWorkspace, getCurrentWorkspaceContext } from "@/lib/workspace-access";

function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function handle(request: Request) {
  try {
    const context = await getCurrentWorkspaceContext();
    if (!context) return reply({ error: "Unauthorized" }, 401);
    if (!canManageWorkspace(context.role)) return reply({ error: "Forbidden" }, 403);

    const url = new URL(request.url);
    const accountId = url.searchParams.get("accountId");
    if (!accountId) return reply({ error: "Account is required" }, 400);
    const account = await prisma.instagramAccount.findFirst({
      where: { id: accountId, workspaceId: context.workspaceId },
      select: { id: true },
    });
    if (!account) return reply({ error: "Instagram account not found" }, 404);
    const where = { instagramAccountId: account.id };

    if (request.method === "GET") {
      const credential = await prisma.instagramPublishingToken.findUnique({
        where,
        select: { encryptedToken: true },
      });
      return reply({ token: credential ? decryptToken(credential.encryptedToken) : null });
    }

    if (!request.headers.get("content-type")?.startsWith("application/json")) {
      return reply({ error: "Expected JSON" }, 415);
    }
    const body = await request.json().catch(() => null);
    if (body?.action === "revoke") {
      await prisma.instagramPublishingToken.deleteMany({ where });
      return reply({ token: null });
    }
    if (body?.action !== "rotate") return reply({ error: "Invalid action" }, 400);

    const token = `igpub_${randomBytes(32).toString("hex")}`;
    const data = { tokenHash: hashPublishingToken(token), encryptedToken: encryptToken(token) };
    await prisma.instagramPublishingToken.upsert({
      where,
      create: { ...where, ...data },
      update: data,
    });
    return reply({ token });
  } catch {
    return reply({ error: "Could not manage the publishing token" }, 500);
  }
}

export const GET = handle;
export const POST = handle;
