import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { runCommentAutomation } from "@/lib/dm/comment-flow";
import {
  canManageWorkspace,
  getCurrentWorkspaceContext,
} from "@/lib/workspace-access";

const triggerFallbackSchema = z
  .object({
    automationId: z.string().min(1),
    mode: z.enum(["campaign_flow", "custom_message"]),
    customMessage: z.string().max(1000).optional(),
    respectUserDedup: z.boolean().optional().default(true),
    ignoreKeywordMatch: z.boolean().optional().default(true),
    comments: z
      .array(
        z.object({
          commentId: z.string().min(1),
          commentText: z.string().optional().default(""),
          commenterId: z.string().optional().default(""),
          commenterName: z.string().optional().nullable(),
        })
      )
      .min(1)
      .max(50),
  })
  .superRefine((value, ctx) => {
    if (value.mode === "custom_message" && !value.customMessage?.trim()) {
      ctx.addIssue({
        code: "custom",
        path: ["customMessage"],
        message: "Custom message is required in custom message mode",
      });
    }
  });

export async function POST(request: NextRequest) {
  const context = await getCurrentWorkspaceContext();
  if (!context) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  if (!canManageWorkspace(context.role)) {
    return NextResponse.json(
      {
        success: false,
        error: "Only owners and admins can trigger fallback DMs",
      },
      { status: 403 }
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON body" },
      { status: 400 }
    );
  }

  const parsed = triggerFallbackSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: "Invalid input",
        details: parsed.error.flatten(),
      },
      { status: 400 }
    );
  }

  const automation = await prisma.automation.findFirst({
    where: {
      id: parsed.data.automationId,
      workspaceId: context.workspaceId,
    },
    include: {
      instagramAccount: {
        select: {
          id: true,
          instagramId: true,
          accessToken: true,
        },
      },
      trackedLinks: {
        select: {
          slug: true,
          destinationUrl: true,
        },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!automation) {
    return NextResponse.json(
      { success: false, error: "Campaign not found" },
      { status: 404 }
    );
  }

  const results: Array<{
    commentId: string;
    commenterName: string | null;
    outcome: string;
    dmStatus: string | null;
    error: string | null;
  }> = [];

  const summary = {
    total: parsed.data.comments.length,
    sent: 0,
    welcomeSent: 0,
    repliedOnly: 0,
    skipped: 0,
    failed: 0,
  };

  for (const item of parsed.data.comments) {
    const commentId = item.commentId.trim();
    const commenterId = item.commenterId.trim() || `manual:${commentId}`;
    const commenterName = item.commenterName?.trim() || undefined;

    const result = await runCommentAutomation(
      automation,
      {
        commentId,
        commentText: item.commentText ?? "",
        commenterId,
        commenterName,
      },
      {
        attempts: 1,
        rethrowOnError: false,
        ignoreKeywordMatch: parsed.data.ignoreKeywordMatch,
        forceRetrySkipped: true,
        respectUserDedup: parsed.data.respectUserDedup,
        customMessage:
          parsed.data.mode === "custom_message"
            ? parsed.data.customMessage
            : undefined,
      }
    );

    if (result.outcome === "sent") summary.sent += 1;
    else if (result.outcome === "welcome_sent") summary.welcomeSent += 1;
    else if (result.outcome === "replied_only") summary.repliedOnly += 1;
    else if (result.outcome === "failed") summary.failed += 1;
    else summary.skipped += 1;

    results.push({
      commentId,
      commenterName: commenterName ?? null,
      outcome: result.outcome,
      dmStatus: result.dmStatus ?? null,
      error: result.error ?? null,
    });
  }

  return NextResponse.json({
    success: true,
    data: {
      automationId: automation.id,
      automationName: automation.name,
      mode: parsed.data.mode,
      summary,
      results,
    },
  });
}
