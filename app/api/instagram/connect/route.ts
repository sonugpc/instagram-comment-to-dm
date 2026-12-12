import { NextResponse } from "next/server";
import { canManageWorkspace, getCurrentWorkspaceContext } from "@/lib/workspace-access";
import { getBaseUrl } from "@/lib/env";
import { prisma } from "@/lib/db/client";
import { createOAuthState, getAuthorizationUrl } from "@/lib/meta/oauth";

export async function GET(request: Request) {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    return NextResponse.redirect(`${getBaseUrl()}/login`);
  }
  if (!canManageWorkspace(context.role)) {
    return NextResponse.redirect(`${getBaseUrl()}/settings?instagram=forbidden`);
  }

  const redirectUri = `${getBaseUrl()}/api/instagram/callback`;
  const publishingAccountId = new URL(request.url).searchParams.get("publishingAccountId");
  if (publishingAccountId && !await prisma.instagramAccount.findFirst({
    where: { id: publishingAccountId, workspaceId: context.workspaceId },
    select: { id: true },
  })) {
    return NextResponse.redirect(`${getBaseUrl()}/settings?instagram=forbidden`);
  }
  const state = createOAuthState(context.workspaceId, context.userId, publishingAccountId ?? undefined);
  return NextResponse.redirect(getAuthorizationUrl(redirectUri, state, Boolean(publishingAccountId)));
}
