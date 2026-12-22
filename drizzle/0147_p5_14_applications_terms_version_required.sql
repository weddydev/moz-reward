-- P5-14 (CARRIED C-313): the web role can only add a shop application that names a known Shop Terms version. The
-- contract step of 0137 (expand, on main since 14 Dec): every release since then sends SHOP_TERMS_VERSION on each insert,
-- so the release still running while this one deploys (and the one a rollback returns to) passes the new rule.
-- * applications_public_insert: 0052's conditions, plus terms_version in the list of every version ever shipped
--   (CONSENT_VERSION_HISTORY["shop-terms"], src/lib/consent-versions.ts; tests/authz/registration.authz.test.ts keeps
--   the two equal). NULL, or a column left out, is not in the list, so it is refused (42501).
-- * A new Shop Terms wording: the same release appends the version to the registry and, in its migration, ALTERs this
--   policy with the new list, keeping the earlier versions. Migrations run before any replica switches, so the old
--   release's inserts (earlier version) and the new one's both pass. Which version is today's stays the service's rule.
-- * Existing rows are not read or changed: an INSERT policy never applies to the UPDATE that stamps, approves or
--   rejects an application from before versions (terms_version NULL, shown as "v0"). No version is backfilled: nobody
--   agreed to one on those rows. That is why this is a policy and not a CHECK, which would apply to every UPDATE.
-- * The length CHECK of 0137 is validated: it passes NULL (every row from before the column) and has been enforced on
--   every write since the column exists, so no row can fail it.
-- contract: none needed by the linter (a narrower insert policy that every release since 0137 meets, one validation; no data change).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER POLICY applications_public_insert ON applications
  WITH CHECK ((SELECT app_scope()) = 'public' AND status = 'pending' AND confirmation_sent_at IS NULL
    AND terms_version IN ('2026-12-13'));--> statement-breakpoint
ALTER TABLE "applications" VALIDATE CONSTRAINT "applications_terms_version_length";
