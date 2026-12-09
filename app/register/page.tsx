import { redirect } from "next/navigation";
import AuthShell from "@/components/auth-shell";
import RegisterForm from "@/components/register-form";
import { auth } from "@/lib/auth";
import { getCampaignTemplate } from "@/lib/templates/campaign-templates";

export const metadata = {
  title: "Create Account - CampaignCue",
  description: "Create a CampaignCue account with a username and password.",
};

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{
    callbackUrl?: string;
    template?: string;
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

  const loginQuery = new URLSearchParams();
  if (params.callbackUrl) loginQuery.set("callbackUrl", params.callbackUrl);
  if (params.template) loginQuery.set("template", params.template);
  const loginHref = loginQuery.toString()
    ? `/login?${loginQuery.toString()}`
    : "/login";

  return (
    <AuthShell
      subtitle={
        selectedTemplate
          ? `Create an account to use the ${selectedTemplate.title} template.`
          : "Create your account, then connect your Instagram professional account."
      }
    >
      <RegisterForm callbackUrl={callbackUrl} loginHref={loginHref} />
    </AuthShell>
  );
}
