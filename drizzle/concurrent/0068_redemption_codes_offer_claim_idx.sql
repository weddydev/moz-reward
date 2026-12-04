-- P3-06: the claim foreign key's index.
CREATE INDEX CONCURRENTLY IF NOT EXISTS "redemption_codes_offer_claim_idx" ON "redemption_codes" USING btree ("offer_claim_id");
