-- P4-08 step C: fraud_flags_resolved_by_idx on the existing fraud_flags (migration 0126; plan docs/plans/p4-08.md §3).
CREATE INDEX CONCURRENTLY IF NOT EXISTS "fraud_flags_resolved_by_idx" ON "fraud_flags" USING btree ("resolved_by");
