-- DI-03 step C (phase DI, the international demo; DECISIONS 22 Dec "DI-03 step C"): money in the shop's or the
-- listing's own currency (src/lib/money.ts). Amounts stay in minor units and are never converted.
-- * listings.currency: chosen when the listing is created. moz_app gets SELECT on it (0122 grants listings by
--   column) and no UPDATE, so a listing's currency never changes; its INSERT right covers the table. Every existing
--   row reads 'GBP' (a constant default: no rewrite).
-- * listings_price: the cap follows the currency (LISTING_PRICE_MAX; pounds keep 10,000,000). Every row the old
--   constraint allowed is allowed by the new one, so it is added NOT VALID (the locking rule for an existing table).
-- * award_cap(): the money half of the platform cap is written in pence. At a shop outside the UK the same number of
--   minor units would be about £100, £4 or £1.50, so an ordinary bill would be refused; it is multiplied by the
--   currency's round equal of £1 (CURRENCY_INFO.perPound), within the 10,000,000 an amount may reach. The shop is the
--   transaction's own scope (app_shop_id()); any other scope, and every UK shop, gets exactly the stored cap.
-- Expand only (ENGINEERING §6): the running release never names the column, so its inserts take the default.
-- contract: none needed (a new column with a constant default; a CHECK replaced by a wider one; a function kept with the same signature and the same answer for UK shops).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "listings" ADD COLUMN "currency" text DEFAULT 'GBP' NOT NULL;--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_currency" CHECK ("listings"."currency" IN ('GBP', 'SAR', 'INR', 'PKR')) NOT VALID;--> statement-breakpoint
ALTER TABLE "listings" DROP CONSTRAINT "listings_price";--> statement-breakpoint
ALTER TABLE "listings" ADD CONSTRAINT "listings_price" CHECK ("listings"."price_pence" BETWEEN 0 AND CASE "listings"."currency" WHEN 'SAR' THEN 50000000 WHEN 'INR' THEN 1000000000 WHEN 'PKR' THEN 2000000000 ELSE 10000000 END) NOT VALID;--> statement-breakpoint
GRANT SELECT (currency) ON listings TO moz_app;--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.award_cap(OUT pence integer, OUT gold integer)
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public
AS $$
DECLARE
  v jsonb;
  per_pound integer;
BEGIN
  SELECT c.value INTO v FROM public.content_settings c WHERE c.key = 'award_cap';
  pence := 50000;
  gold := 500;
  IF v IS NOT NULL AND jsonb_typeof(v) = 'object'
     AND jsonb_typeof(v->'pence') = 'number' AND jsonb_typeof(v->'gold') = 'number'
     AND (v->>'pence') ~ '^[0-9]{1,8}$' AND (v->>'gold') ~ '^[0-9]{1,6}$'
     AND (v->>'pence')::integer BETWEEN 100 AND 10000000 AND (v->>'gold')::integer BETWEEN 1 AND 100000 THEN
    pence := (v->>'pence')::integer;
    gold := (v->>'gold')::integer;
  END IF;
  -- DI-03: outside the UK (a shop's own transaction only); no row, or a UK shop, keeps the pence as stored.
  IF public.app_shop_id() IS NOT NULL THEN
    SELECT CASE s.country WHEN 'SA' THEN 5 WHEN 'IN' THEN 100 WHEN 'PK' THEN 200 END INTO per_pound
      FROM public.shops s WHERE s.id = public.app_shop_id();
    IF per_pound IS NOT NULL THEN
      pence := least(pence::bigint * per_pound, 10000000)::integer;
    END IF;
  END IF;
END;
$$;
