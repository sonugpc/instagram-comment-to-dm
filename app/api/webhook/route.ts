import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { getDMQueue } from "@/lib/queue/client";
import {
  parseCommentEvents,
  parsePostbackEvents,
  parseReelShareEvents,
  verifyWebhookSignature,
} from "@/lib/meta/webhook";
import { createLogger } from "@/lib/logger";
import { Prisma } from "@/app/generated/prisma/client";

const log = createLogger("webhook");

// Keep retries bounded: duplicates are collapsed by deterministic job ids.
const JOB_OPTIONS = { attempts: 3 } as const;

export async function GET(request: NextRequest) {
  const searchParams = request.nextUrl.searchParams;
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  if (mode === "subscribe" && !!token && token === process.env.WEBHOOK_VERIFY_TOKEN) {
    return new NextResponse(challenge, { status: 200 });
  }

  return NextResponse.json(
    { success: false, error: "Verification failed" },
    { status: 403 }
  );
}

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const signature = request.headers.get("x-hub-signature-256");

  let signatureValid = false;
  try {
    signatureValid = verifyWebhookSignature(rawBody, signature);
  } catch (error) {
    // Misconfiguration (missing app secret): fail closed but loudly.
    log.error("signature verification unavailable", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  if (!signatureValid) {
    log.warn("rejected webhook: bad signature", { bytes: rawBody.length });
    return NextResponse.json(
      { success: false, error: "Invalid signature" },
      { status: 401 }
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON" },
      { status: 400 }
    );
  }

  const webhookEvent = await prisma.webhookEvent.create({
    data: {
      object:
        typeof payload === "object" && payload && "object" in payload
          ? String(payload.object)
          : null,
      payload: payload as Prisma.InputJsonValue,
      status: "PENDING",
    },
  });

  try {
    const webhookPayload = payload as Parameters<typeof parseCommentEvents>[0];
    const commentEvents = parseCommentEvents(webhookPayload);
    const postbackEvents = parsePostbackEvents(webhookPayload);
    const reelEvents = parseReelShareEvents(webhookPayload);
    log.info("webhook received", {
      eventId: webhookEvent.id,
      comments: commentEvents.length,
      postbacks: postbackEvents.length,
      reelShares: reelEvents.length,
    });

    const queue = getDMQueue();
    let workspaceId: string | null = null;

    for (const event of commentEvents) {
      if (event.commenterId === event.instagramAccountId) continue; // own comment / own reply

      const account = await prisma.instagramAccount.findUnique({
        where: { instagramId: event.instagramAccountId },
        select: { workspaceId: true },
      });
      if (!account) {
        log.warn("comment for unknown account", { igAccountId: event.instagramAccountId });
        continue;
      }
      workspaceId = account.workspaceId;

      await queue.add(
        "process-comment",
        {
          instagramAccountId: event.instagramAccountId,
          commentId: event.commentId,
          commentText: event.commentText,
          commenterId: event.commenterId,
          commenterName: event.commenterName,
          mediaId: event.mediaId,
        },
        { jobId: `comment:${event.instagramAccountId}:${event.commentId}`, ...JOB_OPTIONS }
      );
    }

    for (const event of reelEvents) {
      const account = await prisma.instagramAccount.findUnique({
        where: { instagramId: event.instagramAccountId },
        select: { workspaceId: true },
      });
      if (!account) continue;
      workspaceId = account.workspaceId;

      await queue.add(
        "process-reel-share",
        {
          instagramAccountId: event.instagramAccountId,
          senderIgsid: event.senderIgsid,
          messageId: event.messageId,
          reelId: event.reelId,
          reelUrl: event.reelUrl,
          reelTitle: event.reelTitle,
        },
        // No ":" in custom ids — BullMQ reserves that as a separator.
        { jobId: `reel_${event.instagramAccountId}_${event.messageId}`, ...JOB_OPTIONS }
      );
    }

    for (const event of postbackEvents) {
      const isSendLink = event.postbackPayload.startsWith("SEND_LINK:");
      const isFollowConfirm = event.postbackPayload.startsWith("FOLLOW_CONFIRM:");
      if (!isSendLink && !isFollowConfirm) continue;

      const prefix = isSendLink ? "SEND_LINK:" : "FOLLOW_CONFIRM:";
      const rest = event.postbackPayload.slice(prefix.length);
      const colonIdx = rest.indexOf(":");
      const automationId = colonIdx === -1 ? rest : rest.slice(0, colonIdx);
      const commentId = colonIdx === -1 ? undefined : rest.slice(colonIdx + 1);
      await queue.add(
        "process-postback",
        {
          instagramAccountId: event.instagramAccountId,
          senderIgsid: event.senderIgsid,
          automationId,
          commentId,
        },
        {
          jobId: `postback_${event.instagramAccountId}_${event.senderIgsid}_${automationId}_${commentId ?? "x"}`,
          ...JOB_OPTIONS,
        }
      );
    }

    await prisma.webhookEvent.update({
      where: { id: webhookEvent.id },
      data: {
        status: "PROCESSED",
        processedAt: new Date(),
        ...(workspaceId ? { workspaceId } : {}),
      },
    });

    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    log.error("webhook processing failed", { eventId: webhookEvent.id, error: message });
    await prisma.webhookEvent
      .update({
        where: { id: webhookEvent.id },
        data: { status: "FAILED", errorMessage: message, processedAt: new Date() },
      })
      .catch(() => undefined);

    // Always 200: a non-2xx makes Meta retry the same payload and eventually disable the webhook.
    return NextResponse.json({ success: false, error: "Webhook processing failed" }, { status: 200 });
  }
}
