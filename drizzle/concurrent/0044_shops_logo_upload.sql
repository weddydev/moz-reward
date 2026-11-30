-- P2-05: index for shops_logo_upload_fk (0044_p2_05_uploads).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "shops_logo_upload_idx" ON "shops" USING btree ("logo_upload_id") WHERE "shops"."logo_upload_id" IS NOT NULL;
