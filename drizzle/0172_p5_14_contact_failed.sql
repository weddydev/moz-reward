-- P5-14: "Contact shop" can fail like the other fraud actions (P4-08 security review L4). When the notice's job fails for
-- good, the worker moves the flag `shop_contacted` -> `action_failed`; the message stays on it, and the admin owner or
-- support retries it back to `shop_contacted` (that part of the guard is unchanged). The function is 0127's with that one
-- transition added; its owner, grants (none to PUBLIC) and trigger stay. The CHECK lets the message stay with that
-- failure only, and no longer passes a message on a flag with no outcome (a NULL comparison; the guard never let a
-- release write one). It is added NOT VALID; validate it in a later migration.
-- contract: fraud_flags_resolution_shape is replaced by a wider CHECK in the same transaction; the release still running
-- writes nothing the new one refuses. No row changes here.
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "fraud_flags" DROP CONSTRAINT "fraud_flags_resolution_shape";--> statement-breakpoint
ALTER TABLE "fraud_flags" ADD CONSTRAINT "fraud_flags_resolution_shape" CHECK (("fraud_flags"."resolution" IS NULL OR "fraud_flags"."status" <> 'open')
          AND ("fraud_flags"."resolution" IS DISTINCT FROM 'dismissed' OR "fraud_flags"."status" = 'dismissed')
          AND ("fraud_flags"."contact_message" IS NULL OR ("fraud_flags"."resolution" IS NOT NULL
               AND ("fraud_flags"."resolution" = 'shop_contacted' OR ("fraud_flags"."resolution" = 'action_failed'
                    AND "fraud_flags"."failed_resolution" IS NOT DISTINCT FROM 'shop_contacted'))
               AND char_length("fraud_flags"."contact_message") BETWEEN 1 AND 500
               AND btrim("fraud_flags"."contact_message") <> ''
               AND "fraud_flags"."contact_message" !~ '[\x01-\x09\x0B-\x1F\x7F]'))) NOT VALID;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.fraud_flags_resolve_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
DECLARE
  r text;
BEGIN
  IF current_user NOT IN ('moz_app', 'moz_worker') THEN
    RETURN NEW; -- the migrator; a foreign key's SET NULL (runs as the table owner)
  END IF;
  IF (NEW.id, NEW.rule, NEW.entity, NEW.entity_id, NEW.details, NEW.severity, NEW.shop_id, NEW.subject_user_id,
      NEW.staff_user_id, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.rule, OLD.entity, OLD.entity_id, OLD.details, OLD.severity, OLD.shop_id,
      OLD.subject_user_id, OLD.staff_user_id, OLD.created_at) THEN
    RAISE EXCEPTION 'fraud_flags: a flag''s evidence never changes' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF current_user = 'moz_worker' THEN
    IF (NEW.status, NEW.resolved_by, NEW.contact_message) IS DISTINCT FROM (OLD.status, OLD.resolved_by, OLD.contact_message)
       OR (NEW.alerted_at IS DISTINCT FROM OLD.alerted_at AND (OLD.alerted_at IS NOT NULL OR NEW.alerted_at IS NULL)) THEN
      RAISE EXCEPTION 'fraud_flags: the worker stamps the alert once and finishes a pending action only'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW.resolution IS DISTINCT FROM OLD.resolution THEN
      IF NOT coalesce((OLD.resolution = 'reversal_requested' AND NEW.resolution IN ('reversed', 'action_failed'))
              OR (OLD.resolution = 'staff_suspension_requested' AND NEW.resolution IN ('staff_suspended', 'action_failed'))
              OR (OLD.resolution = 'void_requested' AND NEW.resolution IN ('session_voided', 'action_failed'))
              -- P5-14: a message to the shop that was never delivered (the message and the closing time stay)
              OR (OLD.resolution = 'shop_contacted' AND NEW.resolution = 'action_failed'), false) THEN
        RAISE EXCEPTION 'fraud_flags: the worker moves a pending action to its own outcome or action_failed'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      -- Which action failed is the database's record, so a retry can only ask for the same one again.
      NEW.failed_resolution := CASE WHEN NEW.resolution = 'action_failed' THEN OLD.resolution END;
    ELSE
      NEW.failed_resolution := OLD.failed_resolution;
    END IF;
    RETURN NEW;
  END IF;

  -- moz_app: an admin of the fraud monitor (the policy already filters; this is the second wall).
  r := public.app_admin_role();
  IF r IS NULL OR r NOT IN ('owner', 'support', 'moderator') THEN
    RAISE EXCEPTION 'fraud_flags: only the fraud monitor''s admins resolve a flag' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.resolved_by IS DISTINCT FROM public.app_user_id() OR NEW.alerted_at IS DISTINCT FROM OLD.alerted_at THEN
    RAISE EXCEPTION 'fraud_flags: the resolving admin is the caller' USING ERRCODE = 'insufficient_privilege';
  END IF;
  NEW.failed_resolution := OLD.failed_resolution;
  IF OLD.status = 'open' THEN
    IF NEW.status = 'dismissed' AND NEW.resolution = 'dismissed' THEN
      NULL;
    ELSIF NEW.status = 'confirmed' AND NEW.resolution = 'no_action' THEN
      NULL;
    ELSIF NEW.status = 'confirmed' AND NEW.resolution IN ('customer_suspended', 'shop_contacted', 'reversal_requested',
                                                          'staff_suspension_requested', 'void_requested') THEN
      IF r NOT IN ('owner', 'support') THEN
        RAISE EXCEPTION 'fraud_flags: only the admin owner or support act on a flag' USING ERRCODE = 'insufficient_privilege';
      END IF;
    ELSE
      RAISE EXCEPTION 'fraud_flags: an open flag is dismissed, or confirmed with an outcome an admin may set'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF (NEW.resolution = 'shop_contacted') <> (NEW.contact_message IS NOT NULL) THEN
      RAISE EXCEPTION 'fraud_flags: a message goes with "contact shop" only, and is required there'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSIF OLD.resolution = 'action_failed' THEN
    IF r NOT IN ('owner', 'support') OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.resolution IS DISTINCT FROM OLD.failed_resolution
       OR NEW.contact_message IS DISTINCT FROM OLD.contact_message THEN
      RAISE EXCEPTION 'fraud_flags: a failed action is only retried as it was, by the admin owner or support'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    NEW.failed_resolution := NULL;
  ELSE
    RAISE EXCEPTION 'fraud_flags: this flag was already handled' USING ERRCODE = 'object_not_in_prerequisite_state';
  END IF;
  RETURN NEW;
END;
$$;
