-- One HubSpot Deal per distinct request: which Deal a contact is on, and which Deal was last sent.
ALTER TABLE "Contact" ADD COLUMN "crmDealKey" TEXT,
ADD COLUMN "dealSeq" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "dealTouchedAt" TIMESTAMP(3);
