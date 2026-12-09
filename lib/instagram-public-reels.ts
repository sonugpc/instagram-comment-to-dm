import type { NextRequest } from "next/server";
import { prisma } from "@/lib/db/client";
import { getUserMedia, type InstagramMedia } from "@/lib/meta/client";

const CHANNEL_NAME_REGEX = /^[a-zA-Z0-9._]{1,30}$/;
const MEDIA_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const MAX_MEDIA_PAGES = 4;
const MEDIA_FETCH_PAGE_SIZE = 25;

export const DEFAULT_PUBLIC_REELS_LIMIT = 5;
export const MAX_PUBLIC_REELS_LIMIT = 25;

export const PUBLIC_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Range",
  "Access-Control-Expose-Headers":
    "Content-Length, Content-Range, Accept-Ranges, Content-Type",
};

export interface PublicReelItem {
  id: string;
  caption: string | null;
  media_type: string;
  media_product_type: string | null;
  media_url: string | null;
  thumbnail_url: string | null;
  playable_url: string | null;
  thumbnail_proxy_url: string | null;
  embed_url: string | null;
  permalink: string | null;
  timestamp: string;
}

export function normalizeChannelName(rawChannelName: string): string | null {
  let decoded = rawChannelName;
  try {
    decoded = decodeURIComponent(rawChannelName);
  } catch {
    return null;
  }

  const cleaned = decoded.trim().replace(/^@+/, "");
  if (!CHANNEL_NAME_REGEX.test(cleaned)) {
    return null;
  }
  return cleaned;
}

export function isValidMediaId(rawMediaId: string): boolean {
  return MEDIA_ID_REGEX.test(rawMediaId);
}

export function isInstagramReel(post: InstagramMedia): boolean {
  if (post.media_product_type) {
    return post.media_product_type.toUpperCase() === "REELS";
  }
  if (post.media_type?.toUpperCase() === "REELS") {
    return true;
  }
  if (
    post.media_type?.toUpperCase() === "VIDEO" &&
    Boolean(post.permalink?.includes("/reel/"))
  ) {
    return true;
  }
  return false;
}

export function buildInstagramEmbedUrl(permalink?: string): string | null {
  if (!permalink) return null;
  try {
    const parsed = new URL(permalink);
    const host = parsed.hostname.toLowerCase();
    if (host !== "instagram.com" && host !== "www.instagram.com") {
      return null;
    }
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    if (!cleanPath) return null;
    return `https://www.instagram.com${cleanPath}/embed/`;
  } catch {
    return null;
  }
}

export function isAllowedMetaCdnUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return (
      host === "cdninstagram.com" ||
      host.endsWith(".cdninstagram.com") ||
      host === "fbcdn.net" ||
      host.endsWith(".fbcdn.net")
    );
  } catch {
    return false;
  }
}

export function getRequestOrigin(request: NextRequest): string {
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const forwardedProto =
    request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? "https";
  if (forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`;
  }
  return request.nextUrl.origin;
}

export async function findPublicInstagramAccount(channelName: string) {
  return prisma.instagramAccount.findFirst({
    where: {
      username: {
        equals: channelName,
        mode: "insensitive",
      },
      accessToken: { not: "" },
    },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      username: true,
      name: true,
      accessToken: true,
    },
  });
}

export async function fetchFirstReels(
  accessToken: string,
  limit: number = DEFAULT_PUBLIC_REELS_LIMIT
): Promise<InstagramMedia[]> {
  const reels: InstagramMedia[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < MAX_MEDIA_PAGES; page += 1) {
    const result = await getUserMedia(accessToken, MEDIA_FETCH_PAGE_SIZE, cursor);
    for (const post of result.posts) {
      if (isInstagramReel(post)) {
        reels.push(post);
        if (reels.length >= limit) {
          return reels.slice(0, limit);
        }
      }
    }

    if (!result.nextCursor) {
      break;
    }
    cursor = result.nextCursor;
  }

  return reels.slice(0, limit);
}

export function formatPublicReel(
  post: InstagramMedia,
  origin: string,
  channelUsername: string
): PublicReelItem {
  const encodedChannel = encodeURIComponent(channelUsername);
  const encodedId = encodeURIComponent(post.id);
  const baseMediaPath = `${origin}/${encodedChannel}/posts/${encodedId}/media`;

  return {
    id: post.id,
    caption: post.caption ?? null,
    media_type: post.media_type,
    media_product_type: post.media_product_type ?? null,
    media_url: post.media_url ?? null,
    thumbnail_url: post.thumbnail_url ?? null,
    playable_url: post.media_url ? baseMediaPath : null,
    thumbnail_proxy_url: post.thumbnail_url
      ? `${baseMediaPath}?kind=thumbnail`
      : null,
    embed_url: buildInstagramEmbedUrl(post.permalink),
    permalink: post.permalink ?? null,
    timestamp: post.timestamp,
  };
}
