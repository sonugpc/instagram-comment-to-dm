import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db/client";
import { buildPasswordResetUrl, sendPasswordResetEmail } from "@/lib/email";
import { generatePasswordResetToken, normalizeEmail } from "@/lib/password";

const forgotPasswordSchema = z.object({
  email: z.string().trim().email("Enter a valid email address."),
});

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => null);
    const parsed = forgotPasswordSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Enter a valid email address." },
        { status: 400 }
      );
    }

    const email = normalizeEmail(parsed.data.email);
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true },
    });

    if (user?.email) {
      const { rawToken, tokenHash } = generatePasswordResetToken();
      const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);

      await prisma.$transaction([
        prisma.passwordResetToken.deleteMany({
          where: { userId: user.id, usedAt: null },
        }),
        prisma.passwordResetToken.create({
          data: {
            userId: user.id,
            tokenHash,
            expiresAt,
          },
        }),
      ]);

      const resetUrl = buildPasswordResetUrl(rawToken);
      await sendPasswordResetEmail({ to: user.email, resetUrl });
    }

    return NextResponse.json({
      success: true,
      message:
        "If an account with that email exists, we sent a password reset link.",
    });
  } catch (error) {
    console.error("[Auth][ForgotPassword] Error:", error);
    return NextResponse.json(
      { error: "Could not send password reset email. Please try again." },
      { status: 500 }
    );
  }
}
