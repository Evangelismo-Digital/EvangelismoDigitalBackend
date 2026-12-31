-- AlterTable
ALTER TABLE "outbox_events"
  ADD COLUMN "dispatch_version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "next_attempt_at" TIMESTAMP(3),
  ADD COLUMN "failed_at" TIMESTAMP(3),
  ADD COLUMN "last_error_code" TEXT,
  ADD COLUMN "permanent_recipient_keys" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Backfill failed_at for any pre-existing FAILED rows so retention purge works cleanly
UPDATE "outbox_events"
SET "failed_at" = "ocurred_at"
WHERE "status" = 'FAILED' AND "failed_at" IS NULL;

-- CreateIndex
CREATE INDEX "outbox_events_status_next_attempt_at_id_idx" ON "outbox_events"("status", "next_attempt_at", "id");

-- CreateIndex
CREATE INDEX "outbox_events_status_failed_at_id_idx" ON "outbox_events"("status", "failed_at", "id");

-- CreateTable
CREATE TABLE "mail_channel_control" (
  "channel" TEXT NOT NULL,
  "paused_until" TIMESTAMP(3),
  "pause_reason" TEXT,
  "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "mail_channel_control_pkey" PRIMARY KEY ("channel")
);
