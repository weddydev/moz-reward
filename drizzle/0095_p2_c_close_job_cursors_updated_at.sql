-- P2-C close: job_cursors (0093) has an updated_at column but no set_updated_at trigger; every table with the column
-- gets one (P0-03, tests/integration/db-foundation.test.ts), so a raw UPDATE still moves updated_at forward.
-- contract: none needed (a trigger on a new, worker-only table).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TRIGGER job_cursors_set_updated_at BEFORE UPDATE ON job_cursors
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
