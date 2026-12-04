-- P3-06: one live reward code per member (replaces redemption_codes_live_member_uq; claim codes are apart).
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS "redemption_codes_live_reward_member_uq" ON "redemption_codes" USING btree ("membership_id") WHERE "redemption_codes"."status" = 'live' AND "redemption_codes"."reward_id" IS NOT NULL;
