-- P2-05: index for shops_cover_upload_fk (0044_p2_05_uploads).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "shops_cover_upload_idx" ON "shops" USING btree ("cover_upload_id") WHERE "shops"."cover_upload_id" IS NOT NULL;
