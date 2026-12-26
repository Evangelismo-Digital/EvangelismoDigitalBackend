-- CreateEnum
CREATE TYPE "MarketingConsentStatus" AS ENUM ('PENDING', 'PROCESSING', 'SUCCEEDED', 'DEAD', 'SUPERSEDED');

-- AlterTable
ALTER TABLE "form_submissions" ADD COLUMN     "marketing_opt_in" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "marketing_opt_in_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "marketing_consents" (
    "id" SERIAL NOT NULL,
    "public_id" TEXT NOT NULL,
    "form_submission_id" INTEGER NOT NULL,
    "email" TEXT NOT NULL,
    "first_name" TEXT,
    "last_name" TEXT,
    "list_id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "consent_text_version" TEXT NOT NULL,
    "consented_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "MarketingConsentStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease_until" TIMESTAMP(3),
    "last_reason" TEXT,
    "last_http_status" INTEGER,
    "finished_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "marketing_consents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_queue_control" (
    "id" TEXT NOT NULL,
    "paused_until" TIMESTAMP(3),
    "pause_reason" TEXT,
    "manually_paused_at" TIMESTAMP(3),
    "consecutive_failures" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "marketing_queue_control_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "constant_contact_credentials" (
    "id" TEXT NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "iv" TEXT NOT NULL,
    "auth_tag" TEXT NOT NULL,
    "access_ciphertext" TEXT,
    "access_iv" TEXT,
    "access_auth_tag" TEXT,
    "access_expires_at" TIMESTAMP(3),
    "renewed_at" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "constant_contact_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "marketing_consents_public_id_key" ON "marketing_consents"("public_id");

-- CreateIndex
CREATE INDEX "marketing_consents_status_next_attempt_at_idx" ON "marketing_consents"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "marketing_consents_status_finished_at_idx" ON "marketing_consents"("status", "finished_at");

-- CreateIndex
CREATE INDEX "marketing_consents_email_list_id_idx" ON "marketing_consents"("email", "list_id");

-- CreateIndex
CREATE INDEX "marketing_consents_form_submission_id_idx" ON "marketing_consents"("form_submission_id");

-- AddForeignKey
ALTER TABLE "marketing_consents" ADD CONSTRAINT "marketing_consents_form_submission_id_fkey" FOREIGN KEY ("form_submission_id") REFERENCES "form_submissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

