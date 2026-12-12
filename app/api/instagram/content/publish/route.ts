import { prisma } from "@/lib/db/client";
import { handleInstagramPublishing } from "@/lib/instagram-publishing";
import { canManageWorkspace, getCurrentWorkspaceContext } from "@/lib/workspace-access";

function error(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "no-store" } });
}

function handle(request: Request) {
  return handleInstagramPublishing(request, async () => {
    const context = await getCurrentWorkspaceContext();
    if (!context) return error("Sign in to publish content.", 401);
    if (!canManageWorkspace(context.role)) return error("Only workspace owners and admins can publish.", 403);
    if (request.method === "POST" && !request.headers.get("content-type")?.startsWith("application/json")) {
      return error("Expected JSON.", 415);
    }

    const accountId = new URL(request.url).searchParams.get("accountId");
    if (!accountId) return error("Select an Instagram account.", 400);
    const account = await prisma.instagramAccount.findFirst({
      where: { id: accountId, workspaceId: context.workspaceId },
    });
    return account ? { account, scope: `dashboard:${context.userId}` } : error("Account not found.", 404);
  }, true);
}

export const GET = handle;
export const POST = handle;
