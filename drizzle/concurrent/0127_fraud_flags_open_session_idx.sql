-- P4-08 step C: fraud_flags_open_session_idx on the existing fraud_flags (migration 0127; plan docs/plans/p4-08.md §3).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "fraud_flags_open_session_idx" ON "fraud_flags" USING btree (("details"->>'sessionId')) WHERE "fraud_flags"."status" = 'open';
