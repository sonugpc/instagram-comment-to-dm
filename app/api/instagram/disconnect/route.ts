import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { createLogger } from "@/lib/logger";
import { unsubscribeInstagramAccountFromWebhooks } from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";

const log = createLogger("instagram-disconnect");
import {
  canManageWorkspace,
  getCurrentWorkspaceContext,
} from "@/lib/workspace-access";

export async function POST(request: NextRequest) {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  if (!canManageWorkspace(context.role)) {
    return NextResponse.json(
      { success: false, error: "Only owners and admins can disconnect accounts" },
      { status: 403 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const instagramAccountId =
    typeof body.instagramAccountId === "string" ? body.instagramAccountId : null;

  // An explicit account id is mandatory: with several connected accounts, an
  // empty body must never wipe the whole workspace.
  if (!instagramAccountId) {
    return NextResponse.json(
      { success: false, error: "instagramAccountId is required" },
      { status: 400 }
    );
  }

  const account = await prisma.instagramAccount.findFirst({
    where: { id: instagramAccountId, workspaceId: context.workspaceId },
  });
  if (!account) {
    return NextResponse.json(
      { success: false, error: "Account not found" },
      { status: 404 }
    );
  }

  // Best effort: stop Meta from sending events for an account we no longer serve.
  try {
    await unsubscribeInstagramAccountFromWebhooks(
      account.instagramId,
      decryptToken(account.accessToken)
    );
  } catch (error) {
    log.warn("webhook unsubscribe failed", {
      accountId: account.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  await prisma.instagramAccount.delete({ where: { id: account.id } });

  return NextResponse.json({ success: true });
}
