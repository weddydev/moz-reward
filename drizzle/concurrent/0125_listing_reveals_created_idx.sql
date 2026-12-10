CREATE INDEX CONCURRENTLY IF NOT EXISTS "listing_reveals_created_idx" ON "listing_reveals" USING btree ("created_at");
