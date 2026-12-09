import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { mockPrisma, mockDecryptToken, mockGetUserMedia, mockGetMediaById } =
  vi.hoisted(() => ({
    mockPrisma: {
      instagramAccount: {
        findFirst: vi.fn(),
      },
    },
    mockDecryptToken: vi.fn(),
    mockGetUserMedia: vi.fn(),
    mockGetMediaById: vi.fn(),
  }));

vi.mock("@/lib/db/client", () => ({
  prisma: mockPrisma,
}));

vi.mock("@/lib/meta/oauth", () => ({
  decryptToken: mockDecryptToken,
}));

vi.mock("@/lib/meta/client", async () => {
  const actual = await vi.importActual<typeof import("../lib/meta/client")>(
    "../lib/meta/client"
  );
  return {
    ...actual,
    getUserMedia: mockGetUserMedia,
    getMediaById: mockGetMediaById,
  };
});

import {
  buildInstagramEmbedUrl,
  isAllowedMetaCdnUrl,
  isInstagramReel,
  normalizeChannelName,
} from "../lib/instagram-public-reels";
import { GET as getPosts, OPTIONS as optionsPosts } from "../app/[channelName]/posts/route";
import {
  GET as getMedia,
  OPTIONS as optionsMedia,
} from "../app/[channelName]/posts/[mediaId]/media/route";
import { RateLimitError, TokenExpiredError } from "../lib/meta/client";

const originalFetch = global.fetch;

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  global.fetch = originalFetch;
});

describe("public reels helpers", () => {
  it("normalizes channel names and strips leading @", () => {
    expect(normalizeChannelName("@bigtricksin")).toBe("bigtricksin");
    expect(normalizeChannelName("big.tricks_1")).toBe("big.tricks_1");
    expect(normalizeChannelName("invalid channel!")).toBeNull();
    expect(normalizeChannelName("")).toBeNull();
  });

  it("identifies reels accurately via media_product_type and permalink fallback", () => {
    expect(
      isInstagramReel({
        id: "1",
        media_type: "VIDEO",
        media_product_type: "REELS",
        timestamp: "2026-01-01T00:00:00Z",
      })
    ).toBe(true);

    expect(
      isInstagramReel({
        id: "2",
        media_type: "VIDEO",
        media_product_type: "FEED",
        timestamp: "2026-01-01T00:00:00Z",
      })
    ).toBe(false);

    expect(
      isInstagramReel({
        id: "3",
        media_type: "IMAGE",
        media_product_type: "FEED",
        timestamp: "2026-01-01T00:00:00Z",
      })
    ).toBe(false);

    expect(
      isInstagramReel({
        id: "4",
        media_type: "VIDEO",
        permalink: "https://www.instagram.com/reel/C9xyz123/",
        timestamp: "2026-01-01T00:00:00Z",
      })
    ).toBe(true);
  });

  it("builds safe Instagram embed URLs and validates Meta CDN hosts", () => {
    expect(
      buildInstagramEmbedUrl("https://www.instagram.com/reel/ABC123/?utm_source=ig")
    ).toBe("https://www.instagram.com/reel/ABC123/embed/");
    expect(buildInstagramEmbedUrl("https://evil.example.com/reel/ABC123/")).toBeNull();

    expect(
      isAllowedMetaCdnUrl("https://scontent-bom2-1.cdninstagram.com/v/reel.mp4")
    ).toBe(true);
    expect(isAllowedMetaCdnUrl("https://video.fbcdn.net/v/reel.mp4")).toBe(true);
    expect(isAllowedMetaCdnUrl("http://scontent.cdninstagram.com/v/reel.mp4")).toBe(
      false
    );
    expect(isAllowedMetaCdnUrl("https://169.254.169.254/latest")).toBe(false);
  });
});

describe("GET /[channelName]/posts", () => {
  it("handles CORS preflight OPTIONS requests", async () => {
    const response = await optionsPosts();
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("returns the first 5 reels with playable proxy URLs and CORS headers", async () => {
    mockPrisma.instagramAccount.findFirst.mockResolvedValue({
      id: "acc_1",
      username: "bigtricksin",
      name: "BigTricks",
      accessToken: "encrypted_token",
    });
    mockDecryptToken.mockReturnValue("plain_token");

    mockGetUserMedia
      .mockResolvedValueOnce({
        posts: [
          {
            id: "img_1",
            media_type: "IMAGE",
            media_product_type: "FEED",
            media_url: "https://scontent.cdninstagram.com/img1.jpg",
            timestamp: "2026-05-10T00:00:00Z",
          },
          {
            id: "reel_1",
            caption: "First reel",
            media_type: "VIDEO",
            media_product_type: "REELS",
            media_url: "https://scontent.cdninstagram.com/reel1.mp4",
            thumbnail_url: "https://scontent.cdninstagram.com/reel1.jpg",
            permalink: "https://www.instagram.com/reel/R1/",
            timestamp: "2026-05-09T00:00:00Z",
          },
          {
            id: "feed_vid",
            media_type: "VIDEO",
            media_product_type: "FEED",
            media_url: "https://scontent.cdninstagram.com/feed.mp4",
            timestamp: "2026-05-08T00:00:00Z",
          },
          {
            id: "reel_2",
            caption: "Second reel",
            media_type: "VIDEO",
            media_product_type: "REELS",
            media_url: "https://scontent.cdninstagram.com/reel2.mp4",
            thumbnail_url: "https://scontent.cdninstagram.com/reel2.jpg",
            permalink: "https://www.instagram.com/reel/R2/",
            timestamp: "2026-05-07T00:00:00Z",
          },
          {
            id: "reel_3",
            caption: "Third reel",
            media_type: "VIDEO",
            media_product_type: "REELS",
            permalink: "https://www.instagram.com/reel/R3/",
            timestamp: "2026-05-06T00:00:00Z",
          },
        ],
        nextCursor: "cursor_page_2",
      })
      .mockResolvedValueOnce({
        posts: [
          {
            id: "reel_4",
            media_type: "VIDEO",
            media_product_type: "REELS",
            media_url: "https://scontent.cdninstagram.com/reel4.mp4",
            permalink: "https://www.instagram.com/reel/R4/",
            timestamp: "2026-05-05T00:00:00Z",
          },
          {
            id: "reel_5",
            media_type: "VIDEO",
            media_product_type: "REELS",
            media_url: "https://scontent.cdninstagram.com/reel5.mp4",
            permalink: "https://www.instagram.com/reel/R5/",
            timestamp: "2026-05-04T00:00:00Z",
          },
          {
            id: "reel_6",
            media_type: "VIDEO",
            media_product_type: "REELS",
            media_url: "https://scontent.cdninstagram.com/reel6.mp4",
            permalink: "https://www.instagram.com/reel/R6/",
            timestamp: "2026-05-03T00:00:00Z",
          },
        ],
        nextCursor: undefined,
      });

    const request = new NextRequest(
      "https://instagram-comment-to-dm.vercel.app/BigTricksIn/posts"
    );
    const response = await getPosts(request, {
      params: Promise.resolve({ channelName: "BigTricksIn" }),
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("cache-control")).toContain("s-maxage=300");

    const body = await response.json();
    expect(body.success).toBe(true);
    expect(body.channel).toEqual({ username: "bigtricksin", name: "BigTricks" });
    expect(body.data).toHaveLength(5);
    expect(body.data.map((r: { id: string }) => r.id)).toEqual([
      "reel_1",
      "reel_2",
      "reel_3",
      "reel_4",
      "reel_5",
    ]);

    expect(body.data[0]).toMatchObject({
      id: "reel_1",
      media_url: "https://scontent.cdninstagram.com/reel1.mp4",
      playable_url:
        "https://instagram-comment-to-dm.vercel.app/bigtricksin/posts/reel_1/media",
      thumbnail_proxy_url:
        "https://instagram-comment-to-dm.vercel.app/bigtricksin/posts/reel_1/media?kind=thumbnail",
      embed_url: "https://www.instagram.com/reel/R1/embed/",
    });
    // reel_3 omitted media_url (e.g. copyrighted audio) -> playable_url is null, embed_url still present
    expect(body.data[2].playable_url).toBeNull();
    expect(body.data[2].embed_url).toBe("https://www.instagram.com/reel/R3/embed/");
  });

  it("returns 404 when channel is not connected", async () => {
    mockPrisma.instagramAccount.findFirst.mockResolvedValue(null);

    const request = new NextRequest("https://example.com/unknown/posts");
    const response = await getPosts(request, {
      params: Promise.resolve({ channelName: "unknown" }),
    });

    expect(response.status).toBe(404);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });

  it("returns 400 for invalid channel name", async () => {
    const request = new NextRequest("https://example.com/bad%20name!/posts");
    const response = await getPosts(request, {
      params: Promise.resolve({ channelName: "bad name!" }),
    });

    expect(response.status).toBe(400);
    expect(mockPrisma.instagramAccount.findFirst).not.toHaveBeenCalled();
  });

  it("returns 503 when token is expired and 429 on Meta rate limit", async () => {
    mockPrisma.instagramAccount.findFirst.mockResolvedValue({
      id: "acc_1",
      username: "bigtricksin",
      name: "BigTricks",
      accessToken: "encrypted_token",
    });
    mockDecryptToken.mockReturnValue("plain_token");

    mockGetUserMedia.mockRejectedValueOnce(new TokenExpiredError("Expired"));
    const expiredRes = await getPosts(
      new NextRequest("https://example.com/bigtricksin/posts"),
      { params: Promise.resolve({ channelName: "bigtricksin" }) }
    );
    expect(expiredRes.status).toBe(503);

    mockGetUserMedia.mockRejectedValueOnce(new RateLimitError("Rate limited"));
    const rateRes = await getPosts(
      new NextRequest("https://example.com/bigtricksin/posts"),
      { params: Promise.resolve({ channelName: "bigtricksin" }) }
    );
    expect(rateRes.status).toBe(429);
  });
});

describe("GET /[channelName]/posts/[mediaId]/media", () => {
  it("handles OPTIONS preflight with CORP cross-origin", async () => {
    const response = await optionsMedia();
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("cross-origin-resource-policy")).toBe(
      "cross-origin"
    );
  });

  it("streams video with Range support and cross-origin CORP headers", async () => {
    mockPrisma.instagramAccount.findFirst.mockResolvedValue({
      id: "acc_1",
      username: "bigtricksin",
      name: "BigTricks",
      accessToken: "encrypted_token",
    });
    mockDecryptToken.mockReturnValue("plain_token");
    mockGetMediaById.mockResolvedValue({
      id: "reel_1",
      media_type: "VIDEO",
      media_product_type: "REELS",
      media_url: "https://scontent.cdninstagram.com/reel1.mp4",
      thumbnail_url: "https://scontent.cdninstagram.com/reel1.jpg",
      timestamp: "2026-05-09T00:00:00Z",
    });

    const mockFetch = vi.fn().mockResolvedValue(
      new Response("video-bytes", {
        status: 206,
        headers: {
          "content-type": "video/mp4",
          "content-range": "bytes 0-10/100",
          "accept-ranges": "bytes",
        },
      })
    );
    global.fetch = mockFetch as typeof fetch;

    const request = new NextRequest(
      "https://example.com/bigtricksin/posts/reel_1/media",
      { headers: { range: "bytes=0-10" } }
    );
    const response = await getMedia(request, {
      params: Promise.resolve({ channelName: "bigtricksin", mediaId: "reel_1" }),
    });

    expect(mockFetch).toHaveBeenCalledWith(
      "https://scontent.cdninstagram.com/reel1.mp4",
      { headers: { Range: "bytes=0-10" } }
    );
    expect(response.status).toBe(206);
    expect(response.headers.get("cross-origin-resource-policy")).toBe(
      "cross-origin"
    );
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("content-range")).toBe("bytes 0-10/100");
    expect(await response.text()).toBe("video-bytes");
  });

  it("streams thumbnail when kind=thumbnail and blocks non-Meta URLs", async () => {
    mockPrisma.instagramAccount.findFirst.mockResolvedValue({
      id: "acc_1",
      username: "bigtricksin",
      name: "BigTricks",
      accessToken: "encrypted_token",
    });
    mockDecryptToken.mockReturnValue("plain_token");
    mockGetMediaById.mockResolvedValueOnce({
      id: "reel_1",
      media_type: "VIDEO",
      thumbnail_url: "https://scontent.cdninstagram.com/reel1.jpg",
      timestamp: "2026-05-09T00:00:00Z",
    });

    const mockFetch = vi.fn().mockResolvedValue(
      new Response("img-bytes", {
        status: 200,
        headers: { "content-type": "image/jpeg" },
      })
    );
    global.fetch = mockFetch as typeof fetch;

    const thumbRes = await getMedia(
      new NextRequest(
        "https://example.com/bigtricksin/posts/reel_1/media?kind=thumbnail"
      ),
      { params: Promise.resolve({ channelName: "bigtricksin", mediaId: "reel_1" }) }
    );
    expect(thumbRes.status).toBe(200);
    expect(thumbRes.headers.get("content-type")).toBe("image/jpeg");

    mockGetMediaById.mockResolvedValueOnce({
      id: "reel_bad",
      media_type: "VIDEO",
      media_url: "https://127.0.0.1/secret",
      timestamp: "2026-05-09T00:00:00Z",
    });
    const blockedRes = await getMedia(
      new NextRequest("https://example.com/bigtricksin/posts/reel_bad/media"),
      {
        params: Promise.resolve({
          channelName: "bigtricksin",
          mediaId: "reel_bad",
        }),
      }
    );
    expect(blockedRes.status).toBe(404);
  });
});
