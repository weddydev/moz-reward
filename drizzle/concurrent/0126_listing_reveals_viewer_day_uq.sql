CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "listing_reveals_viewer_day_uq" ON "listing_reveals" USING btree ("viewer_id","reveal_day","listing_id");
