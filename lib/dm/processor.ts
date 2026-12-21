/**
 * In-process DM Event Processors
 *
 * Processes Instagram comment, postback, and reel-share webhook events directly
 * (invoked via Next.js `after()`), replacing the separate BullMQ + Redis worker.
 */

import { prisma } from "@/lib/db/client";
import {
  sendDirectMessage,
  sendDirectRichMessage,
} from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";
import {
  releaseWorkspaceDMReservation,
  reserveWorkspaceDMSend,
} from "@/lib/billing/usage";
import { renderMessageWithTracking } from "@/lib/tracking/message";
import { runCommentAutomation } from "@/lib/dm/comment-flow";
import {
  buildTemplateElements,
  flagAccountIfTokenInvalid,
  formatError,
  type CardPayload,
} from "./helpers";
import { processReelShare, type ProcessReelShareInput } from "./reel-share";

export interface ProcessCommentInput {
  instagramAccountId: string;
  commentId: string;
  commentText: string;
  commenterId: string;
  commenterName?: string;
  mediaId: string;
}

export interface ProcessPostbackInput {
  instagramAccountId: string;
  senderIgsid: string;
  automationId: string;
  commentId?: string;
}

export type { ProcessReelShareInput };

export async function processCommentEvent(
  input: ProcessCommentInput
): Promise<void> {
  const {
    instagramAccountId,
    commentId,
    commentText,
    commenterId,
    commenterName,
    mediaId,
  } = input;

  console.log(
    `[DM Processor] processComment start — igAccountId: ${instagramAccountId} | mediaId: ${mediaId} | commentId: ${commentId} | from: ${commenterId}`
  );

  const candidates = await prisma.automation.findMany({
    where: {
      triggerType: "COMMENT",
      isActive: true,
      OR: [{ postId: mediaId }, { allPosts: true }],
      instagramAccount: {
        instagramId: instagramAccountId,
      },
    },
    include: {
      instagramAccount: true,
      workspace: true,
      trackedLinks: {
        select: {
          slug: true,
          destinationUrl: true,
        },
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  // Campaigns pinned to this exact post take priority over account-wide ones.
  const hasSpecific = candidates.some((a) => !a.allPosts);
  const automations = hasSpecific
    ? candidates.filter((a) => !a.allPosts)
    : candidates;

  console.log(
    `[DM Processor] Found ${automations.length} active automation(s) for mediaId: ${mediaId}`
  );

  for (const automation of automations) {
    await runCommentAutomation(
      automation,
      { commentId, commentText, commenterId, commenterName },
      {
        attempts: 1,
        rethrowOnError: true,
      }
    );
  }
  console.log(`[DM Processor] processComment done — commentId: ${commentId}`);
}

export async function processPostbackEvent(
  input: ProcessPostbackInput
): Promise<void> {
  const { automationId, senderIgsid, commentId } = input;
  console.log(
    `[DM Processor] processPostback start — automationId: ${automationId} | senderIgsid: ${senderIgsid} | commentId: ${commentId}`
  );

  const automation = await prisma.automation.findUnique({
    where: { id: automationId },
    include: {
      instagramAccount: true,
      trackedLinks: {
        select: { slug: true, destinationUrl: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!automation || !automation.isActive) {
    console.log(
      `[DM Processor] Postback aborted — automation not found or inactive: ${automationId}`
    );
    return;
  }

  if (!automation.instagramAccount.accessToken) {
    console.log(`[DM Processor] Postback aborted — no access token`);
    return;
  }

  let accessToken: string;
  try {
    accessToken = decryptToken(automation.instagramAccount.accessToken);
  } catch {
    console.error(`[DM Processor] Postback aborted — failed to decrypt access token`);
    return;
  }

  // Find the pending welcome DM log. Prefer exact commentId lookup (embedded in the
  // button payload) because senderIgsid from postback may differ from commenterId
  // stored at comment-time (different ID scopes across Meta's APIs).
  const pendingLog = commentId
    ? await prisma.dmLog.findUnique({
        where: { automationId_commentId: { automationId, commentId } },
      })
    : await prisma.dmLog.findFirst({
        where: { automationId, commenterId: senderIgsid, status: "WELCOME_SENT" },
        orderBy: { createdAt: "desc" },
      });

  if (pendingLog?.status === "SENT") {
    console.log(
      `[DM Processor] Postback aborted — DM already sent for this comment`
    );
    return;
  }

  const usage = await reserveWorkspaceDMSend(automation.workspaceId);
  if (!usage.allowed) {
    console.log(`[DM Processor] Postback aborted — plan limit reached`);
    return;
  }

  const commenterName = pendingLog?.commenterName ?? undefined;
  const igAccountId = automation.instagramAccount.instagramId;

  try {
    if (automation.dmMessageType === "CARD" && automation.dmMessagePayload) {
      const elements = buildTemplateElements(
        [automation.dmMessagePayload as CardPayload],
        commenterName,
        automation.trackedLinks
      );
      if (elements.length === 0) throw new Error("CARD payload produced no elements");
      await sendDirectRichMessage(accessToken, igAccountId, senderIgsid, elements);
    } else if (
      automation.dmMessageType === "CAROUSEL" &&
      automation.dmMessagePayload
    ) {
      const payload = automation.dmMessagePayload as { cards: CardPayload[] };
      const elements = buildTemplateElements(
        payload.cards,
        commenterName,
        automation.trackedLinks
      );
      if (elements.length === 0) throw new Error("CAROUSEL has 0 cards");
      await sendDirectRichMessage(accessToken, igAccountId, senderIgsid, elements);
    } else {
      const dmMessage = renderMessageWithTracking({
        message: automation.dmMessage,
        commenterName,
        trackedLinks: automation.trackedLinks,
      });
      await sendDirectMessage(accessToken, igAccountId, senderIgsid, dmMessage);
    }

    if (pendingLog) {
      await prisma.dmLog.update({
        where: { id: pendingLog.id },
        data: { status: "SENT", dmSentAt: new Date(), errorMessage: null },
      });
    }
  } catch (error) {
    console.error(`[DM Processor] Postback DM send FAILED:`, formatError(error));
    await flagAccountIfTokenInvalid(automation.instagramAccountId, error);
    await releaseWorkspaceDMReservation(automation.workspaceId, usage.periodStart);
    if (pendingLog) {
      await prisma.dmLog.update({
        where: { id: pendingLog.id },
        data: {
          status: "FAILED",
          attempts: 1,
          errorMessage: formatError(error),
        },
      });
    }
    throw error;
  }
}

export async function processReelShareEvent(
  input: ProcessReelShareInput
): Promise<void> {
  return processReelShare(input);
}

export async function recordProcessingFailure(
  context: {
    kind: "comment" | "postback" | "reel_share";
    instagramAccountId?: string;
    referenceId?: string;
  },
  error: unknown
): Promise<void> {
  try {
    const account = context.instagramAccountId
      ? await prisma.instagramAccount.findUnique({
          where: { instagramId: context.instagramAccountId },
          select: { workspaceId: true },
        })
      : null;

    await prisma.operationalEvent.create({
      data: {
        workspaceId: account?.workspaceId ?? null,
        source: "SYSTEM",
        level: "ERROR",
        message: `DM ${context.kind} processing failed (${context.referenceId ?? "unknown"}): ${formatError(error)}`,
        payload: {
          kind: context.kind,
          instagramAccountId: context.instagramAccountId ?? null,
          referenceId: context.referenceId ?? null,
        },
      },
    });
  } catch (recordError) {
    console.error(
      "[DM Processor] Failed to record processing failure:",
      formatError(recordError)
    );
  }
}
