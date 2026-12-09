import { NextRequest, NextResponse } from "next/server";
import {
  PUBLIC_CORS_HEADERS,
  findPublicInstagramAccount,
  isAllowedMetaCdnUrl,
  isValidMediaId,
  normalizeChannelName,
} from "@/lib/instagram-public-reels";
import {
  MetaApiError,
  PermissionError,
  RateLimitError,
  TokenExpiredError,
  getMediaById,
} from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";

export const runtime = "nodejs";

type MediaRouteContext = {
  params: Promise<{ channelName: string; mediaId: string }>;
};

const PASSTHROUGH_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
] as const;

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      ...PUBLIC_CORS_HEADERS,
      "Cross-Origin-Resource-Policy": "cross-origin",
    },
  });
}

export async function GET(request: NextRequest, { params }: MediaRouteContext) {
  const { channelName, mediaId } = await params;
  const normalizedChannel = normalizeChannelName(channelName);

  if (!normalizedChannel || !isValidMediaId(mediaId)) {
    return NextResponse.json(
      { success: false, error: "Invalid channel or media identifier" },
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

  let accessToken: string;
  try {
    accessToken = decryptToken(account.accessToken);
  } catch (err) {
    console.error("[Public Reel Media] Token decryption failed:", err);
    return NextResponse.json(
      { success: false, error: "Instagram connection unavailable" },
      { status: 503, headers: PUBLIC_CORS_HEADERS }
    );
  }

  const kind =
    request.nextUrl.searchParams.get("kind") === "thumbnail"
      ? "thumbnail"
      : "video";

  try {
    const media = await getMediaById(accessToken, mediaId);
    const targetUrl =
      kind === "thumbnail"
        ? media.thumbnail_url ?? media.media_url
        : media.media_url;

    if (!targetUrl || !isAllowedMetaCdnUrl(targetUrl)) {
      return NextResponse.json(
        { success: false, error: "Playable media URL unavailable for this reel" },
        { status: 404, headers: PUBLIC_CORS_HEADERS }
      );
    }

    const upstreamHeaders: Record<string, string> = {};
    const rangeHeader = request.headers.get("range");
    if (kind === "video" && rangeHeader) {
      upstreamHeaders.Range = rangeHeader;
    }

    const upstream = await fetch(targetUrl, { headers: upstreamHeaders });
    if (!upstream.ok && upstream.status !== 206) {
      return NextResponse.json(
        { success: false, error: "Failed to fetch media stream" },
        { status: upstream.status === 404 ? 404 : 502, headers: PUBLIC_CORS_HEADERS }
      );
    }

    const headers = new Headers(PUBLIC_CORS_HEADERS);
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
    headers.set(
      "Cache-Control",
      kind === "thumbnail"
        ? "public, max-age=3600, s-maxage=3600"
        : "public, max-age=300, s-maxage=300"
    );

    for (const key of PASSTHROUGH_HEADERS) {
      const value = upstream.headers.get(key);
      if (value) {
        headers.set(key, value);
      }
    }
    if (!headers.has("content-type")) {
      headers.set(
        "content-type",
        kind === "thumbnail" ? "image/jpeg" : "video/mp4"
      );
    }

    return new NextResponse(upstream.body, {
      status: upstream.status,
      headers,
    });
  } catch (err) {
    if (err instanceof TokenExpiredError) {
      return NextResponse.json(
        { success: false, error: "Instagram connection needs to be refreshed" },
        { status: 503, headers: PUBLIC_CORS_HEADERS }
      );
    }
    if (err instanceof RateLimitError) {
      return NextResponse.json(
        { success: false, error: "Instagram rate limit exceeded" },
        { status: 429, headers: PUBLIC_CORS_HEADERS }
      );
    }
    if (err instanceof PermissionError || err instanceof MetaApiError) {
      return NextResponse.json(
        { success: false, error: "Reel not found" },
        { status: 404, headers: PUBLIC_CORS_HEADERS }
      );
    }

    console.error("[Public Reel Media] Error:", err);
    return NextResponse.json(
      { success: false, error: "Failed to stream Instagram media" },
      { status: 500, headers: PUBLIC_CORS_HEADERS }
    );
  }
}
