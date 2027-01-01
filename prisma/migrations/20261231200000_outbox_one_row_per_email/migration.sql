-- Um evento passa a ser um único e-mail. Um evento antigo de formulário carregava dois
-- destinatários e o worker novo não sabe enviá-lo: a migração para aqui, sem apagar nada.
DO $$
DECLARE
  leftover INTEGER;
BEGIN
  SELECT count(*) INTO leftover
  FROM "outbox_events"
  WHERE "type" = 'FormSubmissionCreated'
     OR cardinality("pending_recipients") > 0
     OR cardinality("permanent_recipient_keys") > 0;

  IF leftover > 0 THEN
    RAISE EXCEPTION
      'outbox_events ainda tem % evento(s) no formato antigo (dois destinatários por linha). Deixe o worker da versão anterior enviá-los, ou trate os FAILED com outbox:triage, e rode a migração de novo.',
      leftover;
  END IF;
END $$;

-- AlterTable
ALTER TABLE "outbox_events"
  DROP COLUMN "pending_recipients",
  DROP COLUMN "permanent_recipient_keys";

-- CreateTable
CREATE TABLE "maintenance_runs" (
  "phase" TEXT NOT NULL,
  "last_completed_at" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "maintenance_runs_pkey" PRIMARY KEY ("phase")
);
