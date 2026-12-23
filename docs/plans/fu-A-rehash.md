# fu-A-rehash: the re-hash tool for a `BLIND_INDEX_KEY` rotation

Source: FOLLOWUPS P5-14 (23 Dec, P5-13 B accuracy review HIGH 2). Lane A, code and docs only: nothing is rotated on
any host by this item. No migration.

Security design check 23 Dec: 1 HIGH, 7 MEDIUM, 6 LOW, all taken into this version.

## What the key derives (src/server/security/keys.ts) and what a rotation does to it

| Purpose | Stored where | After a rotation |
|---|---|---|
| `blind-index` | `customer_profiles.phone_hash` (index, never unique) | **re-hashed** from `phone_enc` by the tool |
| `email-key` | `account_recoveries.new_email_key`; Redis limiter, lockout and backoff keys; the admin-invite step-up grant | live recoveries are **counted by status**, never changed (guard 0073 freezes the column) and never block a run; finished rows keep the old value; limits, lockouts and backoff restart; an admin invite in progress repeats its step-up |
| `ip-hash` | `audit_logs.ip_hash` and its hash chain, the R2 audit export, Redis sign-in keys, alerts | kept, can never be rewritten; old and new values don't match each other |
| `redeem-code` | redemption codes and offer-claim codes (15 minutes) | codes open at the deploy stop working; one typed at the till counts as a wrong attempt; the customer makes a new one |
| `device-fp`, `device-ip` | `device_signals`; `fraud_flags.entity_id` of `device_month` flags is made from them | can't be recomputed; old rows expire after 90 days; the 30-day accounts-per-device rule and the shared-device check start from zero, and one device may be flagged twice in that month |
| `weekly-unsubscribe` | nothing stored; links in sent mail | links from before the deploy answer "This link no longer works" (one-click: 400) for up to 60 days; the next weekly mail has a working one; an old-key token is never accepted |
| `demo-seed` | staging's demo accounts (password hash, TOTP) | **staging only: not solved by this tool.** The seed never rewrites an existing account, so these accounts keep their old sign-in details, and the deploy's demo sign-in check fails. RUNBOOK says "staging can't be rotated yet"; a FOLLOWUPS line asks for the step that replaces them (needs the human's word) |
| `shop-move-list` | the moved-people list on staging's host (T-34) | the list no longer verifies: no staging rotation between `moz-shop-move export` and `forget` (check `status`) |

SQL functions that take a derived value (`shop_members_by_phone_hash`, `account_recovery_open`, `device_signal_record`,
`device_signal_record_sign_in`, `device_accounts_seen`) never derive one themselves, so no SQL changes.

## Build

1. `src/server/security/key-rotation.ts`: `ROTATION: Record<Purpose, { effect; note }>` from the table above. A new purpose
   without a line fails typecheck. The CLI prints it with `--dry-run`. Also `lookupKeyId()`: a non-secret id of the
   `blind-index` subkey (`k` + 10 hex, as `keyIdOf`, with its own label).
2. `src/server/jobs/rehash.ts`, same shape as `reencrypt.ts`:
   - Rows with `phone_enc IS NOT NULL`, primary-key order, each batch its own transaction, `FOR UPDATE`; the phone is opened with
     the field keyring and its row context, hashed with the current key, and `phone_hash` alone is written, only where it differs.
     Up to 3 passes, as `reencrypt.ts`. One audit row per batch (`keys.rehash`: counts and the lookup key id).
   - Preflight, before any write: every `phone_key_id` in use is in the keyring; every `*_hash` / `*_key` column in `public`
     is in a list that says what it comes from. The scan reads `pg_attribute` / `pg_class` with `NOT relispartition`
     (`information_schema` hides columns the role can't read, and the audit partitions would each count as new).
   - A value that doesn't open stops the run, rolls the batch back and names the row id only.
   - The last count is a full decrypt-and-compare pass (SQL can't do it); above 0 → exit 1.
   - Runs as `moz_worker`: it has the grant and the RLS access; `customer_profiles_guard` returns early for it, `updated_at`
     moves on each re-hashed row, the erase triggers don't fire.
3. `scripts/keys-rehash.ts` (`pnpm keys:rehash [--dry-run] [--batch-size N]`, bundled as `cli/keys-rehash.mjs`, listed in
   `image-check.sh`): prints the lookup key id, counts, live recoveries by status; `errorSummary` for failures; never a phone, a
   hash or a key. `--dry-run` opens every value and exits 1 on a damaged one. Exit codes as `keys:reencrypt`.
4. Docs:
   - RUNBOOK, new section "Rotate the lookup key". Before: the old key's password-manager copy exists (the way back; `action=rollback`
     changes the image, not the key), `--dry-run` is clean, a quiet hour, the freeze. Then the deploy; once web-1, web-2 and worker
     are all new, run the tool in the worker container; the printed key id must differ from the one before; `--dry-run` again, expecting 0.
     Way back: old key, deploy, run again.
   - RUNBOOK §6 and §14: after a restore from before a rotation, run `keys:rehash`.
   - RUNBOOK §58 row: phone uniqueness never depended on the hash; what stops working (table above); after a leak, values already made with
     the old key stay in logs, audit rows and backups, so do the §57 personal-data assessment too.
   - SECURITY §7 inventory row; DECISIONS line; FOLLOWUPS P5-14 line resolved, the staging demo accounts line added.

## Between the deploy and the end of the run

Phone lookups (shop customer search, admin search, opening an account recovery) miss customers not re-hashed yet. Joining, earning and
redeeming don't use the phone hash. New and changed phones are written with the new key and are skipped by the tool.

## Tests (first)

- Unit: `ROTATION` covers `PURPOSES`; the key id is stable for one key and different for another; CLI arguments and exit codes; output
  carries no phone, hash or key; an old-key unsubscribe token and an old-key moved list are refused (extend what exists).
- Integration, real Postgres: A to B with several customers over more than one batch → each lookup function and search finds its customer
  with B and none with A; the same key changes nothing; a second run and a dry run change nothing; A → B → A restores every hash; a
  restored old-key row is fixed by a run; only `phone_hash` and `updated_at` change; erased and phone-less rows untouched, and an
  erasure racing a batch stays NULL; an interruption loses at most one batch and the next run finishes; a row written with the old key
  after the first pass is caught later or the run exits 1; a damaged value stops the run (and a dry run exits 1); an unknown data-key id
  stops it before any write; the preflight passes with audit partitions present and sees a column the worker can't read; an unlisted
  hash column stops it; live recoveries are counted and unchanged; two live requests for one address (old and new key) end with one
  `email_taken`; audit rows hold counts and the key id only.

## Decided in the design check

1. Live recoveries are reported, never a reason to refuse: approval and completion check the address again.
2. Old `device_signals` aren't deleted early: the retention guard (0127) keeps fraud evidence for 90 days.
3. The unsubscribe page's message is enough.
