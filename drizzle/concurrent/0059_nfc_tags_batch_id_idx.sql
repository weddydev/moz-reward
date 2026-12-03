CREATE INDEX CONCURRENTLY IF NOT EXISTS "nfc_tags_batch_id_idx" ON "nfc_tags" USING btree ("batch_id");
