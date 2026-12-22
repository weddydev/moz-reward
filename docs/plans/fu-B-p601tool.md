# fu-B-p601tool · The tool that moves the UK demo shops from staging to production: design

Lane B, 23 Dec 2026. Part of P6-01 (C-233, T-23); it never ticks P6-01. Design only: no code yet. Personal data, so the `security-reviewer` checks this plan before step A and the full diff before landing (`docs/plans/p6-parallel.md`). Built and tested on local data only; the real move is P6-01, with the human. Facts were read from the code at `aae8696a` (migration 0146, 112 tables); §13 lists what is not confirmed.

## 1. Goal and scope

The client chose to move the UK demo shops' data ("shops, members, points, rewards", DECISIONS 21 Dec "P6-01", H-134).

**In:** named UK shops: their set-up, team, members, points, receipts, rewards, and the photos in use.
**Out:**
- Non-UK (DI) shops, ever. Recognised by `shops.country <> 'GB'` (0145, CHECK on GB/SA/IN/PK; only the approval sets it).
- The seeded demo shops (`demo-seed.ts`), load-test shops (`load-shop-` slugs, `ZZ` codes) and seeded people (`demoPersonIds()`, `@load.invalid`, the synthetic and break-glass accounts).
- Credentials, sessions, billing documents, marketplace, game, logs (§3).
- Running it on staging or production, deleting staging's copies, and any host install: P6-01.

## 2. How it works

1. **Export** (one-off staging worker container): reads the allow-listed shops in one `REPEATABLE READ, READ ONLY` transaction (`readSnapshot`, `repos/_base.ts`), decrypts phone numbers in memory with staging's key, writes one sealed archive.
2. **Dry-run import** (one-off production worker container): opens the archive, checks everything, does every insert, forces the deferred checks (`SET CONSTRAINTS ALL IMMEDIATE`), prints counts and a digest, **rolls back**.
3. **Real import:** the same archive with `--commit --expect <digest>`: photos first, then all shops in one transaction.
4. **Verify**, then destroy the key and the archive.

Neither environment ever gets the other's keys or database access. All rows travel as Postgres text (`col::text` out, `$n::type` in, UTC): a JS `Date` would lose microseconds, and `redemption_codes_window` needs `expires_at = created_at + 15 min` exactly.

### Why a temporary database role
`moz_worker` can't do the import: it has no INSERT on `receipts`, `shop_receipt_counters`, `redemption_codes` or `offers`, and no UPDATE on `rewards` (0029, 0034, 0103). `moz_owner` is stopped by forced RLS. A superuser with triggers off would skip the foreign keys and guards that protect the data.
So the host script creates `moz_shop_import` (NOLOGIN, NOSUPERUSER, BYPASSRLS) with exactly the rights in the move plan, grants it to `moz_worker` `WITH INHERIT FALSE, SET TRUE`, and drops it afterwards. The importer uses `SET LOCAL ROLE`. While the role exists, anything holding `moz_worker`'s login on production could use it too, so it lives only for the run; the boot role check (`boot.ts`, `DATA_ROLES`) wouldn't notice a leftover, so `finish` proves it is gone. No new password and no `pg_hba.conf` change. **No trigger is disabled and no migration changes one**; §4 shows how each guard is met.

## 3. Every table

### Moved (insert order)
| # | Table | How | Reason |
|---|---|---|---|
| 1 | `users` | Members and team of the shops. ID, name, email, `email_verified` kept. `two_factor_enabled` = false, `image` and `inactive_flagged_at` = null | FK parent; receipts and customer lists need the name |
| 2 | `customer_profiles` | `phone_enc`, `phone_key_id`, `phone_hash` re-made with production keys (§5); the rest as is | Name, member ID, birthday day and month, 18+ flag |
| 3 | `age_refusals` | As is | Child protection: an under-18 answer must not be forgotten |
| 4 | `shops` | Photo columns null first, filled after `uploads`. `logo_url`/`cover_url` rebuilt from the storage key with production's `publicImageUrl`. Status set to `active`; the plan job then derives it from the plan | The shop |
| 5 | `uploads` | Only `ready` ones in use: logo, cover, gallery, reward picture, a moved offer's banner | Photo FKs; keys hold the shop ID, which stays |
| 6 | `shop_gallery`, `shop_hours`, `shop_closures`, `suggestion_settings`, `referral_settings` | As is | Set-up |
| 7 | `plans`, `plan_reminders` | Type and dates as is | Without a plan the shop can't work; reminders stop repeat emails |
| 8 | `applications` | The shop's one approved row | The existing "re-send owner invite" screen and mail read it; it holds the Shop Terms version the owner accepted |
| 9 | `shop_staff` | **`active` = false** for everyone | The import grants no access; the invite re-activates (§5) |
| 10 | `loyalty_programs` | Every version | Rewards and ledger rows refer to versions |
| 11 | `offers` | Drafts, and live ones not yet over, as **drafts** with `claimed_count` 0 | `offers_guard` refuses history; a draft tells nobody |
| 12 | `memberships` | `marketing_opt_in` = NULL ("not asked", treated as no); the rest as is, `muted` included | §5 consent |
| 13 | `point_requests` | `approved` only | Receipts and ledger refer to them |
| 14 | `receipts` | `pdf_key`, `photo_upload_id` = null | PDFs re-render from `data`; till photos aren't needed |
| 15 | `ledger_entries` | All rows of the moved memberships; **`tx_id` left to its default** | §4 |
| 16 | `rewards` | As is, then `expires_at` set back to the source value | The insert trigger recalculates the expiry |
| 17 | `redemption_codes` | `confirmed` reward codes only; `code_hash` = random hex, `confirm_tx_id` = this transaction | History behind "redeemed"; a staging hash means nothing here |
| 18 | `referral_codes`, `referrals`, `points_expiry_warnings` | As is | Pending invites still pay; no repeated warnings |
| 19 | `notification_preferences` | Only rows with a category off | A missing row means all on, which would undo an opt-out |

### Written fresh on production
`shop_receipt_counters` (rebuilt, §4) · `notification_category_consents` (one "off" record per carried opt-out, dated now) · `staff_invites` (one owner invite per shop with an unusable random token hash; an admin sends the real one) · `audit_logs` (one `shop.import` row per shop).

### Skipped
| Tables | Reason |
|---|---|
| `accounts`, `two_factors`, `passkeys`, `sessions`, `verifications`, `account_recoveries` | Credentials and tokens. TOTP secrets and recovery codes are sealed with staging's `AUTH_SECRET`, passkeys are bound to the staging hostname. `moz_worker` can't read the secrets anyway (0050) |
| `admin_members`, `admin_invites`, `admin_tasks`, `admin_view_sessions`, `application_notes`, `broadcasts`, `broadcast_shops` | Platform staff's own data; staging admins get no production rights |
| `payments`, `invoices`, `invoice_counter`, `invoice_settings`, `credit_notes`, `credit_note_counter` | £0.01 "Demo – no charge" records. Production's invoice numbers are gapless and legal; the guards also refuse back-dated rows |
| `marketing_consents` | §5 consent |
| `audit_logs` (staging's), `audit_export_batches`, `phone_reveals`, `customer_exports`, `account_blocks`, `shop_suspensions`, `data_requests`, `data_complaints`, `erasure_notices` | Staging's own record, hash-chained and IP-hashed with its keys; stays there for its retention period. Open cases stop the move (§6) |
| `push_subscriptions`, `push_deliveries`, `marketing_push_ledger`, `notifications`, `weekly_owner_emails`, `monthly_recaps`, `suggestions`, `top_spender_snapshots` | Bound to staging's VAPID key, origin or sessions, or re-made by jobs |
| `announcements`, `shop_notices`, `offer_notices`, `happy_hour_notices`, `offer_claims`, `saved_offers`, `private_offers`, `private_offer_targets`, `private_offer_flags`, `featured_slots` | Message and claim history. The guards accept it only live, from the customer |
| `feedback`, `feedback_replies`, `member_notes` | Free text about people, not in the client's list (Q3) |
| `listings`, `listing_photos`, `listing_reveals`, `marketplace_sellers`, `marketplace_suspensions`, `seller_strikes`, `user_blocks`, `moderation_actions`, `moderation_appeals`, `moderation_items`, `moderation_reports`, `moderation_snapshots` | Marketplace: people's, not shops', and its rules are drafts (T-24) |
| `game_profiles`, `game_sessions`, `game_reward_settings`, `game_platform_settings` | Free play; paid rewards are off |
| `fraud_flags`, `fraud_award_events`, `fraud_cursors`, `fraud_customer_days`, `fraud_shop_award_days`, `fraud_staff_customer_weeks`, `device_signals` | Hashed with staging keys, or short-lived counters |
| `nfc_tags`, `nfc_tag_batches` | Chips and posters carry the staging address: new kit from production |
| `content_settings`, `feature_flags`, `job_cursors`, `job_heartbeats`, `ops_snapshot`, `integrity_issues`, `outbox`, `failed_jobs` | Environment state |

**No table can be forgotten.** The move plan is a typed map: every table → move or skip with a reason, every column of a moved table → `copy`, `transform` or `reset`. A unit test compares it with the Drizzle schema and fails on a table or column that isn't listed (pattern: `src/lib/compliance/retention-cascades.test.ts`). It also checks that insert order satisfies every foreign key, that every `*_enc` column in `ENCRYPTED_FIELDS` is a transform, and that no `*_hash` or `*_key` column is `copy` without a written reason.

## 4. Triggers and constraints the import must meet

| Guard | Effect | Answer |
|---|---|---|
| `shop_receipt_counters_guard`, `_has_receipt` (0029) | Starts at 1, moves by 1, each number needs its receipt | Insert 1, then +1 up to the last. Needs gapless receipts, so **no member is left out**; people who mustn't move become tombstones (§5) |
| `ledger_entries.tx_id` | `memberships_customer_guard` accepts a staff change when a ledger row carries the current transaction ID. A copied staging ID could match a future production transaction and open that check | Never copied; same for `redemption_codes.confirm_tx_id` |
| `marketing_consents_fill`, `notification_category_consents_fill` | Overwrite `created_at` with now, for every role | Old consent can't be copied truthfully, so it isn't |
| `rewards_guard` (0108) | Recalculates `expires_at` on insert | Insert, then update that one column |
| `offers_guard` (0103), `offer_claims_insert_guard` (0068) | New offers only, claims only by the customer | Drafts only, no claims |
| `shop_staff_grant_revoke_sessions` | Deletes the person's sessions as the caller | The role gets DELETE on `sessions`; new people have none |
| `ledger_entries_append_only` | No delete, for any role | Undo is a restore (§8) |

After the insert, the seven checks of `repos/integrity.ts` run for the moved shops inside the same transaction; any issue rolls back.

## 5. Secrets and personal data

- **Phone numbers:** opened with staging's keyring, sealed with production's (`sealField`, bound to `customer_profiles.phone|<user id>`); the blind index is recalculated with production's `BLIND_INDEX_KEY`. A value that doesn't open stops the export. The plain number exists only in the two processes' memory and inside the sealed archive.
- **Keys:** each container has only its own environment's keys. The archive key is random, one per run, made on the host, held in a root-only file in `/run` (RAM), passed on stdin, never in arguments, env or logs. Nothing touches a laptop.
- **Sign-in after the move:** no credential moves. Members sign in with an email link or Google, so only the person who controls the address gets in. An admin re-sends the owner invite; the owner proves the email, sets a new password and enrols a new authenticator, and `staff_invite_accept` re-activates their row. The owner then invites the staff.
- **Consent:** marketing consent starts again as "not asked". It was given on a demo under draft wording, and its date can't be carried. Opt-outs are kept (category switches, `muted`).
- **Tombstones:** a person who must not move but has receipts at a moved shop is written the way `customer_erase` leaves someone: "Former member", `erased+<id>@erased.invalid`, no phone or birthday, `erased_at` set. Used for already erased people, seeded or load-test people, and every `--exclude-user` (objections, our own testers).
- **Actor IDs without a foreign key** (`decided_by`, `ledger_entries.created_by`): kept, pseudonymous. Foreign keys to someone not moved become null.
- **Logs:** counts, table names, shop codes and user IDs only; errors go through `errorSummary` (`jobs/redact`). Conflicts are looked up before inserting, so Postgres has no "Key (email)=…" detail to log.
- **Audit:** `shop.import` per shop on production, in the import transaction. On staging one `shop.export` row, written after the read-only transaction ends. Both hold counts, digest and shop ID; both are new entries in `audit-catalog.ts`.

## 6. Conflicts and refusals

The tool **stops with nothing written** on:
- a shop not named, not `GB` (shop or its application), seeded, load-test, `pending` or `closed`; the importer repeats the country and seed checks on the archive;
- a shop on staging without an open suspension, for a real export (this is the freeze: a suspended shop takes no joins, requests, awards or redemptions, `lib/plan-state.ts`). A dry-run export doesn't need it;
- a member who is blocked, suspended from the marketplace, or has an open data request, complaint or account recovery: finish it on staging first, or exclude them;
- a member who also belongs to a non-UK shop: the demo notice promises those shops' data is deleted (Q4);
- an email, slug, shop code, member ID or referral code already on production under another ID. No merging: an address may belong to a production admin;
- a different release on the two environments (`release-current` must match), a different schema fingerprint in the archive, or live columns that differ from the plan;
- an archive that is over 24 hours old, over 256 MB, cut short or altered.

**Re-run:** a shop that exists on production with its `shop.import` row is skipped, so a second run changes nothing. A shop that exists without that row stops the run. A person already moved with another shop keeps production's row, and an erased person is never brought back.
**Partial failure:** one transaction and one advisory lock for all shops. A failed run can leave only unreferenced photos; the re-run overwrites them, or `clean-files` removes them.

## 7. Archive

`MOZMOVE1`, a random salt, then length-prefixed AES-256-GCM frames: header (format, source environment, time, shop IDs, schema fingerprint), rows by table, photos (≤ 8 MB each), trailer (counts and SHA-256). The frame key is HKDF-SHA256 of the run key and salt; the nonce is the frame counter; the frame number and a "last frame" flag are authenticated, so frames can't be reordered, dropped or cut.
The importer treats the content as untrusted: allow-listed tables and columns only, Zod-checked values, photo keys only under `public/shops/<moved shop id>/`, hash and image type checked.
Transport: container stdout → root-only file (0600) in a root-only directory on the VPS → stdin of the other container. It never leaves the VPS and is never backed up. Destroying the key makes every copy unreadable, including Docker's own log of stdout; the file is then deleted.

## 8. Safety and undo

- Dry run is the default for both commands. `--commit` also needs the digest from the dry run.
- `export` runs only with `APP_ENV=staging`, `import` only with `production` (or both `local`/`test`, with different databases). The host script fixes which container gets which command.
- The real import runs only while production has `MAINTENANCE='on'`, right after `moz-backup run production` succeeded.
- The script is a separate root-only file, not part of `moz-deploy`, so the CI deploy user can't start a move.
- **Undo before launch:** restore the pre-move backup (RUNBOOK; needs the human's private key), then `clean-files`. The ledger refuses deletes, so there is no delete-based undo. **After launch there is no undo:** the move must be finished and signed off while maintenance is on.
- Staging's data isn't changed. The shops stay suspended there until the human says delete.

## 9. Commands and files

```
node cli/shop-move.mjs export --shops <code,…> [--exclude-user <id>]… [--commit]    # key on stdin, archive on stdout
node cli/shop-move.mjs import [--commit --expect <digest>]                          # key, then archive, on stdin
node cli/shop-move.mjs clean-files --shops <id,…> [--commit]                        # only shops with no row
sudo moz-shop-move start | export | dry-run | import | finish                       # host; finish drops the role, key and archive
```
For `export`, `--commit` means "write the archive"; without it only counts are printed.

| File | Holds |
|---|---|
| `src/server/shop-move/plan.ts`, `transform.ts`, `archive.ts` | The table map, pure transforms, sealing |
| `src/server/repos/shop-move.ts` | All SQL, export and import |
| `scripts/shop-move.ts` + entry in `scripts/bundle-cli.ts` | CLI |
| `infra/postgres/shop-import-role.sql` | Create and drop `moz_shop_import` |
| `infra/host/moz-shop-move` | Host wrapper |

## 10. Steps (each ends in a pushed commit)

- **A.** `plan.ts`, `transform.ts` and their unit tests, including the schema coverage test. TEMPORARY T-34 (tool and role are removed after P6-01).
- **B.** `archive.ts` with tamper tests.
- **C.** Exporter, refusals, CLI dry run, integration tests.
- **D.** Role SQL, importer, re-run, integrity checks, integration tests.
- **E.** Photos, `clean-files`, host wrapper with shell tests.
- **F.** Full local rehearsal between two databases with different keys; P6-01 runbook text added to this file; `security-reviewer` on the full diff; `gate:task`; landing.

## 11. Acceptance criteria and tests

1. Every table and column is classified; adding one fails the unit test.
2. Round trip between two local databases with different keys: row counts, member balances, receipt numbers, reward expiry and `created_at` match to the microsecond; all integrity checks are clean.
3. A moved phone opens with the target key only, is found by the target's blind index, and no source key ID, hash, token or credential exists in the target.
4. A non-UK, seeded, load-test, pending or closed shop is refused by the exporter, and by the importer when the archive is forged.
5. Both dry runs change nothing (row counts and bucket listing before and after) and print no name, email, phone or member ID (output scanned for fixture values).
6. A second import changes nothing. A failure injected in each table's insert leaves no row.
7. Any changed, dropped, reordered or missing frame, wrong key, old archive or wrong digest is refused.
8. Imported team members can't open the dashboard until they accept an invite; the re-sent owner invite works for an existing email with no password.
9. Every refusal in §6 has a test. After `finish`, the role, key and archive are gone.

**Edge cases:** a person in two moved shops, or both owner of one and member of another · a member who left · an erased member · no phone or birthday · a retired key ID on staging · a shop with no receipts, or no photos · several owners (the invite goes to the longest-serving active one) · a former team member as approver · a reward whose expiry a suspension moved · a reversed receipt · non-ASCII names · a daily-drop offer · email case.

**Where:** unit tests for the plan, transforms, archive, CLI arguments and wrapper (as `scripts/moz-backup.test.ts`); integration tests on per-worker databases (`tests/support/db.ts`) with generated people and local MinIO. No E2E: no screen changes. No test uses staging or production.

## 12. What stays for P6-01 (with the human)

After P5-12 (production up, backups on): answers to §14 · members and owners told · shop list agreed against the approved applications, checking each is really in the UK · install the host script inside a staging freeze · both dry runs, days ahead · then in a quiet hour: suspend the shops on staging, export, dry run, backup, import, verify in the admin shop list · send owner invites · new QR and NFC kits (the printed ones open staging) · `finish` · delete staging's copies on the human's word · remove the tool, the role SQL and T-34.

## 13. Not confirmed (checked in the step named)

- `moz_shop_import`'s exact rights on tables and on functions its triggers call (D).
- That a receipt with no `pdf_key` re-renders on first download; `receipt-download.ts` has a regeneration path (D).
- Whether the production fraud and expiry jobs react to old receipts right after the move; if so, their cursors start after the import (D).
- That the owner invite works for an existing account with an inactive team row; the SQL function has the branch, the whole flow wasn't run (D).
- Whether the VPS has swap, which could write the RAM-held key to disk (P6-01).
- How many real shops and members staging has, and whether testers are among them: not looked at, by rule.

## 14. Open questions

| # | Question | Default taken | Who |
|---|---|---|---|
| Q1 | On what basis do members' data move, and must they be told or asked first? The demo said data "may change or be removed", and the legal pages are drafts | Owners and members are told by email at least 7 days before, with a way to say no (`--exclude-user`). No move before the solicitor's answer | **Human + solicitor** |
| Q2 | Is dropping marketing opt-ins right? | Yes: ask again on production, keep every opt-out | **Human + solicitor** |
| Q3 | Should private feedback and owners' notes about customers move? | No: not in the client's list | **Client** |
| Q4 | A UK member who also joined a non-UK shop? | Stop; exclude them or decide case by case | **Human** |
| Q5 | Which plan do moved shops have at launch? | The same type and end date, no payment and no invoice | **Client** |
| Q6 | Must owners accept the final Shop Terms before trading on production? | Yes, as part of P6-01; the tool carries only the draft version they accepted | **Human + solicitor** |
| Q7 | Moving after launch? | Not supported | Default stands |

The answers can become one human task (H-138, the next free ID in lane B's range); none of them blocks steps A–F.
