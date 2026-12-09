import { NextResponse } from "next/server";
import { getCurrentWorkspaceId } from "@/lib/auth";
import { prisma } from "@/lib/db/client";
import { getDMQueue } from "@/lib/queue/client";
import { withTimeout } from "@/lib/ops/timeout";
import { getWorkerAlerts, getWorkerHealth } from "@/lib/ops/worker-health";

export const runtime = "nodejs";

const REDIS_DIAGNOSTICS_TIMEOUT_MS = 4000;

export async function GET() {
  const workspaceId = await getCurrentWorkspaceId();
  if (!workspaceId) {
    return NextResponse.json(
      { success: false, error: "Unauthorized" },
      { status: 401 }
    );
  }

  let redisError: string | null = null;
  const captureRedisError = (err: unknown) => {
    const message = err instanceof Error ? err.message : "Redis check failed";
    if (!redisError) redisError = message;
  };

  const [
    queueCounts,
    workerHealth,
    workerAlerts,
    webhookFailures,
    billingEvents,
    dmFailures,
    tokenRefreshFailures,
    operationalEvents,
  ] = await Promise.all([
    withTimeout(
      getDMQueue().getJobCounts("waiting", "active", "delayed", "failed"),
      REDIS_DIAGNOSTICS_TIMEOUT_MS,
      "Queue job counts"
    ).catch((err) => {
      captureRedisError(err);
      return null;
    }),
    withTimeout(
      getWorkerHealth(),
      REDIS_DIAGNOSTICS_TIMEOUT_MS,
      "Worker health"
    ).catch((err) => {
      captureRedisError(err);
      return { healthy: false, heartbeat: null, ageMs: null };
    }),
    withTimeout(
      getWorkerAlerts(10),
      REDIS_DIAGNOSTICS_TIMEOUT_MS,
      "Worker alerts"
    ).catch((err) => {
      captureRedisError(err);
      return [];
    }),
    prisma.webhookEvent.findMany({
      where: { workspaceId, status: "FAILED" },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: {
        id: true,
        object: true,
        errorMessage: true,
        createdAt: true,
        processedAt: true,
      },
    }),
    prisma.billingEvent.findMany({
      where: { workspaceId },
      orderBy: { processedAt: "desc" },
      take: 10,
      select: {
        id: true,
        stripeEventId: true,
        type: true,
        processedAt: true,
      },
    }),
    prisma.dmLog.findMany({
      where: {
        workspaceId,
        status: {
          in: [
            "FAILED",
            "SKIPPED_RATE_LIMIT",
            "SKIPPED_PLAN_LIMIT",
            "SKIPPED_NO_MATCH",
          ],
        },
      },
      orderBy: { updatedAt: "desc" },
      take: 10,
      select: {
        id: true,
        status: true,
        commentId: true,
        commentText: true,
        errorMessage: true,
        updatedAt: true,
        automation: { select: { name: true } },
      },
    }),
    prisma.operationalEvent.findMany({
      where: { workspaceId, source: "TOKEN_REFRESH", level: "ERROR" },
      orderBy: { createdAt: "desc" },
      take: 10,
      select: {
        id: true,
        message: true,
        createdAt: true,
        payload: true,
      },
    }),
    prisma.operationalEvent.findMany({
      where: {
        OR: [{ workspaceId }, { workspaceId: null }],
      },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: {
        id: true,
        source: true,
        level: true,
        message: true,
        createdAt: true,
        resolvedAt: true,
      },
    }),
  ]);

  return NextResponse.json({
    success: true,
    data: {
      queueCounts,
      workerHealth,
      workerAlerts,
      redisError,
      webhookFailures,
      billingEvents,
      dmFailures,
      tokenRefreshFailures,
      operationalEvents,
    },
  });
}
