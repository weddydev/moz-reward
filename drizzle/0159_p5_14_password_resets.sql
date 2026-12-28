-- P5-14 fu-A-pwreset step A (docs/plans/fu-A-pwreset.md; security design check 23 Dec 2026): a forgotten password for shop
-- owners, shop staff and admins, the database half.
-- * password_resets: one row per emailed link, only the token's SHA-256. The web roles hold no right on it; everything
--   goes through the password_reset_* definers (moz_admin_2fa_reset). The worker only purges, after 30 days.
-- * The binding condition (plan rule 4): no password reset within 72 h of a two-step reset or while its link is open; no
--   two-step reset, and no new second factor under any invite, within 72 h of a used password reset.
-- * NOT LIVE YET: no login role is granted EXECUTE on a new function here. The steps that build the service, the mail job
--   and the admin button grant what they use. Until then the table stays empty, and with it empty every function
--   replaced below answers as it did.
-- * No new role. One lock order everywhere: the account's `invite_accept:` lock, its team rows, its admin row, its users
--   row, then the reset or invite row, re-read.
-- contract: expand only. One new table; the replaced functions keep their signature, owner and grants, and the release
-- still running calls them unchanged (a new status, `password_reset`, falls into its general refusal). The DELETEs are
-- inside functions (a person's own sessions and sign-in records), none runs with the migration.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "password_resets" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"requested_by" uuid,
	"token_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"mailed_at" timestamp with time zone,
	"used_at" timestamp with time zone,
	"factor_confirmed" boolean,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "password_resets_channel" CHECK ("password_resets"."channel" IN ('self', 'admin')),
	CONSTRAINT "password_resets_requested_by_channel" CHECK ("password_resets"."requested_by" IS NULL OR ("password_resets"."channel" = 'admin' AND "password_resets"."requested_by" <> "password_resets"."user_id")),
	CONSTRAINT "password_resets_token_hash_shape" CHECK ("password_resets"."token_hash" ~ '^[A-Za-z0-9_-]{43}$'),
	CONSTRAINT "password_resets_token_expires" CHECK (("password_resets"."token_hash" IS NULL) = ("password_resets"."expires_at" IS NULL)),
	CONSTRAINT "password_resets_mailed_token" CHECK ("password_resets"."mailed_at" IS NULL OR "password_resets"."token_hash" IS NOT NULL),
	CONSTRAINT "password_resets_used_shape" CHECK (("password_resets"."used_at" IS NULL) = ("password_resets"."factor_confirmed" IS NULL) AND ("password_resets"."used_at" IS NULL OR "password_resets"."token_hash" IS NOT NULL)),
	CONSTRAINT "password_resets_one_end" CHECK (NOT ("password_resets"."used_at" IS NOT NULL AND "password_resets"."revoked_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_resets" ADD CONSTRAINT "password_resets_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "password_resets_token_hash_uq" ON "password_resets" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "password_resets_user_created_idx" ON "password_resets" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "password_resets_created_idx" ON "password_resets" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "password_resets_requested_by_idx" ON "password_resets" USING btree ("requested_by");--> statement-breakpoint

-- ── 1. Rights ──────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON password_resets FROM PUBLIC, moz_app, moz_auth, moz_worker;--> statement-breakpoint
ALTER TABLE password_resets ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE password_resets FORCE ROW LEVEL SECURITY;--> statement-breakpoint
GRANT SELECT (id, created_at), DELETE ON password_resets TO moz_worker;--> statement-breakpoint
GRANT SELECT, INSERT (id, user_id, channel, requested_by),
  UPDATE (token_hash, expires_at, mailed_at, used_at, factor_confirmed, revoked_at)
  ON password_resets TO moz_admin_2fa_reset;--> statement-breakpoint
CREATE POLICY password_resets_definers ON password_resets AS PERMISSIVE FOR ALL TO moz_admin_2fa_reset
  USING (true) WITH CHECK (true);--> statement-breakpoint
GRANT SELECT (user_id, used_at, revoked_at), UPDATE (revoked_at) ON password_resets TO moz_erasure;--> statement-breakpoint
CREATE POLICY password_resets_erasure_read ON password_resets AS PERMISSIVE FOR SELECT TO moz_erasure
  USING (true);--> statement-breakpoint
CREATE POLICY password_resets_erasure_close ON password_resets AS PERMISSIVE FOR UPDATE TO moz_erasure
  USING (used_at IS NULL AND revoked_at IS NULL) WITH CHECK (revoked_at IS NOT NULL);--> statement-breakpoint
-- What the definers read to decide: when each two-step link ends and began, and whether a second factor is confirmed.
GRANT SELECT (expires_at) ON staff_invites TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (expires_at, created_at) ON admin_invites TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (break_glass) ON admin_members TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (verified) ON two_factors TO moz_admin_2fa_reset;--> statement-breakpoint
GRANT SELECT (two_factor_enabled) ON users TO moz_admin_2fa_reset;--> statement-breakpoint
-- The password row: changed, never read (no SELECT on `password`), added or deleted; only the password sign-in's.
GRANT SELECT (user_id, provider_id), UPDATE (password, updated_at) ON accounts TO moz_admin_2fa_reset;--> statement-breakpoint
CREATE POLICY accounts_password_reset_read ON accounts AS PERMISSIVE FOR SELECT TO moz_admin_2fa_reset
  USING (provider_id = 'credential');--> statement-breakpoint
CREATE POLICY accounts_password_reset_write ON accounts AS PERMISSIVE FOR UPDATE TO moz_admin_2fa_reset
  USING (provider_id = 'credential') WITH CHECK (provider_id = 'credential');--> statement-breakpoint
-- Sign-ins that passed the old password and wait for the code (the library's `2fa-…` records), beside 0086's trusted
-- devices.
CREATE POLICY verifications_password_reset ON verifications AS PERMISSIVE FOR ALL TO moz_admin_2fa_reset
  USING (identifier LIKE '2fa-%') WITH CHECK (false);--> statement-breakpoint

-- ── 2. Guards ──────────────────────────────────────────────────────────────────────────────────────────────────
-- Whose link it is and when it was asked for never change; a used or revoked row never changes again. The one exception
-- is the sender, who may go to NULL (their account was deleted).
CREATE FUNCTION public.password_resets_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.channel IS DISTINCT FROM OLD.channel OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR (NEW.requested_by IS NOT NULL AND NEW.requested_by IS DISTINCT FROM OLD.requested_by)
     OR ((OLD.used_at IS NOT NULL OR OLD.revoked_at IS NOT NULL)
         AND (to_jsonb(NEW) - 'requested_by') IS DISTINCT FROM (to_jsonb(OLD) - 'requested_by')) THEN
    RAISE EXCEPTION 'password_resets: a reset does not change this way' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.password_resets_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER password_resets_guard BEFORE UPDATE ON password_resets
  FOR EACH ROW EXECUTE FUNCTION public.password_resets_guard();--> statement-breakpoint
-- Kept 30 days (rule 4 needs 72 h of it), for whoever deletes. When the account itself goes, its rows go with it: in the
-- cascade the users row is already gone.
CREATE FUNCTION public.password_resets_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF OLD.created_at >= now() - interval '30 days'
     AND EXISTS (SELECT 1 FROM public.users u WHERE u.id = OLD.user_id) THEN
    RAISE EXCEPTION 'password_resets: kept for 30 days' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.password_resets_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER password_resets_retention_guard BEFORE DELETE ON password_resets
  FOR EACH ROW EXECUTE FUNCTION public.password_resets_retention_guard();--> statement-breakpoint

-- ── 3. Helpers (they run with their caller's rights; only the definers below call them) ─────────────────────────
-- The one lock order: the account's invite lock (0086 L3), its team rows, its admin row, its users row.
CREATE FUNCTION public.password_reset_lock(p_user uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_accept:' || p_user::text, 0));
  PERFORM 1 FROM public.shop_staff s WHERE s.user_id = p_user ORDER BY s.id FOR UPDATE;
  PERFORM 1 FROM public.admin_members a WHERE a.user_id = p_user FOR UPDATE;
  PERFORM 1 FROM public.users u WHERE u.id = p_user FOR UPDATE;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.password_reset_lock(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.password_reset_lock(uuid) TO moz_admin_2fa_reset;--> statement-breakpoint
-- Whether the person has a second factor that is on and proven (repos/staff.ts `factorState`).
CREATE FUNCTION public.password_reset_factor(p_user uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM public.passkeys p WHERE p.user_id = p_user)
      OR EXISTS (SELECT 1 FROM public.two_factors t JOIN public.users u ON u.id = t.user_id
                  WHERE t.user_id = p_user AND t.verified AND u.two_factor_enabled);
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.password_reset_factor(uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.password_reset_factor(uuid) TO moz_admin_2fa_reset;--> statement-breakpoint
-- Why p_user may not get, or use, a password link now; NULL when they may. Asked at every step (plan rules 1, 3 and 4):
-- 'unavailable'      no such account, blocked, erased, or its deletion is pending
-- 'break_glass'      the sealed admin account
-- 'removed_admin'    an admin row that is no longer active
-- 'admin'            an admin asking for themself: another admin owner sends the link
-- 'not_member'       sent by an admin, but on no team
-- 'not_allowed'      the sender is not an active admin owner (any more), or is the person themself
-- 'customer'         no password and never on a team; 'no_password': on a team without one (a reset never adds one)
-- 'two_step_recent'  a two-step link is open (not accepted, not revoked, not past its time), or was made in the last 72 h,
--                    whatever became of it
-- 'no_factor'        no confirmed second factor. Except an active shop member whose two-step was reset (more than 72 h ago,
--                    by the line above): their password opens nothing until an admin resets their two-step again.
CREATE FUNCTION public.password_reset_refusal(p_user uuid, p_channel text, p_requested_by uuid) RETURNS text
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_admin record;
  v_is_admin boolean;
  v_member boolean;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.users u
                  WHERE u.id = p_user AND u.blocked_at IS NULL AND u.erased_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.data_requests d
                 WHERE d.user_id = p_user AND d.kind = 'deletion' AND d.status = 'pending') THEN
    RETURN 'unavailable';
  END IF;
  SELECT a.active, a.break_glass INTO v_admin FROM public.admin_members a WHERE a.user_id = p_user;
  v_is_admin := FOUND;
  IF v_is_admin THEN
    IF v_admin.break_glass THEN
      RETURN 'break_glass';
    ELSIF NOT v_admin.active THEN
      RETURN 'removed_admin';
    ELSIF p_channel = 'self' THEN
      RETURN 'admin';
    END IF;
  END IF;
  v_member := EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.user_id = p_user AND s.active);
  IF p_channel <> 'self' THEN
    IF NOT v_is_admin AND NOT v_member THEN
      RETURN 'not_member';
    ELSIF p_requested_by IS NULL OR p_requested_by = p_user
       OR NOT EXISTS (SELECT 1 FROM public.admin_members a
                       WHERE a.user_id = p_requested_by AND a.active AND a.role = 'owner') THEN
      RETURN 'not_allowed';
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.accounts c WHERE c.user_id = p_user AND c.provider_id = 'credential') THEN
    RETURN CASE WHEN v_is_admin OR EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.user_id = p_user)
                THEN 'no_password' ELSE 'customer' END;
  END IF;
  IF EXISTS (SELECT 1 FROM public.staff_invites i
              WHERE i.kind = 'reenrol' AND i.target_user_id = p_user
                AND (i.created_at > now() - interval '72 hours'
                     OR (i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now())))
     OR EXISTS (SELECT 1 FROM public.admin_invites i
                 WHERE i.kind = 'reenrol' AND i.target_user_id = p_user
                   AND (i.created_at > now() - interval '72 hours'
                        OR (i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()))) THEN
    RETURN 'two_step_recent';
  END IF;
  IF public.password_reset_factor(p_user)
     OR (NOT v_is_admin AND v_member
         AND EXISTS (SELECT 1 FROM public.staff_invites i WHERE i.kind = 'reenrol' AND i.target_user_id = p_user)) THEN
    RETURN NULL;
  END IF;
  RETURN 'no_factor';
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.password_reset_refusal(uuid, text, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.password_reset_refusal(uuid, text, uuid) TO moz_admin_2fa_reset;--> statement-breakpoint

-- ── 4. The definers (EXECUTE for no login role yet) ────────────────────────────────────────────────────────────
-- A person asks for a link on the sign-in page. 'opened', or why not: the refusals above, 'limited' (10 of their own in
-- 24 h) or 'capped' (100 self-service links in 24 h, everyone together). Links an admin sends count towards neither.
-- `recent`: self-service links in the last 24 h, this one included, for the alert at 40. Older links stay as they are:
-- they end when the new one has been mailed.
CREATE FUNCTION public.password_reset_open(p_user uuid, p_id uuid) RETURNS TABLE (status text, recent integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_reason text;
  v_count record;
BEGIN
  IF p_user IS NULL OR p_id IS NULL THEN
    RAISE EXCEPTION 'password_reset_open: bad input' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM public.password_reset_lock(p_user);
  v_reason := public.password_reset_refusal(p_user, 'self', NULL);
  IF v_reason IS NOT NULL THEN
    RETURN QUERY SELECT v_reason, 0;
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('password_resets_self', 0));
  SELECT count(*) FILTER (WHERE x.user_id = p_user)::integer AS person, count(*)::integer AS total INTO v_count
    FROM public.password_resets x WHERE x.channel = 'self' AND x.created_at > now() - interval '24 hours';
  IF v_count.person >= 10 THEN
    RETURN QUERY SELECT 'limited'::text, v_count.total;
    RETURN;
  ELSIF v_count.total >= 100 THEN
    RETURN QUERY SELECT 'capped'::text, v_count.total;
    RETURN;
  END IF;
  INSERT INTO public.password_resets (id, user_id, channel) VALUES (p_id, p_user, 'self');
  RETURN QUERY SELECT 'opened'::text, v_count.total + 1;
END;
$$;--> statement-breakpoint
-- An active admin owner sends a link to another admin, or to a shop team member the public form doesn't reach.
CREATE FUNCTION public.admin_password_reset_open(p_user uuid, p_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me uuid := public.app_user_id();
  v_reason text;
BEGIN
  IF public.app_admin_role() IS DISTINCT FROM 'owner' OR me IS NULL THEN
    RAISE EXCEPTION 'admin_password_reset_open: admin owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_user IS NULL OR p_id IS NULL THEN
    RAISE EXCEPTION 'admin_password_reset_open: bad input' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_user = me THEN
    RETURN 'self';
  END IF;
  PERFORM public.password_reset_lock(p_user);
  v_reason := public.password_reset_refusal(p_user, 'admin', me);
  IF v_reason IS NOT NULL THEN
    RETURN v_reason;
  END IF;
  INSERT INTO public.password_resets (id, user_id, channel, requested_by) VALUES (p_id, p_user, 'admin', me);
  RETURN 'opened';
END;
$$;--> statement-breakpoint
-- The mail job puts the token it is about to mail on the row: 30 minutes from now. 'set', or why nothing is mailed: the
-- refusals above, 'closed' (used, revoked or unknown), 'mailed' (a provider took it before), 'late' (asked for more than
-- 2 h ago). A retry before that puts a new token on, and the one before stops working.
CREATE FUNCTION public.password_reset_token(p_id uuid, p_hash text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid;
  v_row record;
  v_reason text;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[A-Za-z0-9_-]{43}$' THEN
    RAISE EXCEPTION 'password_reset_token: bad token hash' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT x.user_id INTO v_user FROM public.password_resets x WHERE x.id = p_id;
  IF NOT FOUND THEN
    RETURN 'closed';
  END IF;
  PERFORM public.password_reset_lock(v_user);
  SELECT x.channel, x.requested_by, x.created_at, x.mailed_at, x.used_at, x.revoked_at INTO v_row
    FROM public.password_resets x WHERE x.id = p_id FOR UPDATE;
  IF NOT FOUND OR v_row.used_at IS NOT NULL OR v_row.revoked_at IS NOT NULL THEN
    RETURN 'closed';
  ELSIF v_row.mailed_at IS NOT NULL THEN
    RETURN 'mailed';
  ELSIF v_row.created_at <= now() - interval '2 hours' THEN
    RETURN 'late';
  END IF;
  v_reason := public.password_reset_refusal(v_user, v_row.channel, v_row.requested_by);
  IF v_reason IS NOT NULL THEN
    RETURN v_reason;
  END IF;
  UPDATE public.password_resets x SET token_hash = p_hash, expires_at = now() + interval '30 minutes' WHERE x.id = p_id;
  RETURN 'set';
END;
$$;--> statement-breakpoint
-- A provider took the mail: the links the person asked for before this one end now, not sooner, so a mail that never
-- went out costs nobody a working link. False: this link ended meanwhile, or has no token.
CREATE FUNCTION public.password_reset_mailed(p_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid;
  v_created timestamptz;
BEGIN
  SELECT x.user_id INTO v_user FROM public.password_resets x WHERE x.id = p_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  PERFORM public.password_reset_lock(v_user);
  UPDATE public.password_resets x SET mailed_at = coalesce(x.mailed_at, now())
   WHERE x.id = p_id AND x.token_hash IS NOT NULL AND x.used_at IS NULL AND x.revoked_at IS NULL
   RETURNING x.created_at INTO v_created;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE public.password_resets x SET revoked_at = now()
   WHERE x.user_id = v_user AND x.used_at IS NULL AND x.revoked_at IS NULL AND (x.created_at, x.id) < (v_created, p_id);
  RETURN true;
END;
$$;--> statement-breakpoint
-- Asked before the slow checks of a new password: is this link usable now, and is its person an admin (whose network the
-- caller then checks)? A dead one says why, and whose it was, for the audit log only (the page has one answer for every
-- dead link). Changes and locks nothing.
CREATE FUNCTION public.password_reset_live(p_hash text)
RETURNS TABLE (live boolean, is_admin boolean, reason text, reset_id uuid, user_id uuid)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_row record;
  v_reason text;
BEGIN
  SELECT x.id, x.user_id, x.channel, x.requested_by, x.expires_at, x.used_at, x.revoked_at INTO v_row
    FROM public.password_resets x WHERE x.token_hash = p_hash;
  IF NOT FOUND THEN
    RETURN QUERY SELECT false, false, 'unknown'::text, NULL::uuid, NULL::uuid;
    RETURN;
  END IF;
  v_reason := coalesce(CASE WHEN v_row.used_at IS NOT NULL THEN 'used'
                            WHEN v_row.revoked_at IS NOT NULL THEN 'revoked'
                            WHEN v_row.expires_at <= now() THEN 'expired' END,
                       public.password_reset_refusal(v_row.user_id, v_row.channel, v_row.requested_by));
  IF v_reason IS NOT NULL THEN
    RETURN QUERY SELECT false, false, v_reason, v_row.id, v_row.user_id;
    RETURN;
  END IF;
  RETURN QUERY SELECT true, EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = v_row.user_id), NULL::text,
                      v_row.id, v_row.user_id;
END;
$$;--> statement-breakpoint
-- The person chose a new password. In one transaction: it replaces the old one (never adds one), the link is used, the
-- person's other links, sessions, trusted devices and half-finished sign-ins end. The second factor is not touched, and
-- nobody is signed in. 'completed', or 'closed' / 'refused' with a reason for the audit log only (the page has one answer
-- for every dead link). p_admin_network: the request came from inside the admin allowlist; an admin's link needs it.
CREATE FUNCTION public.password_reset_complete(p_hash text, p_password_hash text, p_admin_network boolean)
RETURNS TABLE (status text, reason text, reset_id uuid, user_id uuid, channel text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
#variable_conflict use_column
DECLARE
  v_user uuid;
  v_row record;
  v_reason text;
  v_count integer;
BEGIN
  IF p_password_hash IS NULL OR p_password_hash !~ '^\$argon2id\$v=19\$' OR char_length(p_password_hash) > 256 THEN
    RAISE EXCEPTION 'password_reset_complete: not an Argon2id hash' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT x.user_id INTO v_user FROM public.password_resets x WHERE x.token_hash = p_hash;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'closed'::text, 'unknown'::text, NULL::uuid, NULL::uuid, NULL::text;
    RETURN;
  END IF;
  PERFORM public.password_reset_lock(v_user);
  SELECT x.id, x.channel, x.requested_by, x.expires_at, x.used_at, x.revoked_at INTO v_row
    FROM public.password_resets x WHERE x.token_hash = p_hash FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'closed'::text, 'unknown'::text, NULL::uuid, NULL::uuid, NULL::text;
    RETURN;
  END IF;
  v_reason := CASE WHEN v_row.used_at IS NOT NULL THEN 'used'
                   WHEN v_row.revoked_at IS NOT NULL THEN 'revoked'
                   WHEN v_row.expires_at <= now() THEN 'expired' END;
  IF v_reason IS NOT NULL THEN
    RETURN QUERY SELECT 'closed'::text, v_reason, v_row.id, v_user, v_row.channel;
    RETURN;
  END IF;
  v_reason := public.password_reset_refusal(v_user, v_row.channel, v_row.requested_by);
  IF v_reason IS NULL AND NOT coalesce(p_admin_network, false)
     AND EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = v_user) THEN
    v_reason := 'network';
  END IF;
  IF v_reason IS NOT NULL THEN
    RETURN QUERY SELECT 'refused'::text, v_reason, v_row.id, v_user, v_row.channel;
    RETURN;
  END IF;
  UPDATE public.accounts c SET password = p_password_hash, updated_at = now()
   WHERE c.user_id = v_user AND c.provider_id = 'credential';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  -- The first write: a password that went while this waited for it leaves everything as it was.
  IF v_count = 0 THEN
    RETURN QUERY SELECT 'refused'::text, 'no_password'::text, v_row.id, v_user, v_row.channel;
    RETURN;
  END IF;
  UPDATE public.password_resets x SET used_at = now(), factor_confirmed = public.password_reset_factor(v_user)
   WHERE x.id = v_row.id;
  UPDATE public.password_resets x SET revoked_at = now()
   WHERE x.user_id = v_user AND x.used_at IS NULL AND x.revoked_at IS NULL;
  DELETE FROM public.sessions s WHERE s.user_id = v_user;
  DELETE FROM public.verifications v
   WHERE v.value = v_user::text AND (v.identifier LIKE 'trust-device-%' OR v.identifier LIKE '2fa-%');
  RETURN QUERY SELECT 'completed'::text, NULL::text, v_row.id, v_user, v_row.channel;
END;
$$;--> statement-breakpoint
-- Whether a password reset by emailed link in the last 72 h holds this person's invites back: NULL (no), 'confirmed' (they
-- had a second factor before it: they may accept with that one, but enrol no other) or 'no_factor' (neither).
CREATE FUNCTION public.password_reset_hold(p_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
  SELECT CASE WHEN bool_and(x.factor_confirmed) THEN 'confirmed' WHEN count(*) > 0 THEN 'no_factor' END
    FROM public.password_resets x WHERE x.user_id = p_user AND x.used_at > now() - interval '72 hours';
$$;--> statement-breakpoint
-- KI-120: a non-superuser migrator may hand a function to a role only while that role may create in the schema.
GRANT CREATE ON SCHEMA public TO moz_admin_2fa_reset;--> statement-breakpoint
ALTER FUNCTION public.password_reset_open(uuid, uuid) OWNER TO moz_admin_2fa_reset;--> statement-breakpoint
ALTER FUNCTION public.admin_password_reset_open(uuid, uuid) OWNER TO moz_admin_2fa_reset;--> statement-breakpoint
ALTER FUNCTION public.password_reset_token(uuid, text) OWNER TO moz_admin_2fa_reset;--> statement-breakpoint
ALTER FUNCTION public.password_reset_mailed(uuid) OWNER TO moz_admin_2fa_reset;--> statement-breakpoint
ALTER FUNCTION public.password_reset_live(text) OWNER TO moz_admin_2fa_reset;--> statement-breakpoint
ALTER FUNCTION public.password_reset_complete(text, text, boolean) OWNER TO moz_admin_2fa_reset;--> statement-breakpoint
ALTER FUNCTION public.password_reset_hold(uuid) OWNER TO moz_admin_2fa_reset;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_admin_2fa_reset;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.password_reset_open(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.admin_password_reset_open(uuid, uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.password_reset_token(uuid, text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.password_reset_mailed(uuid) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.password_reset_live(text) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.password_reset_complete(text, text, boolean) FROM PUBLIC;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.password_reset_hold(uuid) FROM PUBLIC;--> statement-breakpoint
-- Only the owners of the invites' own definers (no login role): section 6's mark-enrolled and accept ask it.
GRANT EXECUTE ON FUNCTION public.password_reset_hold(uuid) TO moz_invite, moz_admin_team;--> statement-breakpoint

-- ── 5. The two-step resets (0153 §5 and §7, word for word but for rule 4 and the admin one's account lock) ─────────
CREATE OR REPLACE FUNCTION public.admin_reset_staff_second_factor(p_shop uuid, p_user uuid, p_invite_id uuid, p_token_hash text)
RETURNS TABLE (status text, revoked_invites integer, other_shops integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me uuid := public.app_user_id();
  v_member record;
  v_email text;
  v_closed boolean;
  v_recent record;
  v_revoked integer;
  v_others integer;
BEGIN
  IF public.app_admin_role() IS DISTINCT FROM 'owner' OR me IS NULL THEN
    RAISE EXCEPTION 'admin_reset_staff_second_factor: admin owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[A-Za-z0-9_-]{43}$' OR p_invite_id IS NULL
     OR p_shop IS NULL OR p_user IS NULL THEN
    RAISE EXCEPTION 'admin_reset_staff_second_factor: bad input' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_user = me THEN
    RETURN QUERY SELECT 'self'::text, 0, 0;
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_accept:' || p_user::text, 0));
  PERFORM 1 FROM public.shop_staff s WHERE s.user_id = p_user ORDER BY s.id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = p_user) THEN
    RETURN QUERY SELECT 'admin'::text, 0, 0;
    RETURN;
  END IF;
  SELECT s.role, s.per_award_limit, s.can_reveal_phone INTO v_member
    FROM public.shop_staff s WHERE s.shop_id = p_shop AND s.user_id = p_user AND s.active;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_member'::text, 0, 0;
    RETURN;
  END IF;
  IF v_member.role <> 'owner' AND EXISTS (
       SELECT 1 FROM public.shop_staff s
        WHERE s.user_id = p_user AND s.shop_id <> p_shop AND s.role = 'owner' AND s.active) THEN
    RETURN QUERY SELECT 'owner_elsewhere'::text, 0, 0;
    RETURN;
  END IF;
  SELECT lower(u.email) INTO v_email FROM public.users u
   WHERE u.id = p_user AND u.blocked_at IS NULL AND u.erased_at IS NULL FOR UPDATE;
  IF v_email IS NULL OR EXISTS (SELECT 1 FROM public.data_requests d
                                 WHERE d.user_id = p_user AND d.kind = 'deletion' AND d.status = 'pending') THEN
    RETURN QUERY SELECT 'unavailable'::text, 0, 0;
    RETURN;
  END IF;
  -- P5-14 fu-A-pwreset (plan rule 4): not within 72 h of a password reset by emailed link. One mailbox must never
  -- replace both. Read after the users row is locked, so of two at once the second sees the first.
  IF EXISTS (SELECT 1 FROM public.password_resets x
              WHERE x.user_id = p_user AND x.used_at > now() - interval '72 hours') THEN
    RETURN QUERY SELECT 'password_reset'::text, 0, 0;
    RETURN;
  END IF;
  SELECT s.status = 'closed' AND NOT coalesce(s.closed_at > now() - interval '30 days', false) INTO v_closed
    FROM public.shops s WHERE s.id = p_shop;
  IF v_closed IS DISTINCT FROM false THEN
    RETURN QUERY SELECT 'shop_closed'::text, 0, 0;
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('staff_second_factor_resets', 0));
  SELECT count(*) FILTER (WHERE x.target_user_id = p_user) AS person, count(*) FILTER (WHERE x.invited_by = me) AS admin,
         count(*) AS total
    INTO v_recent FROM public.staff_invites x
   WHERE x.kind = 'reenrol' AND x.created_at > now() - interval '24 hours';
  IF v_recent.person >= 3 OR v_recent.admin >= 10 OR v_recent.total >= 20 THEN
    RETURN QUERY SELECT 'limited'::text, 0, 0;
    RETURN;
  END IF;
  SELECT count(*)::integer INTO v_others FROM public.shop_staff s
   WHERE s.user_id = p_user AND s.shop_id <> p_shop AND s.active;
  UPDATE public.staff_invites x SET revoked_at = now(), revoked_by = me, updated_at = now()
   WHERE x.accepted_at IS NULL AND x.revoked_at IS NULL
     AND ((x.shop_id = p_shop AND x.email = v_email) OR (x.kind = 'reenrol' AND x.target_user_id = p_user));
  GET DIAGNOSTICS v_revoked = ROW_COUNT;
  -- An open password link was asked for before this: it ends.
  UPDATE public.password_resets x SET revoked_at = now()
   WHERE x.user_id = p_user AND x.used_at IS NULL AND x.revoked_at IS NULL;
  DELETE FROM public.two_factors t WHERE t.user_id = p_user;
  DELETE FROM public.passkeys p WHERE p.user_id = p_user;
  DELETE FROM public.verifications v WHERE v.identifier LIKE 'trust-device-%' AND v.value = p_user::text;
  DELETE FROM public.sessions s WHERE s.user_id = p_user;
  UPDATE public.users u SET two_factor_enabled = false WHERE u.id = p_user;
  INSERT INTO public.staff_invites (id, shop_id, email, role, per_award_limit, can_reveal_phone, kind, target_user_id,
                                    token_hash, expires_at, invited_by)
  VALUES (p_invite_id, p_shop, v_email, v_member.role, v_member.per_award_limit, v_member.can_reveal_phone, 'reenrol',
          p_user, p_token_hash, now() + interval '24 hours', me);
  RETURN QUERY SELECT 'reset'::text, v_revoked, v_others;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_reset_second_factor(p_user uuid, p_invite_id uuid, p_token_hash text)
RETURNS TABLE (status text, email text, revoked_invites integer)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  me uuid := public.app_user_id();
  v_member record;
  v_email text;
  v_revoked integer;
BEGIN
  IF public.app_admin_role() IS DISTINCT FROM 'owner' OR me IS NULL THEN
    RAISE EXCEPTION 'admin_reset_second_factor: admin owners only' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_user IS NULL OR p_user = me THEN
    RETURN QUERY SELECT 'self'::text, NULL::text, 0;
    RETURN;
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[A-Za-z0-9_-]{43}$' OR p_invite_id IS NULL THEN
    RAISE EXCEPTION 'admin_reset_second_factor: bad token hash' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_accept:' || p_user::text, 0));
  SELECT a.user_id, a.role, a.active, a.break_glass INTO v_member
    FROM public.admin_members a WHERE a.user_id = p_user FOR UPDATE;
  IF NOT FOUND OR NOT v_member.active THEN
    RETURN QUERY SELECT 'not_admin'::text, NULL::text, 0;
    RETURN;
  END IF;
  IF v_member.break_glass THEN
    RETURN QUERY SELECT 'sealed'::text, NULL::text, 0;
    RETURN;
  END IF;
  SELECT lower(u.email) INTO v_email FROM public.users u WHERE u.id = p_user FOR UPDATE;
  -- P5-14 fu-A-pwreset (plan rule 4): not within 72 h of a password reset by emailed link. One mailbox must never
  -- replace both. Read after the users row is locked, so of two at once the second sees the first.
  IF EXISTS (SELECT 1 FROM public.password_resets x
              WHERE x.user_id = p_user AND x.used_at > now() - interval '72 hours') THEN
    RETURN QUERY SELECT 'password_reset'::text, NULL::text, 0;
    RETURN;
  END IF;
  UPDATE public.admin_invites x SET revoked_at = now(), revoked_by = me, updated_at = now()
   WHERE x.email = v_email AND x.accepted_at IS NULL AND x.revoked_at IS NULL;
  GET DIAGNOSTICS v_revoked = ROW_COUNT;
  -- An open password link was asked for before this: it ends.
  UPDATE public.password_resets x SET revoked_at = now()
   WHERE x.user_id = p_user AND x.used_at IS NULL AND x.revoked_at IS NULL;
  DELETE FROM public.two_factors t WHERE t.user_id = p_user;
  DELETE FROM public.passkeys p WHERE p.user_id = p_user;
  DELETE FROM public.verifications v WHERE v.identifier LIKE 'trust-device-%' AND v.value = p_user::text;
  DELETE FROM public.sessions s WHERE s.user_id = p_user;
  UPDATE public.users u SET two_factor_enabled = false WHERE u.id = p_user;
  INSERT INTO public.admin_invites (id, email, role, kind, target_user_id, token_hash, expires_at, invited_by)
  VALUES (p_invite_id, v_email, v_member.role, 'reenrol', p_user, p_token_hash, now() + interval '24 hours', me);
  RETURN QUERY SELECT 'reset'::text, v_email, v_revoked;
END;
$$;--> statement-breakpoint

-- ── 6. Invites: enrolling and accepting (0156, 0153 §4 and 0086 §5, word for word but for rule 4 and the admin mark's
--    account lock) ───────────────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.staff_invite_mark_enrolled(p_hash text, p_user uuid, p_session uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_session IS NULL THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_accept:' || p_user::text, 0));
  -- P5-14 fu-A-pwreset (plan rule 4): no new second factor within 72 h of a password reset by emailed link.
  IF public.password_reset_hold(p_user) IS NOT NULL THEN
    RETURN false;
  END IF;
  SELECT i.id INTO v_id
    FROM public.staff_invites i JOIN public.users u ON u.id = p_user
   WHERE i.token_hash = p_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND now() < i.expires_at
     AND lower(u.email) = i.email AND u.two_factor_enabled
     AND EXISTS (SELECT 1 FROM public.two_factors t WHERE t.user_id = p_user AND t.verified)
     AND CASE i.kind
           WHEN 'reenrol' THEN i.target_user_id = p_user
                               AND public.staff_reenrol_usable(i.shop_id, i.target_user_id, i.email)
           ELSE NOT EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.user_id = p_user AND s.active)
         END
   FOR UPDATE OF i;
  IF v_id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.staff_invites
     SET enrolled_user_id = p_user, enrolled_session_id = p_session, enrolled_at = now(), updated_at = now()
   WHERE id = v_id;
  RETURN true;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.staff_invite_accept(p_hash text, p_user uuid, p_session uuid, p_mfa boolean, p_staff_id uuid)
 RETURNS TABLE(status text, shop_id uuid, invite_id uuid, role text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  i record;
  v_email text;
  v_staff record;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[A-Za-z0-9_-]{43}$' OR p_user IS NULL OR p_staff_id IS NULL THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::uuid, NULL::text;
    RETURN;
  END IF;
  -- P2-15 L3: one accept at a time per account, so a staff and an admin accept can't both pass "never both".
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_accept:' || p_user::text, 0));
  SELECT x.id, x.shop_id, x.email, x.role, x.kind, x.target_user_id, x.per_award_limit, x.can_reveal_phone, x.expires_at, x.invited_by,
         x.enrolled_user_id, x.enrolled_session_id, x.enrolled_at, x.accepted_at, x.revoked_at
    INTO i FROM public.staff_invites x WHERE x.token_hash = p_hash FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::uuid, NULL::text;
    RETURN;
  END IF;
  IF i.accepted_at IS NOT NULL THEN
    RETURN QUERY SELECT 'accepted_before'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  ELSIF i.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'revoked'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  ELSIF now() >= i.expires_at THEN
    RETURN QUERY SELECT 'expired'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  ELSIF i.kind = 'join' AND EXISTS (SELECT 1 FROM public.shops s WHERE s.id = i.shop_id AND s.status = 'closed') THEN
    RETURN QUERY SELECT 'shop_closed'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  END IF;
  SELECT u.email INTO v_email FROM public.users u WHERE u.id = p_user;
  IF v_email IS NULL OR lower(v_email) <> i.email
     OR EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = p_user) THEN
    RETURN QUERY SELECT 'wrong_account'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  END IF;
  -- C-135 (P2-13): a blocked or erased account, or one whose deletion is pending, joins no team.
  IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user AND (u.blocked_at IS NOT NULL OR u.erased_at IS NOT NULL))
     OR EXISTS (SELECT 1 FROM public.data_requests d
                 WHERE d.user_id = p_user AND d.kind = 'deletion' AND d.status = 'pending') THEN
    RETURN QUERY SELECT 'wrong_account'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  END IF;
  IF i.kind = 'reenrol' THEN
    -- The team row first: a removal under way is waited for, then seen.
    PERFORM 1 FROM public.shop_staff s WHERE s.shop_id = i.shop_id AND s.user_id = p_user FOR UPDATE;
    IF i.target_user_id <> p_user OR NOT public.staff_reenrol_usable(i.shop_id, i.target_user_id, i.email) THEN
      RETURN QUERY SELECT 'wrong_account'::text, NULL::uuid, i.id, NULL::text;
      RETURN;
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u JOIN public.two_factors t ON t.user_id = u.id
                  WHERE u.id = p_user AND u.two_factor_enabled AND t.verified) THEN
    RETURN QUERY SELECT 'no_totp'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  END IF;
  -- P5-14 fu-A-pwreset (plan rule 4): within 72 h of a password reset by emailed link, only with a second factor that
  -- was confirmed before it.
  IF public.password_reset_hold(p_user) = 'no_factor' THEN
    RETURN QUERY SELECT 'password_reset'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  END IF;
  -- coalesce: with no enrolment recorded the comparison is NULL, which must count as "no" (never as a pass).
  IF NOT coalesce(p_mfa, false) AND NOT coalesce(
       i.enrolled_user_id = p_user AND i.enrolled_session_id = p_session
       AND i.enrolled_at > now() - interval '1 hour', false) THEN
    RETURN QUERY SELECT 'needs_sign_in'::text, NULL::uuid, i.id, NULL::text;
    RETURN;
  END IF;
  IF i.kind = 'reenrol' THEN
    -- Only a factor enrolled under this very link closes it, whatever the session says.
    IF i.enrolled_user_id IS DISTINCT FROM p_user THEN
      RETURN QUERY SELECT 'needs_sign_in'::text, NULL::uuid, i.id, NULL::text;
      RETURN;
    END IF;
    -- Nothing on the team changes. Every session ends: the person signs in again, with password and code.
    UPDATE public.staff_invites SET accepted_at = now(), accepted_by = p_user, updated_at = now() WHERE id = i.id;
    DELETE FROM public.sessions s WHERE s.user_id = p_user;
    RETURN QUERY SELECT 'accepted'::text, i.shop_id, i.id, i.role::text;
    RETURN;
  END IF;
  SELECT s.id, s.active INTO v_staff FROM public.shop_staff s
   WHERE s.shop_id = i.shop_id AND s.user_id = p_user FOR UPDATE;
  IF FOUND AND v_staff.active THEN
    RETURN QUERY SELECT 'already_member'::text, i.shop_id, i.id, NULL::text;
    RETURN;
  ELSIF FOUND THEN
    UPDATE public.shop_staff
       SET role = i.role, per_award_limit = i.per_award_limit, can_reveal_phone = i.can_reveal_phone,
           active = true, invited_by = i.invited_by, updated_at = now()
     WHERE id = v_staff.id;
  ELSE
    INSERT INTO public.shop_staff (id, shop_id, user_id, role, per_award_limit, can_reveal_phone, active, invited_by)
    VALUES (p_staff_id, i.shop_id, p_user, i.role, i.per_award_limit, i.can_reveal_phone, true, i.invited_by);
  END IF;
  UPDATE public.staff_invites SET accepted_at = now(), accepted_by = p_user, updated_at = now() WHERE id = i.id;
  RETURN QUERY SELECT 'accepted'::text, i.shop_id, i.id, i.role::text;
END;
$function$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_invite_mark_enrolled(p_hash text, p_user uuid, p_session uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_session IS NULL THEN
    RETURN false;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_accept:' || p_user::text, 0));
  -- P5-14 fu-A-pwreset (plan rule 4): no new second factor within 72 h of a password reset by emailed link.
  IF public.password_reset_hold(p_user) IS NOT NULL THEN
    RETURN false;
  END IF;
  SELECT i.id INTO v_id
    FROM public.admin_invites i JOIN public.users u ON u.id = p_user
   WHERE i.token_hash = p_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND now() < i.expires_at
     AND lower(u.email) = i.email AND u.two_factor_enabled
     AND (i.kind = 'join' OR i.target_user_id = p_user)
     AND EXISTS (SELECT 1 FROM public.two_factors t WHERE t.user_id = p_user AND t.verified)
   FOR UPDATE OF i;
  IF v_id IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.admin_invites
     SET enrolled_user_id = p_user, enrolled_session_id = p_session, enrolled_at = now(), updated_at = now()
   WHERE id = v_id;
  RETURN true;
END;
$$;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.admin_invite_accept(p_hash text, p_user uuid, p_session uuid, p_mfa boolean)
RETURNS TABLE (status text, invite_id uuid, role text, kind text, reactivated boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  i record;
  v_email text;
  v_member record;
  v_reactivated boolean := false;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[A-Za-z0-9_-]{43}$' OR p_user IS NULL THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::text, NULL::text, false;
    RETURN;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_accept:' || p_user::text, 0));
  SELECT x.id, x.email, x.role, x.kind, x.target_user_id, x.expires_at, x.invited_by, x.enrolled_user_id,
         x.enrolled_session_id, x.enrolled_at, x.accepted_at, x.revoked_at
    INTO i FROM public.admin_invites x WHERE x.token_hash = p_hash FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'unknown'::text, NULL::uuid, NULL::text, NULL::text, false;
    RETURN;
  END IF;
  IF i.accepted_at IS NOT NULL THEN
    RETURN QUERY SELECT 'accepted_before'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  ELSIF i.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'revoked'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  ELSIF now() >= i.expires_at THEN
    RETURN QUERY SELECT 'expired'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  END IF;
  SELECT u.email INTO v_email FROM public.users u WHERE u.id = p_user;
  IF v_email IS NULL OR lower(v_email) <> i.email OR (i.kind = 'reenrol' AND i.target_user_id <> p_user) THEN
    RETURN QUERY SELECT 'wrong_account'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.users u WHERE u.id = p_user AND (u.blocked_at IS NOT NULL OR u.erased_at IS NOT NULL))
     OR EXISTS (SELECT 1 FROM public.data_requests d
                 WHERE d.user_id = p_user AND d.kind = 'deletion' AND d.status = 'pending')
     OR EXISTS (SELECT 1 FROM public.shop_staff s WHERE s.user_id = p_user AND s.active) THEN
    RETURN QUERY SELECT 'wrong_account'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.users u JOIN public.two_factors t ON t.user_id = u.id
                  WHERE u.id = p_user AND u.two_factor_enabled AND t.verified) THEN
    RETURN QUERY SELECT 'no_totp'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  END IF;
  -- P5-14 fu-A-pwreset (plan rule 4): within 72 h of a password reset by emailed link, only with a second factor that
  -- was confirmed before it.
  IF public.password_reset_hold(p_user) = 'no_factor' THEN
    RETURN QUERY SELECT 'password_reset'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  END IF;
  -- coalesce: with no enrolment recorded the comparison is NULL, which must count as "no" (never as a pass).
  IF NOT coalesce(p_mfa, false) AND NOT coalesce(
       i.enrolled_user_id = p_user AND i.enrolled_session_id = p_session
       AND i.enrolled_at > now() - interval '1 hour', false) THEN
    RETURN QUERY SELECT 'needs_sign_in'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  END IF;
  SELECT a.user_id, a.active INTO v_member FROM public.admin_members a WHERE a.user_id = p_user FOR UPDATE;
  IF i.kind = 'reenrol' THEN
    IF NOT FOUND OR NOT v_member.active THEN
      RETURN QUERY SELECT 'wrong_account'::text, i.id, NULL::text, i.kind::text, false;
      RETURN;
    END IF;
    UPDATE public.admin_invites SET accepted_at = now(), accepted_by = p_user, updated_at = now() WHERE id = i.id;
    RETURN QUERY SELECT 'accepted'::text, i.id, i.role::text, i.kind::text, false;
    RETURN;
  END IF;
  IF FOUND AND v_member.active THEN
    RETURN QUERY SELECT 'already_member'::text, i.id, NULL::text, i.kind::text, false;
    RETURN;
  ELSIF FOUND THEN
    v_reactivated := true;
    UPDATE public.admin_members
       SET role = i.role, active = true, invited_by = i.invited_by, updated_at = now()
     WHERE user_id = p_user;
  ELSE
    INSERT INTO public.admin_members (user_id, role, active, invited_by)
    VALUES (p_user, i.role, true, i.invited_by);
  END IF;
  UPDATE public.admin_invites SET accepted_at = now(), accepted_by = p_user, updated_at = now() WHERE id = i.id;
  RETURN QUERY SELECT 'accepted'::text, i.id, i.role::text, i.kind::text, v_reactivated;
END;
$$;--> statement-breakpoint

-- ── 7. An erasure (0153 §8, word for word but for the account's lock and the open password links) ───────────────────
CREATE OR REPLACE FUNCTION public.customer_erase(p_request uuid)
RETURNS TABLE (outcome text, user_id uuid, counts jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r record;
  u record;
  o record;
  v_email text;
  v_user uuid;
  n_sessions integer;
  n_codes integer;
  n_requests integer;
  n_exports integer;
  n_recoveries integer;
  n_staff integer;
  n_notes integer;
  n_notices integer;
  n_invites integer;
  n_admin_invites integer;
  n_photos integer;
  n_redacted integer;
  n_dead integer;
  n_saved integer;
  n_private integer;
  n_feedback integer;
  n_replies integer;
BEGIN
  SELECT d.id, d.user_id, d.kind, d.status INTO r FROM public.data_requests d WHERE d.id = p_request FOR UPDATE;
  IF NOT FOUND OR r.kind <> 'deletion' THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::jsonb;
    RETURN;
  END IF;
  v_user := r.user_id;
  -- P5-14 fu-A-pwreset: the account's lock first, as the two-step resets, the invites and the password resets take it.
  PERFORM pg_advisory_xact_lock(hashtextextended('invite_accept:' || v_user::text, 0));
  SELECT x.id, x.email, x.erased_at INTO u FROM public.users x WHERE x.id = v_user FOR UPDATE;
  IF FOUND AND u.erased_at IS NOT NULL THEN
    IF r.status = 'pending' THEN
      UPDATE public.data_requests d SET status = 'completed', finished_at = now() WHERE d.id = p_request;
    END IF;
    RETURN QUERY SELECT 'already'::text, v_user, NULL::jsonb;
    RETURN;
  END IF;
  IF NOT FOUND OR r.status <> 'pending' THEN
    RETURN QUERY SELECT 'not_pending'::text, v_user, NULL::jsonb;
    RETURN;
  END IF;
  IF EXISTS (SELECT 1 FROM public.admin_members a WHERE a.user_id = v_user) THEN
    RETURN QUERY SELECT 'admin'::text, v_user, NULL::jsonb;
    RETURN;
  END IF;
  -- [12] C-122: the only active owner of a shop that isn't closed can't be erased. Each shop's owners are locked the
  -- way the last-owner trigger locks them (advisory lock, then the other owners FOR UPDATE), so a concurrent
  -- transfer or demotion can't slip between this check and the delete below.
  FOR o IN SELECT s.id, s.shop_id FROM public.shop_staff s JOIN public.shops sh ON sh.id = s.shop_id
            WHERE s.user_id = v_user AND s.role = 'owner' AND s.active AND sh.status <> 'closed'
            ORDER BY s.shop_id LOOP
    PERFORM pg_advisory_xact_lock(hashtextextended('shop_owners:' || o.shop_id::text, 0));
    IF public.shop_lock_other_owners(o.shop_id, o.id) < 1 THEN
      RETURN QUERY SELECT 'sole_owner'::text, v_user, NULL::jsonb;
      RETURN;
    END IF;
  END LOOP;

  v_email := lower(u.email);
  -- The confirmation goes to the old address once (the job deletes this row when it has sent it).
  INSERT INTO public.erasure_notices (request_id, email) VALUES (p_request, v_email);

  -- Sign-in: every way in goes. [4] Better Auth keeps a link's address (or the user id) in `value`.
  DELETE FROM public.accounts a WHERE a.user_id = v_user;
  DELETE FROM public.two_factors t WHERE t.user_id = v_user;
  DELETE FROM public.passkeys p WHERE p.user_id = v_user;
  DELETE FROM public.sessions s WHERE s.user_id = v_user;
  GET DIAGNOSTICS n_sessions = ROW_COUNT;
  DELETE FROM public.verifications v
   WHERE public.erasure_names_email(v.identifier, v_email) OR public.erasure_names_email(v.value, v_email)
      OR strpos(coalesce(v.value, ''), v_user::text) > 0;

  -- P5-14 fu-A-pwreset: an open password link ends.
  UPDATE public.password_resets w SET revoked_at = now()
   WHERE w.user_id = v_user AND w.used_at IS NULL AND w.revoked_at IS NULL;

  -- The person: anonymised in place (the ids stay, so ledger and audit rows keep pointing at a pseudonym).
  UPDATE public.users x
     SET name = 'Former member', email = 'erased+' || v_user::text || '@erased.invalid', email_verified = false,
         image = NULL, two_factor_enabled = false, erased_at = now()
   WHERE x.id = v_user;
  UPDATE public.customer_profiles p
     SET full_name = 'Former member', phone_enc = NULL, phone_key_id = NULL, phone_hash = NULL,
         birthday_day = NULL, birthday_month = NULL, sound_on = NULL, reduce_motion = NULL,
         is_adult_confirmed = false, adult_confirmed_at = NULL, age_declared_at = NULL, erased_at = now()
   WHERE p.user_id = v_user;
  -- [9] the admins' block reasons are free text about the person.
  UPDATE public.account_blocks b SET reason = NULL, unblock_reason = NULL
   WHERE b.user_id = v_user AND (b.reason IS NOT NULL OR b.unblock_reason IS NOT NULL);
  -- C-115: the shops' notes about them (free text).
  DELETE FROM public.member_notes n WHERE n.member_user_id = v_user;
  GET DIAGNOSTICS n_notes = ROW_COUNT;

  -- Nothing new happens for them: live codes voided, open requests cancelled (and a shop's note on any request
  -- of theirs dropped: free text), open exports cancelled and ready ones' links ended [11], live recoveries cancelled.
  UPDATE public.redemption_codes c SET status = 'voided', voided_at = now(), void_reason = 'erased'
   WHERE c.status = 'live' AND c.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user);
  GET DIAGNOSTICS n_codes = ROW_COUNT;
  UPDATE public.point_requests q SET status = 'cancelled', decided_at = now()
   WHERE q.user_id = v_user AND q.status IN ('pending', 'awaiting_owner');
  GET DIAGNOSTICS n_requests = ROW_COUNT;
  UPDATE public.point_requests q SET reject_note = NULL WHERE q.user_id = v_user AND q.reject_note IS NOT NULL;
  UPDATE public.data_requests d SET status = 'cancelled', finished_at = now()
   WHERE d.user_id = v_user AND d.kind = 'export' AND d.status = 'pending';
  GET DIAGNOSTICS n_exports = ROW_COUNT;
  UPDATE public.data_requests d SET link_token_hash = NULL, link_expires_at = NULL
   WHERE d.user_id = v_user AND d.kind = 'export' AND d.link_token_hash IS NOT NULL;
  UPDATE public.account_recoveries a
     SET status = 'cancelled', cancelled_at = now(), cancel_source = 'erasure', new_email = NULL,
         confirm_token_hash = NULL, cancel_token_hash = NULL
   WHERE a.user_id = v_user AND a.status IN ('open', 'approved');
  GET DIAGNOSTICS n_recoveries = ROW_COUNT;
  -- Every request of theirs (all ended now) loses the addresses: the old one, the new one's key and masked form.
  UPDATE public.account_recoveries a
     SET old_email = NULL, new_email_masked = 'erased',
         new_email_key = substr(md5(a.id::text || clock_timestamp()::text || random()::text), 1, 22)
   WHERE a.user_id = v_user;

  -- Teams: every row goes, except a closed shop's last active owner (the last-owner trigger keeps that one) [12].
  DELETE FROM public.shop_staff s
   WHERE s.user_id = v_user
     AND NOT (s.role = 'owner' AND s.active
              AND EXISTS (SELECT 1 FROM public.shops sh WHERE sh.id = s.shop_id AND sh.status = 'closed')
              AND NOT EXISTS (SELECT 1 FROM public.shop_staff x
                               WHERE x.shop_id = s.shop_id AND x.role = 'owner' AND x.active AND x.id <> s.id));
  GET DIAGNOSTICS n_staff = ROW_COUNT;
  -- [4] Invites to the old address, and re-enrolment links made for them (P5-14): open ones revoked; every one's address replaced.
  UPDATE public.staff_invites i SET revoked_at = now(), updated_at = now()
   WHERE (i.email = v_email OR i.target_user_id = v_user) AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  UPDATE public.staff_invites i SET email = 'erased+' || i.id::text || '@erased.invalid', updated_at = now()
   WHERE i.email = v_email OR i.target_user_id = v_user;
  GET DIAGNOSTICS n_invites = ROW_COUNT;
  -- P2-C close (P2-15 security review M-1): admin team invites to the old address, the same way. An accepted one
  -- belongs to an admin, who is refused above, or to a former admin, whose address goes all the same.
  UPDATE public.admin_invites i SET revoked_at = now(), updated_at = now()
   WHERE i.email = v_email AND i.accepted_at IS NULL AND i.revoked_at IS NULL;
  UPDATE public.admin_invites i SET email = 'erased+' || i.id::text || '@erased.invalid', updated_at = now()
   WHERE i.email = v_email;
  GET DIAGNOSTICS n_admin_invites = ROW_COUNT;

  -- Their own notices go; queued and dead-lettered jobs carry ids only, but any that name the address are redacted.
  DELETE FROM public.notifications n WHERE n.user_id = v_user;
  GET DIAGNOSTICS n_notices = ROW_COUNT;
  -- C-200: their saved offers (bookmarks: their own preference, nothing a shop or the ledger needs).
  DELETE FROM public.saved_offers so WHERE so.user_id = v_user;
  GET DIAGNOSTICS n_saved = ROW_COUNT;
  -- C-204: the private offers they were sent (their own Accept / Skip; the shop never reads them). Their claims stay,
  -- pseudonymous like the ledger (the offer's stock and per-customer limit count them); their live claim codes were
  -- voided with the redeem codes above (C-71's rule, as on leaving).
  DELETE FROM public.private_offers po
   WHERE po.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user);
  GET DIAGNOSTICS n_private = ROW_COUNT;
  -- P3-01: the words of their private feedback go; its rating, chips and date stay with the shop.
  UPDATE public.feedback f SET note = NULL
   WHERE f.note IS NOT NULL
     AND f.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user);
  GET DIAGNOSTICS n_feedback = ROW_COUNT;
  -- P3-03: so do the words of the shops' replies to it (they may name the customer).
  UPDATE public.feedback_replies fr SET body = NULL
   WHERE fr.body IS NOT NULL
     AND fr.feedback_id IN (SELECT f.id FROM public.feedback f JOIN public.memberships m ON m.id = f.membership_id
                             WHERE m.user_id = v_user);
  GET DIAGNOSTICS n_replies = ROW_COUNT;
  UPDATE public.outbox x SET payload = '{"redacted":"erasure"}'::jsonb, last_error = NULL
   WHERE public.erasure_names_email(x.payload::text, v_email) OR public.erasure_names_email(x.last_error, v_email);
  GET DIAGNOSTICS n_redacted = ROW_COUNT;
  UPDATE public.failed_jobs f SET payload = '{"redacted":"erasure"}'::jsonb, error = '[redacted]'
   WHERE public.erasure_names_email(f.payload::text, v_email) OR public.erasure_names_email(f.error, v_email);
  GET DIAGNOSTICS n_dead = ROW_COUNT;

  -- Receipt photos: released now; the job deletes their files after the commit (the hourly sweep if it can't).
  UPDATE public.uploads up SET released_at = now()
   WHERE up.status = 'ready' AND up.released_at IS NULL
     AND up.id IN (SELECT rc.photo_upload_id FROM public.receipts rc
                    WHERE rc.photo_upload_id IS NOT NULL
                      AND rc.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = v_user));
  GET DIAGNOSTICS n_photos = ROW_COUNT;

  UPDATE public.data_requests d SET status = 'completed', finished_at = now() WHERE d.id = p_request;
  RETURN QUERY SELECT 'erased'::text, v_user, jsonb_build_object(
    'sessions', n_sessions, 'codes', n_codes, 'requests', n_requests, 'exports', n_exports,
    'recoveries', n_recoveries, 'teams', n_staff, 'notes', n_notes, 'notices', n_notices, 'invites', n_invites,
    'photos', n_photos, 'redactedJobs', n_redacted + n_dead, 'savedOffers', n_saved,
    'privateOffers', n_private, 'feedbackNotes', n_feedback,
    'feedbackReplies', n_replies, 'adminInvites', n_admin_invites);
END;
$$;
