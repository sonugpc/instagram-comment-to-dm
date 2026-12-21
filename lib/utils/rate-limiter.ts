/**
 * Rate Limiter
 *
 * Postgres-backed hourly rate limiter for Instagram DM sending.
 * Enforces a cap of 190 DMs per hour per Instagram account using DmLog rows.
 *
 * Trade-off: Counts sent/welcome DMs in Postgres rather than an atomic Redis
 * counter, which assumes low-to-moderate single-account concurrency.
 * See docs/redis-removal-tradeoffs.md.
 */

import { prisma } from "@/lib/db/client";

export const RATE_LIMIT_MAX = 190; // DMs per hour
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 hour

export interface RateLimitResult {
  allowed: boolean;
  currentCount: number;
  remainingDMs: number;
  shouldRequeue: boolean;
  requeueDelayMs: number;
  shouldSkip: boolean;
  reserved: boolean;
}

/**
 * Count DMs sent by an Instagram account in the trailing 1-hour window.
 * Accepts either the Meta `instagramId` or the internal `InstagramAccount.id`.
 */
export async function getCurrentDMCount(
  instagramAccountId: string
): Promise<number> {
  const windowStart = new Date(Date.now() - RATE_LIMIT_WINDOW_MS);

  return prisma.dmLog.count({
    where: {
      instagramAccount: {
        OR: [
          { instagramId: instagramAccountId },
          { id: instagramAccountId },
        ],
      },
      status: { in: ["SENT", "WELCOME_SENT"] },
      dmSentAt: { gte: windowStart },
    },
  });
}

/**
 * Check if an Instagram account is within its hourly DM rate limit.
 */
export async function checkRateLimit(
  instagramAccountId: string
): Promise<RateLimitResult> {
  const count = await getCurrentDMCount(instagramAccountId);

  if (count >= RATE_LIMIT_MAX) {
    return {
      allowed: false,
      currentCount: count,
      remainingDMs: 0,
      shouldRequeue: false,
      requeueDelayMs: 0,
      shouldSkip: true,
      reserved: false,
    };
  }

  return {
    allowed: true,
    currentCount: count,
    remainingDMs: RATE_LIMIT_MAX - count,
    shouldRequeue: false,
    requeueDelayMs: 0,
    shouldSkip: false,
    reserved: false,
  };
}

/**
 * Check hourly DM capacity before sending.
 * Without Redis, capacity is tracked by querying recent SENT/WELCOME_SENT
 * rows in `DmLog`, so `reserved` reflects a soft check rather than a lock.
 */
export async function reserveDMSlot(
  instagramAccountId: string
): Promise<RateLimitResult> {
  const result = await checkRateLimit(instagramAccountId);
  if (!result.allowed) {
    return result;
  }

  return {
    ...result,
    currentCount: result.currentCount + 1,
    remainingDMs: Math.max(0, result.remainingDMs - 1),
    reserved: true,
  };
}

/**
 * Backwards-compatible helper returning the updated hourly count estimate.
 */
export async function incrementDMCounter(
  instagramAccountId: string
): Promise<number> {
  const result = await reserveDMSlot(instagramAccountId);
  return result.currentCount;
}
