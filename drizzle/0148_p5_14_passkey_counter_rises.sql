-- P5-14 (SECURITY §2): a passkey's signature counter only rises. Sign-in writes it twice: our compare-and-set, then the
-- library's own write, which has no condition, so two sign-ins that overlap can end with the lower of their counters.
-- * passkeys_counter_only_rises: a write that names `counter` keeps the higher of the stored and the new value. It never
--   raises: the later write of an accepted sign-in is not an error. 0 → 0 stays 0 (synced passkeys).
-- * An invoker trigger with a fixed search_path; it reads and writes nothing but the row it is given.
-- * The release still running only ever writes a counter it has just accepted as higher, so it is unaffected.
-- * No existing row is read or changed. CREATE TRIGGER takes SHARE ROW EXCLUSIVE on passkeys for an instant (reads go
--   on, a sign-in's write waits), under the lock timeout.
-- contract: none needed (a new function and trigger; nothing is refused that was accepted before).
SET lock_timeout = '5s';--> statement-breakpoint
CREATE FUNCTION public.passkeys_counter_only_rises() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp AS $$
BEGIN
  NEW.counter := greatest(OLD.counter, NEW.counter);
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION public.passkeys_counter_only_rises() FROM PUBLIC;--> statement-breakpoint
CREATE TRIGGER passkeys_counter_only_rises BEFORE UPDATE OF counter ON passkeys
  FOR EACH ROW EXECUTE FUNCTION public.passkeys_counter_only_rises();
