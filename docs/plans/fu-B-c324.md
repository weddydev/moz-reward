# C-324: keep the records that don't move

Item `fu-B-c324` (lane B; CARRIED row C-324, target P6-01). Decision: H-138 point 7 (DECISIONS 23 Dec). Builds on `docs/plans/fu-B-p601tool.md` §8 "Records left behind" and C-323. Security design check 23 Dec: changes needed; its findings are marked [n].

## 1. Goal

Before staging's copies of the moved shops are deleted, the records we must still be able to show are stored encrypted, each kind only for its period, and a data request can find a person in them. This item deletes nothing on staging.

## 2. What is kept

| Kind (one file each) | Tables | Kept for |
|---|---|---|
| `reveals` | `phone_reveals` | 12 months |
| `cases` | `data_requests`, `account_recoveries`, `fraud_flags` | 24 months |
| `evidence` | `account_blocks`, `shop_suspensions`, `marketing_consents`, `notification_category_consents` | 24 months, a proposal: COMPLIANCE §2.6 names no period for these |
| `complaints` | `data_complaints` | 36 months |
| `billing` | `payments`, `invoices`, `credit_notes` | 6 years, unless the solicitor says £0.01 demo payments aren't accounting records |

- **Which rows** [1]. Where a row has a shop ID, only that decides: it is kept when the shop moved. A person decides only for tables without a shop ID and for a fraud flag whose shop is null: people with a membership or team row at a moved shop (left, inactive and excluded included: saying no to the move doesn't end our duty to show what we did). Erasure deletes a team row, so an erased former staff member is found through `staff.invite_accepted` rows whose `meta.shopId` is a moved shop: erased users only, never someone in `admin_members`, or a platform admin's own records would come along [11]. Team members who never accepted an invite (an approved application's owner, seeds) are checked in step A.
- **One file per kind, not one for all.** H-138 says "one encrypted file, each kind for its period". One file can only expire as a whole, so it would keep a phone reveal for 6 years. DECISIONS notes the change when this is built, and both humans are told.
- **The clock starts at the upload.** Open cases stop the move, so a row is kept at most staging's own lifetime (since 15 Nov 2026) too long. Rows already past their period are left out.
- **The audit log is not copied.** Its export is already in the locked `moz-audit-staging` bucket for 25 months, every column. The export writes finished hours only, so the check is: its watermark is later than the newest audit row about these shops and people [7]. It has no address index: a person with audit rows only can be found by user ID, not by address. The DSAR section says so.
- **Moderation records stay on staging** [6]. They are the marketplace's, not the shops'. Anonymising (`customer_erase`) keeps them, but a plain `DELETE` doesn't: items, reports and actions cascade from the shop, strikes, suspensions and listing reveals from the user. So the deletion's rule in the RUNBOOK is: people are anonymised and shops closed, never `DELETE`d, while such a row exists, with a count of these tables before and after. Wiping staging's database as a whole would need a home for them first (CARRIED row).
- **Columns left out** [2]: `invoices.billing_email`, `pdf_key`, `file_key`, `payments.request_id`, link and token hashes, and every address in `account_recoveries`. `erasure_notices` and `customer_exports` aren't kept (the first is an address waiting for a mail and stops the run while a row waits; the second has its audit row).
- **Personal data and free text that is kept** [2]: the invoice's customer (legal name and address), `payments.reference`, block, suspension and credit-note reasons, `contact_message`, `details` of a flag and of a complaint.

## 3. How

`sudo moz-shop-move keep-records --shops <id,…> [--commit]`, on the host, at a terminal. Both forms first ask for a typed confirmation that H-23 item 6 is answered [15].

1. One read-only, repeatable-read transaction **per kind** on staging's Postgres through `psql_super`, as the nightly dump reads it [10]; header and rows come from the same snapshot. `infra/postgres/shop-records.sql`, run with `psql -At` and plain `SELECT`s of JSON (`COPY` text format doubles backslashes and breaks JSON) [9]. Shop IDs are checked with `RE_ID` and passed as psql variables. No new role, grant, policy or migration.
2. The stream goes straight into `gpg` with the pinned public key (`check_key`): no plain file on disk, no value in arguments, env or logs. Counts per table go to stderr.
3. Header line: format, kind, shops, time, release, counts, and (not in `billing`, which is searched by shop) the index `sha256(salt || lower(email))` → user ID, without `@erased.invalid` addresses. The salt is made in SQL, one per file. It sits in the same encrypted file: encryption protects the address, the index only means a search starts from an address someone gave us.
4. Without `--commit`: counts only. With it: upload write-once (`If-None-Match: *`) to `moz-records-staging`, `<kind>/<UTC stamp>.ndjson.gpg`, then size and ETag are read back. Key check, encryption and upload run in a separate `moz-backup` process with its own subcommand: sourcing that script here fails on its `readonly` names and would replace this script's exit trap, which drops the import role [8]. It takes the token as the first line of stdin and the rows after it (its `main` scrubs the environment), uses `load_creds` only for the endpoint and names the bucket itself, keeps its encrypted file outside `backup-work` (which `prepare` empties), and takes the deploy lock, so the caller doesn't hold it.
5. `/var/lib/moz/shop-move-record/records` (root only) gets one line per file: time, operator, release, **shop IDs**, kind, counts, object key, SHA-256. The operator also copies the five SHA-256s into the password manager. `answers` goes along with `evidence`.
6. One `shop.records_kept` audit row per shop on staging (kinds, counts, SHA-256) [12]. Written last, by the CLI in a one-off staging container as `shop.export` is, since the read transaction can't write. The check of §2 exempts this one action, by its exact name.

**The guard comes before the loss** [5]. `status` says "records not stored" while any of the five kinds is missing for these shops; the deletion's first runbook step is that line gone, and its second that a human has decrypted the five real files off the VPS and compared the counts with the headers. `forget` refuses too, as the last net. No tool deletes staging's copies today; whoever builds one puts the same check in it.

**Bucket and key (human, once, at P6-01):** private bucket `moz-records-staging`, Western Europe, one expiry rule per prefix (366, 731, 1096, 2192 days), no lock rule (erasure needs to replace a file), and a token for that bucket only, valid a day or two, typed at a hidden prompt, never stored, revoked after the upload.

**The private key outlives the backups** [4]. RUNBOOK lets an old backup key go after 35 days. That row changes to: and until the last object in `moz-records-staging` has expired.

## 4. Finding and erasing someone later

- **Finding.** `DSAR_AND_ERASURE.md`: until the last file expires, a data request also searches these files. A human decrypts them off the VPS and runs `scripts/records-find.ts` (decrypted file on stdin; address or user ID typed). It prints that person's rows by the in-app export's rules: no staff or admin IDs, no block or suspension reasons, unless asked for the full row [13]. The plain copy is then deleted.
- **Erasing** [3]. Written procedure, linked from the erasure steps, done within one month: decrypt, run `records-find --erase` (removes the index entry, block reasons and complaint text, as staging's own erasure and COMPLIANCE §2.6 do, and keeps the pseudonymous rows), encrypt, upload as a new object, delete the old one. A new object would restart the age-based expiry, so it goes to `replaced/<expiry date>/<kind>/<UTC stamp>.ndjson.gpg`, the date counted from the first upload, also on a second erasure. That prefix's expiry rule is made before the upload: a dated rule, or, if R2 has none, an age rule with the days left (checked in step D). The record line and the password manager get the new SHA-256.

## 5. Failure modes

| What | Answer |
|---|---|
| Upload fails half-way | Stored kinds are recorded; a second run writes new objects for all five. The extra copy expires like the first; an erasure covers both |
| A shop isn't suspended, an open case, a waiting `erasure_notices` row | Refused: the records could still change |
| A record changes after the run | `keep-records` runs right before the deletion; a later run supersedes it |
| Wrong or missing public key | `check_key` stops before anything is read |

## 6. Steps

- **A** SQL file and its table map. Unit test: every table that isn't copied as it is (skipped **or fresh**) is kept or has a written reason, every column of a kept table is kept or left out, so a new one fails [6]. Integration test on generated data.
- **B** Host command, `moz-backup` subcommand, `status` and `forget`, host tests.
- **C** Rehearsal: store to MinIO, decrypt with a throwaway key, compare with the database, find and erase one person.
- **D** `records-find`, the deletion rule for moderation records in the RUNBOOK, the audit catalogue entry, DSAR and erasure text (it promises 35 days for backups; these files last longer), COMPLIANCE §2.6 rows, ROPA, DPIA and privacy-notice lines, the retention schedule, RUNBOOK, H-139 [16].

## 7. Acceptance criteria

1. Restore on generated data: every kept row is in exactly one file and equals the database's, with quotes, newlines and backslashes in its text.
2. A person who belongs to a moved and an unmoved shop: the unmoved shop's rows aren't in any file. Nor is anyone without a tie to the moved shops, or a platform admin who only acted on one.
3. Every text column, name, address and phone carries its own planted marker. The left-out ones appear in no decrypted file. No marker or token appears on disk, in the process list or in a log, also after a failed query and a failed upload; the search first proves that it finds a planted marker [14].
4. A dry run writes nothing. `--commit` refuses: no terminal, a shop without an open suspension, an open case, an audit export behind the newest row, a wrong key, an object that already exists.
5. `status` names each missing kind and `forget` refuses until all five are stored for exactly these shops.
6. An address finds its person's rows without staff IDs or reasons; an unknown one says so. After `--erase` the address finds nothing and the free text is gone.
7. Bucket rules and the decrypted real files: the human, at P6-01 (NOT VERIFIED until then).

`security-reviewer` checks the final diff too. No run on staging's real data, dry runs included, before H-23 item 6.

## 8. For the solicitor and the humans (added to H-23 item 6)

The periods above, above all consents, blocks and suspensions, which have none today · keeping the records of someone who objected to the move · whether £0.01 demo payments are accounting records · counting from the upload · request records: `DSAR_AND_ERASURE.md` §6 says 3 years, COMPLIANCE §2.6 says 24 months.
