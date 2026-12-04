-- P3-05: the offers feed's order and keyset pages, newest start first (0067_p3_05_offers_feed).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "offers_live_starts_idx" ON "offers" USING btree ("starts_at" DESC NULLS LAST,"id" DESC NULLS LAST) WHERE "offers"."status" = 'live';
