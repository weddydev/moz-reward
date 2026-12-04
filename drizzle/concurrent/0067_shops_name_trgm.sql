-- P3-05: offers search by shop name (0067_p3_05_offers_feed).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "shops_name_trgm_idx" ON "shops" USING gin ("name" gin_trgm_ops);
