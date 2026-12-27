-- Same column as the unique index users_token_key, which already serves the lookup.
-- DropIndex
DROP INDEX "idx_user_token";

-- The daily cleanup of old login records looks them up by date alone.
-- CreateIndex
CREATE INDEX "idx_auth_audit_created_at" ON "authentication_audit"("created_at");
