CREATE INDEX CONCURRENTLY IF NOT EXISTS "point_requests_closed_decided_idx" ON "point_requests" USING btree ("decided_at") WHERE "point_requests"."status" IN ('rejected', 'expired', 'cancelled');
