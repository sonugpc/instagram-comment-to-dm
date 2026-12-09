import { NextRequest, NextResponse } from "next/server";
import { getCurrentWorkspaceId } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { decryptToken } from "@/lib/meta/oauth";
import {
  getMediaCommentsPaginated,
  MetaApiError,
  PermissionError,
  TokenExpiredError,
} from "@/lib/meta/client";
import { matchKeywords } from "@/lib/utils/keyword-matcher";

const HANDLED_STATUSES = new Set(["SENT", "WELCOME_SENT", "REPLIED_ONLY"]);

export async function GET(request: NextRequest) {
  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  const searchParams = request.nextUrl.searchParams;
  const automationId = searchParams.get("automationId")?.trim();
  const requestedMediaId = searchParams.get("mediaId")?.trim();
  const cursor = searchParams.get("cursor")?.trim() || undefined;

  if (!automationId) {
    return NextResponse.json(
      { success: false, error: "Campaign ID (automationId) is required" },
      { status: 400 }
    );
  }

  const automation = await prisma.automation.findFirst({
    where: { id: automationId, workspaceId },
    include: {
      instagramAccount: {
        select: {
          id: true,
          instagramId: true,
          username: true,
          accessToken: true,
        },
      },
    },
  });

  if (!automation) {
    return NextResponse.json(
      { success: false, error: "Campaign not found" },
      { status: 404 }
    );
  }

  const effectiveMediaId =
    requestedMediaId ||
    (!automation.allPosts && automation.postId !== "ALL"
      ? automation.postId
      : null);

  const failedOrSkippedLogs = await prisma.dmLog.findMany({
    where: {
      workspaceId,
      automationId: automation.id,
      status: {
        in: [
          "FAILED",
          "SKIPPED_RATE_LIMIT",
          "SKIPPED_PLAN_LIMIT",
          "SKIPPED_NO_MATCH",
          "SKIPPED_DEDUP",
          "PENDING",
        ],
      },
    },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: {
      id: true,
      commentId: true,
      commenterId: true,
      commenterName: true,
      commentText: true,
      status: true,
      errorMessage: true,
      createdAt: true,
    },
  });

  if (!effectiveMediaId) {
    return NextResponse.json({
      success: true,
      data: {
        automationId: automation.id,
        mediaId: null,
        comments: [],
        nextCursor: null,
        failedOrSkippedLogs,
      },
    });
  }

  if (!automation.instagramAccount.accessToken) {
    return NextResponse.json(
      {
        success: false,
        error: "Instagram access token is missing. Reconnect the account in Settings.",
      },
      { status: 400 }
    );
  }

  let accessToken: string;
  try {
    accessToken = decryptToken(automation.instagramAccount.accessToken);
  } catch {
    return NextResponse.json(
      { success: false, error: "Failed to decrypt Instagram access token" },
      { status: 500 }
    );
  }

  try {
    const page = await getMediaCommentsPaginated(
      accessToken,
      effectiveMediaId,
      50,
      cursor
    );

    const externalComments = page.comments.filter(
      (comment) => comment.from?.id !== automation.instagramAccount.instagramId
    );

    const commentIds = externalComments.map((c) => c.id);
    const commenterIds = Array.from(
      new Set(
        externalComments
          .map((c) => c.from?.id)
          .filter((id): id is string => Boolean(id))
      )
    );

    const [existingLogs, priorSentLogs] = await Promise.all([
      commentIds.length > 0
        ? prisma.dmLog.findMany({
            where: {
              automationId: automation.id,
              commentId: { in: commentIds },
            },
            select: {
              commentId: true,
              status: true,
              errorMessage: true,
              dmSentAt: true,
            },
          })
        : Promise.resolve([]),
      commenterIds.length > 0
        ? prisma.dmLog.findMany({
            where: {
              automationId: automation.id,
              commenterId: { in: commenterIds },
              status: "SENT",
            },
            select: { commenterId: true },
          })
        : Promise.resolve([]),
    ]);

    const logByCommentId = new Map(
      existingLogs.map((log) => [log.commentId, log])
    );
    const sentCommenterIds = new Set(priorSentLogs.map((l) => l.commenterId));

    const comments = externalComments.map((comment) => {
      const commenterId = comment.from?.id ?? "";
      const existing = logByCommentId.get(comment.id);
      const keywordMatch = automation.matchAllComments
        ? { matched: true, matchedKeyword: null }
        : matchKeywords(
            comment.text ?? "",
            automation.keywords,
            automation.wholeWordMatch
          );

      return {
        commentId: comment.id,
        commentText: comment.text ?? "",
        commenterId,
        commenterName: comment.from?.username ?? null,
        timestamp: comment.timestamp,
        keywordMatched: keywordMatch.matched,
        matchedKeyword: keywordMatch.matchedKeyword,
        existingStatus: existing?.status ?? null,
        existingError: existing?.errorMessage ?? null,
        dmSentAt: existing?.dmSentAt ?? null,
        handled: existing ? HANDLED_STATUSES.has(existing.status) : false,
        alreadySentToUser: commenterId ? sentCommenterIds.has(commenterId) : false,
      };
    });

    return NextResponse.json({
      success: true,
      data: {
        automationId: automation.id,
        mediaId: effectiveMediaId,
        comments,
        nextCursor: page.nextCursor ?? null,
        failedOrSkippedLogs,
      },
    });
  } catch (error) {
    if (error instanceof TokenExpiredError) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Instagram access token expired. Please reconnect your Instagram account in Settings.",
        },
        { status: 400 }
      );
    }
    if (error instanceof PermissionError) {
      return NextResponse.json(
        {
          success: false,
          error: `Instagram permission or media error: ${error.message}`,
        },
        { status: 400 }
      );
    }
    if (error instanceof MetaApiError) {
      return NextResponse.json(
        {
          success: false,
          error: `Meta API Error ${error.code}: ${error.message}`,
        },
        { status: 502 }
      );
    }

    const message = error instanceof Error ? error.message : "Failed to load comments";
    return NextResponse.json(
      { success: false, error: message },
      { status: 500 }
    );
  }
}
