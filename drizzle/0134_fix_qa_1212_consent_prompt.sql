-- fix-qa-1212 Customer 6: a marketing consent given from the one-tap "Get offers" card (shop page, Offers page) is
-- recorded with its own source, `prompt` (COMPLIANCE §3: who, when, how, wording version). Adding an enum value is
-- metadata-only; nothing in this migration uses it (Postgres allows that only after the commit).
-- contract: none needed (a new enum value; nothing removed).
ALTER TYPE "public"."consent_source" ADD VALUE 'prompt';
