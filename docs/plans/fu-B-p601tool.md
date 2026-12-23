# fu-B-p601tool · The tool that moves the UK demo shops from staging to production: design

Lane B, 23 Dec 2026. Part of P6-01 (C-233, T-23); it never ticks P6-01. Personal data: the `security-reviewer` checked this plan on 23 Dec (approve with fixes; all 20 are in the text below, marked [1]–[20]) and reviews the full diff before landing (`docs/plans/p6-parallel.md`). Built and tested on local data only; the real move is P6-01, with the human. Facts were read from the code at `aae8696a` (migration 0146, 112 tables); §13 lists what is not confirmed.

## 1. Goal and scope

The client chose to move the UK demo shops' data ("shops, members, points, rewards", DECISIONS 21 Dec "P6-01", H-134).

**In:** named UK shops: their set-up, team, members, points, receipts, rewards, and the photos in use.
**Out:**
- Non-UK (DI) shops, ever. Recognised by `shops.country <> 'GB'` (0145, CHECK on GB/SA/IN/PK; only the approval sets it).
- The seeded demo shops (`demo-seed.ts`), load-test shops (`load-shop-` slugs, `ZZ` codes) and seeded people (`demoPersonIds()`, `@load.invalid`, the synthetic and break-glass accounts).
- Credentials, sessions, billing documents, marketplace, game, logs (§3).
- Running it on staging or production, deleting staging's copies, and any host install: P6-01.

## 2. How it works

1. **Export** (one-off staging worker container): reads the allow-listed shops in one `REPEATABLE READ, READ ONLY` transaction (`readSnapshot`, `repos/_base.ts`), leaves out or blanks what must not travel (§3, §5: an excluded person's details never enter the archive), decrypts phone numbers in memory with staging's key, writes one sealed archive and the list for `reconcile` (step 5).
2. **Dry-run import** (one-off production worker container): opens the archive, checks everything, does every insert, forces the deferred checks (`SET CONSTRAINTS ALL IMMEDIATE`), prints counts and a digest, **rolls back**.
3. **Real import:** the same archive with `--commit --expect <digest>`: all shops in one transaction; the photos' files are written before it commits.
4. **Verify**, then destroy the key and the archive.
5. **Reconcile** [2] (read-only, staging): lists the moved people whose rights or choices changed on staging since the export. Run before launch and again before staging's copies are deleted (§8).

Neither environment ever gets the other's keys or database access. All rows travel as Postgres text (`col::text` out, `$n::type` in, UTC): a JS `Date` would lose microseconds, and `redemption_codes_window` needs `expires_at = created_at + 15 min` exactly.

### Why a temporary database role
`moz_worker` can't do the import: it has no INSERT on `receipts`, `shop_receipt_counters`, `redemption_codes` or `offers`, and no UPDATE on `rewards` (0029, 0034, 0103). `moz_owner` is stopped by forced RLS. A superuser with triggers off would skip the foreign keys and guards that protect the data.
So the host script creates `moz_shop_import` (NOLOGIN, NOSUPERUSER, BYPASSRLS), grants it to `moz_worker` `WITH INHERIT FALSE, SET TRUE`, and drops it afterwards. The importer uses `SET LOCAL ROLE`. No new password and no `pg_hba.conf` change. **No trigger is disabled and no migration changes one**; §4 shows how each guard is met.

**Its rights, all of them** [3]:
- SELECT and INSERT on the tables that §3 moves or writes fresh; SELECT on what the checks read;
- UPDATE on **columns** only: `rewards(expires_at)`; `shops(logo_url, cover_url, logo_upload_id, cover_upload_id)`; `shop_receipt_counters(last_number)`. Never the whole `shops` row: `shops_status_guard` returns early for every role except `moz_app` and `moz_worker`, so this role could otherwise set any status;
- no DELETE anywhere. `sessions` needs none: `revoke_sessions_on_privilege_change` is SECURITY DEFINER, owned by `moz_rls` (0009, 0010);
- `GRANT SET ON PARAMETER log_error_verbosity` [5].

A unit test derives the UPDATE list from `plan.ts`; step D compares the role SQL with it.

**Its lifetime** [1]. While it exists, anything holding `moz_worker`'s login could use it, and a backup taken then names a role that a fresh cluster doesn't have, so `pg_restore --exit-on-error --single-transaction` refuses it: the only undo would be gone. Therefore:
- `dry-run` and `import` each create the role just before use and drop it in an EXIT trap (`REVOKE moz_shop_import FROM moz_worker`, `DROP OWNED BY`, `DROP ROLE`). It never lives between commands;
- order of a real import: worker stopped → confirm absent → backup → create → import → drop → confirm absent;
- a kill or a reboot skips a trap, so `start` and `finish` also remove a leftover, `infra/postgres/bootstrap.sql` drops one, and `infra/backup/checks.sql` fails on one;
- step F rehearses the restore of a backup taken in this order, and shows that one taken while the role exists is refused.

## 3. Every table

### Moved (insert order)
| # | Table | How | Reason |
|---|---|---|---|
| 1 | `users` | Members and team of the shops. ID, name, email, `email_verified` kept. `two_factor_enabled` = false, `image` and `inactive_flagged_at` = null | FK parent; receipts and customer lists need the name |
| 2 | `customer_profiles` | `phone_enc`, `phone_key_id`, `phone_hash` re-made with production keys (§5); **birthday = null** [11]; the rest as is | Name, member ID, 18+ flag. A birthday was given for a demo's treats: people can enter it again (Q2) |
| 3 | `age_refusals` | As is | Child protection: an under-18 answer must not be forgotten |
| 4 | `shops` | Photo columns null first, filled after `uploads`. `logo_url`/`cover_url` rebuilt from the storage key with production's `publicImageUrl`. Status set to `active`; the plan job then derives it from the plan | The shop |
| 5 | `uploads` | Only `ready` ones in use: logo, cover, gallery, reward picture, a moved offer's banner | Photo FKs; keys hold the shop ID, which stays |
| 6 | `shop_gallery`, `shop_hours`, `shop_closures`, `suggestion_settings`, `referral_settings` | As is | Set-up |
| 7 | `plans`, `plan_reminders` | Type and dates as is | Without a plan the shop can't work; reminders stop repeat emails |
| 8 | `applications` | The shop's one approved row | The existing "re-send owner invite" screen and mail read it; it holds the Shop Terms version the owner accepted |
| 9 | `shop_staff` | **`active` = false** for everyone (the source's value travels in the archive, only to pick the owner to invite) | The import grants no access; the invite re-activates (§5) |
| 10 | `loyalty_programs` | Every version | Rewards and ledger rows refer to versions |
| 11 | `offers` | Drafts, and live ones not yet over, as **drafts** with `claimed_count` 0 | `offers_guard` refuses history; a draft tells nobody. Private offers stay behind: their targets don't move |
| 12 | `memberships` | `marketing_opt_in`: `true` becomes NULL ("not asked", treated as no); **`false` stays `false`** [10]; the rest as is, `muted` included | §5 consent |
| 13 | `point_requests` | `approved` only | Receipts and ledger refer to them |
| 14 | `receipts` | `pdf_key`, `photo_upload_id` = null | PDFs re-render from `data`; till photos aren't needed |
| 15 | `ledger_entries` | All rows of the moved memberships; **`tx_id` left to its default** | §4 |
| 16 | `rewards` | As is, then `expires_at` set: the source value, plus the suspended time for a reward still open when its shop was suspended [14] | The insert trigger recalculates the expiry; a normal restore gives the time back too (C-109) |
| 17 | `redemption_codes` | `confirmed` reward codes only; `code_hash` = random hex, `confirm_tx_id` = this transaction | History behind "redeemed"; a staging hash means nothing here |
| 18 | `referral_codes`, `referrals`, `points_expiry_warnings` | As is | Pending invites still pay; no repeated warnings |
| 19 | `notification_preferences` | Only rows with a category off | A missing row means all on, which would undo an opt-out |

### Written fresh on production
`shop_receipt_counters` (rebuilt, §4) · `marketing_consents` (one "no" record per carried `false`, dated now: `memberships_consent_recorded` demands it in the same transaction) · `notification_category_consents` (one "off" record per carried opt-out, dated now) · `staff_invites` (one owner invite per shop with an unusable random token hash; an admin sends the real one) · `audit_logs` (one `shop.import` row per shop).

### Skipped
| Tables | Reason |
|---|---|
| `accounts`, `two_factors`, `passkeys`, `sessions`, `verifications`, `account_recoveries` | Credentials and tokens. TOTP secrets and recovery codes are sealed with staging's `AUTH_SECRET`, passkeys are bound to the staging hostname. `moz_worker` can't read the secrets anyway (0050) |
| `admin_members`, `admin_invites`, `admin_tasks`, `admin_view_sessions`, `application_notes`, `broadcasts`, `broadcast_shops` | Platform staff's own data; staging admins get no production rights |
| `payments`, `invoices`, `invoice_counter`, `invoice_settings`, `credit_notes`, `credit_note_counter` | £0.01 "Demo – no charge" records. Production's invoice numbers are gapless and legal; the guards also refuse back-dated rows |
| `audit_logs` (staging's), `audit_export_batches`, `phone_reveals`, `customer_exports`, `account_blocks`, `shop_suspensions`, `data_requests`, `data_complaints`, `erasure_notices` | Staging's own record, hash-chained and IP-hashed with its keys; kept as §8 "Records left behind" says. Open cases stop the move (§6) |
| `push_subscriptions`, `push_deliveries`, `marketing_push_ledger`, `notifications`, `weekly_owner_emails`, `monthly_recaps`, `suggestions`, `top_spender_snapshots` | Bound to staging's VAPID key, origin or sessions, or re-made by jobs |
| `announcements`, `shop_notices`, `offer_notices`, `happy_hour_notices`, `offer_claims`, `saved_offers`, `private_offers`, `private_offer_targets`, `private_offer_flags`, `featured_slots` | Message and claim history. The guards accept it only live, from the customer |
| `feedback`, `feedback_replies`, `member_notes` | Free text about people, not in the client's list (Q3) |
| `listings`, `listing_photos`, `listing_reveals`, `marketplace_sellers`, `marketplace_suspensions`, `seller_strikes`, `user_blocks`, `moderation_actions`, `moderation_appeals`, `moderation_items`, `moderation_reports`, `moderation_snapshots` | Marketplace: people's, not shops', and its rules are drafts (T-24) |
| `game_profiles`, `game_sessions`, `game_reward_settings`, `game_platform_settings` | Free play; paid rewards are off |
| `fraud_flags`, `fraud_award_events`, `fraud_cursors`, `fraud_customer_days`, `fraud_shop_award_days`, `fraud_staff_customer_weeks`, `device_signals` | Hashed with staging keys, or short-lived counters |
| `nfc_tags`, `nfc_tag_batches` | Chips and posters carry the staging address: new kit from production |
| `content_settings`, `feature_flags`, `job_cursors`, `job_heartbeats`, `ops_snapshot`, `integrity_issues`, `outbox`, `failed_jobs` | Environment state |

**No table can be forgotten.** The move plan (`src/server/shop-move/plan.ts`) is a typed map: every table → move, fresh or skip with a reason; every column of a moved or fresh table → copied, transformed, set or omitted; every table that holds a person → what happens to someone who must not move (§5 Tombstones). A unit test compares it with the Drizzle schema and fails on a table or column that isn't listed (pattern: `src/lib/compliance/retention-cascades.test.ts`). It also checks that insert order satisfies every foreign key, that every `*_enc` column in `ENCRYPTED_FIELDS` is a transform, and that no `*_hash` or `*_key` column is `copy` without a written reason.

## 4. Triggers and constraints the import must meet

| Guard | Effect | Answer |
|---|---|---|
| `shop_receipt_counters_guard`, `_has_receipt` (0029) | Starts at 1, moves by 1, each number needs its receipt | Insert 1, then +1 up to the last. Needs gapless receipts, so **no member is left out**; people who mustn't move become tombstones (§5) |
| `ledger_entries.tx_id` | `memberships_customer_guard` accepts a staff change when a ledger row carries the current transaction ID. A copied staging ID could match a future production transaction and open that check | Never copied; same for `redemption_codes.confirm_tx_id` |
| `marketing_consents_fill`, `notification_category_consents_fill` | Overwrite `created_at` with now, for every role | Old consent can't be copied truthfully, so it isn't; a carried "no" gets a new record that says it was carried |
| `memberships_consent_recorded`, `notification_preferences_consent_recorded` (deferred) | A stored answer needs its consent record from the same transaction | Written with the carried "no"; NULL on insert needs none |
| `rewards_guard` (0108) | Recalculates `expires_at` on insert | Insert, then update that one column, with the suspended time added [14] |
| `offers_guard` (0103), `offer_claims_insert_guard` (0068) | New offers only, claims only by the customer | Drafts only, no claims |
| `shop_staff_grant_revoke_sessions` | Deletes the person's sessions, as `moz_rls` (SECURITY DEFINER) | Nothing needed; new people have none |
| `ledger_entries_append_only` | No delete, for any role | Undo is a restore (§8) |

After the insert, the seven checks of `repos/integrity.ts` run for the moved shops inside the same transaction; any issue rolls back. Today they open their own `readSnapshot`, which can't see uncommitted rows, so step D gives them an optional executor and a shop-ID filter [12]. A test with one bad row proves the rollback.

## 5. Secrets and personal data

- **Phone numbers:** opened with staging's keyring, sealed with production's (`sealField`, bound to `customer_profiles.phone|<user id>`); the blind index is recalculated with production's `BLIND_INDEX_KEY`. A value that doesn't open stops the export. The plain number exists only in the two processes' memory and inside the sealed archive.
- **Keys:** each container has only its own environment's keys. The archive key is random, one per run, made on the host, held in a root-only file on a **ramfs** mount [7] (the host has 4 GB of swap, and `/run` is a tmpfs that can be swapped out), passed on stdin, never in arguments, env or logs. Both containers run with `--memory-swap` equal to `--memory` (no swap) and `--ulimit core=0`, and Node writes no heap snapshot or diagnostic report. Nothing touches a laptop.
- **Sign-in after the move:** no credential moves. Members sign in with an email link or Google, so only the person who controls the address gets in. An admin re-sends the owner invite; the owner proves the email, sets a new password and enrols a new authenticator, and `staff_invite_accept` re-activates their row. The owner then invites the staff.
- **Consent** [10]: a marketing **yes** becomes "not asked": it was given on a demo under draft wording, and its date can't be carried. A **no** stays a no, so nobody who refused is asked again as if they never answered. Category opt-outs and `muted` are kept.
- **Tombstones** [9]: a person who must not move but has receipts at a moved shop is written the way `customer_erase` leaves someone: "Former member", `erased+<id>@erased.invalid`, no phone, birthday or preferences, `erased_at` set. Used for already erased people, seeded or load-test people, every `--exclude-user` (objections, our own testers), and by default **a former team member with nothing else at the moved shops** (an inactive team row, no membership even a left one; Q9): production needs no detail of someone who only used to work there, and their ID keeps the history readable. `plan.ts` has the rule per table: their `age_refusals`, `referral_codes`, `notification_preferences` and `shop_staff` rows don't move; their memberships, receipts, ledger, rewards and referrals stay, pseudonymous (whether an objector's may is part of Q1). An application whose address isn't that of someone moving in full doesn't move either; the shop then stops the run until the human decides. A unit test reads the newest `customer_erase` and every erasure trigger from the migrations and fails if one clears a column or deletes from a table that the plan doesn't.
- **Actor IDs without a foreign key** (`decided_by`, `ledger_entries.created_by`): kept, pseudonymous. Foreign keys to someone not moved become null.
- **Logs:** counts, table names, shop codes and user IDs only; errors go through `errorSummary` (`jobs/redact`). Conflicts are looked up before inserting. A failed CHECK or unique key still makes Postgres log the row ("Failing row contains …"), so the import session sets `log_error_verbosity = terse`, which drops that detail [5]; the setting is superuser-only, hence the grant in §2. A test forces a CHECK failure and searches the server log for the row's values.
- **Audit:** `shop.import` per shop on production, in the import transaction. On staging one `shop.export` row per shop, written after the read-only transaction ends (if it fails, the run fails and the archive is thrown away). Both hold counts, digest and shop ID; both are new entries in `audit-catalog.ts`.

## 6. Conflicts and refusals

The tool **stops with nothing written** on:
- a shop not named, not `GB` (shop or its application), seeded, load-test, `pending` or `closed`; the importer repeats the country and seed checks on the archive;
- a shop on staging without an open suspension, for a real export (this is the freeze: a suspended shop takes no joins, requests, awards or redemptions, `lib/plan-state.ts`). A dry-run export doesn't need it;
- a shop without exactly one approved application, or without an active owner who moves in full (nobody could be invited); a picture in use that isn't `ready`; an `--exclude-user` who isn't one of the named shops' people (a typo would move someone who objected);
- a member who is blocked, suspended from the marketplace, or has an open data request, complaint, account recovery or **fraud flag** [13]: finish it on staging first, or exclude them. An open fraud flag on the shop or its team stops the shop, whoever is excluded;
- a person who also belongs to a non-UK shop, as a member **or on its team** [17]: the demo notice promises those shops' data is deleted (Q4);
- an email, slug, shop code, member ID or referral code already on production under another ID. No merging: an address may belong to a production admin;
- a person already on production under the same ID with a different email [16];
- a source and a target that are the same database [18]: the header carries the source's identity (cluster system identifier and database OID), and the importer refuses its own;
- a link, URL or free text that the app itself would refuse [19]: the importer runs the app's own Zod schemas (social links, shop profile, offers, programme, application) on the values;
- a different release on the two environments (`release-current` must match; for `export`, `dry-run`, `import` and a new `start`. Cleaning up never needs it: `finish` and every other command use their own environment's release and image, so a deploy can't strand the role, the key or a stopped worker), a different schema fingerprint in the archive, or live columns that differ from the plan;
- a production dry run or import with real data while §12's "Before any real export" list has an open item [8] (the host script asks for each one);
- an archive that is over 24 hours old, over 256 MB, cut short or altered;
- a dry run or a real import on production while `reconcile` on staging shows an `erased` or a `request` (someone used a right after the export): settle it there, then `start` and export again;
- a `start` while the list here is of shops that production has (that list is the only record for the later `reconcile`), or any command that needs that answer while production's audit log can't be read. It counts this list's own shops, never every move ever made. When only some of them are there, an earlier move brought those: an import is all or nothing, so this archive was never imported, and `start` and `finish` clear it away (`close-sign-in` refuses).

**Re-run:** when every shop of the archive is on production with its `shop.import` row, the run changes nothing and exits 0. An archive that mixes imported and new shops stops the run and names the imported ones (export only the new ones): simpler and safer than using half an archive. A shop that exists without that row stops the run. A person already moved with another shop keeps production's row, and an erased person is never brought back (their rows are written as for someone left out). Someone left out of this archive who is already on production by name stops the run: their history would join that account.
**Partial failure:** one transaction and one advisory lock for all shops. A failed run takes the photo files it wrote away again before its transaction ends; a killed one can leave unreferenced files. The re-run uses those with the same bytes and stops at a different one (it never overwrites), and `clean-files` removes them.

## 7. Archive

`MOZMOVE1`, a random salt, then length-prefixed AES-256-GCM frames: header (format, source environment and database identity, release, time, shop IDs with each one's suspension time, schema fingerprint), rows by table, photos (≤ 8 MB each), trailer (counts and SHA-256). The frame key is HKDF-SHA256 of the run key and salt; the nonce is the frame counter; the frame number and a "last frame" flag are authenticated, so frames can't be reordered, dropped or cut.
The importer treats the content as untrusted: allow-listed tables and columns only, Zod-checked values, photo keys only under `public/shops/<moved shop id>/`, hash and image type checked. Writer and reader both check that the `shops` rows are exactly the shops the header names, each once (step C). Each photo is decoded in full with sharp (the pixel limit of SECURITY §8) and refused if it is animated or carries EXIF, GPS or XMP metadata [15]. It isn't re-encoded: our own pipeline already did that, and a second pass would only lose quality and break the stored sizes. The exporter runs the same check before a file enters the archive, in a dry run too.
Transport: container stdout → root-only file (0600) in a root-only directory on the VPS → stdin of the other container. It never leaves the VPS and is never backed up. The exporter is a one-off service with `logging: driver: none` [6]: the host's default driver is journald, which would keep the archive for 30 days. Destroying the key makes every copy unreadable; the file is then deleted.

## 8. Safety and undo

- Dry run is the default for both commands. `--commit` also needs the digest from the dry run.
- `export` runs only with `APP_ENV=staging`, `import` only with `production` (or both `local`/`test`, with different databases). The host script fixes which container gets which command.
- The real import runs only while production has `MAINTENANCE='on'`, right after `moz-backup run production` succeeded. `MAINTENANCE` only changes what Caddy serves, so **production's worker is stopped from before the backup until sign-off** [4]: no expiry, fraud, email or push job sees half-moved data.
- **No deploy or backup in between** [4]: `moz-backup` takes `/run/lock/moz-deploy.lock` itself, so it runs first; the script then holds that lock until the role is confirmed absent. If something got in between, the script starts again.
- **A dry run isn't free of traces** [8]: rolled-back rows still reach the WAL, and with it the backup bucket, whose lock nobody can lift early (35 days). So no production dry run with real data before the notice period has ended and the objectors are excluded, and it runs the same `reconcile` on staging first as the real import: someone erased there since the export must not reach production's backups. Rehearsals use generated data.
- The script is a separate root-only file, not part of `moz-deploy`, so the CI deploy user can't start a move.
- **Undo before launch:** restore the pre-move backup (RUNBOOK; needs the human's private key), then `clean-files`, and lift the staging sign-in blocks (before restoring a shop, or it reopens with its owner locked out). The ledger refuses deletes, so there is no delete-based undo. Expected `audit-verify` result after the restore [20]: **PASS**, because the worker, the only exporter, was stopped before the backup, so the bucket holds nothing newer than the restored rows. If the worker did run in between, it reports `content_mismatch` or `unrecorded_objects` for those hours: note it beside the restore and follow RUNBOOK's `audit.integrity`, never "repair" the bucket. **After launch there is no undo:** the move must be finished and signed off while maintenance is on.
- **Rights used on staging after the export** [2] would otherwise never reach production:
  - `export` also writes a root-only list on the VPS: each moved user ID with a keyed fingerprint (HMAC, staging's key) of their email, profile (name, phone, 18+ answer), data requests and complaints, mutes, shops left, marketing answers and category switches. Nobody blocked is exported, so any open block except the tool's own is a change and needs no fingerprint. No other personal data, no tombstones; read in the export's own snapshot; the whole list carries a MAC, so a cut or edited one is refused; deleted with staging's copies.
  - `reconcile` compares it with staging now and prints the IDs, and what kind of thing changed: `erased`, `request` (deletion, data request or complaint), `email`, `profile` (a correction, or an under-18 answer), `mute`, `left`, `marketing`, `categories`, `block`.
  - It runs before launch and again before staging's copies are deleted. `finish` refuses the sign-off until the list is empty or each item is marked applied on production (through the normal admin and customer paths, with their audit rows).
- **Staging sign-in closes for the moved people right after the import** [2]: `close-sign-in` blocks each moved account with the existing audited block (`admin_block_user`), with the reason "Moved to production…"; `reconcile` ignores exactly these blocks. That block is an admin's: `--admin` names the owner or support admin who runs the move, each block is their `customer.block`, and one `shop.move_sign_in_closed` row records the run and that admin. **It refuses anyone on a shop's team, and any admin (0131), so owners and staff keep their staging sign-in:** they are listed as still open and the command exits 1 (Q8). These blocks, their audit rows and the `shop.export` rows are the tool's only writes on staging. The shops stay suspended there until the human says delete. **Since C-323** the moved shops' owners and staff are closed too, leavers and later joiners included, through their own definer (0152); who said no to the move, works at another shop too or is an admin stays open until a human names them with `--accept` (`docs/plans/fu-B-c323.md`).
- **Who ran it** (review L2, L3): `close-sign-in --commit` writes its audit row *before* the first block, with the admin and the host login that ran it (`SUDO_USER`, checked against a login name's form), and a second one with the outcome; the operator confirms at the terminal that the named admin agreed. The yes to each point of §12's list is kept as one line in `/var/lib/moz/shop-move-record/answers` (root only): time, operator, command, release, and a hash of the statements' wording. No personal data beyond the login name. No command removes it; `status` names it.
- **Records left behind** [13]: §3 skips staging's audit log, consent history, complaints and data requests, payments and invoices, account blocks, phone reveals and fraud flags, but some must outlive staging's copies.
  - *Where and how long (default, the solicitor confirms):* before staging's copies are deleted, these tables' rows for the moved shops and people go into one file, encrypted to the backup public key (private key with the humans only), in a private bucket outside the 35-day backup rule. Each kind keeps its COMPLIANCE §2.6 period: audit 2 years, complaints 3 years after closing, data requests 24 months, fraud flags 24 months after closing, consent records as evidence for as long as the audit log, and the £0.01 demo payments 6 years unless the solicitor says they aren't accounting records.
  - *Finding someone in it:* user IDs don't change in the move, so production's ID finds their rows. For a person who isn't on production, the file has an index of keyed email hashes. `docs/compliance/DSAR_AND_ERASURE.md` gets a line: until the file expires, a data request also searches it.
  - Until that home is agreed, staging's copies aren't deleted. Building it belongs to P6-01, not to steps A–F.

## 9. Commands and files

```
node cli/shop-move.mjs export --shops <code,…> [--exclude-user <id>]… [--commit --list <new file>]    # key (32 raw bytes) on stdin, archive on stdout
node cli/shop-move.mjs import --launch-at <time> [--commit --expect <digest>]       # key, then archive, on stdin
node cli/shop-move.mjs clean-files --shops <id,…> [--commit]                        # only shops with no row
node cli/shop-move.mjs reconcile [--sign-ins]                                       # staging, read-only; the list on stdin
node cli/shop-move.mjs close-sign-in --admin <id> [--commit --operator <login>]     # staging; the list on stdin
sudo moz-shop-move start | export | dry-run | import | close-sign-in | reconcile | clean-files | finish | forget | status   # host; its head lists the options
```
For `export`, `--commit` means "write the archive"; without it only counts are printed (the same path, sealed under a key nobody keeps, going nowhere). Lines go to stderr: counts, table names, shop codes and user IDs. Exit codes: 0 done; 1 refused, failed, changes found or sign-ins still open; 2 bad arguments, environment or admin. `--launch-at` is the planned opening time, used for the rewards' suspended time [14]; it is part of the digest, so the real import can't use another one than the dry run. Launch later than planned → the difference is given with a normal suspend and restore, or the import is run again from the backup.

| File | Holds |
|---|---|
| `src/server/shop-move/plan.ts`, `transform.ts`, `archive.ts` | The table map, pure transforms, sealing |
| `src/server/shop-move/export.ts`, `refusals.ts`, `seeded.ts` | The export run, its refusals, what the seeds wrote |
| `src/server/shop-move/moved-list.ts`, `left-behind.ts` | The list, `reconcile`, `close-sign-in` |
| `src/server/shop-move/import.ts`, `values.ts`, `app-rules.ts` | The import run; every value fits its column; the app's own rules on typed text and links [19] |
| `src/server/repos/integrity.ts`, `src/server/services/integrity-checks.ts` | Checks take a transaction and shop IDs [12]; the loop over them, shared with the nightly job |
| `src/server/repos/shop-move.ts`, `shop-move-import.ts` | All SQL: staging's side, production's side |
| `scripts/shop-move.ts`, `scripts/lib/shop-move-{main,cli}.ts` + entry in `scripts/bundle-cli.ts` | CLI |
| `infra/postgres/shop-import-role.sql`, `shop-import-role-drop.sql` | Create `moz_shop_import`; drop it, also a leftover |
| `src/server/shop-move/photos.ts`, `photo-files.ts` | What a photo that moves must be; the files in both buckets, `clean-files` |
| `movedPhotoStorage` in `src/server/integrations/storage/index.ts` | Write once, with the import's mark |
| `infra/host/moz-shop-move`, `infra/compose/shop-move.yml` | Host wrapper; what it takes away from the one-off containers |
| `tests/rehearsal/shop-move/` | Step F's rehearsal (§12); removed with the tool |

## 10. Steps (each ends in a pushed commit)

- **A.** `plan.ts`, `transform.ts` and their unit tests, including the schema coverage test, the tombstone test against `customer_erase` [9], carried refusals [10], no birthday [11]. TEMPORARY T-34 (tool and role are removed after P6-01).
- **B.** `archive.ts` with tamper tests.
- **C.** Exporter, refusals, CLI dry run, `reconcile` and `close-sign-in` [2], integration tests.
- **D.** Role SQL with its exact rights and the `bootstrap.sql` / `checks.sql` guards [1][3], terse logging [5], the app's schemas on imported values [19], importer, re-run, integrity checks inside the transaction [12], integration tests. Two things steps B and C leave to D: `--expect` is a digest of the archive's digest **and** `--launch-at` together (the archive's own digest doesn't know the launch time); and the archive says `active` = false for the whole team, so the importer can't tell which owner was active. The exporter refuses a shop with no active owner; D must let the source's `active` travel (and still write false) before it picks the longest-serving **active** one.
  **Done as built:**
  - *Closed world:* every id in a row (foreign keys and bare `*_id`s; not the pseudonymous actor columns) must name a row of the same archive, of the same shop and person. A person of none of the shops, a shop's receipts that don't run 1..n, or a second application stop the run.
  - *Values* are checked against the Drizzle column types before Postgres sees them: a failed cast (class 22) quotes the value even with `terse`. *App rules:* shop profile, hours, closed days (past ones allowed), programme with happy hours, offers, suggestion templates, application, receipt data, reward label, request items, member name, mobile number. `users.name` has no rule in the app beyond its column.
  - *Existing people:* production's `users`, `customer_profiles`, `age_refusals` and `notification_preferences` rows stay; a missing one is added.
  - *`--expect`* = SHA-256 of a fixed prefix, the archive's digest and the launch time in UTC. `--launch-at` needs its zone, and may be at most 5 minutes past and 7 days ahead.
  - *Where it runs:* `import` only with `APP_ENV` production (or local/test). On production it needs `APP_RELEASE`, and `--commit` also `MAINTENANCE=on` in its environment: **E's host script must read that from Caddy's setting and pass it on**; without it the command refuses.
  - A second import at the same time is turned away by an advisory lock. Photos are refused until E.
- **E.** Photos [15] (until then `export --commit` refuses a shop that has any; a dry run counts them), a root-only folder for `--list` that the container's user can write, `clean-files`, host wrapper with shell tests: role trap [1], worker stopped and lock held [4], no log driver [6], ramfs, no swap, no core [7].
  **Done as built:**
  - *Photos:* a file's bytes must match the hash in its name (today's names and the older ones), its type, its row's size and the pipeline's limits; it is a bare WebP or AVIF that ends where it says, with no EXIF, XMP, IPTC, colour profile or comment, and decodes to the last pixel. Only ready public photos under their own shop's folder move. A missing file, one too many or one that no row names stops the import; a reward's picture must be one of its upload's files. Keys stay as they are (they hold ids that stay) and must be new in production's bucket: written with `If-None-Match: *` and marked in the object's metadata.
  - *Taking away:* inside the transaction, so nothing can have committed. When the COMMIT itself fails, nobody knows, and the files stay for `clean-files`.
  - *`clean-files`* takes shop ids (the shops have no row to look a code up in). It deletes only files with the import's mark, of shops with no row, when no upload names that folder and no import runs (the same advisory lock). Anything else there is counted and left; then it exits 1.
  - *Host script:* it uses `moz-deploy`'s own functions, from the file beside it. One command, one environment, no way to name another. `import` without `--commit` is a dry run. Each point of §12's list is asked at a terminal before `export --commit`, every production dry run and every import; no flag, file or variable answers instead.
  - *Order of a real import:* same release and right images → Caddy's `MAINTENANCE` (the running container's, and its env file must agree) → the questions → leftovers removed → `reconcile` on staging shows no `erased` or `request` → worker stopped → role absent → backup → deploy lock → nothing changed since (release history, worker, role), else again, at most three times → maintenance again → role → import → role dropped and looked for. The worker stays stopped until `finish`, also after a failure.
  - *Cut off:* TERM, HUP and Ctrl-C end the container first, then the role. After every command it lists what is left. A `kill -9` or a reboot skips that: `status` shows it; `start`, `dry-run`, `import` and `finish` remove the container and the role first. When Docker or Postgres doesn't answer, it says so and never takes that for "absent" or "stopped".
  - *Core files:* `ulimit core=0` doesn't hold when the kernel pipes dumps to a program (Ubuntu's apport), so the script refuses until `kernel.core_pattern` is a plain name.
  - *`finish`* is the sign-off: a reconcile run there and then, each change confirmed by id as applied on production, how many moved people can still sign in on staging, one last confirmation, then worker on, key and archive destroyed. It comes **before** launch (§12). `forget` removes the list once staging's copies are gone.
  - **Nothing installs, enables or starts the script:** it is a file in the repo, tested with stubs. Installing it is P6-01's host step, with the humans (§12).
- **F.** Full local rehearsal between two databases with different keys, including the backup and its restore [1]; P6-01 runbook text added to this file; `security-reviewer` on the full diff; `gate:task`; landing.

## 11. Acceptance criteria and tests

1. Every table and column is classified; adding one fails the unit test.
2. Round trip between two local databases with different keys: row counts, member balances, receipt numbers and `created_at` match to the microsecond; a reward's expiry equals the source's, plus exactly the time from suspension to `--launch-at` if it was still open when its shop was suspended (a redeemed or already expired one is unchanged) [14]; all integrity checks are clean, and one bad row makes the import roll back [12].
3. A moved phone opens with the target key only, is found by the target's blind index, and no source key ID, hash, token or credential exists in the target.
4. A non-UK, seeded, load-test, pending or closed shop is refused by the exporter, and by the importer when the archive is forged.
5. Both dry runs change nothing (row counts and bucket listing before and after) and print no name, email, phone or member ID (output scanned for fixture values).
6. A second import changes nothing. A failure injected in each table's insert leaves no row.
7. Any changed, dropped, reordered or missing frame, wrong key, old archive or wrong digest is refused.
8. Imported team members can't open the dashboard until they accept an invite; the re-sent owner invite works for an existing email with no password.
9. Every refusal in §6 has a test. After every `dry-run` and `import`, successful, failed or interrupted, the role is gone; after `finish`, the key and archive too. A backup taken in §2's order restores [1].
10. An excluded person's name, email, phone and birthday are nowhere in the archive or the target, in any table [9]. A marketing "no" is still "no" on the target, with a consent record; a "yes" is "not asked" [10].
11. A forced CHECK failure leaves no row value in the Postgres log [5].
12. `reconcile` lists each kind of change made on staging after the export, and nothing else; `finish` refuses until each is applied [2].

**Edge cases:** a person in two moved shops, or both owner of one and member of another · a member who left · an erased member · no phone or birthday · a retired key ID on staging · a shop with no receipts, or no photos · several owners (the invite goes to the longest-serving active one) · a former team member as approver · a reward whose expiry a suspension moved · a reversed receipt · non-ASCII names · a daily-drop offer · email case.

**Where:** unit tests for the plan, transforms, archive, CLI arguments and wrapper (as `scripts/moz-backup.test.ts`); integration tests on per-worker databases (`tests/support/db.ts`) with generated people and local MinIO. No E2E: no screen changes. No test uses staging or production.

## 12. What stays for P6-01 (with the human)

**Before any real export** (not before building; each needs the human, the client or the solicitor):
- Q1: the lawful basis, the notice and the right to object, including whether an objector's pseudonymous history may move, what happens with under-18s, and **each shop's agreement** (the shop is the controller of its members' data);
- Q2, with the birthday · Q3 · Q4 · Q5 · Q6;
- the retention home for the records left behind (§8) [13];
- a ROPA entry and a DPIA entry for the move (`docs/compliance/ROPA.md`, `DPIA.md`), noting that free-text receipt items could reveal health or religion (a pharmacy, a halal butcher).

After P5-12 (production up, backups on): the list above · members and owners told · shop list agreed against the approved applications, checking each is really in the UK · install the host script inside a staging freeze (below) · an export dry run days ahead (counts only) · notice period over, objectors excluded · then in a quiet hour: suspend the shops on staging, export, import dry run, stop production's worker, backup, import, close staging sign-in, verify in the admin shop list · `finish` (reconcile, sign-off, worker on, key and archive destroyed) · launch · send owner invites · new QR and NFC kits (the printed ones open staging) · `reconcile` again, records left behind stored, then delete staging's copies on the human's word · `forget` · remove the tool, the role SQL and T-34.

**On the host (runbook text; the RUNBOOK gets it in P6-01).** With the humans, no Deploy running, inside `tmux` so a lost connection doesn't end a step. Every command ends with what is left to do; `sudo moz-shop-move status` says it again at any time and changes nothing. Undo of the installation: `sudo rm /usr/local/sbin/moz-shop-move`, and `core_pattern` back to the value noted.

1. *Install.* From a checkout of the release that runs on both: `sudo install -m 0755 -o root -g root infra/host/moz-shop-move /usr/local/sbin/`. The installed `moz-deploy` must be the same checkout's (`cmp`). Note `cat /proc/sys/kernel/core_pattern`; if it starts with `|`, `sudo sysctl -w kernel.core_pattern=core`.
2. *Days ahead.* `sudo moz-shop-move export --shops <codes>` (counts only; nothing is written). Fix what it refuses. Write down the counts and compare "Former member" with the list of people who objected, plus former team members.
3. *The day.* Suspend the shops on staging; production in maintenance (`MAINTENANCE=on`, checked in a browser). `start` · `export --shops <codes> --exclude-user <id> --commit` · `dry-run --launch-at <time>`: note the `expect` line. The dry run asks staging first who used a right since the export, like the import (step 4). Both ask the nine points of the list above; only a typed `yes` counts, and the answers are kept.
4. *The import.* `import --launch-at <same time> --commit --expect <digest>`. It asks staging once more who used a right (an erasure or a request stops it: settle that there, `start`, export again), stops production's worker, takes the backup itself and imports. On the 1st of a month the restore drill runs with the backup, so allow longer. Write down the time: the newest dump under `production/dumps/` from before it is the undo.
   **No deploy and no rollback on production from here until `finish` has said it is done:** `moz-deploy` starts the worker again, and it would work on shops nobody has signed off. Staging's deploys follow main, so nothing lands on main either.
5. *Close and look.* `close-sign-in --admin <id>`, then again with `--commit` (it asks whether that admin agreed; exit 1 while anyone is still open: decide each case, then once more with `--accept <id,…>`; `finish` still counts those as open) · look at each shop in production's admin: name, photos, team, members, one member's balance and receipts against staging's.
6. *Sign off.* `finish`: each change made on staging since the export is confirmed as applied on production, then the sign-off; it starts the worker and destroys key and archive. Then launch, and only then the owner invites (admin → shop → re-send).
7. *Afterwards.* `reconcile` daily until staging's copies are deleted; then `forget`. Store `/var/lib/moz/shop-move-record/answers` with the records left behind (§8).

**Something stopped.** Nothing is half imported: it is one transaction. `status` first.
- *A failed or cut-off import* (lost connection, Ctrl-C, reboot): `import` again with the same digest while the key is there. After a reboot the key is gone: `finish` (puts everything back: container, role, worker), then `clean-files --shops <ids>` and the same with `--commit`, then `start` again.
- *"The role … is still on production":* `finish` first. A backup taken while the role exists **can't be restored** (`role "moz_shop_import" does not exist`), and `checks.sql` fails with `shop-import-role (1 left over)`. After dropping it, run `sudo moz-backup run production` (the command that drops it says so).
- *The dry run or import refuses "already imported" shops beside new ones:* the archive holds a shop of an earlier move. `finish` or `start` clears it away; export only the new shops.
- *A later move refuses someone with `user-left-out-here`:* they are on production by name, and this archive has them as "Former member". Either they were left out this time, or they moved in full earlier and are only a **former** team member of a shop in this archive. The tool can't tell these apart and stops, with nothing written. There is no option for the second case: leave that shop out of this move and ask the developers.
- *Different releases on the two environments:* every clean-up still works; only `start`, `export`, `dry-run` and `import` wait for equal releases.

**Undo an import, before launch only.** The restore took seconds on the rehearsal's few rows; the last restore drill's time says how long the real data needs. The private backup key stays on a human's laptop, so the dump is decrypted there and streamed in. RUNBOOK §6 doesn't say yet that the database must be dropped and made again first; P6-01 adds that there too.
1. Maintenance stays on; the worker is stopped already; stop the web containers. Take the dump of step 4 (newest `moz` dump from **before** the import) with the restore token, and check its sha256.
2. On the host, as root, in a shell that has `source`d `/usr/local/sbin/moz-deploy` (`infra` = `/var/lib/moz/releases/production/<sha>/infra`): `psql_super production -d postgres -c 'DROP DATABASE moz WITH (FORCE)'`, then `run_bootstrap production <infra>` (makes the empty database, its roles and owners).
3. From the laptop: `gpg --decrypt <dump> | ssh <host> 'sudo docker exec -i -u postgres moz-production-postgres-1 pg_restore --exit-on-error --single-transaction -d moz'`. An error rolls all of it back: repeat from 2.
4. On the host: `run_bootstrap production <infra>` once more (it puts back what a restore drops), then `infra/backup/checks.sql` as in RUNBOOK §6: the last line must be `all|pass`.
5. `clean-files --shops <ids>`, then with `--commit` · lift the staging sign-in blocks in staging's admin · `import` again (the archive is good for 24 hours) or `finish`.

### Rehearsal (step F, 23 Dec 2026)

`pnpm services:up && bash tests/rehearsal/shop-move/rehearse.sh`: all of it passed in 5 min 24 s on commit `b7744b84`.
Generated people only. It builds two complete stacks from `infra/compose` in containers of its own (real Postgres image and settings, Redis pairs, production's Caddy in maintenance), each with its own keys, and a private bucket; the shared dev database and its roles aren't touched. It is a script, not a CI test: it needs Docker, user namespaces and minutes.

| Point | Proven |
|---|---|
| Export, dry run | Counts without `--commit`; no export without a terminal; archive and list 0600; key folder is ramfs. After the dry run production's rows and photo files are identical, no role, worker still running |
| Import | 3 shops, 36 people (2 as "Former member"), 33 memberships, 169 receipts, 20 photo files. Rows written per table = the import's own counts = the dry run's. Balance, ledger sum, receipts (number, content, time) and rewards of every membership equal staging's. Every row and file production already had is unchanged |
| People | Phones open with production's key only and are found by its index. Whoever was excluded, and a former team member, is in no table. A marketing no is a no with its record, a yes is "not asked", mute and category opt-outs kept |
| Afterwards | The owner comes back through the re-sent invite and awards points; the receipt number goes on by one; no fraud flag. A receipt without `pdf_key`: "still being prepared", the job makes it, the next download is the PDF. Expiry, plan, integrity and fraud jobs change nothing; a 30-day expiry warning sent on staging counts, so the 7-day one follows and no gold goes early |
| Cut off midway | A TERM and a `kill -9` with a reboot, each while the import waited inside its transaction: no row changed. After the TERM no container and no role; after the reboot `status` names role, stopped worker and lost key, `finish` clears them, `clean-files` takes the photos away |
| Undo | The backup of just before the import, decrypted and restored with `--exit-on-error --single-transaction`: every row, definition, owner, grant and role as before, `checks.sql` passes, photo files as before. The same archive then imports again |
| Repeat, sign-off | A repeat changes nothing and exits 0 ("all already imported"). `start` is refused before `finish`, and after it until `forget`. After `finish`: worker on, key folder, archive and role gone |
| Role left behind | `checks.sql` fails and says why; a backup taken then doesn't restore; `finish` drops it even with different releases; the restore drill passes after |
| Printed and logged | No name, email or phone in anything printed or in either Postgres log |

**Not real in it:** the fixed paths lie under a temporary folder and "root" is the user inside a user namespace; the backup key and bucket address are the rehearsal's own; `systemctl` does nothing; the web server and worker containers only wait (the jobs were called directly, with production's roles and keys); the owner's session was made by the test.
**Bugs it found, both fixed with a failing test first:** the real import stood still for good at its backup, because gpg touched the terminal from a background process group (every earlier test had stubs or no terminal); an archive with an excluded person who was only on a team was refused by the importer.

**Only the real host can prove:** that ramfs mounts there and nothing reaches its swap; the VPS's `core_pattern`; real root, `sudo` and `SUDO_USER`; that journald holds nothing of the containers; the real R2 buckets and tokens (`If-None-Match`, object metadata, the bucket lock); production's real worker stopping within its drain time and starting again; the size and time of the real data; Cloudflare and Caddy in maintenance for real visitors.

## 13. Not confirmed (checked in the step named)

- ~~That `moz_shop_import`'s rights (§2) are enough: EXECUTE on functions its triggers call.~~ Confirmed in D: the round trip runs as that role, through every guard.
- ~~That `moz_worker` may read the cluster's system identifier for the header (`pg_control_system()`).~~ Confirmed in C on the local cluster, as `moz_worker`.
- ~~That `moz-backup run production` works while the worker is stopped.~~ Confirmed in F: run together by the wrapper, and that backup restores.
- What the VPS has as `kernel.core_pattern`, and that ramfs mounts there: P6-01. F mounted a real ramfs locally, in a user namespace.
- ~~That `checks.sql` can see a leftover.~~ Confirmed in F: on the live database it fails with `shop-import-role (1 left over)`; a backup taken then fails to restore before any check runs.
- ~~That a receipt with no `pdf_key` re-renders on first download.~~ Confirmed in F on an imported receipt.
- ~~Whether the production fraud and expiry jobs react to old receipts right after the move.~~ Confirmed in F: no row changes. No cursor needs a change.
- ~~That the owner invite works for an existing account with an inactive team row.~~ Confirmed in D, and again in F.
- That the key and plain rows never reach swap: `harden.sh` makes a 4 GB swap file, so [7] is needed; checked on the host in P6-01.
- How many real shops and members staging has, and whether testers are among them: not looked at, by rule. The first `export` without `--commit` says it (P6-01).

## 14. Open questions

| # | Question | Default taken | Who |
|---|---|---|---|
| Q1 | On what basis do members' data move, and must they be told or asked first? The demo said data "may change or be removed", and the legal pages are drafts | Owners agree in writing; members are told by email at least 7 days before, with a way to say no (`--exclude-user`: they become a tombstone, §5). May an objector's pseudonymous history move at all? Do under-18s move? No move before the solicitor's answer | **Human + client + solicitor** |
| Q2 | Is dropping marketing opt-ins and birthdays right? | Yes: ask again on production, keep every refusal and opt-out | **Human + solicitor** |
| Q3 | Should private feedback and owners' notes about customers move? | No: not in the client's list | **Client** |
| Q4 | A UK member who also joined a non-UK shop? | Stop; exclude them or decide case by case | **Human** |
| Q5 | Which plan do moved shops have at launch? | The same type and end date, no payment and no invoice | **Client** |
| Q6 | Must owners accept the final Shop Terms before trading on production? | Yes, as part of P6-01; the tool carries only the draft version they accepted | **Human + solicitor** |
| Q7 | Moving after launch? | Not supported | Default stands |
| Q8 | How does staging's sign-in close for the shops' owners and staff? The existing block refuses team accounts on purpose (P4-09), even former ones; closing them needs a new definer (a migration) or the human's word that it can stay open | **Closed too (H-138 (8)):** `admin_block_moved_team` and `close-sign-in --accept`, C-323, `docs/plans/fu-B-c323.md` | Settled 23 Dec |

| Q9 | Someone who only used to be on a moved shop's team, and never was a member: do their name, email and phone move? | No: they arrive as "Former member", like someone left out. The notice goes to the shops' **teams and to people who left** too, not only to today's members, because a leaver who was a member does move | **Human + solicitor** (H-138) |

The answers can become one human task (H-138, the next free ID in lane B's range); none of them blocks steps A–F, all of them block a real export (§12).
