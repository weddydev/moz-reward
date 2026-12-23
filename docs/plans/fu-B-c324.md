# C-324: what we keep of the records that don't move

Item `fu-B-c324` (lane B; CARRIED row C-324, target P6-01). **Decided 23 Dec 2026 (Badshah: collect and keep the bare minimum): no archive.** This replaces the five-file design of the same day (in git history, `c70cb01f`) and H-138 point 7.

## Why nothing is archived

- Staging's audit log is exported every hour to its own locked bucket and kept for 25 months. By ID, it has who did what and when for suspensions, blocks, data requests, complaints, account recoveries, fraud decisions, payments and invoices.
- What it doesn't have is given up on purpose: consent rows (opt-ins don't move, opt-outs move with the person), who viewed a phone number, the text of complaints and reasons, and invoice copies for demo payments of £0.01.
- An archive would have been a second store of names, addresses and free text, with its own key, bucket, expiry and erasure steps for up to 6 years.

## What is left to do

1. The move tool's wording: the operator confirms that `audit-verify` said PASS on staging before the deletion (`forget`), and that nothing is archived.
2. P6-01, before staging's copies are deleted: `sudo docker exec moz-staging-worker-1 node cli/audit-verify.mjs` says PASS, at least an hour and five minutes after the last change (the export writes finished hours only).
3. Moderation records stay on staging and must survive the deletion (C-325, unchanged).

## Acceptance criteria

1. No new store, key, bucket or copy of personal data.
2. `forget` names the audit check; the host tests pass.
