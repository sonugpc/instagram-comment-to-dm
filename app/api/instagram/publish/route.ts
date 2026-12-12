import { prisma } from "@/lib/db/client";
import { handleInstagramPublishing } from "@/lib/instagram-publishing";
import { hashPublishingToken } from "@/lib/instagram-publishing-token";

function unauthorized() {
  return Response.json({ error: "Unauthorized" }, {
    status: 401,
    headers: { "Cache-Control": "no-store" },
  });
}

function handle(request: Request) {
  return handleInstagramPublishing(request, async () => {
    const header = request.headers.get("authorization") ?? "";
    const secret = /^Bearer (igpub_[a-f0-9]{64})$/i.exec(header)?.[1];
    if (!secret) return unauthorized();
    const scope = hashPublishingToken(secret);
    const credential = await prisma.instagramPublishingToken.findUnique({
      where: { tokenHash: scope },
      select: { instagramAccount: true },
    });
    return credential ? { account: credential.instagramAccount, scope } : unauthorized();
  });
}

export const GET = handle;
export const POST = handle;
