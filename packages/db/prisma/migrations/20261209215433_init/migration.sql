-- CreateEnum
CREATE TYPE "Channel" AS ENUM ('form', 'whatsapp', 'email');

-- CreateEnum
CREATE TYPE "Tier" AS ENUM ('hot', 'warm', 'cold', 'spam');

-- CreateEnum
CREATE TYPE "MessageStatus" AS ENUM ('queued', 'processing', 'done', 'failed');

-- CreateEnum
CREATE TYPE "StepName" AS ENUM ('extract', 'dedupe', 'crm', 'sheet', 'notify', 'schedule');

-- CreateEnum
CREATE TYPE "StepState" AS ENUM ('pending', 'running', 'done', 'skipped', 'failed');

-- CreateEnum
CREATE TYPE "OutboxKind" AS ENUM ('crm', 'sheet', 'slack', 'followup');

-- CreateEnum
CREATE TYPE "OutboxState" AS ENUM ('queued', 'sending', 'sent', 'failed');

-- CreateEnum
CREATE TYPE "FollowupState" AS ENUM ('scheduled', 'sent', 'stopped');

-- CreateEnum
CREATE TYPE "CrmMode" AS ENUM ('mock', 'mirror', 'hubspot');

-- CreateTable
CREATE TABLE "Tenant" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "scoringRules" TEXT NOT NULL,
    "defaultRegion" TEXT NOT NULL DEFAULT 'US',
    "slackChannel" TEXT NOT NULL DEFAULT '#lead-router-demo',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Tenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Sandbox" (
    "id" TEXT NOT NULL,
    "tenantId" UUID NOT NULL,
    "clockOffsetMs" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Sandbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InboundMessage" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "sandboxId" TEXT NOT NULL DEFAULT '',
    "channel" "Channel" NOT NULL,
    "externalId" TEXT NOT NULL,
    "fromName" TEXT,
    "fromEmail" TEXT,
    "fromPhone" TEXT,
    "body" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "status" "MessageStatus" NOT NULL DEFAULT 'queued',
    "traceparent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InboundMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Contact" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "sandboxId" TEXT NOT NULL DEFAULT '',
    "key" TEXT NOT NULL,
    "emailNorm" TEXT,
    "phoneE164" TEXT,
    "nameNorm" TEXT,
    "companyNorm" TEXT,
    "name" TEXT,
    "company" TEXT,
    "crmId" TEXT,
    "crmDealId" TEXT,
    "repliedAt" TIMESTAMP(3),
    "lastInboundAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Contact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Lead" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "sandboxId" TEXT NOT NULL DEFAULT '',
    "messageId" UUID NOT NULL,
    "contactId" UUID,
    "extracted" JSONB,
    "score" INTEGER,
    "tier" "Tier",
    "reason" TEXT,
    "suggestedReply" TEXT,
    "model" TEXT,
    "merged" BOOLEAN NOT NULL DEFAULT false,
    "mergedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "Lead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadStep" (
    "leadId" UUID NOT NULL,
    "step" "StepName" NOT NULL,
    "state" "StepState" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3),
    "doneAt" TIMESTAMP(3),
    "detail" JSONB,

    CONSTRAINT "LeadStep_pkey" PRIMARY KEY ("leadId","step")
);

-- CreateTable
CREATE TABLE "Outbox" (
    "idempotencyKey" TEXT NOT NULL,
    "tenantId" UUID NOT NULL,
    "sandboxId" TEXT NOT NULL DEFAULT '',
    "kind" "OutboxKind" NOT NULL,
    "state" "OutboxState" NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "payload" JSONB NOT NULL,
    "providerId" TEXT,
    "lastError" TEXT,
    "sendingSince" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Outbox_pkey" PRIMARY KEY ("idempotencyKey")
);

-- CreateTable
CREATE TABLE "Followup" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "sandboxId" TEXT NOT NULL DEFAULT '',
    "contactId" UUID NOT NULL,
    "n" INTEGER NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "state" "FollowupState" NOT NULL DEFAULT 'scheduled',
    "text" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3),
    "stoppedReason" TEXT,

    CONSTRAINT "Followup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeadLetter" (
    "id" UUID NOT NULL,
    "jobName" TEXT NOT NULL,
    "dedupeId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "error" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL,
    "failedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "replayedAt" TIMESTAMP(3),

    CONSTRAINT "DeadLetter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CrmMirror" (
    "tenantId" UUID NOT NULL,
    "sandboxId" TEXT NOT NULL,
    "objectType" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "properties" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CrmMirror_pkey" PRIMARY KEY ("tenantId","sandboxId","objectType","key")
);

-- CreateTable
CREATE TABLE "KeyValue" (
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KeyValue_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "Tenant_slug_key" ON "Tenant"("slug");

-- CreateIndex
CREATE INDEX "Sandbox_createdAt_idx" ON "Sandbox"("createdAt");

-- CreateIndex
CREATE INDEX "InboundMessage_status_createdAt_idx" ON "InboundMessage"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "InboundMessage_tenantId_sandboxId_channel_externalId_key" ON "InboundMessage"("tenantId", "sandboxId", "channel", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "Contact_tenantId_sandboxId_key_key" ON "Contact"("tenantId", "sandboxId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "Contact_tenantId_sandboxId_emailNorm_key" ON "Contact"("tenantId", "sandboxId", "emailNorm");

-- CreateIndex
CREATE UNIQUE INDEX "Contact_tenantId_sandboxId_phoneE164_key" ON "Contact"("tenantId", "sandboxId", "phoneE164");

-- CreateIndex
CREATE UNIQUE INDEX "Lead_messageId_key" ON "Lead"("messageId");

-- CreateIndex
CREATE INDEX "Lead_tenantId_sandboxId_createdAt_idx" ON "Lead"("tenantId", "sandboxId", "createdAt");

-- CreateIndex
CREATE INDEX "Outbox_kind_state_createdAt_idx" ON "Outbox"("kind", "state", "createdAt");

-- CreateIndex
CREATE INDEX "Followup_state_dueAt_idx" ON "Followup"("state", "dueAt");

-- CreateIndex
CREATE UNIQUE INDEX "Followup_contactId_n_key" ON "Followup"("contactId", "n");

-- CreateIndex
CREATE INDEX "DeadLetter_replayedAt_failedAt_idx" ON "DeadLetter"("replayedAt", "failedAt");

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "InboundMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadStep" ADD CONSTRAINT "LeadStep_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Followup" ADD CONSTRAINT "Followup_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
