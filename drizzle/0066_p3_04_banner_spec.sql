-- P3-04 step C (DECISIONS 4 Dec "P3-04 step C"): a banner the builder rendered keeps its spec (template id, overlay
-- text, style, colour id) on its upload row, so the `images:offer-banner` job's payload is the upload id only
-- (ARCHITECTURE §6: outbox payloads carry ids) and the builder can reopen a banner. Written once, by the request
-- that issues the row (the 0044 guard already refuses any later web change to a column outside its list); the
-- worker reads it. Offer banners only, a JSON object of at most 4 KB. KI-201: `offer_banner` is new in 0065 (same
-- transaction on a fresh database), so the CHECK compares `purpose::text`, never the enum literal.
-- contract: one nullable column (metadata only) and a CHECK added NOT VALID then validated (no long exclusive lock;
-- every existing row is NULL); nothing dropped or rewritten.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "uploads" ADD COLUMN "render_spec" jsonb;--> statement-breakpoint
ALTER TABLE "uploads" ADD CONSTRAINT "uploads_render_spec" CHECK ("uploads"."render_spec" IS NULL OR ("uploads"."purpose"::text = 'offer_banner' AND jsonb_typeof("uploads"."render_spec") = 'object' AND pg_column_size("uploads"."render_spec") <= 4096)) NOT VALID;--> statement-breakpoint
ALTER TABLE "uploads" VALIDATE CONSTRAINT "uploads_render_spec";
