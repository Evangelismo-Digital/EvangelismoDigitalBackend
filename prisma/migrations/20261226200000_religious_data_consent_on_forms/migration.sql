-- AlterTable
ALTER TABLE "form_submissions" ADD COLUMN     "religious_data_consent" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "religious_data_consent_at" TIMESTAMP(3),
ADD COLUMN     "religious_data_consent_text_version" TEXT;
