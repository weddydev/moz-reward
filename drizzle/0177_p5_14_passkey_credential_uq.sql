-- P5-14 (follow-up 394): one passkey credential belongs to one account. The app refuses a credential it can already see
-- (src/server/auth/passkey-registration.ts); two registrations at the same moment passed that check and both were
-- stored. The unique index is built by drizzle/concurrent/0177_passkeys_credential_id_uq.sql, outside a transaction;
-- nothing changes here. Count duplicates before the release, as
-- postgres (moz_owner sees no row through RLS and answers a false 0):
--   SELECT count(*) FROM (SELECT 1 FROM passkeys GROUP BY credential_id HAVING count(*) > 1) d;
-- Not 0 → the build fails and the release stops before any replica is switched; the release still running is unharmed.
-- The plain index passkeys_credential_id_idx stays (it serves sign-in if the build ever fails); dropping it is a follow-up.
-- contract: none needed (the release still running never stores a second one on purpose).
SELECT 1;
