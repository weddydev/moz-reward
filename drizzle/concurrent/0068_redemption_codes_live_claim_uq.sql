-- P3-06: one live code per offer claim.
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "redemption_codes_live_claim_uq" ON "redemption_codes" USING btree ("offer_claim_id") WHERE "redemption_codes"."status" = 'live';
