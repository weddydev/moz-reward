-- P3-11 Refer a friend (PRODUCT §4, §10; SECURITY §6; COMPLIANCE §2.6–2.7; rules src/lib/referrals.ts; plan
-- docs/plans/P3-11.md; DECISIONS 6 Dec "P3-11"):
-- * referral_settings: the shop's bonus (gold each side, 1–1000) or null = off. The owner writes it; the team and the
--   shop's current members read it (the invite card says what both get).
-- * referral_codes: a member's own invite code (random, never the member ID), one per membership. The member creates
--   it for a current membership; nobody changes it; erasure deletes it.
-- * referrals: one per friend's membership. Only referral_attribute (SECURITY DEFINER, owner moz_referral) inserts,
--   inside the join that created that membership (joined_at = now(): a rejoin is never attributed, C-72). The worker's
--   device screen moves `pending` to `eligible` or `rejected`; the team's approval that pays it (`rewarded`) or finds
--   referrals off (`lapsed`) closes an `eligible` one, once, for a request it approved in this transaction, with the
--   setting in force now and the referrer's monthly cap (10 per UK calendar month). Membership ids only.
-- * ledger_entries_guard (replaces 0068's): the web role writes `bonus_referral` only beside the referral this user
--   rewarded in this transaction, for exactly its gold. rewards_guard (replaces 0059's): a referrer's bonus-only award
--   may unlock rewards (no request of their own).
-- * Erasure (COMPLIANCE §2.7): the update that erases a customer profile deletes their invite codes (their links stop);
--   referrals stay, pseudonymous like the ledger. Retention (COMPLIANCE §2.6 "Referrals"): the daily purge deletes a
--   referral 24 months after its qualifying approval (or after the friend joined, when there was none);
--   referrals_retention_guard stops the worker deleting one sooner.
-- contract: none needed (three new tables, a new definer and its role, two guard functions replaced with an added case).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE TABLE "referral_codes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"code" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "referral_codes_code_shape" CHECK ("referral_codes"."code" ~ '^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{10}$')
);
--> statement-breakpoint
CREATE TABLE "referral_settings" (
	"shop_id" uuid PRIMARY KEY NOT NULL,
	"bonus_gold" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "referral_settings_bonus" CHECK ("referral_settings"."bonus_gold" IS NULL OR "referral_settings"."bonus_gold" BETWEEN 1 AND 1000)
);
--> statement-breakpoint
CREATE TABLE "referrals" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"referrer_membership_id" uuid NOT NULL,
	"referee_membership_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"screened_at" timestamp with time zone,
	"reject_reason" text,
	"referee_gold" integer,
	"referrer_gold" integer,
	"referrer_outcome" text,
	"request_id" uuid,
	"receipt_id" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "referrals_status_shape" CHECK ("referrals"."status" IN ('pending', 'eligible', 'rewarded', 'lapsed', 'rejected')
          AND "referrals"."referrer_membership_id" <> "referrals"."referee_membership_id"
          AND ("referrals"."status" = 'pending') = ("referrals"."screened_at" IS NULL)
          AND ("referrals"."status" = 'rejected') = ("referrals"."reject_reason" IS NOT NULL)
          AND ("referrals"."reject_reason" IS NULL OR "referrals"."reject_reason" IN ('same_device'))
          AND ("referrals"."status" IN ('rewarded', 'lapsed')) = ("referrals"."decided_at" IS NOT NULL)
          AND ("referrals"."status" IN ('rewarded', 'lapsed')) = ("referrals"."request_id" IS NOT NULL)
          AND ("referrals"."status" IN ('rewarded', 'lapsed')) = ("referrals"."decided_by" IS NOT NULL)
          AND ("referrals"."status" = 'rewarded') = ("referrals"."referrer_outcome" IS NOT NULL)
          AND ("referrals"."status" = 'rewarded') = ("referrals"."referee_gold" IS NOT NULL)
          AND ("referrals"."status" = 'rewarded') = ("referrals"."referrer_gold" IS NOT NULL)
          AND ("referrals"."status" = 'rewarded') = ("referrals"."receipt_id" IS NOT NULL)),
	CONSTRAINT "referrals_gold" CHECK (("referrals"."referee_gold" IS NULL OR "referrals"."referee_gold" BETWEEN 1 AND 1000)
          AND ("referrals"."referrer_gold" IS NULL OR "referrals"."referrer_gold" = 0 OR "referrals"."referrer_gold" = "referrals"."referee_gold")
          AND ("referrals"."referrer_outcome" IS NULL OR "referrals"."referrer_outcome" IN ('paid', 'cap', 'left', 'approver'))
          AND ("referrals"."referrer_outcome" IS NULL OR ("referrals"."referrer_outcome" = 'paid') = ("referrals"."referrer_gold" > 0)))
);
--> statement-breakpoint
ALTER TABLE "referral_codes" ADD CONSTRAINT "referral_codes_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_codes" ADD CONSTRAINT "referral_codes_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral_settings" ADD CONSTRAINT "referral_settings_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referrer_membership_id_memberships_id_fk" FOREIGN KEY ("referrer_membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referee_membership_id_memberships_id_fk" FOREIGN KEY ("referee_membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "referral_codes_code_uq" ON "referral_codes" USING btree ("code");--> statement-breakpoint
CREATE UNIQUE INDEX "referral_codes_membership_uq" ON "referral_codes" USING btree ("membership_id");--> statement-breakpoint
CREATE INDEX "referral_codes_shop_idx" ON "referral_codes" USING btree ("shop_id");--> statement-breakpoint
CREATE UNIQUE INDEX "referrals_referee_uq" ON "referrals" USING btree ("referee_membership_id");--> statement-breakpoint
CREATE INDEX "referrals_referrer_decided_idx" ON "referrals" USING btree ("referrer_membership_id","decided_at");--> statement-breakpoint
CREATE INDEX "referrals_shop_status_idx" ON "referrals" USING btree ("shop_id","status");--> statement-breakpoint
CREATE INDEX "referrals_receipt_idx" ON "referrals" USING btree ("receipt_id") WHERE "referrals"."receipt_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "referrals_retention_idx" ON "referrals" USING btree (coalesce("decided_at", "created_at"));--> statement-breakpoint

-- ── grants and RLS ──────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON referral_settings, referral_codes, referrals FROM PUBLIC, moz_auth, moz_app;--> statement-breakpoint
REVOKE TRUNCATE, REFERENCES, TRIGGER ON referral_settings, referral_codes, referrals FROM moz_worker;--> statement-breakpoint
GRANT SELECT, INSERT ON referral_settings TO moz_app;--> statement-breakpoint
GRANT UPDATE (bonus_gold, updated_at) ON referral_settings TO moz_app;--> statement-breakpoint
GRANT SELECT, INSERT ON referral_codes TO moz_app;--> statement-breakpoint
GRANT SELECT ON referrals TO moz_app;--> statement-breakpoint
GRANT UPDATE (status, referee_gold, referrer_gold, referrer_outcome, request_id, receipt_id, decided_by, decided_at,
  updated_at) ON referrals TO moz_app;--> statement-breakpoint
ALTER TABLE referral_settings ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE referral_settings FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE referral_codes ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE referral_codes FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE referrals ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE referrals FORCE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY referral_settings_team_read ON referral_settings AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE POLICY referral_settings_member_read ON referral_settings AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND EXISTS (
    SELECT 1 FROM memberships m WHERE m.shop_id = referral_settings.shop_id
       AND m.user_id = (SELECT app_user_id()) AND m.left_at IS NULL));--> statement-breakpoint
CREATE POLICY referral_settings_owner_insert ON referral_settings AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner');--> statement-breakpoint
CREATE POLICY referral_settings_owner_update ON referral_settings AS PERMISSIVE FOR UPDATE TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner')
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_shop_role()) = 'owner');--> statement-breakpoint
CREATE POLICY referral_codes_own_read ON referral_codes AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND EXISTS (
    SELECT 1 FROM memberships m WHERE m.id = referral_codes.membership_id
       AND m.user_id = (SELECT app_user_id())));--> statement-breakpoint
CREATE POLICY referral_codes_own_insert ON referral_codes AS PERMISSIVE FOR INSERT TO moz_app
  WITH CHECK ((SELECT app_scope()) = 'customer' AND EXISTS (
    SELECT 1 FROM memberships m WHERE m.id = referral_codes.membership_id AND m.shop_id = referral_codes.shop_id
       AND m.user_id = (SELECT app_user_id()) AND m.left_at IS NULL));--> statement-breakpoint
CREATE POLICY referrals_team_read ON referrals AS PERMISSIVE FOR SELECT TO moz_app
  USING (shop_id = (SELECT app_read_shop_id()));--> statement-breakpoint
CREATE POLICY referrals_party_read ON referrals AS PERMISSIVE FOR SELECT TO moz_app
  USING ((SELECT app_scope()) = 'customer' AND EXISTS (
    SELECT 1 FROM memberships m WHERE m.id IN (referrals.referee_membership_id, referrals.referrer_membership_id)
       AND m.user_id = (SELECT app_user_id())));--> statement-breakpoint
CREATE POLICY referrals_team_decide ON referrals AS PERMISSIVE FOR UPDATE TO moz_app
  USING (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop()))
  WITH CHECK (shop_id = (SELECT app_shop_id()) AND (SELECT app_in_shop()));--> statement-breakpoint
CREATE TRIGGER referral_settings_set_updated_at BEFORE UPDATE ON referral_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint
CREATE TRIGGER referrals_set_updated_at BEFORE UPDATE ON referrals
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();--> statement-breakpoint

-- ── referral_codes never change (a new link is a new membership) ─────────────────────────────────────────────
CREATE TRIGGER referral_codes_no_update BEFORE UPDATE ON referral_codes
  FOR EACH ROW EXECUTE FUNCTION public.reject_mutation();--> statement-breakpoint
CREATE TRIGGER referral_codes_no_truncate BEFORE TRUNCATE ON referral_codes
  FOR EACH STATEMENT EXECUTE FUNCTION public.reject_mutation();--> statement-breakpoint

-- ── the referrals guard ─────────────────────────────────────────────────────────────────────────────────────
CREATE FUNCTION public.referrals_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_bonus integer;
  v_paid integer;
BEGIN
  IF (NEW.id, NEW.shop_id, NEW.referrer_membership_id, NEW.referee_membership_id, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.shop_id, OLD.referrer_membership_id, OLD.referee_membership_id, OLD.created_at) THEN
    RAISE EXCEPTION 'referrals: a referral''s shop and members never change'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.status IN ('rewarded', 'lapsed', 'rejected') THEN
    IF (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at') THEN
      RAISE EXCEPTION 'referrals: a closed referral does not change'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user = 'moz_worker' THEN
    -- The device screen: pending → eligible or rejected, stamped now; nothing else.
    IF OLD.status <> 'pending' OR NEW.status NOT IN ('eligible', 'rejected') OR NEW.screened_at IS DISTINCT FROM now()
       OR (to_jsonb(NEW) - ARRAY['status', 'screened_at', 'reject_reason', 'updated_at'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'screened_at', 'reject_reason', 'updated_at']) THEN
      RAISE EXCEPTION 'referrals: the worker only screens a pending referral, now'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  -- The team's approval: an eligible referral closes once, in the transaction that approved the friend's request.
  IF OLD.status <> 'eligible' OR NEW.status NOT IN ('rewarded', 'lapsed')
     OR public.app_scope() IS DISTINCT FROM 'shop' OR NOT public.app_in_shop()
     OR OLD.shop_id IS DISTINCT FROM public.app_shop_id()
     OR NEW.decided_by IS DISTINCT FROM public.app_user_id() OR NEW.decided_at IS DISTINCT FROM now()
     OR NOT EXISTS (SELECT 1 FROM public.point_requests r
                     WHERE r.id = NEW.request_id AND r.membership_id = OLD.referee_membership_id
                       AND r.status = 'approved' AND r.decided_by = public.app_user_id() AND r.decided_at = now()) THEN
    RAISE EXCEPTION 'referrals: closed only by the approval of the friend''s request, in its transaction'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT s.bonus_gold INTO v_bonus FROM public.referral_settings s WHERE s.shop_id = OLD.shop_id;
  IF NEW.status = 'lapsed' THEN
    IF v_bonus IS NOT NULL THEN
      RAISE EXCEPTION 'referrals: a referral lapses only while referrals are off'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF v_bonus IS NULL OR NEW.referee_gold IS DISTINCT FROM v_bonus THEN
    RAISE EXCEPTION 'referrals: the bonus is the shop''s setting in force at the approval'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.referrer_outcome = 'paid' THEN
    IF NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.id = OLD.referrer_membership_id
                     AND m.left_at IS NULL AND m.user_id <> public.app_user_id()) THEN
      RAISE EXCEPTION 'referrals: no bonus for a referrer who left, or for the approver''s own account'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT count(*) INTO v_paid FROM public.referrals f
     WHERE f.referrer_membership_id = OLD.referrer_membership_id AND f.status = 'rewarded' AND f.referrer_gold > 0
       AND f.decided_at >= (date_trunc('month', now() AT TIME ZONE 'Europe/London') AT TIME ZONE 'Europe/London');
    IF v_paid >= 10 THEN
      RAISE EXCEPTION 'referrals: the referrer already had 10 bonuses this month'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.referrals_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER referrals_guard BEFORE UPDATE ON referrals
  FOR EACH ROW EXECUTE FUNCTION public.referrals_guard();--> statement-breakpoint

-- ── attribution at join: the definer's owner ────────────────────────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'moz_referral') THEN
    CREATE ROLE moz_referral NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END;
$$;--> statement-breakpoint
GRANT moz_referral TO CURRENT_USER;--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO moz_referral;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_user_id() TO moz_referral;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.app_scope() TO moz_referral;--> statement-breakpoint
GRANT SELECT (id, user_id, shop_id, left_at, joined_at) ON memberships TO moz_referral;--> statement-breakpoint
CREATE POLICY memberships_referral_read ON memberships AS PERMISSIVE FOR SELECT TO moz_referral USING (true);--> statement-breakpoint
GRANT SELECT (shop_id, membership_id, code) ON referral_codes TO moz_referral;--> statement-breakpoint
CREATE POLICY referral_codes_referral_read ON referral_codes AS PERMISSIVE FOR SELECT TO moz_referral
  USING (true);--> statement-breakpoint
GRANT INSERT (id, shop_id, referrer_membership_id, referee_membership_id) ON referrals TO moz_referral;--> statement-breakpoint
CREATE POLICY referrals_referral_insert ON referrals AS PERMISSIVE FOR INSERT TO moz_referral
  WITH CHECK (status = 'pending');--> statement-breakpoint
-- The caller's own membership, created in this transaction (a rejoin keeps its old joined_at: `not_new`). Returns an
-- outcome code only (src/lib/referrals.ts ATTRIBUTION_OUTCOMES); the referrer's identity never leaves the database.
CREATE FUNCTION public.referral_attribute(p_id uuid, p_code text, p_membership uuid)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  v_user uuid := public.app_user_id();
  v_member record;
  v_code record;
BEGIN
  IF public.app_scope() IS DISTINCT FROM 'customer' OR v_user IS NULL THEN
    RAISE EXCEPTION 'referral_attribute: a signed-in customer only' USING ERRCODE = '42501';
  END IF;
  IF p_id IS NULL OR p_code IS NULL OR p_membership IS NULL THEN
    RAISE EXCEPTION 'referral_attribute: invalid arguments' USING ERRCODE = '22023';
  END IF;
  SELECT m.id, m.shop_id, m.joined_at INTO v_member FROM public.memberships m
   WHERE m.id = p_membership AND m.user_id = v_user AND m.left_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'referral_attribute: not the caller''s current membership' USING ERRCODE = '42501';
  END IF;
  IF v_member.joined_at <> now() THEN
    RETURN 'not_new';
  END IF;
  SELECT c.shop_id, c.membership_id, m.user_id, m.left_at INTO v_code
    FROM public.referral_codes c JOIN public.memberships m ON m.id = c.membership_id
   WHERE c.code = p_code;
  IF NOT FOUND THEN
    RETURN 'unknown';
  END IF;
  IF v_code.user_id = v_user THEN
    RETURN 'self';
  END IF;
  IF v_code.shop_id <> v_member.shop_id THEN
    RETURN 'other_shop';
  END IF;
  IF v_code.left_at IS NOT NULL THEN
    RETURN 'referrer_left';
  END IF;
  INSERT INTO public.referrals (id, shop_id, referrer_membership_id, referee_membership_id)
    VALUES (p_id, v_member.shop_id, v_code.membership_id, v_member.id);
  RETURN 'attributed';
END;
$$;--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO moz_referral;--> statement-breakpoint
ALTER FUNCTION public.referral_attribute(uuid, text, uuid) OWNER TO moz_referral;--> statement-breakpoint
REVOKE CREATE ON SCHEMA public FROM moz_referral;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.referral_attribute(uuid, text, uuid) FROM PUBLIC;--> statement-breakpoint
GRANT EXECUTE ON FUNCTION public.referral_attribute(uuid, text, uuid) TO moz_app;--> statement-breakpoint

-- ── bonus_referral rows and the rewards they unlock (both guards replaced with one added case) ──────────────
CREATE OR REPLACE FUNCTION public.ledger_entries_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  req record;
  rcpt record;
  awarded integer;
  code record;
  rf record;
BEGIN
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF public.app_scope() IS DISTINCT FROM 'shop' OR NOT public.app_in_shop()
     OR NEW.shop_id IS DISTINCT FROM public.app_shop_id()
     OR NEW.created_by IS DISTINCT FROM public.app_user_id()
     OR NEW.created_at <> now() OR NEW.tx_id <> txid_current() THEN
    RAISE EXCEPTION 'ledger_entries: only the shop''s team writes its ledger, stamped by the database'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.id = NEW.membership_id
                   AND m.shop_id = NEW.shop_id AND m.user_id <> public.app_user_id()) THEN
    RAISE EXCEPTION 'ledger_entries: not a member of this shop (or the writer''s own membership)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.type IN ('earn', 'bonus_streak') THEN
    SELECT r.id, r.award_gold INTO req FROM public.point_requests r
     WHERE r.id = NEW.request_id AND r.membership_id = NEW.membership_id AND r.status = 'approved'
       AND r.decided_by = public.app_user_id() AND r.decided_at = now();
    IF req.id IS NULL OR NEW.idempotency_key <> req.id::text || ':' || NEW.type::text THEN
      RAISE EXCEPTION 'ledger_entries: gold only for a request this user approved in this transaction'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT coalesce(sum(l.points), 0) INTO awarded FROM public.ledger_entries l
     WHERE l.request_id = req.id AND l.type IN ('earn', 'bonus_streak');
    IF awarded + NEW.points > req.award_gold THEN
      RAISE EXCEPTION 'ledger_entries: more gold than the approved award'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.type = 'reversal' THEN
    SELECT c.id, c.request_id, c.created_by, c.created_at INTO rcpt FROM public.receipts c
     WHERE c.id = NEW.receipt_id AND c.membership_id = NEW.membership_id AND c.shop_id = NEW.shop_id;
    IF rcpt.id IS NULL OR NEW.idempotency_key <> rcpt.id::text || ':reversal'
       OR NOT (public.app_shop_role() = 'owner'
               OR (rcpt.created_by = public.app_user_id() AND rcpt.created_at > now() - interval '15 minutes')) THEN
      RAISE EXCEPTION 'ledger_entries: a reversal needs the owner, or the award''s own approver within 15 minutes'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT coalesce(sum(l.points), 0) INTO awarded FROM public.ledger_entries l
     WHERE l.request_id = rcpt.request_id AND l.type IN ('earn', 'bonus_streak');
    IF NEW.points <> -awarded THEN
      RAISE EXCEPTION 'ledger_entries: a reversal takes back exactly the receipt''s gold'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.type = 'bonus_referral' THEN
    -- P3-11: exactly the gold of the referral this user rewarded in this transaction: the friend's row carries the
    -- qualifying request, the referrer's none; one row per side (idempotency key).
    SELECT f.id INTO rf FROM public.referrals f
     WHERE f.shop_id = NEW.shop_id AND f.status = 'rewarded'
       AND f.decided_by = public.app_user_id() AND f.decided_at = now()
       AND ((NEW.membership_id = f.referee_membership_id AND NEW.idempotency_key = f.id::text || ':referee'
             AND NEW.points = f.referee_gold AND NEW.request_id IS NOT DISTINCT FROM f.request_id)
         OR (NEW.membership_id = f.referrer_membership_id AND NEW.idempotency_key = f.id::text || ':referrer'
             AND NEW.points = f.referrer_gold AND NEW.request_id IS NULL AND NEW.receipt_id IS NULL));
    IF rf.id IS NULL THEN
      RAISE EXCEPTION 'ledger_entries: a referral bonus only beside the referral this user rewarded in this transaction'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.type = 'redeem' THEN
    -- P1-16: 0 gold, beside the code this user confirmed in this transaction, for exactly that reward.
    SELECT c.id, c.reward_id INTO code FROM public.redemption_codes c
     WHERE c.id::text = NEW.ref->>'redemptionId' AND c.shop_id = NEW.shop_id
       AND c.membership_id = NEW.membership_id AND c.status = 'confirmed'
       AND c.confirmed_by = public.app_user_id() AND c.confirm_tx_id = txid_current();
    IF code.id IS NULL OR code.reward_id IS NULL OR NEW.points <> 0 OR NEW.request_id IS NOT NULL OR NEW.receipt_id IS NOT NULL
       OR NEW.ref->>'rewardId' IS DISTINCT FROM code.reward_id::text
       OR NEW.idempotency_key <> code.id::text || ':redeem' THEN
      RAISE EXCEPTION 'ledger_entries: a redeem row only beside the code this user confirmed in this transaction'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'ledger_entries: % rows are not written by the web role', NEW.type
    USING ERRCODE = 'insufficient_privilege';
END;
$$;--> statement-breakpoint
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.rewards_guard() RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.expires_at := public.reward_expires_at(NEW.unlocked_at, coalesce(
      (SELECT p.reward_valid_days FROM public.loyalty_programs p
        WHERE p.shop_id = NEW.shop_id AND p.version = NEW.rewards_version), 90));
    IF current_user <> 'moz_app' THEN
      RETURN NEW;
    END IF;
    IF public.app_scope() IS DISTINCT FROM 'shop' OR NOT public.app_in_shop()
       OR NEW.shop_id IS DISTINCT FROM public.app_shop_id()
       OR NEW.kind NOT IN ('main', 'milestone') OR NEW.unlocked_at <> now() OR NEW.redeemed_at IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.id = NEW.membership_id
                        AND m.shop_id = NEW.shop_id AND m.user_id <> public.app_user_id())
       OR NOT EXISTS (SELECT 1 FROM public.ledger_entries l
                      WHERE l.membership_id = NEW.membership_id AND l.tx_id = txid_current()
                        AND l.created_by = public.app_user_id()
                        AND ((l.type = 'earn' AND l.request_id = NEW.request_id)
                          -- P3-11: a referrer's bonus-only award (no request of their own).
                          OR (l.type = 'bonus_referral' AND NEW.request_id IS NULL AND l.request_id IS NULL))) THEN
      RAISE EXCEPTION 'rewards: unlocked only by an approval in this transaction'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user = 'moz_reward_pause' THEN
    -- C-109: exactly the suspended time, for a still-valid unredeemed reward, inside this admin's restore.
    IF (to_jsonb(NEW) - 'expires_at') IS DISTINCT FROM (to_jsonb(OLD) - 'expires_at')
       OR OLD.redeemed_at IS NOT NULL
       OR NOT EXISTS (SELECT 1 FROM public.shop_suspensions s
                      WHERE s.shop_id = OLD.shop_id AND s.restored_at = now()
                        AND s.restored_by = public.app_user_id() AND OLD.expires_at > s.suspended_at
                        AND NEW.expires_at = OLD.expires_at + (s.restored_at - s.suspended_at)) THEN
      RAISE EXCEPTION 'rewards: expiry moves only by a restore''s suspended time'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  IF current_user <> 'moz_app' THEN
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'redeemed_at') IS DISTINCT FROM (to_jsonb(OLD) - 'redeemed_at')
     OR OLD.redeemed_at IS NOT NULL OR NEW.redeemed_at IS DISTINCT FROM now()
     OR public.app_scope() IS DISTINCT FROM 'shop' OR NOT public.app_in_shop()
     OR OLD.shop_id IS DISTINCT FROM public.app_shop_id()
     OR NOT EXISTS (SELECT 1 FROM public.redemption_codes c
                    WHERE c.reward_id = OLD.id AND c.shop_id = OLD.shop_id AND c.status = 'confirmed'
                      AND c.confirmed_by = public.app_user_id() AND c.confirm_tx_id = txid_current()) THEN
    RAISE EXCEPTION 'rewards: redeemed only by the team''s confirm of its code, once'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
--> statement-breakpoint

-- ── erasure: the profile's erasing update deletes the customer's invite codes ──────────────────────────────
GRANT SELECT (id, membership_id), DELETE ON referral_codes TO moz_erasure;--> statement-breakpoint
CREATE POLICY referral_codes_erasure ON referral_codes AS PERMISSIVE FOR ALL TO moz_erasure
  USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE FUNCTION public.referral_codes_erase_member() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  DELETE FROM public.referral_codes c
   WHERE c.membership_id IN (SELECT m.id FROM public.memberships m WHERE m.user_id = NEW.user_id);
  RETURN NULL;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.referral_codes_erase_member() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER customer_profiles_erase_referral_codes AFTER UPDATE OF erased_at ON customer_profiles
  FOR EACH ROW WHEN (OLD.erased_at IS NULL AND NEW.erased_at IS NOT NULL)
  EXECUTE FUNCTION public.referral_codes_erase_member();--> statement-breakpoint

-- ── retention: the worker deletes a referral only 24 months after it closed (or the friend joined) ─────────
CREATE FUNCTION public.referrals_retention_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  IF current_user = 'moz_worker' AND coalesce(OLD.decided_at, OLD.created_at) >= now() - interval '24 months' THEN
    RAISE EXCEPTION 'referrals: the worker deletes a referral only 24 months after it closed'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN OLD;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.referrals_retention_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER referrals_retention_guard BEFORE DELETE ON referrals
  FOR EACH ROW EXECUTE FUNCTION public.referrals_retention_guard();
