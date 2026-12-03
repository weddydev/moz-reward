CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "nfc_tags_public_id_uq" ON "nfc_tags" USING btree ("public_id");
