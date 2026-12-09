import { Worker, type Job } from "bullmq";
import {
  getDMQueue,
  getRedisConnection,
  type ProcessCommentJob,
  type ProcessPostbackJob,
  type ProcessReelShareJob,
} from "./client";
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
import { recordWorkerAlert } from "@/lib/ops/worker-health";
import { renderMessageWithTracking } from "@/lib/tracking/message";
import { runCommentAutomation } from "@/lib/dm/comment-flow";
import {
  buildTemplateElements,
  flagAccountIfTokenInvalid,
  formatError,
  toJobError,
  type CardPayload,
} from "./helpers";
import { processReelShare } from "./reel-share";

const BACKOFF_DELAYS = [5 * 60 * 1000, 15 * 60 * 1000, 45 * 60 * 1000];

async function processComment(job: Job<ProcessCommentJob>): Promise<void> {
  const {
    instagramAccountId,
    commentId,
    commentText,
    commenterId,
    commenterName,
    mediaId,
  } = job.data;
  const requeueAttempt = job.data.requeueAttempt ?? 0;

  console.log(`[Worker] processComment start — jobId: ${job.id} | igAccountId: ${instagramAccountId} | mediaId: ${mediaId} | commentId: ${commentId} | from: ${commenterId}`);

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
  const automations = hasSpecific ? candidates.filter((a) => !a.allPosts) : candidates;

  console.log(`[Worker] Found ${automations.length} active automation(s) for mediaId: ${mediaId}`);
  if (automations.length === 0) {
    console.log(`[Worker] No automations matched — check postId matches mediaId, and campaign is active`);
  }

  for (const automation of automations) {
    await runCommentAutomation(
      automation,
      { commentId, commentText, commenterId, commenterName },
      {
        attempts: job.attemptsMade + 1,
        requeueAttempt,
        rethrowOnError: true,
        onRateLimitRequeue: async (delay) => {
          await getDMQueue().add(
            "process-comment",
            {
              ...job.data,
              requeueAttempt: requeueAttempt + 1,
            },
            {
              delay,
              jobId: `comment:${instagramAccountId}:${commentId}:retry:${requeueAttempt + 1}`,
            }
          );
        },
      }
    );
  }
  console.log(`[Worker] processComment done — jobId: ${job.id}`);
}

async function processPostback(job: Job<ProcessPostbackJob>): Promise<void> {
  const { automationId, senderIgsid, commentId } = job.data;
  console.log(`[Worker] processPostback start — jobId: ${job.id} | automationId: ${automationId} | senderIgsid: ${senderIgsid} | commentId: ${commentId}`);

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
    console.log(`[Worker] Postback aborted — automation not found or inactive: ${automationId}`);
    return;
  }
  console.log(`[Worker] Automation found: "${automation.name}"`);

  if (!automation.instagramAccount.accessToken) {
    console.log(`[Worker] Postback aborted — no access token`);
    return;
  }

  let accessToken: string;
  try {
    accessToken = decryptToken(automation.instagramAccount.accessToken);
    console.log(`[Worker] Access token decrypted OK`);
  } catch {
    console.error(`[Worker] Postback aborted — failed to decrypt access token`);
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
  console.log(`[Worker] Pending WELCOME_SENT log: ${pendingLog ? `found (id: ${pendingLog.id}, status: ${pendingLog.status})` : "NOT FOUND"}`);

  if (pendingLog?.status === "SENT") {
    console.log(`[Worker] Postback aborted — DM already sent for this comment (duplicate button click)`);
    return;
  }

  const usage = await reserveWorkspaceDMSend(automation.workspaceId);
  console.log(`[Worker] Postback plan usage — allowed: ${usage.allowed}`);
  if (!usage.allowed) {
    console.log(`[Worker] Postback aborted — plan limit reached`);
    return;
  }

  const commenterName = pendingLog?.commenterName ?? undefined;
  const igAccountId = automation.instagramAccount.instagramId;

  console.log(`[Worker] Sending postback DM — type: ${automation.dmMessageType} | to: ${senderIgsid}`);

  try {
    if (automation.dmMessageType === "CARD" && automation.dmMessagePayload) {
      const elements = buildTemplateElements(
        [automation.dmMessagePayload as CardPayload],
        commenterName,
        automation.trackedLinks
      );
      if (elements.length === 0) throw new Error("CARD payload produced no elements");
      await sendDirectRichMessage(accessToken, igAccountId, senderIgsid, elements);
    } else if (automation.dmMessageType === "CAROUSEL" && automation.dmMessagePayload) {
      const payload = automation.dmMessagePayload as { cards: CardPayload[] };
      const elements = buildTemplateElements(payload.cards, commenterName, automation.trackedLinks);
      if (elements.length === 0) throw new Error("CAROUSEL has 0 cards");
      await sendDirectRichMessage(accessToken, igAccountId, senderIgsid, elements);
    } else {
      if (automation.dmMessageType !== "TEXT") {
        console.warn(`[Worker] dmMessageType "${automation.dmMessageType}" has no payload — sending text DM fallback`);
      }
      const dmMessage = renderMessageWithTracking({
        message: automation.dmMessage,
        commenterName,
        trackedLinks: automation.trackedLinks,
      });
      console.log(`[Worker] Postback TEXT DM`);
      await sendDirectMessage(accessToken, igAccountId, senderIgsid, dmMessage);
    }

    console.log(`[Worker] Postback DM sent OK`);

    if (pendingLog) {
      await prisma.dmLog.update({
        where: { id: pendingLog.id },
        data: { status: "SENT", dmSentAt: new Date(), errorMessage: null },
      });
      console.log(`[Worker] DM log updated to SENT`);
    }
  } catch (error) {
    console.error(`[Worker] Postback DM send FAILED:`, formatError(error));
    await flagAccountIfTokenInvalid(automation.instagramAccountId, error);
    await releaseWorkspaceDMReservation(automation.workspaceId, usage.periodStart);
    if (pendingLog) {
      await prisma.dmLog.update({
        where: { id: pendingLog.id },
        data: {
          status: "FAILED",
          attempts: job.attemptsMade + 1,
          errorMessage: formatError(error),
        },
      });
    }
    throw toJobError(error);
  }
}

async function recordWorkerFailure(
  job: Job<ProcessCommentJob> | undefined,
  error: Error
) {
  try {
    const instagramAccountId = job?.data.instagramAccountId;
    const account = instagramAccountId
      ? await prisma.instagramAccount.findUnique({
          where: { instagramId: instagramAccountId },
          select: { workspaceId: true },
        })
      : null;

    await prisma.operationalEvent.create({
      data: {
        workspaceId: account?.workspaceId ?? null,
        source: "WORKER",
        level: "ERROR",
        message: `DM worker job ${job?.id ?? "unknown"} failed: ${error.message}`,
        payload: {
          jobId: job?.id ?? null,
          attemptsMade: job?.attemptsMade ?? null,
          instagramAccountId: instagramAccountId ?? null,
          commentId: job?.data.commentId ?? null,
        },
      },
    });

    await recordWorkerAlert({
      level: "error",
      message: error.message,
      jobId: job?.id,
      instagramAccountId,
      commentId: job?.data.commentId,
    });
  } catch (recordError) {
    console.error(
      "[DM Worker] Failed to record worker failure:",
      formatError(recordError)
    );
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function dispatchJob(job: Job<any>): Promise<void> {
  if (job.name === "process-postback") {
    return processPostback(job as Job<ProcessPostbackJob>);
  }
  if (job.name === "process-reel-share") {
    return processReelShare(job as Job<ProcessReelShareJob>);
  }
  return processComment(job as Job<ProcessCommentJob>);
}

export function createDMWorker(): Worker {
  const worker = new Worker(
    "dm-processing",
    dispatchJob,
    {
      connection: getRedisConnection(),
      concurrency: 5,
      settings: {
        backoffStrategy: (attemptsMade: number) =>
          BACKOFF_DELAYS[Math.min(attemptsMade - 1, BACKOFF_DELAYS.length - 1)],
      },
    }
  );

  worker.on("completed", (job) => {
    console.log(`[DM Worker] Job ${job.id} completed`);
  });

  worker.on("failed", (job, err) => {
    console.error(
      `[DM Worker] Job ${job?.id} failed (attempt ${job?.attemptsMade}):`,
      err.message
    );
    void recordWorkerFailure(job, err);
  });

  worker.on("error", (err) => {
    console.error("[DM Worker] Worker error:", err.message || err.toString(), err);
    void prisma.operationalEvent
      .create({
        data: {
          source: "WORKER",
          level: "ERROR",
          message: `DM worker process error: ${err.message || err.toString()}`,
          payload: { name: err.name },
        },
      })
      .catch((recordError) => {
        console.error(
          "[DM Worker] Failed to record worker process error:",
          formatError(recordError)
        );
      });
  });

  return worker;
}
