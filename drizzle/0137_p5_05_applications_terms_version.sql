-- P5-05 (C-132): each shop application records which Shop Terms version was agreed, beside terms_accepted_at
-- (`SHOP_TERMS_VERSION`, src/lib/consent-versions.ts, from the legal content registry; the service sets it on every
-- new row). The column is nullable: rows from before versions keep NULL and read as "v0". The length CHECK (1–32
-- characters, the other consent version columns' rule) passes NULL, so an old row can still be stamped, approved or
-- rejected; it is added NOT VALID (the locking rule for an existing table; every existing row is NULL, so it holds)
-- and needs no later VALIDATE. The web role may insert the column (as the form's other columns, 0052).
-- Expand only (ENGINEERING §6: old code keeps working during a deploy): requiring the version in the public insert
-- policy would refuse the running release's /join inserts, so that narrowing waits for a later release (DECISIONS
-- 13 Dec "P5-05 step C").
-- contract: none needed (a new nullable column, a new NOT VALID constraint that passes NULL, one more insertable column).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "terms_version" text;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_terms_version_length" CHECK (char_length("applications"."terms_version") BETWEEN 1 AND 32) NOT VALID;--> statement-breakpoint
GRANT INSERT (terms_version) ON applications TO moz_app;
