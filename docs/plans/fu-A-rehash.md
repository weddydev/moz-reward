# fu-A-rehash: the re-hash tool for a `BLIND_INDEX_KEY` rotation

Source: FOLLOWUPS P5-14 (23 Dec, P5-13 B accuracy review HIGH 2). Lane A, code and docs only: nothing is rotated on
any host by this item. No migration.

## What the key derives (src/server/security/keys.ts) and what a rotation does to it

| Purpose | Stored where | After a rotation |
|---|---|---|
| `blind-index` | `customer_profiles.phone_hash` (index, never unique) | **re-hashed** from `phone_enc` by the tool |
| `email-key` | `account_recoveries.new_email_key`; Redis limiter keys | live requests are **reported**, never changed (guard 0073 freezes the column); finished rows keep the old value; limiter counters restart |
| `ip-hash` | `audit_logs.ip_hash`, log lines | kept: append-only; old and new rows don't match each other |
| `redeem-code` | `redemption_codes.code_hash` | codes open at the deploy stop working; the customer makes a new one |
| `device-fp`, `device-ip` | `device_signals` | can't be recomputed (no raw value is kept); old rows match nothing new and expire after 90 days |
| `weekly-unsubscribe` | nothing stored; links in sent mail | links in mail sent before the deploy stop working (the owner can still switch the mail off in settings) |
| `demo-seed` | demo accounts' password hashes, TOTP | staging only: demo sign-in details change, so the demo accounts need a re-seed, which needs the human's word |

## Build

1. `src/server/security/key-rotation.ts`: `ROTATION: Record<Purpose, { effect: "rehash" | "report" | "expires" | "kept" | "reseed"; note: string }>`.
   A new purpose without a line fails typecheck. The CLI prints it with `--dry-run`.
2. `src/server/jobs/rehash.ts`, same shape as `reencrypt.ts`:
   - Batches in primary-key order, each its own transaction, `FOR UPDATE`; the phone is opened with the field keyring
     and its row context, hashed with the current key, and written only when the stored hash differs and
     `phone_enc` / `phone_key_id` are still what was read. One audit row per batch (`keys.rehash`; counts only).
   - Preflight, before any write: every `phone_key_id` in use is in the keyring; every `*_hash` / `*_key` column in the
     public schema is in a list that says which key (or plain SHA-256) it comes from, so a new column can't be missed.
   - A value that doesn't open stops the run, rolls the batch back and names the row id only.
   - After the last pass: the count still different from the current key must be 0, else exit 1.
   - Runs as `moz_worker`; no new grant is expected. If one is needed, stop and say so.
3. `scripts/keys-rehash.ts` (`pnpm keys:rehash [--dry-run] [--batch-size N]`, bundled as `cli/keys-rehash.mjs`, listed in
   `image-check.sh`): counts only, `errorSummary` for failures, never a phone, a hash or a key. Exit codes as `keys:reencrypt`.
4. Docs: RUNBOOK new section "Rotate the lookup key" (before: no live account recovery, a quiet hour, freeze; deploy;
   run the tool at once; checks; what stops working; rollback = the old key back, deploy, run again) and the §58 row, which wrongly says phone
   uniqueness breaks; SECURITY §7 inventory row; FOLLOWUPS line resolved; DECISIONS line.

## Between the deploy and the end of the run

Phone lookups (shop customer search, admin search, opening an account recovery) miss customers not re-hashed yet. Joining, earning and
redeeming don't use the phone hash. New and changed phones are written with the new key and are skipped by the tool.

## Tests (first)

- Unit: `ROTATION` covers `PURPOSES`; CLI arguments and exit codes; output carries no phone, hash or key.
- Integration, real Postgres: rotate from key A to B with several customers over more than one batch → every search finds its customer
  with B and none with A; a second run changes nothing; a dry run changes nothing; erased and phone-less rows untouched; an
  interruption mid-run loses at most one batch and the next run finishes; a phone changed during the run keeps the new number's hash; a
  damaged value stops the run with that batch rolled back; an unknown data-key id stops it before any write; an unlisted hash column stops
  it; a live recovery with an old email key is reported and unchanged; audit rows hold counts only.

## Open for the design check

1. Is report-only right for live recoveries, or must the tool refuse to run while one is open?
2. After a confirmed leak, should old `device_signals` rows be deleted at once instead of left to expire (an explicit flag, off by default)?
3. Unsubscribe links from before the rotation: is it enough that the page explains how to switch the mail off, or is more needed?
