-- IC-4 step A (docs/plans/countries.md): the Shop Terms have a new wording, 2026-12-29 (a section per country, the paid
-- label "Featured · Ad", the ICO fee for UK shops only). As 0147 describes: the same release appends the version to
-- CONSENT_VERSION_HISTORY["shop-terms"] (src/lib/consent-versions.ts) and widens applications_public_insert here.
-- * 2026-12-13 stays in the list, so the release still running while this one deploys (and the one a rollback returns to)
--   keeps taking applications. Which version is today's stays the service's rule (src/server/services/registration.ts).
-- * The other conditions are 0147's, word for word. NULL, or a column left out, is still refused (42501).
-- Expand only: one more value allowed, no table, column or row changes.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER POLICY applications_public_insert ON applications
  WITH CHECK ((SELECT app_scope()) = 'public' AND status = 'pending' AND confirmation_sent_at IS NULL
    AND terms_version IN ('2026-12-13', '2026-12-29'));
