/*
  Warnings:

  - Added the required column `channel` to the `Followup` table without a default value. This is not possible if the table is not empty.

*/
-- AlterTable
ALTER TABLE "Followup" ADD COLUMN     "channel" "Channel" NOT NULL,
ADD COLUMN     "recipient" TEXT;
