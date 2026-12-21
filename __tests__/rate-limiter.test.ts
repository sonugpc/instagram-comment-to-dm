/**
 * Rate Limiter — Unit Tests
 *
 * Tests the 190 DMs/hour cap enforcement using Postgres DmLog counts.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockCount } = vi.hoisted(() => ({
  mockCount: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({
  prisma: {
    dmLog: {
      count: mockCount,
    },
  },
}));

import {
  checkRateLimit,
  incrementDMCounter,
  reserveDMSlot,
  RATE_LIMIT_MAX,
} from "../lib/utils/rate-limiter";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("checkRateLimit", () => {
  it("should allow when count is below limit", async () => {
    mockCount.mockResolvedValue(50);

    const result = await checkRateLimit("account_123");

    expect(result.allowed).toBe(true);
    expect(result.currentCount).toBe(50);
    expect(result.remainingDMs).toBe(RATE_LIMIT_MAX - 50);
    expect(result.shouldRequeue).toBe(false);
    expect(result.shouldSkip).toBe(false);
    expect(result.reserved).toBe(false);
  });

  it("should allow when no previous count exists", async () => {
    mockCount.mockResolvedValue(0);

    const result = await checkRateLimit("account_123");

    expect(result.allowed).toBe(true);
    expect(result.currentCount).toBe(0);
    expect(result.remainingDMs).toBe(RATE_LIMIT_MAX);
  });

  it("should skip when count reaches the limit", async () => {
    mockCount.mockResolvedValue(190);

    const result = await checkRateLimit("account_123");

    expect(result.allowed).toBe(false);
    expect(result.shouldRequeue).toBe(false);
    expect(result.shouldSkip).toBe(true);
  });
});

describe("reserveDMSlot", () => {
  it("should reserve a slot when below the hourly cap", async () => {
    mockCount.mockResolvedValue(50);

    const result = await reserveDMSlot("account_123");

    expect(mockCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          instagramAccount: {
            OR: [{ instagramId: "account_123" }, { id: "account_123" }],
          },
          status: { in: ["SENT", "WELCOME_SENT"] },
        }),
      })
    );
    expect(result.allowed).toBe(true);
    expect(result.reserved).toBe(true);
    expect(result.currentCount).toBe(51);
    expect(result.remainingDMs).toBe(139);
  });

  it("should skip when at the hourly cap", async () => {
    mockCount.mockResolvedValue(190);

    const result = await reserveDMSlot("account_123");

    expect(result.allowed).toBe(false);
    expect(result.reserved).toBe(false);
    expect(result.shouldRequeue).toBe(false);
    expect(result.shouldSkip).toBe(true);
  });
});

describe("incrementDMCounter", () => {
  it("should return the incremented hourly count estimate", async () => {
    mockCount.mockResolvedValue(50);

    const count = await incrementDMCounter("account_123");

    expect(mockCount).toHaveBeenCalled();
    expect(count).toBe(51);
  });
});
