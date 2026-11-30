import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db/client";

const WEBHOOK_RETENTION_DAYS = 30;
const OPS_EVENT_RETENTION_DAYS = 90;

/** Daily retention job: raw webhook payloads contain commenter data, so keep them short-lived. */
export async function GET(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET || process.env.NEXTAUTH_SECRET;
  if (request.headers.get("authorization") !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  const daysAgo = (d: number) => new Date(Date.now() - d * 24 * 60 * 60 * 1000);
  const [webhooks, ops] = await Promise.all([
    prisma.webhookEvent.deleteMany({
      where: { createdAt: { lt: daysAgo(WEBHOOK_RETENTION_DAYS) } },
    }),
    prisma.operationalEvent.deleteMany({
      where: { createdAt: { lt: daysAgo(OPS_EVENT_RETENTION_DAYS) } },
    }),
  ]);

  return NextResponse.json({
    success: true,
    data: { webhookEventsDeleted: webhooks.count, operationalEventsDeleted: ops.count },
  });
}
