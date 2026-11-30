-- P2-05 (C-96): one photo, one receipt; also the index for receipts_photo_upload_fk (0044_p2_05_uploads).
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "receipts_photo_upload_uq" ON "receipts" USING btree ("photo_upload_id") WHERE "receipts"."photo_upload_id" IS NOT NULL;
