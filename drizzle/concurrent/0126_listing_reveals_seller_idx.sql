CREATE INDEX CONCURRENTLY IF NOT EXISTS "listing_reveals_seller_idx" ON "listing_reveals" USING btree ("seller_id","created_at");
