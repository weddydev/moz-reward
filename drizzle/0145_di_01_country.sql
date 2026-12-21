-- DI-01 (phase DI, the international demo; DECISIONS 21 Dec "International demo"): a country per shop application and
-- per shop (src/lib/countries.ts: GB, SA, IN, PK). The application's column is the one source the approval copies to
-- the shop (security design check DI-01, M2); the payload carries no country. Every existing row reads 'GB' (the
-- constant default fills it without a rewrite). shops.country is not in shops_team_guard's owner allow-list (0135), so
-- owners and staff can't change it; only the approval sets it. The web role may insert applications.country (as the
-- form's other columns, 0052, 0137); shops are written by moz_app under the admin scope, which has table rights.
-- The CHECKs are added NOT VALID (the locking rule for an existing table; every existing row is 'GB', so they hold).
-- Expand only (ENGINEERING §6): the running release never names the columns, so its inserts take the default.
-- contract: none needed (two new columns with a constant default, two NOT VALID constraints that existing rows meet, one more insertable column).
SET lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "shops" ADD COLUMN "country" text DEFAULT 'GB' NOT NULL;--> statement-breakpoint
ALTER TABLE "applications" ADD COLUMN "country" text DEFAULT 'GB' NOT NULL;--> statement-breakpoint
ALTER TABLE "shops" ADD CONSTRAINT "shops_country" CHECK ("shops"."country" IN ('GB', 'SA', 'IN', 'PK')) NOT VALID;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_country" CHECK ("applications"."country" IN ('GB', 'SA', 'IN', 'PK')) NOT VALID;--> statement-breakpoint
GRANT INSERT (country) ON applications TO moz_app;
