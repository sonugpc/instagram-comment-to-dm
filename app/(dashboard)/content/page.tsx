import { redirect } from "next/navigation";
import { InstagramContent } from "@/components/instagram-content";
import { prisma } from "@/lib/db/client";
import { canManageWorkspace, getCurrentWorkspaceContext } from "@/lib/workspace-access";

export default async function ContentPage() {
  const context = await getCurrentWorkspaceContext();
  if (!context) redirect("/login");

  const accounts = await prisma.instagramAccount.findMany({
    where: { workspaceId: context.workspaceId },
    orderBy: { connectedAt: "desc" },
    select: { id: true, username: true },
  });

  return <InstagramContent accounts={accounts} canPublish={canManageWorkspace(context.role)} userId={context.userId} />;
}
