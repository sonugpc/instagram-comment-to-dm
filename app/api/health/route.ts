import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { getDMQueue, getRedisConnection } from "@/lib/queue/client";
import { withTimeout } from "@/lib/ops/timeout";
import { getWorkerHealth } from "@/lib/ops/worker-health";

export const runtime = "nodejs";

const HEALTH_CHECK_TIMEOUT_MS = 4000;

type CheckStatus = "ok" | "error";

interface HealthCheck {
  status: CheckStatus;
  detail?: string;
}

async function checkDatabase(): Promise<HealthCheck> {
  try {
    await withTimeout(
      prisma.$queryRaw`SELECT 1`,
      HEALTH_CHECK_TIMEOUT_MS,
      "Database check"
    );
    return { status: "ok" };
  } catch (error) {
    return {
      status: "error",
      detail: error instanceof Error ? error.message : "Database check failed",
    };
  }
}

async function checkRedis(): Promise<HealthCheck> {
  try {
    const pong = await withTimeout(
      getRedisConnection().ping(),
      HEALTH_CHECK_TIMEOUT_MS,
      "Redis check"
    );
    return { status: pong === "PONG" ? "ok" : "error", detail: pong };
  } catch (error) {
    return {
      status: "error",
      detail: error instanceof Error ? error.message : "Redis check failed",
    };
  }
}

async function checkQueue(): Promise<HealthCheck & { counts?: unknown }> {
  try {
    const counts = await withTimeout(
      getDMQueue().getJobCounts("waiting", "active", "delayed", "failed"),
      HEALTH_CHECK_TIMEOUT_MS,
      "Queue check"
    );
    return { status: "ok", counts };
  } catch (error) {
    return {
      status: "error",
      detail: error instanceof Error ? error.message : "Queue check failed",
    };
  }
}

export async function GET() {
  const [database, redis, queue, worker] = await Promise.all([
    checkDatabase(),
    checkRedis(),
    checkQueue(),
    withTimeout(
      getWorkerHealth(),
      HEALTH_CHECK_TIMEOUT_MS,
      "Worker health check"
    ).catch((error) => ({
      healthy: false,
      heartbeat: null,
      ageMs: null,
      error: error instanceof Error ? error.message : "Worker check failed",
    })),
  ]);

  const healthy =
    database.status === "ok" &&
    redis.status === "ok" &&
    queue.status === "ok" &&
    worker.healthy;

  return NextResponse.json(
    {
      status: healthy ? "ok" : "degraded",
      checks: {
        database,
        redis,
        queue,
        worker,
      },
    },
    { status: healthy ? 200 : 503 }
  );
}
