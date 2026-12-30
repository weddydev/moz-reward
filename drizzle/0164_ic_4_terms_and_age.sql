-- IC-4 step B (docs/plans/countries.md): the Terms of Use agreement on the customer's profile, and 18+ outside the UK.
-- * customer_profiles.terms_version, terms_agreed_at: which wording was agreed at joining and when; both or neither.
--   Nullable, no row is written: NULL = never asked (every profile made before this release, or by the release before it).
-- * customer_profiles_guard (from 0074, otherwise word for word): a customer sets only this pair, only with now(), on
--   INSERT too. Which version is today's is the service's rule (src/server/services/join.ts).
-- * memberships_customer_guard (from 0034, otherwise word for word): a new or re-opened membership at a shop outside the
--   UK needs is_adult_confirmed. Current members keep scanning. UK shops: nothing changes.
-- The CHECK binds every write from now on (NOT VALID); every row from before holds two NULLs. 0165 validates it.
-- Expand only. The release before this one keeps working; it can't join a customer without the 18+ flag to a shop abroad.
-- CREATE OR REPLACE keeps the owner, the grants and the triggers; both stay invoker functions with their search_path.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD COLUMN "terms_version" text;--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD COLUMN "terms_agreed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "customer_profiles" ADD CONSTRAINT "customer_profiles_terms_pair" CHECK (("customer_profiles"."terms_version" IS NULL) = ("customer_profiles"."terms_agreed_at" IS NULL) AND char_length("customer_profiles"."terms_version") BETWEEN 1 AND 32) NOT VALID;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.customer_profiles_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  -- What a customer may change on their own profile, plus the column the DB maintains itself. Everything else
  -- is protected by default, so a new column is too (tests/integration/profile-guard.test.ts classifies them).
  customer_writable CONSTANT text[] := ARRAY['full_name', 'phone_enc', 'phone_key_id', 'phone_hash',
    'birthday_day', 'birthday_month', 'sound_on', 'reduce_motion', 'terms_version', 'terms_agreed_at',
    'updated_at'];
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.user_id IS DISTINCT FROM OLD.user_id
      OR NEW.member_id IS DISTINCT FROM OLD.member_id
      OR NEW.created_at IS DISTINCT FROM OLD.created_at
      OR (OLD.age_declared_at IS NOT NULL AND NEW.age_declared_at IS DISTINCT FROM OLD.age_declared_at
          AND NOT (NEW.age_declared_at IS NULL AND OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL
                   AND current_user <> 'moz_app'))) THEN
    RAISE EXCEPTION 'customer_profiles: user_id, member_id, created_at and age_declared_at never change'
      USING ERRCODE = 'restrict_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.erased_at IS NOT NULL AND NEW.erased_at IS DISTINCT FROM OLD.erased_at THEN
    RAISE EXCEPTION 'customer_profiles: an erased profile stays erased' USING ERRCODE = 'restrict_violation';
  END IF;
  -- Only the web role is limited further; the worker (erasure) and migrations are not.
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.is_adult_confirmed OR NEW.adult_confirmed_at IS NOT NULL OR NEW.erased_at IS NOT NULL
       OR NEW.age_declared_at IS DISTINCT FROM now()
       OR (NEW.terms_version IS NOT NULL OR NEW.terms_agreed_at IS NOT NULL)
          AND (NEW.terms_version IS NULL OR NEW.terms_agreed_at IS DISTINCT FROM now())
       OR NEW.created_at <> now() OR NEW.updated_at <> now() THEN
      RAISE EXCEPTION 'customer_profiles: a customer may not set server-owned columns'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - customer_writable) IS DISTINCT FROM (to_jsonb(OLD) - customer_writable) THEN
    RAISE EXCEPTION 'customer_profiles: a customer may change only their name, phone, birthday and preferences'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The terms agreement (IC-4) changes only as a whole, to this moment; it is never taken back or given another time.
  IF (NEW.terms_version, NEW.terms_agreed_at) IS DISTINCT FROM (OLD.terms_version, OLD.terms_agreed_at)
     AND (NEW.terms_version IS NULL OR NEW.terms_agreed_at IS DISTINCT FROM now()) THEN
    RAISE EXCEPTION 'customer_profiles: agreeing to the terms records the version and this moment'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint

CREATE OR REPLACE FUNCTION public.memberships_customer_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  customer_writable CONSTANT text[] := ARRAY['muted', 'marketing_opt_in', 'left_at', 'updated_at'];
  staff_writable CONSTANT text[] := ARRAY['purchase_count', 'last_visit_at', 'progress_gold', 'ingots_completed',
    'ingot_started_at', 'milestones_reached', 'gold_shortfall', 'tier', 'streak_weeks', 'streak_last_week_start',
    'updated_at'];
  writable text[];
BEGIN
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.purchase_count <> 0 OR NEW.last_visit_at IS NOT NULL
       OR NEW.progress_gold <> 0 OR NEW.ingots_completed <> 0
       OR NEW.ingot_started_at IS NOT NULL OR NEW.milestones_reached <> '{}'::smallint[]
       OR NEW.gold_shortfall <> 0 OR NEW.tier <> 'bronze' OR NEW.streak_weeks <> 0
       OR NEW.streak_last_week_start IS NOT NULL
       OR NEW.joined_at <> now() OR NEW.created_at <> now() OR NEW.updated_at <> now() THEN
      RAISE EXCEPTION 'memberships: a join may not set server-owned columns'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  ELSE
    -- Their own membership is the member's whatever the scope (a team member mutes or leaves it like anyone);
    -- customer_writable holds no loyalty column, so it is never a path to self-award.
    IF OLD.user_id = public.app_user_id() THEN
      writable := customer_writable;
    ELSIF public.app_scope() = 'shop' AND public.app_in_shop() AND OLD.shop_id = public.app_shop_id()
          AND OLD.user_id <> public.app_user_id() THEN
      writable := staff_writable;
    ELSE
      RAISE EXCEPTION 'memberships: not a membership this scope may change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (to_jsonb(NEW) - writable) IS DISTINCT FROM (to_jsonb(OLD) - writable) THEN
      RAISE EXCEPTION 'memberships: % may change only %', CASE WHEN writable = customer_writable
        THEN 'a member' ELSE 'the shop''s team' END, array_to_string(writable, ', ')
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF writable = staff_writable
       AND (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
      IF NEW.ingots_completed < OLD.ingots_completed OR NEW.purchase_count < OLD.purchase_count
         OR array_position(enum_range(NULL::membership_tier), NEW.tier)
            < array_position(enum_range(NULL::membership_tier), OLD.tier) THEN
        RAISE EXCEPTION 'memberships: ingots, tier and visits never go down'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      -- A 0-gold redeem row (P1-16) is not a reason to change progress (0034).
      IF NOT EXISTS (SELECT 1 FROM public.ledger_entries l
                     WHERE l.membership_id = OLD.id AND l.tx_id = txid_current()
                       AND l.created_by = public.app_user_id() AND l.type <> 'redeem') THEN
        RAISE EXCEPTION 'memberships: loyalty state changes only with a ledger entry in the same transaction'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;
  END IF;
  -- A join (insert) or a rejoin (left_at set → null): suspended, closed and pending shops take no members
  -- (restricted plans still do, PRODUCT §15).
  IF (TG_OP = 'INSERT' OR (OLD.left_at IS NOT NULL AND NEW.left_at IS NULL))
     AND NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = NEW.shop_id
                     AND s.status IN ('active', 'expiring', 'grace', 'restricted')) THEN
    RAISE EXCEPTION 'memberships: this shop is not taking new members'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- IC-4: a join or rejoin outside the UK needs the member's own 18+ confirmation. A repeat scan is an INSERT ... ON
  -- CONFLICT DO NOTHING and this trigger fires before the conflict is seen, so a current member is let through (H2).
  IF (TG_OP = 'INSERT' OR (OLD.left_at IS NOT NULL AND NEW.left_at IS NULL))
     AND NOT EXISTS (SELECT 1 FROM public.shops s WHERE s.id = NEW.shop_id AND s.country = 'GB')
     AND NOT EXISTS (SELECT 1 FROM public.customer_profiles c
                     WHERE c.user_id = NEW.user_id AND c.is_adult_confirmed AND c.erased_at IS NULL)
     AND NOT (TG_OP = 'INSERT' AND EXISTS (SELECT 1 FROM public.memberships m
                     WHERE m.user_id = NEW.user_id AND m.shop_id = NEW.shop_id AND m.left_at IS NULL)) THEN
    RAISE EXCEPTION 'memberships: a shop outside the UK takes only members confirmed as 18 or over'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
