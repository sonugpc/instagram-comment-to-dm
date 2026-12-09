import { getBaseUrl } from "@/lib/env";
import { createLogger } from "@/lib/logger";

const log = createLogger("Email");

export interface SendPasswordResetEmailParams {
  to: string;
  resetUrl: string;
}

export function buildPasswordResetUrl(rawToken: string): string {
  const baseUrl = getBaseUrl().replace(/\/$/, "");
  return `${baseUrl}/reset-password?token=${encodeURIComponent(rawToken)}`;
}

export async function sendPasswordResetEmail({
  to,
  resetUrl,
}: SendPasswordResetEmailParams): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM ?? "CampaignCue <login@example.com>";

  if (!apiKey || apiKey === "missing-resend-api-key" || apiKey === "re_...") {
    if (process.env.NODE_ENV !== "production") {
      log.warn(
        "RESEND_API_KEY is not configured; skipping email send in non-production",
        { to }
      );
      return;
    }
    throw new Error("RESEND_API_KEY is required to send password reset emails");
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [to],
      subject: "Reset your CampaignCue password",
      html: `
        <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #111827;">
          <h2 style="margin: 0 0 12px; font-size: 20px;">Reset your password</h2>
          <p style="margin: 0 0 20px; font-size: 14px; line-height: 1.6; color: #4b5563;">
            We received a request to reset the password for your CampaignCue account. Click the button below to choose a new password. This link expires in 1 hour.
          </p>
          <p style="margin: 0 0 24px;">
            <a href="${resetUrl}" style="display: inline-block; background: #6366f1; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 14px; padding: 12px 20px; border-radius: 10px;">
              Reset password
            </a>
          </p>
          <p style="margin: 0; font-size: 12px; line-height: 1.5; color: #6b7280;">
            If you did not request a password reset, you can safely ignore this email.
          </p>
        </div>
      `,
      text: `Reset your CampaignCue password using this link (expires in 1 hour): ${resetUrl}`,
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Resend API error (${response.status}): ${body}`);
  }
}
