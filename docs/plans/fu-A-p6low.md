# fu-A-p6low: small privacy and usability follow-ups

Lane A, from `progress/FOLLOWUPS.md`. No migration, no new setting, no host step. Each item: failing test first, then the fix,
then its FOLLOWUPS line marked done.

1. **Masking numbers in logs and Sentry** (DI-02 LOW-1): `src/lib/sentry-scrub.ts` and `src/server/jobs/redact.ts` also mask a Saudi mobile
   written without its 0 (9 digits starting with 5, joined or separated). Dates, amounts, ids and times that the existing tests keep
   readable stay readable.
2. **Contact details in listing and review text** (DI-02 item 10): `src/lib/moderation/contact.ts` recognises numbers with every country code in
   `src/lib/countries.ts`, not only +44, with the same separators and look-alikes. A hit is still a hold, never a refusal. Prices and sizes in
   the existing false-positive tests stay clean.
3. **Erasure retries** (fu-A-p514tools re-review): one `incomplete` audit row per sweep run however often the job retries, and an account that
   fails part-way is counted in the summary. The backstop's behaviour (what it erases, when it alerts) doesn't change.
4. **`/sign-in` at 200% text on a 320 px screen:** the "Email" label no longer sits on the field's edge. Shared field component: check the
   other sign-in and join fields at 200% too, and the normal size stays pixel-identical.
5. **`/join` phone mock** (design review LOW): no 85 px of empty space under "My rewards"; the shop name back above 12 px if it fits.
   **The mock was rebuilt in `fu-A-p514visual`, not on main yet: do this item last, after the rebase onto it.**
6. **`/offline` signed out** doesn't ask for the member QR (a 401 in the console); signed in and offline is unchanged.
7. **Staging gate script** (P2-16 T LOW 1): `scripts/gate-staging-run.sh`'s cleanup also survives a closed terminal (HUP).

Review: security-reviewer on the diff (items 1–3 touch personal data), design-reviewer on 4 and 5. Gate: `gate:task P5-14`, then CI.
