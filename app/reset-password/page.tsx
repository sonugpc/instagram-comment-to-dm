import { redirect } from "next/navigation";
import AuthShell from "@/components/auth-shell";
import ResetPasswordForm from "@/components/reset-password-form";
import { auth } from "@/lib/auth";

export const metadata = {
  title: "Reset Password - CampaignCue",
  description: "Set a new password for your CampaignCue account.",
};

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string }>;
}) {
  const session = await auth();
  if (session?.user?.id) {
    redirect("/dashboard");
  }

  const params = await searchParams;
  const token = params.token?.trim() ?? "";

  return (
    <AuthShell subtitle="Choose a new password for your CampaignCue account.">
      <ResetPasswordForm token={token} />
    </AuthShell>
  );
}
