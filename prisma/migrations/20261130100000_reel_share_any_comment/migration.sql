-- CreateEnum
CREATE TYPE "AutomationTrigger" AS ENUM ('COMMENT', 'REEL_SHARE');

-- AlterEnum
ALTER TYPE "DmStatus" ADD VALUE IF NOT EXISTS 'REPLIED_ONLY';

-- AlterTable
ALTER TABLE "Automation"
  ADD COLUMN "triggerType" "AutomationTrigger" NOT NULL DEFAULT 'COMMENT',
  ADD COLUMN "allPosts" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "matchAllComments" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "dmEnabled" BOOLEAN NOT NULL DEFAULT true;

-- CreateIndex
CREATE INDEX "Automation_instagramAccountId_isActive_triggerType_idx"
  ON "Automation"("instagramAccountId", "isActive", "triggerType");

-- Webhook retention queries
CREATE INDEX IF NOT EXISTS "WebhookEvent_createdAt_idx" ON "WebhookEvent"("createdAt");
