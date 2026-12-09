import { prisma } from "@/lib/db/client";
import {
  sendPrivateReply,
  sendRichReply,
  sendGenericTemplate,
  replyToComment,
} from "@/lib/meta/client";
import { decryptToken } from "@/lib/meta/oauth";
import { matchKeywords } from "@/lib/utils/keyword-matcher";
import { reserveDMSlot } from "@/lib/utils/rate-limiter";
import {
  releaseWorkspaceDMReservation,
  reserveWorkspaceDMSend,
} from "@/lib/billing/usage";
import { renderMessageWithTracking } from "@/lib/tracking/message";
import {
  buildTemplateElements,
  flagAccountIfTokenInvalid,
  formatError,
  pickRandom,
  toJobError,
  type CardPayload,
} from "@/lib/queue/helpers";

export interface CommentAutomationTarget {
  id: string;
  name: string;
  workspaceId: string;
  instagramAccountId: string;
  keywords: string[];
  wholeWordMatch: boolean;
  matchAllComments: boolean;
  dmEnabled: boolean;
  dmMessage: string;
  commentReplyEnabled: boolean;
  commentReplies: string[];
  followCheckEnabled: boolean;
  followCheckMessage: string | null;
  followCheckButtonText: string | null;
  welcomeEnabled: boolean;
  welcomeMessage: string | null;
  welcomeImageUrl: string | null;
  welcomeButtonText: string | null;
  allowRepeatDMs: boolean;
  dmMessageType: "TEXT" | "CARD" | "CAROUSEL";
  dmMessagePayload: unknown;
  instagramAccount: {
    id: string;
    instagramId: string;
    accessToken: string | null;
  };
  trackedLinks: Array<{
    slug: string;
    destinationUrl: string;
  }>;
}

export interface CommentFlowInput {
  commentId: string;
  commentText: string;
  commenterId: string;
  commenterName?: string;
}

export interface CommentFlowOptions {
  attempts?: number;
  requeueAttempt?: number;
  onRateLimitRequeue?: (delayMs: number) => Promise<void>;
  rethrowOnError?: boolean;
  ignoreKeywordMatch?: boolean;
  forceRetrySkipped?: boolean;
  respectUserDedup?: boolean;
  customMessage?: string;
}

export interface CommentFlowResult {
  outcome:
    | "sent"
    | "welcome_sent"
    | "replied_only"
    | "skipped_no_match"
    | "skipped_already_handled"
    | "skipped_dedup"
    | "skipped_plan_limit"
    | "skipped_rate_limit"
    | "requeued"
    | "failed";
  dmStatus?: string;
  error?: string;
}

const ALREADY_HANDLED_STATUSES = new Set([
  "SENT",
  "WELCOME_SENT",
  "REPLIED_ONLY",
]);

const SKIPPED_STATUSES = new Set([
  "SKIPPED_PLAN_LIMIT",
  "SKIPPED_RATE_LIMIT",
  "SKIPPED_DEDUP",
]);

export async function runCommentAutomation(
  automation: CommentAutomationTarget,
  comment: CommentFlowInput,
  options: CommentFlowOptions = {}
): Promise<CommentFlowResult> {
  const { commentId, commentText, commenterId, commenterName } = comment;
  const attempts = options.attempts ?? 1;
  const requeueAttempt = options.requeueAttempt ?? 0;
  const igAccountId = automation.instagramAccount.instagramId;
  const trimmedCustomMessage = options.customMessage?.trim() || undefined;

  console.log(
    `[Worker] Checking automation: "${automation.name}" (${automation.id}) | keywords: [${automation.keywords.join(", ")}] | wholeWord: ${automation.wholeWordMatch}`
  );

  const matchResult =
    trimmedCustomMessage || options.ignoreKeywordMatch || automation.matchAllComments
      ? { matched: true, matchedKeyword: null }
      : matchKeywords(commentText, automation.keywords, automation.wholeWordMatch);

  if (!matchResult.matched) {
    console.log(`[Worker] Keyword NOT matched for automation "${automation.name}"`);
    return { outcome: "skipped_no_match" };
  }
  console.log(
    `[Worker] Keyword MATCHED: "${matchResult.matchedKeyword}" in automation "${automation.name}"`
  );

  const existingLog = await prisma.dmLog.findUnique({
    where: {
      automationId_commentId: {
        automationId: automation.id,
        commentId,
      },
    },
  });

  if (existingLog) {
    const isAlreadySent = ALREADY_HANDLED_STATUSES.has(existingLog.status);
    const isSkipped = SKIPPED_STATUSES.has(existingLog.status);
    if (isAlreadySent || (!options.forceRetrySkipped && isSkipped)) {
      console.log(
        `[Worker] Skipping — already processed with status: ${existingLog.status}`
      );
      return {
        outcome: "skipped_already_handled",
        dmStatus: existingLog.status,
      };
    }
  }

  // Per-user dedup: when allowRepeatDMs is false, send at most one DM per commenter per automation.
  const shouldCheckUserDedup =
    options.respectUserDedup !== undefined
      ? options.respectUserDedup
      : !automation.allowRepeatDMs;

  if (shouldCheckUserDedup && !commenterId.startsWith("manual:")) {
    const priorSent = await prisma.dmLog.findFirst({
      where: { automationId: automation.id, commenterId, status: "SENT" },
      select: { id: true },
    });
    if (priorSent) {
      console.log(
        `[Worker] SKIPPED_DEDUP — commenter ${commenterId} already received DM for automation ${automation.id}`
      );
      await prisma.dmLog.upsert({
        where: {
          automationId_commentId: { automationId: automation.id, commentId },
        },
        create: {
          workspaceId: automation.workspaceId,
          automationId: automation.id,
          instagramAccountId: automation.instagramAccountId,
          commenterId,
          commenterName,
          commentText,
          commentId,
          matchedKeyword: matchResult.matchedKeyword,
          status: "SKIPPED_DEDUP",
        },
        update: {
          status: "SKIPPED_DEDUP",
          matchedKeyword: matchResult.matchedKeyword,
        },
      });
      return { outcome: "skipped_dedup", dmStatus: "SKIPPED_DEDUP" };
    }
  }

  if (!automation.instagramAccount.accessToken) {
    console.log(
      `[Worker] No access token for Instagram account ${igAccountId}`
    );
    await prisma.dmLog.upsert({
      where: {
        automationId_commentId: {
          automationId: automation.id,
          commentId,
        },
      },
      create: {
        workspaceId: automation.workspaceId,
        automationId: automation.id,
        instagramAccountId: automation.instagramAccountId,
        commenterId,
        commenterName,
        commentText,
        commentId,
        matchedKeyword: matchResult.matchedKeyword,
        status: "FAILED",
        errorMessage: "No Instagram access token available",
      },
      update: {
        status: "FAILED",
        errorMessage: "No Instagram access token available",
      },
    });
    return {
      outcome: "failed",
      dmStatus: "FAILED",
      error: "No Instagram access token available",
    };
  }

  let accessToken: string;
  try {
    accessToken = decryptToken(automation.instagramAccount.accessToken);
    console.log(`[Worker] Access token decrypted OK`);
  } catch {
    await prisma.dmLog.upsert({
      where: {
        automationId_commentId: {
          automationId: automation.id,
          commentId,
        },
      },
      create: {
        workspaceId: automation.workspaceId,
        automationId: automation.id,
        instagramAccountId: automation.instagramAccountId,
        commenterId,
        commenterName,
        commentText,
        commentId,
        matchedKeyword: matchResult.matchedKeyword,
        status: "FAILED",
        errorMessage: "Failed to decrypt Instagram access token",
      },
      update: {
        status: "FAILED",
        errorMessage: "Failed to decrypt Instagram access token",
      },
    });
    return {
      outcome: "failed",
      dmStatus: "FAILED",
      error: "Failed to decrypt Instagram access token",
    };
  }

  await prisma.dmLog.upsert({
    where: {
      automationId_commentId: {
        automationId: automation.id,
        commentId,
      },
    },
    create: {
      workspaceId: automation.workspaceId,
      automationId: automation.id,
      instagramAccountId: automation.instagramAccountId,
      commenterId,
      commenterName,
      commentText,
      commentId,
      matchedKeyword: matchResult.matchedKeyword,
      status: "PENDING",
      attempts,
      errorMessage: null,
    },
    update: {
      status: "PENDING",
      attempts,
      matchedKeyword: matchResult.matchedKeyword,
      errorMessage: null,
    },
  });

  // Reply-only campaigns: post the public reply and stop. No DM, no plan usage.
  if (!trimmedCustomMessage && !automation.dmEnabled) {
    if (automation.commentReplyEnabled && automation.commentReplies.length > 0) {
      const rendered = pickRandom(automation.commentReplies).replace(
        /\{username\}/gi,
        commenterName ?? "there"
      );
      try {
        await replyToComment(accessToken, commentId, rendered);
        await prisma.dmLog.update({
          where: {
            automationId_commentId: { automationId: automation.id, commentId },
          },
          data: {
            status: "REPLIED_ONLY",
            dmSentAt: new Date(),
            errorMessage: null,
          },
        });
        return { outcome: "replied_only", dmStatus: "REPLIED_ONLY" };
      } catch (error) {
        await flagAccountIfTokenInvalid(automation.instagramAccountId, error);
        const errorMessage = formatError(error);
        await prisma.dmLog.update({
          where: {
            automationId_commentId: { automationId: automation.id, commentId },
          },
          data: { status: "FAILED", attempts, errorMessage },
        });
        if (options.rethrowOnError) throw toJobError(error);
        return { outcome: "failed", dmStatus: "FAILED", error: errorMessage };
      }
    } else {
      await prisma.dmLog.update({
        where: {
          automationId_commentId: { automationId: automation.id, commentId },
        },
        data: {
          status: "SKIPPED_NO_MATCH",
          errorMessage: "Reply-only campaign has no reply texts",
        },
      });
      return {
        outcome: "skipped_no_match",
        dmStatus: "SKIPPED_NO_MATCH",
        error: "Reply-only campaign has no reply texts",
      };
    }
  }

  const usage = await reserveWorkspaceDMSend(automation.workspaceId);
  console.log(
    `[Worker] Plan usage check — allowed: ${usage.allowed} | limit: ${usage.limit}`
  );
  if (!usage.allowed) {
    console.log(`[Worker] SKIPPED — monthly DM limit reached (${usage.limit})`);
    const errorMessage = `Monthly DM limit reached (${usage.limit})`;
    await prisma.dmLog.update({
      where: {
        automationId_commentId: {
          automationId: automation.id,
          commentId,
        },
      },
      data: {
        status: "SKIPPED_PLAN_LIMIT",
        matchedKeyword: matchResult.matchedKeyword,
        errorMessage,
      },
    });
    return {
      outcome: "skipped_plan_limit",
      dmStatus: "SKIPPED_PLAN_LIMIT",
      error: errorMessage,
    };
  }

  let rateLimit;
  try {
    rateLimit = await reserveDMSlot(igAccountId, requeueAttempt);
    console.log(`[Worker] Rate limit check — allowed: ${rateLimit.allowed}`);
  } catch (error) {
    const errorMessage = formatError(error);
    console.error(`[Worker] Rate limiter threw:`, errorMessage);
    await releaseWorkspaceDMReservation(
      automation.workspaceId,
      usage.periodStart
    );
    await prisma.dmLog.update({
      where: {
        automationId_commentId: {
          automationId: automation.id,
          commentId,
        },
      },
      data: {
        status: "FAILED",
        attempts,
        errorMessage,
      },
    });
    if (options.rethrowOnError) throw toJobError(error);
    return { outcome: "failed", dmStatus: "FAILED", error: errorMessage };
  }

  if (!rateLimit.allowed) {
    await releaseWorkspaceDMReservation(
      automation.workspaceId,
      usage.periodStart
    );

    if (rateLimit.shouldRequeue && options.onRateLimitRequeue) {
      console.log(
        `[Worker] Requeueing — rate limit hit, delay: ${rateLimit.requeueDelayMs}ms`
      );
      await prisma.dmLog.update({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId,
          },
        },
        data: {
          status: "PENDING",
          matchedKeyword: matchResult.matchedKeyword,
          errorMessage: "Hourly rate limit hit; retry scheduled",
        },
      });
      await options.onRateLimitRequeue(rateLimit.requeueDelayMs);
      return { outcome: "requeued", dmStatus: "PENDING" };
    }

    console.log(`[Worker] SKIPPED — hourly rate limit reached`);
    const errorMessage = "Hourly Instagram DM rate limit reached";
    await prisma.dmLog.update({
      where: {
        automationId_commentId: {
          automationId: automation.id,
          commentId,
        },
      },
      data: {
        status: "SKIPPED_RATE_LIMIT",
        matchedKeyword: matchResult.matchedKeyword,
        errorMessage,
      },
    });
    return {
      outcome: "skipped_rate_limit",
      dmStatus: "SKIPPED_RATE_LIMIT",
      error: errorMessage,
    };
  }

  // Custom message mode: send custom private reply text directly
  if (trimmedCustomMessage) {
    try {
      const renderedMessage = renderMessageWithTracking({
        message: trimmedCustomMessage,
        commenterName,
        trackedLinks: automation.trackedLinks,
      });
      await sendPrivateReply(accessToken, igAccountId, commentId, renderedMessage);
      await prisma.dmLog.update({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId,
          },
        },
        data: {
          status: "SENT",
          dmSentAt: new Date(),
          errorMessage: null,
        },
      });
      return { outcome: "sent", dmStatus: "SENT" };
    } catch (error) {
      const errorMessage = formatError(error);
      await flagAccountIfTokenInvalid(automation.instagramAccountId, error);
      await releaseWorkspaceDMReservation(
        automation.workspaceId,
        usage.periodStart
      );
      await prisma.dmLog.update({
        where: {
          automationId_commentId: {
            automationId: automation.id,
            commentId,
          },
        },
        data: {
          status: "FAILED",
          attempts,
          errorMessage,
        },
      });
      if (options.rethrowOnError) throw toJobError(error);
      return { outcome: "failed", dmStatus: "FAILED", error: errorMessage };
    }
  }

  // Public comment reply (randomly picked from pool)
  if (automation.commentReplyEnabled && automation.commentReplies.length > 0) {
    const pick = pickRandom(automation.commentReplies);
    const rendered = pick.replace(/\{username\}/gi, commenterName ?? "there");
    console.log(`[Worker] Sending public comment reply: "${rendered}"`);
    try {
      await replyToComment(accessToken, commentId, rendered);
      console.log(`[Worker] Public comment reply sent OK`);
    } catch (err) {
      console.error(
        `[Worker] Public comment reply failed (non-fatal):`,
        formatError(err)
      );
    }
  } else {
    console.log(
      `[Worker] commentReplyEnabled: ${automation.commentReplyEnabled} | replies count: ${automation.commentReplies.length} — skipping public reply`
    );
  }

  // Follow-check gate: send rich card with "I'm Following" button
  if (automation.followCheckEnabled) {
    const followMsg =
      automation.followCheckMessage ??
      `Hey ${commenterName ?? "there"}! To receive this content, please follow our account first 💙`;

    console.log(`[Worker] Follow gate enabled — sending rich card with button`);
    try {
      await sendRichReply(accessToken, igAccountId, commentId, {
        title: followMsg,
        buttons: [
          {
            type: "postback",
            title: automation.followCheckButtonText ?? "I'm Following ✅",
            payload: `FOLLOW_CONFIRM:${automation.id}:${commentId}`,
          },
        ],
      });
      console.log(`[Worker] Follow gate card sent OK — waiting for postback`);
      await prisma.dmLog.update({
        where: {
          automationId_commentId: { automationId: automation.id, commentId },
        },
        data: {
          status: "WELCOME_SENT",
          dmSentAt: new Date(),
          errorMessage: null,
        },
      });
      return { outcome: "welcome_sent", dmStatus: "WELCOME_SENT" };
    } catch (error) {
      const errorMessage = formatError(error);
      console.error(`[Worker] Follow gate sendRichReply failed:`, errorMessage);
      await releaseWorkspaceDMReservation(
        automation.workspaceId,
        usage.periodStart
      );
      await prisma.dmLog.update({
        where: {
          automationId_commentId: { automationId: automation.id, commentId },
        },
        data: { status: "FAILED", attempts, errorMessage },
      });
      if (options.rethrowOnError) throw toJobError(error);
      return { outcome: "failed", dmStatus: "FAILED", error: errorMessage };
    }
  }

  // Welcome + Send me Link flow: send rich card with button, record WELCOME_SENT
  if (automation.welcomeEnabled) {
    console.log(
      `[Worker] Welcome flow enabled — sending rich card with "Send me Link" button`
    );
    try {
      await sendRichReply(accessToken, igAccountId, commentId, {
        title:
          automation.welcomeMessage ??
          `Hey ${commenterName ?? "there"}! Click the button to get your link.`,
        imageUrl: automation.welcomeImageUrl ?? undefined,
        buttons: [
          {
            type: "postback",
            title: automation.welcomeButtonText ?? "Send me Link",
            payload: `SEND_LINK:${automation.id}:${commentId}`,
          },
        ],
      });
      console.log(`[Worker] Welcome card sent OK — waiting for postback`);
      await prisma.dmLog.update({
        where: {
          automationId_commentId: { automationId: automation.id, commentId },
        },
        data: {
          status: "WELCOME_SENT",
          dmSentAt: new Date(),
          errorMessage: null,
        },
      });
      return { outcome: "welcome_sent", dmStatus: "WELCOME_SENT" };
    } catch (error) {
      const errorMessage = formatError(error);
      console.error(`[Worker] Welcome sendRichReply failed:`, errorMessage);
      await releaseWorkspaceDMReservation(
        automation.workspaceId,
        usage.periodStart
      );
      await prisma.dmLog.update({
        where: {
          automationId_commentId: { automationId: automation.id, commentId },
        },
        data: { status: "FAILED", attempts, errorMessage },
      });
      if (options.rethrowOnError) throw toJobError(error);
      return { outcome: "failed", dmStatus: "FAILED", error: errorMessage };
    }
  }

  // Send the actual private reply (text, card, or carousel)
  console.log(`[Worker] Sending content DM — type: ${automation.dmMessageType}`);
  try {
    if (automation.dmMessageType === "CARD" && automation.dmMessagePayload) {
      const elements = buildTemplateElements(
        [automation.dmMessagePayload as CardPayload],
        commenterName,
        automation.trackedLinks
      );
      if (elements.length === 0) throw new Error("CARD payload produced no elements");
      console.log(`[Worker] Sending CARD to commentId: ${commentId}`);
      await sendGenericTemplate(accessToken, igAccountId, commentId, elements);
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
      console.log(
        `[Worker] Sending CAROUSEL (${elements.length} cards) to commentId: ${commentId}`
      );
      await sendGenericTemplate(accessToken, igAccountId, commentId, elements);
    } else {
      if (automation.dmMessageType !== "TEXT") {
        console.warn(
          `[Worker] dmMessageType "${automation.dmMessageType}" has no payload — sending text DM fallback`
        );
      }
      const dmMessage = renderMessageWithTracking({
        message: automation.dmMessage,
        commenterName,
        trackedLinks: automation.trackedLinks,
      });
      console.log(`[Worker] Sending TEXT private reply to commentId: ${commentId}`);
      await sendPrivateReply(accessToken, igAccountId, commentId, dmMessage);
    }

    console.log(`[Worker] DM sent OK — updating log to SENT`);
    await prisma.dmLog.update({
      where: {
        automationId_commentId: {
          automationId: automation.id,
          commentId,
        },
      },
      data: {
        status: "SENT",
        dmSentAt: new Date(),
        errorMessage: null,
      },
    });
    return { outcome: "sent", dmStatus: "SENT" };
  } catch (error) {
    const errorMessage = formatError(error);
    console.error(`[Worker] DM send FAILED:`, errorMessage);
    await flagAccountIfTokenInvalid(automation.instagramAccountId, error);
    await releaseWorkspaceDMReservation(
      automation.workspaceId,
      usage.periodStart
    );

    await prisma.dmLog.update({
      where: {
        automationId_commentId: {
          automationId: automation.id,
          commentId,
        },
      },
      data: {
        status: "FAILED",
        attempts,
        errorMessage,
      },
    });
    if (options.rethrowOnError) throw toJobError(error);
    return { outcome: "failed", dmStatus: "FAILED", error: errorMessage };
  }
}
