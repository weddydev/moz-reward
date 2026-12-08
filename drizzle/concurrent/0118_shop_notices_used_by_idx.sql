CREATE INDEX CONCURRENTLY IF NOT EXISTS "shop_notices_used_by_idx" ON "shop_notices" USING btree ("used_by");
