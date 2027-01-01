-- P5-14 (P1-D close security review LOW): an "opening balance" ledger row (ref.reason = 'opening') sets a membership's
-- gold and ingots in the nightly reconciliation (src/lib/loyalty/replay.ts). Only the seeds write one, as moz_worker,
-- and a shop move copies one, as moz_shop_import (a role that exists only during an import); a shop's or a customer's
-- own connection, and the definer owners, never may.
-- contract: none needed (one more check on INSERT; the release still running writes such a row as the worker only, and
-- no row changes here). CREATE TRIGGER stops writes to ledger_entries for a moment, without reading the table.
SET lock_timeout = '5s';--> statement-breakpoint
CREATE FUNCTION public.ledger_entries_opening_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  -- The table's owner is the migration role (and the owner of test fixtures).
  IF current_user NOT IN ('moz_worker', 'moz_shop_import')
     AND current_user <> (SELECT pg_get_userbyid(c.relowner) FROM pg_catalog.pg_class c WHERE c.oid = TG_RELID) THEN
    RAISE EXCEPTION 'ledger_entries: an opening balance comes from the seed or a shop move only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ledger_entries_opening_guard() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER ledger_entries_opening_guard BEFORE INSERT ON ledger_entries
  FOR EACH ROW WHEN (NEW.ref ->> 'reason' = 'opening')
  EXECUTE FUNCTION public.ledger_entries_opening_guard();
