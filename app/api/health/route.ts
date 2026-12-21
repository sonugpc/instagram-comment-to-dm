import { NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";
import { withTimeout } from "@/lib/ops/timeout";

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

export async function GET() {
  const database = await checkDatabase();
  const healthy = database.status === "ok";

  return NextResponse.json(
    {
      status: healthy ? "ok" : "degraded",
      checks: {
        database,
      },
    },
    { status: healthy ? 200 : 503 }
  );
}
