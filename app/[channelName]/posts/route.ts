import { NextRequest, NextResponse } from "next/server";
import {
  DEFAULT_PUBLIC_REELS_LIMIT,
  MAX_PUBLIC_REELS_LIMIT,
  PUBLIC_CORS_HEADERS,
  fetchFirstReels,
  findPublicInstagramAccount,
  formatPublicReel,
  getRequestOrigin,
  normalizeChannelName,
} from "@/lib/instagram-public-reels";
import {
  PermissionError,
  RateLimitError,
  TokenExpiredError,
} from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ channelName: string }>;
};

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: PUBLIC_CORS_HEADERS,
  });
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  const { channelName } = await params;
  const normalizedChannel = normalizeChannelName(channelName);

  if (!normalizedChannel) {
    return NextResponse.json(
      { success: false, error: "Invalid Instagram channel name" },
      { status: 400, headers: PUBLIC_CORS_HEADERS }
    );
  }

  const account = await findPublicInstagramAccount(normalizedChannel);
  if (!account) {
    return NextResponse.json(
      { success: false, error: "Channel not found" },
      { status: 404, headers: PUBLIC_CORS_HEADERS }
    );
  }

  const limitParam = request.nextUrl.searchParams.get("limit");
  const parsedLimit = limitParam
    ? Number.parseInt(limitParam, 10)
    : DEFAULT_PUBLIC_REELS_LIMIT;
  const limit = Number.isFinite(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), MAX_PUBLIC_REELS_LIMIT)
    : DEFAULT_PUBLIC_REELS_LIMIT;

  let accessToken: string;
  try {
    accessToken = decryptToken(account.accessToken);
  } catch (err) {
    console.error("[Public Reels] Token decryption failed:", err);
    return NextResponse.json(
      { success: false, error: "Instagram connection unavailable" },
      { status: 503, headers: PUBLIC_CORS_HEADERS }
    );
  }

  try {
    const reels = await fetchFirstReels(accessToken, limit);
    const origin = getRequestOrigin(request);
    const data = reels.map((reel) =>
      formatPublicReel(reel, origin, account.username)
    );

    return NextResponse.json(
      {
        success: true,
        channel: {
          username: account.username,
          name: account.name,
        },
        data,
      },
      {
        status: 200,
        headers: {
          ...PUBLIC_CORS_HEADERS,
          "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600",
        },
      }
    );
  } catch (err) {
    if (err instanceof TokenExpiredError || err instanceof PermissionError) {
      console.warn("[Public Reels] Instagram auth/permission error:", err.message);
      return NextResponse.json(
        { success: false, error: "Instagram connection needs to be refreshed" },
        { status: 503, headers: PUBLIC_CORS_HEADERS }
      );
    }

    if (err instanceof RateLimitError) {
      return NextResponse.json(
        {
          success: false,
          error: "Instagram rate limit exceeded. Please try again shortly.",
        },
        { status: 429, headers: PUBLIC_CORS_HEADERS }
      );
    }

    console.error("[Public Reels] Error:", err);
    return NextResponse.json(
      { success: false, error: "Failed to fetch Instagram reels" },
      { status: 500, headers: PUBLIC_CORS_HEADERS }
    );
  }
}
