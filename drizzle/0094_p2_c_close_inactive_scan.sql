-- P2-C close fix batch, code review M4 (P2-13): the inactive-account scan restarted from the first user id every run;
-- with the 10-minute budget later accounts might never be reached, and it walked every user daily.
-- * job_cursors: where the scan stopped (src/server/repos/retention.ts); the next run carries on from there.
-- * users_inactive_scan_idx (coalesce(last_sign_in_at, created_at), id) WHERE not flagged and not erased: the scan
--   walks only stale accounts. Built concurrently in drizzle/concurrent/0093_users_inactive_scan_idx.sql (an
--   existing table).
-- contract: none needed (a new table and its grants).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "job_cursors" (
	"name" text PRIMARY KEY NOT NULL,
	"after_at" timestamp with time zone,
	"after_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);--> statement-breakpoint
-- job_cursors: the worker's own bookkeeping. Nobody else reads or writes it; RLS forced with the worker's policy.
REVOKE ALL ON job_cursors FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE DELETE, TRUNCATE, REFERENCES, TRIGGER ON job_cursors FROM moz_worker;--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE ON job_cursors TO moz_worker;--> statement-breakpoint
ALTER TABLE job_cursors ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE job_cursors FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY job_cursors_worker ON job_cursors AS PERMISSIVE FOR ALL TO moz_worker
  USING (true) WITH CHECK (true);--> statement-breakpoint
