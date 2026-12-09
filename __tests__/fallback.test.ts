import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const {
  mockPrisma,
  mockGetCurrentWorkspaceId,
  mockGetCurrentWorkspaceContext,
  mockDecryptToken,
  mockGetMediaCommentsPaginated,
  mockSendPrivateReply,
  mockReserveDMSlot,
  mockReserveWorkspaceDMSend,
  mockReleaseWorkspaceDMReservation,
} = vi.hoisted(() => ({
  mockPrisma: {
    automation: {
      findFirst: vi.fn(),
    },
    dmLog: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
    },
    instagramAccount: {
      updateMany: vi.fn(),
    },
  },
  mockGetCurrentWorkspaceId: vi.fn(),
  mockGetCurrentWorkspaceContext: vi.fn(),
  mockDecryptToken: vi.fn(),
  mockGetMediaCommentsPaginated: vi.fn(),
  mockSendPrivateReply: vi.fn(),
  mockReserveDMSlot: vi.fn(),
  mockReserveWorkspaceDMSend: vi.fn(),
  mockReleaseWorkspaceDMReservation: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  prisma: mockPrisma,
}));

vi.mock("@/lib/auth", () => ({
  getCurrentWorkspaceId: mockGetCurrentWorkspaceId,
}));

vi.mock("@/lib/workspace-access", async () => {
  const actual = await vi.importActual<typeof import("../lib/workspace-access")>(
    "../lib/workspace-access"
  );
  return {
    ...actual,
    getCurrentWorkspaceContext: mockGetCurrentWorkspaceContext,
  };
});

vi.mock("@/lib/meta/oauth", () => ({
  decryptToken: mockDecryptToken,
}));

vi.mock("@/lib/meta/client", async () => {
  const actual = await vi.importActual<typeof import("../lib/meta/client")>(
    "../lib/meta/client"
  );
  return {
    ...actual,
    getMediaCommentsPaginated: mockGetMediaCommentsPaginated,
    sendPrivateReply: mockSendPrivateReply,
  };
});

vi.mock("@/lib/utils/rate-limiter", () => ({
  reserveDMSlot: mockReserveDMSlot,
}));

vi.mock("@/lib/billing/usage", () => ({
  reserveWorkspaceDMSend: mockReserveWorkspaceDMSend,
  releaseWorkspaceDMReservation: mockReleaseWorkspaceDMReservation,
}));

import { GET as getFallbackComments } from "../app/api/fallback/comments/route";
import { POST as triggerFallback } from "../app/api/fallback/trigger/route";

const usagePeriodStart = new Date("2026-12-01T00:00:00.000Z");

const baseAutomation = {
  id: "auto_1",
  name: "Launch Offer",
  workspaceId: "ws_1",
  instagramAccountId: "ig_row_1",
  postId: "media_1",
  allPosts: false,
  matchAllComments: false,
  dmEnabled: true,
  keywords: ["LINK"],
  dmMessage: "Hey {username}! Here is your offer: {link}",
  isActive: true,
  wholeWordMatch: true,
  commentReplyEnabled: false,
  commentReplies: [],
  followCheckEnabled: false,
  followCheckMessage: null,
  followCheckButtonText: null,
  welcomeEnabled: false,
  welcomeMessage: null,
  welcomeImageUrl: null,
  welcomeButtonText: null,
  allowRepeatDMs: false,
  dmMessageType: "TEXT" as const,
  dmMessagePayload: null,
  instagramAccount: {
    id: "ig_row_1",
    instagramId: "ig_biz_1",
    username: "brand",
    accessToken: "enc_token",
  },
  trackedLinks: [
    {
      slug: "offer-1",
      destinationUrl: "https://example.com/offer",
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockGetCurrentWorkspaceId.mockResolvedValue("ws_1");
  mockGetCurrentWorkspaceContext.mockResolvedValue({
    userId: "user_1",
    workspaceId: "ws_1",
    role: "OWNER",
    workspace: { id: "ws_1" },
  });
  mockDecryptToken.mockReturnValue("plain_token");
  mockReserveWorkspaceDMSend.mockResolvedValue({
    allowed: true,
    reserved: true,
    remaining: 99,
    limit: 100,
    periodStart: usagePeriodStart,
  });
  mockReleaseWorkspaceDMReservation.mockResolvedValue({ count: 1 });
  mockReserveDMSlot.mockResolvedValue({
    allowed: true,
    currentCount: 1,
    remainingDMs: 189,
    shouldRequeue: false,
    requeueDelayMs: 0,
    shouldSkip: false,
    reserved: true,
  });
  mockPrisma.dmLog.upsert.mockResolvedValue({});
  mockPrisma.dmLog.update.mockResolvedValue({});
  mockPrisma.dmLog.findFirst.mockResolvedValue(null);
});

describe("GET /api/fallback/comments", () => {
  it("rejects unauthenticated requests", async () => {
    mockGetCurrentWorkspaceId.mockResolvedValue(null);
    const req = new NextRequest("http://localhost/api/fallback/comments?automationId=auto_1");
    const res = await getFallbackComments(req);
    expect(res.status).toBe(401);
  });

  it("requires automationId", async () => {
    const req = new NextRequest("http://localhost/api/fallback/comments");
    const res = await getFallbackComments(req);
    expect(res.status).toBe(400);
  });

  it("loads comments and classifies handled vs unhandled comments", async () => {
    mockPrisma.automation.findFirst.mockResolvedValue(baseAutomation);
    mockPrisma.dmLog.findMany
      .mockResolvedValueOnce([]) // failedOrSkippedLogs
      .mockResolvedValueOnce([
        {
          commentId: "c_sent",
          status: "SENT",
          errorMessage: null,
          dmSentAt: new Date("2026-12-09T10:00:00.000Z"),
        },
        {
          commentId: "c_failed",
          status: "FAILED",
          errorMessage: "Meta timeout",
          dmSentAt: null,
        },
      ]) // existingLogs
      .mockResolvedValueOnce([{ commenterId: "u_repeat" }]); // priorSentLogs

    mockGetMediaCommentsPaginated.mockResolvedValue({
      comments: [
        {
          id: "c_own",
          text: "Thanks!",
          from: { id: "ig_biz_1", username: "brand" },
          timestamp: "2026-12-09T09:00:00.000Z",
        },
        {
          id: "c_sent",
          text: "LINK please",
          from: { id: "u_1", username: "alice" },
          timestamp: "2026-12-09T09:05:00.000Z",
        },
        {
          id: "c_failed",
          text: "Send LINK",
          from: { id: "u_2", username: "bob" },
          timestamp: "2026-12-09T09:10:00.000Z",
        },
        {
          id: "c_unhandled",
          text: "Interested!",
          from: { id: "u_repeat", username: "carol" },
          timestamp: "2026-12-09T09:15:00.000Z",
        },
      ],
      nextCursor: "next_123",
    });

    const req = new NextRequest("http://localhost/api/fallback/comments?automationId=auto_1");
    const res = await getFallbackComments(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.mediaId).toBe("media_1");
    expect(body.data.nextCursor).toBe("next_123");
    // Own comment is filtered out
    expect(body.data.comments).toHaveLength(3);

    const [sentItem, failedItem, unhandledItem] = body.data.comments;
    expect(sentItem).toMatchObject({
      commentId: "c_sent",
      handled: true,
      existingStatus: "SENT",
      keywordMatched: true,
      matchedKeyword: "LINK",
    });
    expect(failedItem).toMatchObject({
      commentId: "c_failed",
      handled: false,
      existingStatus: "FAILED",
      existingError: "Meta timeout",
    });
    expect(unhandledItem).toMatchObject({
      commentId: "c_unhandled",
      handled: false,
      existingStatus: null,
      keywordMatched: false,
      alreadySentToUser: true,
    });
  });
});

describe("POST /api/fallback/trigger", () => {
  it("forbids non-admin workspace members", async () => {
    mockGetCurrentWorkspaceContext.mockResolvedValue({
      userId: "user_2",
      workspaceId: "ws_1",
      role: "MEMBER",
      workspace: { id: "ws_1" },
    });

    const req = new NextRequest("http://localhost/api/fallback/trigger", {
      method: "POST",
      body: JSON.stringify({
        automationId: "auto_1",
        mode: "campaign_flow",
        comments: [{ commentId: "c_1" }],
      }),
    });
    const res = await triggerFallback(req);
    expect(res.status).toBe(403);
  });

  it("requires customMessage when mode is custom_message", async () => {
    const req = new NextRequest("http://localhost/api/fallback/trigger", {
      method: "POST",
      body: JSON.stringify({
        automationId: "auto_1",
        mode: "custom_message",
        customMessage: "   ",
        comments: [{ commentId: "c_1" }],
      }),
    });
    const res = await triggerFallback(req);
    expect(res.status).toBe(400);
  });

  it("triggers the campaign DM flow for unhandled comments and retries skipped logs", async () => {
    mockPrisma.automation.findFirst.mockResolvedValue(baseAutomation);
    mockPrisma.dmLog.findUnique.mockResolvedValue({
      id: "log_prev",
      status: "SKIPPED_RATE_LIMIT",
    });
    mockSendPrivateReply.mockResolvedValue({
      recipient_id: "u_1",
      message_id: "mid_1",
    });

    const req = new NextRequest("http://localhost/api/fallback/trigger", {
      method: "POST",
      body: JSON.stringify({
        automationId: "auto_1",
        mode: "campaign_flow",
        ignoreKeywordMatch: true,
        comments: [
          {
            commentId: "c_unhandled",
            commentText: "I want details please",
            commenterId: "u_1",
            commenterName: "alice",
          },
        ],
      }),
    });

    const res = await triggerFallback(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.summary).toMatchObject({
      total: 1,
      sent: 1,
      failed: 0,
      skipped: 0,
    });
    expect(mockSendPrivateReply).toHaveBeenCalledWith(
      "plain_token",
      "ig_biz_1",
      "c_unhandled",
      "Hey alice! Here is your offer: http://localhost:3000/r/offer-1"
    );
  });

  it("sends a custom message and continues processing batch if one comment fails", async () => {
    mockPrisma.automation.findFirst.mockResolvedValue(baseAutomation);
    mockPrisma.dmLog.findUnique.mockResolvedValue(null);
    mockSendPrivateReply
      .mockResolvedValueOnce({ recipient_id: "u_1", message_id: "mid_1" })
      .mockRejectedValueOnce(new Error("Private reply window expired"));

    const req = new NextRequest("http://localhost/api/fallback/trigger", {
      method: "POST",
      body: JSON.stringify({
        automationId: "auto_1",
        mode: "custom_message",
        customMessage: "Hi {username}, sorry we missed you! Grab it here: {link}",
        comments: [
          {
            commentId: "c_1",
            commentText: "Any comment",
            commenterId: "u_1",
            commenterName: "alice",
          },
          {
            commentId: "c_2",
            commentText: "Old comment",
            commenterId: "u_2",
            commenterName: "bob",
          },
        ],
      }),
    });

    const res = await triggerFallback(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.summary).toMatchObject({
      total: 2,
      sent: 1,
      failed: 1,
      skipped: 0,
    });
    expect(mockSendPrivateReply).toHaveBeenNthCalledWith(
      1,
      "plain_token",
      "ig_biz_1",
      "c_1",
      "Hi alice, sorry we missed you! Grab it here: http://localhost:3000/r/offer-1"
    );
    expect(body.data.results[1]).toMatchObject({
      commentId: "c_2",
      outcome: "failed",
      dmStatus: "FAILED",
      error: "Private reply window expired",
    });
    expect(mockReleaseWorkspaceDMReservation).toHaveBeenCalledTimes(1);
  });
});
