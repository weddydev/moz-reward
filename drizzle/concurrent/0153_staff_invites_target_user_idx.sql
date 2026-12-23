CREATE INDEX CONCURRENTLY IF NOT EXISTS "staff_invites_target_user_idx" ON "staff_invites" USING btree ("target_user_id");
