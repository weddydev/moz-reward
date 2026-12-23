# fu-A-p6low2: sign-out, scheduled reports and the semver advisory

Lane A, from `progress/FOLLOWUPS.md`. No migration, no new setting, no host step. Logic: failing test first.

1. **Sign-out** (P5-C close re-review of `a30f8cb4`): `endSession` answers `ended`, `refused` (the server answered, but not with a
   sign-out) or `unreachable`. Only `success: true` counts as ended; the fallback request refuses redirects and the failed chunk load is
   reported first. `SignOutButton` ignores a second press while one is under way and has its own words for a refusal.
2. **Scheduled run reports** (P2-16 T): each Playwright step in `e2e-extra` writes its HTML report to its own folder. The E2E shards already
   upload one artifact each, so nothing is lost there and no merge job is added.
3. **semver and minimatch advisories**: investigation only, the exact change goes in the FOLLOWUPS line. No dependency file is edited here.

Review: security-reviewer on the sign-out diff at the close. Gate: `gate:task P5-14`, then CI.
