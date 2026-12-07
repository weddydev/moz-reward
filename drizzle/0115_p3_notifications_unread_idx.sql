-- P3-C close L7 (FOLLOWUPS [P3-14]): the bell, nav and inbox chips count the caller's unread notices per type on every
-- page render. A partial index on (user_id, type) WHERE read_at IS NULL keeps that an index-only read of the unread
-- rows (counts stay exact; the UI caps them at "99+"). Created on the partitioned parent, so every partition gets it.
SET lock_timeout = '5s';--> statement-breakpoint
-- partitioned-index: notifications — Postgres refuses CREATE INDEX CONCURRENTLY on a partitioned table; the table is small before launch (as audit_logs, DECISIONS "P2-15 audit log").
CREATE INDEX "notifications_user_unread_idx" ON "notifications" USING btree ("user_id","type") WHERE "notifications"."read_at" IS NULL;