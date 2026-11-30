/**
 * Reel-share trigger.
 *
 * When someone DMs a reel (or post) to a connected account, the `messages`
 * webhook delivers an `ig_reel` attachment. This starts the same workflow a
 * comment would: optional follow gate / welcome card, then the content DM.
 *
 * Reel-share messages have no comment id, so the Meta message id (`mid`) is
 * stored in DmLog.commentId. That keeps the (automationId, commentId) unique
 * key as the idempotency guard and lets the existing postback handler
 * (SEND_LINK / FOLLOW_CONFIRM) resolve the pending log unchanged.
 */

import type { Job } from "bullmq";
import { prisma } from "@/lib/db/client";
import {
  sendDirectMessage,
  sendDirectRichMessage,
} from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";
import { reserveDMSlot } from "@/lib/utils/rate-limiter";
import {
  releaseWorkspaceDMReservation,
  reserveWorkspaceDMSend,
} from "@/lib/billing/usage";
import { renderMessageWithTracking } from "@/lib/tracking/message";
import { getDMQueue, type ProcessReelShareJob } from "./client";
import {
  buildTemplateElements,
  flagAccountIfTokenInvalid,
  formatError,
  toJobError,
  type CardPayload,
} from "./helpers";

const TERMINAL_STATUSES = new Set([
  "SENT",
  "WELCOME_SENT",
  "SKIPPED_PLAN_LIMIT",
  "SKIPPED_RATE_LIMIT",
  "SKIPPED_DEDUP",
]);

export async function processReelShare(
  job: Job<ProcessReelShareJob>
): Promise<void> {
  const { instagramAccountId, senderIgsid, messageId, reelId, reelUrl } =
    job.data;
  const requeueAttempt = job.data.requeueAttempt ?? 0;

  const candidates = await prisma.automation.findMany({
    where: {
      triggerType: "REEL_SHARE",
      isActive: true,
      instagramAccount: { instagramId: instagramAccountId },
      OR: [
        { allPosts: true },
        ...(reelId ? [{ postId: reelId }] : []),
      ],
    },
    include: {
      instagramAccount: true,
      trackedLinks: {
        select: { slug: true, destinationUrl: true },
        orderBy: { createdAt: "asc" },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  // A campaign pinned to this exact reel wins over account-wide ones.
  const hasSpecific = candidates.some((a) => !a.allPosts);
  const automations = hasSpecific
    ? candidates.filter((a) => !a.allPosts)
    : candidates;

  for (const automation of automations) {
    const logKey = {
      automationId_commentId: {
        automationId: automation.id,
        commentId: messageId,
      },
    };
    const logBase = {
      workspaceId: automation.workspaceId,
      automationId: automation.id,
      instagramAccountId: automation.instagramAccountId,
      commenterId: senderIgsid,
      commentText: reelUrl ? `[Shared reel] ${reelUrl}` : "[Shared reel]",
      commentId: messageId,
    };

    const existing = await prisma.dmLog.findUnique({ where: logKey });
    if (existing && TERMINAL_STATUSES.has(existing.status)) continue;

    if (!automation.allowRepeatDMs) {
      const prior = await prisma.dmLog.findFirst({
        where: {
          automationId: automation.id,
          commenterId: senderIgsid,
          status: { in: ["SENT", "WELCOME_SENT"] },
        },
        select: { id: true },
      });
      if (prior) {
        await prisma.dmLog.upsert({
          where: logKey,
          create: { ...logBase, status: "SKIPPED_DEDUP" },
          update: { status: "SKIPPED_DEDUP" },
        });
        continue;
      }
    }

    let accessToken: string;
    try {
      accessToken = decryptToken(automation.instagramAccount.accessToken);
    } catch {
      await prisma.dmLog.upsert({
        where: logKey,
        create: {
          ...logBase,
          status: "FAILED",
          errorMessage: "Failed to decrypt Instagram access token",
        },
        update: {
          status: "FAILED",
          errorMessage: "Failed to decrypt Instagram access token",
        },
      });
      continue;
    }

    await prisma.dmLog.upsert({
      where: logKey,
      create: {
        ...logBase,
        status: "PENDING",
        attempts: job.attemptsMade + 1,
      },
      update: {
        status: "PENDING",
        attempts: job.attemptsMade + 1,
        errorMessage: null,
      },
    });

    const usage = await reserveWorkspaceDMSend(automation.workspaceId);
    if (!usage.allowed) {
      await prisma.dmLog.update({
        where: logKey,
        data: {
          status: "SKIPPED_PLAN_LIMIT",
          errorMessage: `Monthly DM limit reached (${usage.limit})`,
        },
      });
      continue;
    }

    const rateLimit = await reserveDMSlot(instagramAccountId, requeueAttempt);
    if (!rateLimit.allowed) {
      await releaseWorkspaceDMReservation(
        automation.workspaceId,
        usage.periodStart
      );
      if (rateLimit.shouldSkip) {
        await prisma.dmLog.update({
          where: logKey,
          data: {
            status: "SKIPPED_RATE_LIMIT",
            errorMessage: "Hourly Instagram DM rate limit reached",
          },
        });
      } else if (rateLimit.shouldRequeue) {
        await getDMQueue().add(
          "process-reel-share",
          { ...job.data, requeueAttempt: requeueAttempt + 1 },
          {
            delay: rateLimit.requeueDelayMs,
            jobId: `reel_${instagramAccountId}_${messageId}_retry_${requeueAttempt + 1}`,
          }
        );
      }
      continue;
    }

    try {
      const igId = automation.instagramAccount.instagramId;

      if (automation.followCheckEnabled || automation.welcomeEnabled) {
        const isFollowGate = automation.followCheckEnabled;
        await sendDirectRichMessage(accessToken, igId, senderIgsid, [
          {
            title: isFollowGate
              ? automation.followCheckMessage ??
                "Hey! To receive this, please follow our account first 💙"
              : automation.welcomeMessage ??
                "Hey! Thanks for sharing — tap the button to get your link.",
            imageUrl: isFollowGate
              ? undefined
              : automation.welcomeImageUrl ?? undefined,
            buttons: [
              {
                type: "postback",
                title: isFollowGate
                  ? automation.followCheckButtonText ?? "I'm Following ✅"
                  : automation.welcomeButtonText ?? "Send me Link",
                payload: `${isFollowGate ? "FOLLOW_CONFIRM" : "SEND_LINK"}:${automation.id}:${messageId}`,
              },
            ],
          },
        ]);
        await prisma.dmLog.update({
          where: logKey,
          data: { status: "WELCOME_SENT", dmSentAt: new Date(), errorMessage: null },
        });
        continue;
      }

      if (automation.dmMessageType === "CARD" && automation.dmMessagePayload) {
        const elements = buildTemplateElements(
          [automation.dmMessagePayload as CardPayload],
          undefined,
          automation.trackedLinks
        );
        await sendDirectRichMessage(accessToken, igId, senderIgsid, elements);
      } else if (
        automation.dmMessageType === "CAROUSEL" &&
        automation.dmMessagePayload
      ) {
        const payload = automation.dmMessagePayload as { cards: CardPayload[] };
        const elements = buildTemplateElements(
          payload.cards,
          undefined,
          automation.trackedLinks
        );
        if (elements.length === 0) throw new Error("CAROUSEL has 0 cards");
        await sendDirectRichMessage(accessToken, igId, senderIgsid, elements);
      } else {
        await sendDirectMessage(
          accessToken,
          igId,
          senderIgsid,
          renderMessageWithTracking({
            message: automation.dmMessage,
            commenterName: undefined,
            trackedLinks: automation.trackedLinks,
          })
        );
      }

      await prisma.dmLog.update({
        where: logKey,
        data: { status: "SENT", dmSentAt: new Date(), errorMessage: null },
      });
    } catch (error) {
      await releaseWorkspaceDMReservation(
        automation.workspaceId,
        usage.periodStart
      );
      await flagAccountIfTokenInvalid(automation.instagramAccountId, error);
      await prisma.dmLog.update({
        where: logKey,
        data: {
          status: "FAILED",
          attempts: job.attemptsMade + 1,
          errorMessage: formatError(error),
        },
      });
      throw toJobError(error);
    }
  }
}
