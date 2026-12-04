-- P3-05: offers search, an escaped ILIKE '%…%' on the title (0067_p3_05_offers_feed).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "offers_title_trgm_idx" ON "offers" USING gin ("title" gin_trgm_ops);
