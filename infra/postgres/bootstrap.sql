-- Staging/production Postgres bootstrap (P0-15, C-32; SECURITY §11). Idempotent: run as the superuser over the
-- Unix socket before the first migration and again after any change to this file. `moz-deploy bootstrap-db`
-- streams it on stdin after a header that sets the psql variables below (passwords never touch argv, a file
-- in the container, or the server log):
--   :app_password  :auth_password  :worker_password  (generated on the host, root-only)
--   :with_umami    on|off        :umami_password    (production only)
-- The migration owner's password is NOT set here: it lives only in GitHub secrets and the password manager
-- and reaches Postgres over stdin from the deploy job (`moz-deploy set-owner-password`).
\set ON_ERROR_STOP on
SET log_statement = 'none';
SET password_encryption = 'scram-sha-256';

-- 1. Roles. moz_owner runs the migrations: not a superuser, cannot bypass RLS, cannot create roles or databases.
SELECT 'CREATE ROLE moz_owner' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_owner') \gexec
ALTER ROLE moz_owner WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION;

SELECT 'CREATE ROLE moz_app' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_app') \gexec
ALTER ROLE moz_app WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION
  PASSWORD :'app_password';

SELECT 'CREATE ROLE moz_auth' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_auth') \gexec
ALTER ROLE moz_auth WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION
  PASSWORD :'auth_password';

-- Cross-shop sweeps (worker/CLI containers only).
SELECT 'CREATE ROLE moz_worker' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_worker') \gexec
ALTER ROLE moz_worker WITH LOGIN NOSUPERUSER BYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION
  PASSWORD :'worker_password';

-- Owner of the SECURITY DEFINER helpers (0010). Never logs in (boot asserts rolcanlogin = false). The owner
-- gets it WITH ADMIN so 0010's `GRANT moz_rls TO CURRENT_USER` works without CREATEROLE.
SELECT 'CREATE ROLE moz_rls' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_rls') \gexec
ALTER ROLE moz_rls WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_rls TO moz_owner WITH ADMIN OPTION;

-- Owner of the notifications partitions and their SECURITY DEFINER creator (P1-10, drizzle/0027). NOLOGIN, owns
-- nothing else; moz_owner gets ADMIN so the migration can hand the table and function over.
SELECT 'CREATE ROLE moz_partitions' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_partitions') \gexec
ALTER ROLE moz_partitions WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_partitions TO moz_owner WITH ADMIN OPTION;

-- Owner of the C-73 rejoin forfeit (P1-13, drizzle/0031): a SECURITY DEFINER wrapper that zeroes a customer's own
-- left membership's frozen progress past the 30-day window. NOLOGIN; column grants and RLS from the migration.
SELECT 'CREATE ROLE moz_forfeit' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_forfeit') \gexec
ALTER ROLE moz_forfeit WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_forfeit TO moz_owner WITH ADMIN OPTION;

-- Owner of the P2-03 phone search and reveal (drizzle/0040): the only definer owner that reads phone columns.
-- NOLOGIN; column grants and RLS from the migration (pinned in tests/integration/customers.test.ts).
SELECT 'CREATE ROLE moz_rls_phone' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_rls_phone') \gexec
ALTER ROLE moz_rls_phone WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_rls_phone TO moz_owner WITH ADMIN OPTION;

-- Owner of the P2-04 team definers (drizzle/0042): invite preview/marks/accept, the team list and the last-owner lock.
-- NOLOGIN; column grants and RLS from the migration (pinned in tests/integration/staff.test.ts).
SELECT 'CREATE ROLE moz_invite' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_invite') \gexec
ALTER ROLE moz_invite WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_invite TO moz_owner WITH ADMIN OPTION;

-- Owner of the C-109 reward pause (drizzle/0059, P2-12): restore_shop_rewards moves unredeemed rewards' expiry on by
-- the time a shop was suspended. NOLOGIN; only UPDATE (expires_at) on rewards and the restore columns.
SELECT 'CREATE ROLE moz_reward_pause' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_reward_pause') \gexec
ALTER ROLE moz_reward_pause WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_reward_pause TO moz_owner WITH ADMIN OPTION;

-- Owner of the view-as session trigger (drizzle/0060, P2-12): a deleted auth session ends its admin's view of a
-- shop. NOLOGIN; only the end columns of admin_view_sessions.
SELECT 'CREATE ROLE moz_viewas_end' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_viewas_end') \gexec
ALTER ROLE moz_viewas_end WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_viewas_end TO moz_owner WITH ADMIN OPTION;

-- Owner of the admin block / unblock definers (drizzle/0071, P2-13): an admin owner/support blocks a customer
-- account and its sessions go in the same transaction. NOLOGIN; only the block columns, account_blocks and sessions.
SELECT 'CREATE ROLE moz_account_block' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_account_block') \gexec
ALTER ROLE moz_account_block WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_account_block TO moz_owner WITH ADMIN OPTION;

-- Owner of the DSAR download definer (drizzle/0072, P2-13): counts one download of a ready export for its link
-- token or its signed-in customer. NOLOGIN; only data_requests' download columns.
SELECT 'CREATE ROLE moz_data_request' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_data_request') \gexec
ALTER ROLE moz_data_request WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_data_request TO moz_owner WITH ADMIN OPTION;

-- Owner of the account recovery definers (drizzle/0073, P2-13): open, confirm, approve, cancel and complete a
-- recovery. NOLOGIN; reads the proofs and account state, changes only the login email and its sign-in rows.
SELECT 'CREATE ROLE moz_account_recovery' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_account_recovery') \gexec
ALTER ROLE moz_account_recovery WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_account_recovery TO moz_owner WITH ADMIN OPTION;

-- Owner of the erasure definers (drizzle/0074, P2-13): anonymise an account whose deletion request is pending, and
-- the admin's pre-check. NOLOGIN; column grants on the tables erasure changes, EXECUTE for the worker only.
SELECT 'CREATE ROLE moz_erasure' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_erasure') \gexec
ALTER ROLE moz_erasure WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_erasure TO moz_owner WITH ADMIN OPTION;

-- Owner of the admin team definers (drizzle/0086, P2-15): the team list, the admin invitee side (preview, credential
-- and enrolment marks, accept) and the last-owner lock. NOLOGIN; invite columns, admin_members and identity reads.
SELECT 'CREATE ROLE moz_admin_team' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_admin_team') \gexec
ALTER ROLE moz_admin_team WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_admin_team TO moz_owner WITH ADMIN OPTION;

-- Owner of the admin second-factor reset (drizzle/0086, P2-15): an admin owner resets another admin's TOTP,
-- passkeys, trust-device records and sessions, and adds the re-enrolment invite. NOLOGIN; EXECUTE moz_app only.
SELECT 'CREATE ROLE moz_admin_2fa_reset' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_admin_2fa_reset') \gexec
ALTER ROLE moz_admin_2fa_reset WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_admin_2fa_reset TO moz_owner WITH ADMIN OPTION;

-- Owner of the customer page's audit history (drizzle/0087, P2-15 design check MEDIUM 1): one account's own `user`
-- rows, newest 20, without meta, for an admin owner or support. NOLOGIN; column SELECT on audit_logs only.
SELECT 'CREATE ROLE moz_audit_customer' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_audit_customer') \gexec
ALTER ROLE moz_audit_customer WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_audit_customer TO moz_owner WITH ADMIN OPTION;

-- Owner of the System page's failed-job definers (drizzle/0088, P2-15 step D): the admin owner's dead-letter list and
-- retry / discard request. NOLOGIN; column SELECT and UPDATE on failed_jobs only.
SELECT 'CREATE ROLE moz_ops_admin' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_ops_admin') \gexec
ALTER ROLE moz_ops_admin WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_ops_admin TO moz_owner WITH ADMIN OPTION;

-- Owner of the admin Overview's definer (drizzle/0089, P2-15 step E): aggregates only. NOLOGIN; column SELECT on the
-- counted columns (no personal column) and one SELECT policy per table it reads.
SELECT 'CREATE ROLE moz_admin_overview' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_admin_overview') \gexec
ALTER ROLE moz_admin_overview WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_admin_overview TO moz_owner WITH ADMIN OPTION;

-- Owner of the push subscription move (drizzle/0099, P3-07 security design MUST 6): moves a browser's subscription to
-- the signed-in user only when the browser proves it is the same one (equal keys). NOLOGIN; push_subscriptions and the
-- session columns it checks.
SELECT 'CREATE ROLE moz_push' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_push') \gexec
ALTER ROLE moz_push WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_push TO moz_owner WITH ADMIN OPTION;

-- Owner of the referral attribution at join (drizzle/0108, P3-11): inserts a referral for the caller's membership
-- created in that transaction, from an invite code. NOLOGIN; the membership and code columns it reads, the referral
-- insert.
SELECT 'CREATE ROLE moz_referral' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_referral') \gexec
ALTER ROLE moz_referral WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_referral TO moz_owner WITH ADMIN OPTION;

-- Owners of the game definers (drizzle/0121, P4-07): moz_game decides a start's facts (membership, reward eligibility,
-- snapshot) and supersedes the caller's open game, and raises the best score beside a scored game; moz_game_board
-- reads the weekly board (display names, scores, ranks; never ids). NOLOGIN; column grants on what each reads.
SELECT 'CREATE ROLE moz_game' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_game') \gexec
ALTER ROLE moz_game WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_game TO moz_owner WITH ADMIN OPTION;
SELECT 'CREATE ROLE moz_game_board' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_game_board') \gexec
ALTER ROLE moz_game_board WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_game_board TO moz_owner WITH ADMIN OPTION;

-- Owner of the two-way block check (drizzle/0122, P4-01): reads user_blocks in both directions for the marketplace.
-- NOLOGIN; the two block columns only.
SELECT 'CREATE ROLE moz_blocks' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_blocks') \gexec
ALTER ROLE moz_blocks WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_blocks TO moz_owner WITH ADMIN OPTION;

-- Owner of the listing admission (drizzle/0122, P4-01): under a per-seller lock, refuses a 4th active listing, an
-- 11th of the day or a seller without the 18+ confirmation, and sets the status. NOLOGIN; the columns it counts.
SELECT 'CREATE ROLE moz_listing' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_listing') \gexec
ALTER ROLE moz_listing WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_listing TO moz_owner WITH ADMIN OPTION;

-- Owner of the number reveal (drizzle/0126, P4-03): under a per-buyer lock, checks the buyer (open, 18+), the listing
-- (live, open seller, no block, not their own, number shown) and the 20-a-day limit, logs the reveal and returns the
-- sealed number. NOLOGIN; the columns it checks, the caller's own rows.
SELECT 'CREATE ROLE moz_reveal' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_reveal') \gexec
ALTER ROLE moz_reveal WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_reveal TO moz_owner WITH ADMIN OPTION;

-- Owner of the 18+ confirmation (drizzle/0126, P4-03): checks a birth month and year once (never stored), sets the
-- caller's 18+ flag or keeps only the date of an under-18 answer. NOLOGIN; the caller's own rows.
SELECT 'CREATE ROLE moz_age' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_age') \gexec
ALTER ROLE moz_age WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_age TO moz_owner WITH ADMIN OPTION;
-- P5-01: owner of customer_deletion_start (a customer's own deletion request, sessions, codes; 0139).
SELECT 'CREATE ROLE moz_deletion_start' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_deletion_start') \gexec
ALTER ROLE moz_deletion_start WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_deletion_start TO moz_owner WITH ADMIN OPTION;

-- Owner of moderation (drizzle/0129, P4-04): the report and decision definers, appeals, the queue triggers and the
-- seller's own actions; writes the moderation tables, a listing's status on a decision, a feedback note it removes.
-- NOLOGIN.
SELECT 'CREATE ROLE moz_moderation' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_moderation') \gexec
ALTER ROLE moz_moderation WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_moderation TO moz_owner WITH ADMIN OPTION;
-- moz_file_state (fix-qa-1212): owns file_jobs_failed; reads only outbox's allowlisted file-job rows. NOLOGIN.
SELECT 'CREATE ROLE moz_file_state' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'moz_file_state') \gexec
ALTER ROLE moz_file_state WITH NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION PASSWORD NULL;
GRANT moz_file_state TO moz_owner WITH ADMIN OPTION;

-- No runtime login is a member of another (a web login must not SET ROLE to moz_worker or moz_auth; boot
-- checks it too). Any such membership, however it was granted, is removed.
SELECT format('REVOKE %I FROM %I CASCADE', r.rolname, m.rolname)
  FROM pg_auth_members am
  JOIN pg_roles r ON r.oid = am.roleid
  JOIN pg_roles m ON m.oid = am.member
 WHERE m.rolname IN ('moz_app', 'moz_auth', 'moz_worker')
   AND NOT (m.rolname = 'moz_worker' AND r.rolname = 'pg_read_all_stats') \gexec
-- P5-07 (design check HIGH-1, drizzle/0141): the audit export stops before the oldest open transaction, so the worker
-- reads every session's xact_start in pg_stat_activity. pg_read_all_stats only (statistics and other sessions' query
-- text, which may hold literal values, but no table reads; not in boot's DANGEROUS_BUILTIN_ROLES); moz_owner can't
-- grant a predefined role, hence here. A narrower definer is a FOLLOWUPS line (P5-14).
GRANT pg_read_all_stats TO moz_worker;

-- 2. The app database, owned by the migration owner. Nobody else may even connect unless granted.
SELECT 'CREATE DATABASE moz OWNER moz_owner' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'moz') \gexec
ALTER DATABASE moz OWNER TO moz_owner;
REVOKE ALL ON DATABASE moz FROM PUBLIC;
GRANT CONNECT ON DATABASE moz TO moz_owner, moz_app, moz_auth, moz_worker;
GRANT CONNECT, TEMPORARY ON DATABASE moz TO moz_owner;

-- 3. Umami (production): its own role and database, no access to the app database.
\if :with_umami
SELECT 'CREATE ROLE umami' WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'umami') \gexec
ALTER ROLE umami WITH LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB NOREPLICATION
  PASSWORD :'umami_password';
SELECT 'CREATE DATABASE umami OWNER umami' WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'umami') \gexec
ALTER DATABASE umami OWNER TO umami;
REVOKE ALL ON DATABASE umami FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE umami TO umami;
\endif

-- 4. Inside the app database: the owner owns the schema; PUBLIC can't create in it.
\connect moz
SET log_statement = 'none';
ALTER SCHEMA public OWNER TO moz_owner;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
-- Extensions need the superuser (the owner has no CREATE EXTENSION rights for untrusted ones). 0000's
-- `CREATE EXTENSION IF NOT EXISTS postgis` then finds it and does nothing.
CREATE EXTENSION IF NOT EXISTS postgis;
-- 0010 §13 re-applied here because the superuser owns PostGIS's table (a (re)created extension resets it).
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.spatial_ref_sys FROM PUBLIC, moz_owner, moz_app, moz_auth, moz_worker;

-- TEMPORARY (T-34, P6-01): a leftover of the shop move's one-off role goes here too (shop-import-role-drop.sql, the
-- same block). moz-deploy and the move hold the same lock, so this never meets a running import.
DO $drop_import_role$
BEGIN
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'moz_shop_import') THEN
    REVOKE moz_shop_import FROM moz_worker;
    DROP OWNED BY moz_shop_import;
    DROP ROLE moz_shop_import;
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'moz_shop_import') THEN
    RAISE EXCEPTION 'moz_shop_import is still there';
  END IF;
END
$drop_import_role$;

-- 5. Fresh-database shim for migration 0009 (merged migrations are never edited). 0009 hands the definer
--    functions to moz_auth before 0010 moves them to moz_rls; ALTER ... OWNER TO needs the migration role to
--    be able to SET ROLE moz_auth and moz_auth to have CREATE on the schema (a superuser skips both checks,
--    which is why local/CI never needed this). Granted only while 0010 hasn't run; the release runs this
--    bootstrap again after migrating, which takes both back for good.
SELECT NOT EXISTS (
  SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public' AND p.proname = 'app_in_shop' AND pg_get_userbyid(p.proowner) = 'moz_rls'
) AS before_0010 \gset
\if :before_0010
GRANT moz_auth TO moz_owner WITH INHERIT TRUE, SET TRUE;
GRANT CREATE ON SCHEMA public TO moz_auth;
\else
SELECT 'REVOKE moz_auth FROM moz_owner' WHERE pg_has_role('moz_owner', 'moz_auth', 'MEMBER') \gexec
REVOKE CREATE ON SCHEMA public FROM moz_auth;
\endif

-- 6. P5-07 step B finding (plan docs/plans/p5-07.md §10, design check 14 Dec): at rest the owner holds the definer-owner
--    roles above (ADMIN and SET, so a migration can hand objects over) but does NOT inherit their rights: through
--    those roles' own `USING (true)` policies it would read ~75 RLS tables. Every membership of moz_owner, whoever
--    granted it (the GRANTs above, the migrations' own `GRANT … TO CURRENT_USER`, migrate.ts's window), is set
--    `INHERIT FALSE` (SET and ADMIN unchanged). src/server/db/migrate.ts turns inheritance on for the length of a run
--    and off again; this run after the migrations is the backstop. While 0010 hasn't run, the 0009 shim's moz_auth
--    membership (section 5) keeps its inheritance. Keep this the LAST membership step (scripts/release-db-check.test.ts).
SELECT format('GRANT %s TO moz_owner WITH INHERIT FALSE GRANTED BY %s', m.roleid::regrole::text, m.grantor::regrole::text)
  FROM pg_auth_members m
 WHERE m.member = 'moz_owner'::regrole AND m.inherit_option
   AND NOT (:'before_0010'::boolean AND m.roleid = 'moz_auth'::regrole) \gexec
