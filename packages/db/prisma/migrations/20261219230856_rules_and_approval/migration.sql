-- CreateEnum
CREATE TYPE "SendMode" AS ENUM ('auto', 'approval');

-- CreateEnum
CREATE TYPE "Approval" AS ENUM ('pending', 'approved', 'rejected');

-- AlterTable
ALTER TABLE "Followup" ADD COLUMN     "approval" "Approval" NOT NULL DEFAULT 'approved',
ADD COLUMN     "approvedAt" TIMESTAMP(3),
ADD COLUMN     "originalText" TEXT;

-- AlterTable
ALTER TABLE "Sandbox" ADD COLUMN     "scoringRules" JSONB,
ADD COLUMN     "sendMode" "SendMode" NOT NULL DEFAULT 'approval',
ADD COLUMN     "writingRules" JSONB;
