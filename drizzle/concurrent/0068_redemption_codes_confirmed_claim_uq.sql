-- P3-06: an offer claim is confirmed once.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "redemption_codes_confirmed_claim_uq" ON "redemption_codes" USING btree ("offer_claim_id") WHERE "redemption_codes"."status" = 'confirmed';
