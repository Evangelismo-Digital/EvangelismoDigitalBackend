-- AlterTable: add denomination, optional contact info, and source identity
ALTER TABLE "churches"
  ADD COLUMN "denomination" TEXT NOT NULL DEFAULT 'OTHER',
  ADD COLUMN "phone" TEXT,
  ADD COLUMN "email" TEXT,
  ADD COLUMN "website" TEXT,
  ADD COLUMN "source_url" TEXT,
  ADD COLUMN "source_id" TEXT;

-- Drop overly restrictive global uniqueness indexes that block national datasets
DROP INDEX IF EXISTS "churches_unique_lower_name_idx";
DROP INDEX IF EXISTS "churches_unique_rounded_coords_idx";

-- CreateIndex: idempotent external source identity (NULL source_id rows remain unrestricted for manual entries)
CREATE UNIQUE INDEX "churches_denomination_source_id_key" ON "churches"("denomination", "source_id");

-- CreateIndex: allow identically named churches in different cities/addresses while blocking exact duplicates
CREATE UNIQUE INDEX "churches_unique_lower_name_address_idx"
  ON "churches" ((lower(trim("name"))), (lower(trim("address"))));

-- CreateIndex: restore PostGIS GiST index for KNN queries
CREATE INDEX IF NOT EXISTS "churches_geog_gist_idx" ON "churches" USING GIST ("geog");
