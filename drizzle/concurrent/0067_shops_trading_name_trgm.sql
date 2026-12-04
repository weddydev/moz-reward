-- P3-05: offers search by trading name (0067_p3_05_offers_feed).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "shops_trading_name_trgm_idx" ON "shops" USING gin ("trading_name" gin_trgm_ops);
