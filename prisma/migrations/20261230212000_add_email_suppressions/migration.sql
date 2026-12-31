-- CreateTable
CREATE TABLE "email_suppressions" (
  "id" SERIAL NOT NULL,
  "email" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "source_event_id" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "email_suppressions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "email_suppressions_email_key" ON "email_suppressions"("email");
