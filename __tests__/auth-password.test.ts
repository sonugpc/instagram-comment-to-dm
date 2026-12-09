import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma, mockEnsureWorkspaceForUser, mockSendPasswordResetEmail } =
  vi.hoisted(() => ({
    mockPrisma: {
      user: {
        findFirst: vi.fn(),
        findUnique: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      passwordResetToken: {
        findUnique: vi.fn(),
        deleteMany: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
      },
      $transaction: vi.fn(),
    },
    mockEnsureWorkspaceForUser: vi.fn(),
    mockSendPasswordResetEmail: vi.fn(),
  }));

vi.mock("@/lib/db/client", () => ({
  prisma: mockPrisma,
}));

vi.mock("@/lib/workspace", () => ({
  ensureWorkspaceForUser: mockEnsureWorkspaceForUser,
}));

vi.mock("@/lib/email", () => ({
  buildPasswordResetUrl: (token: string) =>
    `http://localhost:3000/reset-password?token=${encodeURIComponent(token)}`,
  sendPasswordResetEmail: mockSendPasswordResetEmail,
}));

import {
  generatePasswordResetToken,
  hashPassword,
  hashPasswordResetToken,
  verifyPassword,
} from "../lib/password";
import { POST as registerPost } from "../app/api/auth/register/route";
import { POST as forgotPasswordPost } from "../app/api/auth/forgot-password/route";
import { POST as resetPasswordPost } from "../app/api/auth/reset-password/route";

beforeEach(() => {
  vi.clearAllMocks();
  mockPrisma.$transaction.mockImplementation(async (ops: Promise<unknown>[]) =>
    Promise.all(ops)
  );
});

describe("password utilities", () => {
  it("hashes and verifies a password", async () => {
    const hash = await hashPassword("supersecret123");
    expect(hash.startsWith("scrypt:")).toBe(true);
    await expect(verifyPassword("supersecret123", hash)).resolves.toBe(true);
    await expect(verifyPassword("wrongpassword", hash)).resolves.toBe(false);
    await expect(verifyPassword("supersecret123", "invalid")).resolves.toBe(
      false
    );
  });

  it("hashes reset tokens deterministically", () => {
    const { rawToken, tokenHash } = generatePasswordResetToken();
    expect(rawToken.length).toBeGreaterThan(20);
    expect(hashPasswordResetToken(rawToken)).toBe(tokenHash);
  });
});

describe("POST /api/auth/register", () => {
  it("rejects duplicate username", async () => {
    mockPrisma.user.findFirst.mockResolvedValue({
      username: "sonu",
      email: "other@example.com",
    });

    const res = await registerPost(
      new Request("http://localhost:3000/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "Sonu",
          email: "sonu@example.com",
          password: "password123",
        }),
      })
    );

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toContain("username");
  });

  it("creates user with hashed password and workspace", async () => {
    mockPrisma.user.findFirst.mockResolvedValue(null);
    mockPrisma.user.create.mockResolvedValue({
      id: "user_1",
      username: "sonu",
      email: "sonu@example.com",
    });

    const res = await registerPost(
      new Request("http://localhost:3000/api/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "Sonu",
          email: "Sonu@Example.com",
          password: "password123",
        }),
      })
    );

    expect(res.status).toBe(201);
    expect(mockPrisma.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          username: "sonu",
          email: "sonu@example.com",
          passwordHash: expect.stringMatching(/^scrypt:/),
        }),
      })
    );
    expect(mockEnsureWorkspaceForUser).toHaveBeenCalledWith(
      "user_1",
      "sonu@example.com"
    );
  });
});

describe("POST /api/auth/forgot-password", () => {
  it("returns generic success without sending email when user does not exist", async () => {
    mockPrisma.user.findUnique.mockResolvedValue(null);

    const res = await forgotPasswordPost(
      new Request("http://localhost:3000/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "nobody@example.com" }),
      })
    );

    expect(res.status).toBe(200);
    expect(mockSendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it("creates reset token and sends reset email for existing user", async () => {
    mockPrisma.user.findUnique.mockResolvedValue({
      id: "user_1",
      email: "sonu@example.com",
    });
    mockPrisma.passwordResetToken.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.passwordResetToken.create.mockResolvedValue({ id: "prt_1" });

    const res = await forgotPasswordPost(
      new Request("http://localhost:3000/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "sonu@example.com" }),
      })
    );

    expect(res.status).toBe(200);
    expect(mockPrisma.passwordResetToken.create).toHaveBeenCalledTimes(1);
    expect(mockSendPasswordResetEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "sonu@example.com",
        resetUrl: expect.stringContaining("/reset-password?token="),
      })
    );
  });
});

describe("POST /api/auth/reset-password", () => {
  it("rejects expired or used tokens", async () => {
    mockPrisma.passwordResetToken.findUnique.mockResolvedValue({
      id: "prt_1",
      userId: "user_1",
      expiresAt: new Date(Date.now() - 1000),
      usedAt: null,
    });

    const res = await resetPasswordPost(
      new Request("http://localhost:3000/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: "some-token",
          password: "newpassword123",
        }),
      })
    );

    expect(res.status).toBe(400);
    expect(mockPrisma.user.update).not.toHaveBeenCalled();
  });

  it("updates user password and marks token used for valid token", async () => {
    const { rawToken, tokenHash } = generatePasswordResetToken();
    mockPrisma.passwordResetToken.findUnique.mockResolvedValue({
      id: "prt_1",
      userId: "user_1",
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
    });
    mockPrisma.user.update.mockResolvedValue({ id: "user_1" });
    mockPrisma.passwordResetToken.update.mockResolvedValue({ id: "prt_1" });

    const res = await resetPasswordPost(
      new Request("http://localhost:3000/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: rawToken,
          password: "newpassword123",
        }),
      })
    );

    expect(res.status).toBe(200);
    expect(mockPrisma.passwordResetToken.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tokenHash } })
    );
    expect(mockPrisma.user.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "user_1" },
        data: { passwordHash: expect.stringMatching(/^scrypt:/) },
      })
    );
    expect(mockPrisma.passwordResetToken.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "prt_1" },
        data: { usedAt: expect.any(Date) },
      })
    );
  });
});
