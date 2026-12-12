import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/instagram/publish/route";
import { POST as DASHBOARD_POST } from "@/app/api/instagram/content/publish/route";
import { hashPublishingToken } from "@/lib/instagram-publishing-token";
import { MetaApiError } from "@/lib/meta/client";

const { findUnique, findFirst, graph, context } = vi.hoisted(() => ({
  findUnique: vi.fn(), findFirst: vi.fn(), graph: vi.fn(), context: vi.fn(),
}));
vi.mock("@/lib/db/client", () => ({
  prisma: { instagramPublishingToken: { findUnique }, instagramAccount: { findFirst } },
}));
vi.mock("@/lib/workspace-access", () => ({
  getCurrentWorkspaceContext: context,
  canManageWorkspace: (role: string) => role === "OWNER" || role === "ADMIN",
}));
vi.mock("@/lib/meta/client", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/meta/client")>(),
  requestPublishingGraph: graph,
}));
vi.mock("@/lib/meta/oauth", () => ({ decryptToken: (token: string) => token }));

const endpoint = "https://example.com/api/instagram/publish";
const token = `igpub_${"a".repeat(64)}`;
const otherToken = `igpub_${"b".repeat(64)}`;
const headers = { authorization: `Bearer ${token}` };
const reel = { type: "reel", videoUrl: "https://cdn.example.com/reel.mp4" };

function post(body: object, bearer = token) {
  return POST(new Request(endpoint, {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
}

describe("Instagram publishing", () => {
  beforeEach(() => {
    vi.stubEnv("ENCRYPTION_KEY", "ab".repeat(32));
    findUnique.mockImplementation(({ where }) => Promise.resolve({
      instagramAccount: {
        id: where.tokenHash === hashPublishingToken(token) ? "account-a" : "account-b",
        workspaceId: "workspace",
        instagramId: "123",
        accessToken: "meta-token",
        tokenExpiresAt: null,
      },
    }));
    graph.mockImplementation(async (_token, path) => {
      if (path === "me?fields=id") return { id: "123" };
      if (path === "123/media") return { id: "456" };
      if (path === "456?fields=status_code") return { status_code: "FINISHED" };
      if (path === "123/media_publish") return { id: "789" };
      throw new Error(`Unexpected Graph path: ${path}`);
    });
  });
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it("creates, checks and publishes a Reel using its account's Meta token", async () => {
    const created = await post(reel);
    expect(created.status).toBe(202);
    const { container } = await created.json();
    expect(graph).toHaveBeenCalledWith("meta-token", "123/media", {
      media_type: "REELS",
      video_url: reel.videoUrl,
    });
    expect(await (await GET(new Request(`${endpoint}?container=${container}`, { headers }))).json())
      .toEqual({ status: "FINISHED" });
    const published = await post({ container });
    expect(published.status).toBe(201);
    expect(await published.json()).toEqual({ mediaId: "789" });
  });

  it("rejects another account's container, tampered handles, and revoked tokens", async () => {
    const { container } = await (await post(reel)).json();
    graph.mockClear();
    expect((await post({ container }, otherToken)).status).toBe(400);
    expect((await post({ container: container.replace(/^456/, "999") })).status).toBe(400);
    findUnique.mockResolvedValueOnce(null);
    expect((await post({ container })).status).toBe(401);
    expect(graph).not.toHaveBeenCalled();
  });

  it("returns the failed stage and Meta diagnostics without exposing the raw upstream message", async () => {
    graph.mockResolvedValueOnce({ id: "123" });
    graph.mockRejectedValueOnce(new MetaApiError(100, 2207008, "trace-123", "private media URL"));
    const response = await post(reel);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: "Failed to prepare media (Meta 100/2207008). Instagram rejected a request parameter.",
      stage: "prepare media",
      metaCode: 100,
      metaSubcode: 2207008,
      metaTraceId: "trace-123",
    });
  });

  it("allows an admin to prepare an ordered mixed carousel without a bot token", async () => {
    const dashboardPost = (body: object) => DASHBOARD_POST(new Request(
      "https://example.com/api/instagram/content/publish?accountId=account-a",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    ));
    context.mockResolvedValueOnce({ role: "MEMBER", workspaceId: "workspace", userId: "member" });
    expect((await dashboardPost(reel)).status).toBe(403);
    expect(graph).not.toHaveBeenCalled();

    context.mockResolvedValue({ role: "ADMIN", workspaceId: "workspace", userId: "admin" });
    findFirst.mockResolvedValue({
      id: "account-a", workspaceId: "workspace", instagramId: "123",
      accessToken: "meta-token", tokenExpiresAt: null,
    });
    graph.mockResolvedValueOnce({ id: "123" }).mockResolvedValueOnce({ id: "461" });
    const first = await dashboardPost({ type: "carousel-item", imageUrl: "https://cdn.example.com/slide.jpg" });
    graph.mockResolvedValueOnce({ id: "123" }).mockResolvedValueOnce({ id: "462" });
    const second = await dashboardPost({ type: "carousel-item", videoUrl: reel.videoUrl });
    expect(first.status).toBe(202);
    expect(second.status).toBe(202);
    const children = [(await first.json()).container, (await second.json()).container];
    expect((await dashboardPost({ type: "carousel", children })).status).toBe(202);
    expect(findFirst).toHaveBeenCalledWith({ where: { id: "account-a", workspaceId: "workspace" } });
    expect(graph).toHaveBeenCalledWith("meta-token", "123/media", {
      media_type: "VIDEO", video_url: reel.videoUrl, is_carousel_item: true,
    });
    expect(graph).toHaveBeenCalledWith("meta-token", "123/media", {
      media_type: "CAROUSEL", children: "461,462",
    });
    expect((await post({ type: "carousel", children })).status).toBe(400);
  });
});
