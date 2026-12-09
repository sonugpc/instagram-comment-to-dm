import { redirect } from "next/navigation";
import AuthShell from "@/components/auth-shell";
import LoginForm from "@/components/login-form";
import { auth } from "@/lib/auth";
import { getCampaignTemplate } from "@/lib/templates/campaign-templates";

export const metadata = {
  title: "Login - CampaignCue",
  description: "Sign in to manage Instagram comment-to-DM campaigns.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{
    callbackUrl?: string;
    template?: string;
    reset?: string;
  }>;
}) {
  const session = await auth();
  if (session?.user?.id) {
    redirect("/dashboard");
  }

  const params = await searchParams;
  const selectedTemplate = getCampaignTemplate(params.template);
  const templateCallbackUrl = selectedTemplate
    ? `/campaigns/new?template=${selectedTemplate.slug}`
    : null;
  const callbackUrl = params.callbackUrl ?? templateCallbackUrl ?? "/dashboard";

  const registerQuery = new URLSearchParams();
  if (params.callbackUrl) registerQuery.set("callbackUrl", params.callbackUrl);
  if (params.template) registerQuery.set("template", params.template);
  const registerHref = registerQuery.toString()
    ? `/register?${registerQuery.toString()}`
    : "/register";

  return (
    <AuthShell
      subtitle={
        selectedTemplate
          ? `Sign in to use the ${selectedTemplate.title} template.`
          : "Sign in with your username and password."
      }
    >
      {selectedTemplate && (
        <div className="mb-5 border border-cyan-200/20 bg-cyan-300/10 p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-cyan-100">
            Template selected
          </p>
          <p className="mt-2 text-sm font-semibold text-white">
            {selectedTemplate.title}
          </p>
        </div>
      )}

      <LoginForm
        callbackUrl={callbackUrl}
        registerHref={registerHref}
        resetSuccess={params.reset === "1"}
      />
    </AuthShell>
  );
}
