import { redirect } from "next/navigation";
import AuthShell from "@/components/auth-shell";
import ForgotPasswordForm from "@/components/forgot-password-form";
import { auth } from "@/lib/auth";

export const metadata = {
  title: "Forgot Password - CampaignCue",
  description: "Request a password reset link for your CampaignCue account.",
};

export default async function ForgotPasswordPage() {
  const session = await auth();
  if (session?.user?.id) {
    redirect("/dashboard");
  }

  return (
    <AuthShell subtitle="Enter your account email and we'll send you a password reset link.">
      <ForgotPasswordForm />
    </AuthShell>
  );
}
