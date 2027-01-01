# Release candidate (P5-14)

**State: draft, 1 Jan 2027. This is not a release candidate yet.** The final full test run hasn't been done and production isn't open. Nothing below is called done unless its proof is named; everything else says **open** and what it waits for.

The day-by-day state is in [`docs/PHASES.md`](../docs/PHASES.md) "Where we are now". The launch steps are in [`LAUNCH.md`](LAUNCH.md), the client's test in [`UAT.md`](UAT.md).

## 1. The candidate

| | |
|---|---|
| Commit and tag | **Open.** Chosen when the code has stopped changing. The newest release on production is `v0.1.3` (`44b36b9ee`, 1 Jan 2027) |
| Staging | Live and in daily use by the client and demo shops |
| Production | Running since 1 Jan 2027, **behind the maintenance page**. No real customer or shop is on it |

## 2. Gates

| Gate | Result | Proof, or what it waits for |
|---|---|---|
| Full test run, `pnpm gate:phase` | **Open** | Not run for this release. Waits for code that has stopped changing, and for the failing nightly tests to be fixed (one flaky test fails the gate) |
| CI on the newest release | Passed | Branch run 53155738410 and main run 53164570555, both green; Deploy 53165038267 (SESSION_LOG 1 Jan, 22:19) |
| Security checklist (P5-07) | **Partly open** | 117 items: 98 with evidence, 9 deferred, 10 open ([`SECURITY_REPORT.md`](../docs/SECURITY_REPORT.md)). See §3 |
| Compliance rules (P5-06) | **Partly open** | 125 rules: 116 met, 6 deferred to the client or solicitor, 3 open ([`COMPLIANCE_REPORT.md`](../docs/COMPLIANCE_REPORT.md)) |
| Performance (P5-08) | Passed in Dec 2026, **to be repeated** | 13 routes: largest paint at most 2.06 s, layout shift 0.000. Some pages load more JavaScript than the first budget; the human accepted those ceilings (`docs/evidence/P5-08-walk.md`). The full set of routes runs again in `gate:phase` |
| Accessibility (P5-09) | Passed in Dec 2026, **partly open** | Automated checks on every route; TalkBack on Android heard by a person, 25 Dec (H-127). **Open:** VoiceOver on an iPhone |
| Load (P5-11) | **Not done, by decision** | talha.syed, 30 Dec 2026: no large load test before launch. The last short load run, on staging on 8 Dec, missed its targets on an overloaded server. Load numbers are a guide, not a gate (human, 8 Dec). **So nobody has measured the launch size of 200 shops and 50,000 members on production** |
| Phones (P5-11) | **Partly open** | Android walked on staging, 29 Dec. **Open:** notifications on production, and an iPhone with the newest releases (last iPhone round: 13 and 14 Dec) |
| Backups (P5-12) | Restore proven | Production's first backup restored twice on a laptop, the newest copy and a chosen point in time, every check passed (H-147, 1 Jan) |
| Full rebuild on a new server (P5-12) | **Open** | The tools were rehearsed with made-up data, 23 Dec. The run with a real backup waits for Badshah's key. **Until then the targets "back within 2 hours, at most 5 minutes of data lost" are not proven** |
| Alerts (P5-12) | **Partly open** | One test alert fired on production, 1 Jan. Waits for: every alert fired once, and Badshah's look in both inboxes and on both phones |
| Rollback (P5-13) | Proven behind the maintenance page | Production back to the older version and forward again, 1 Jan (runs 53173773734 and 53174381054). Times were not written down. **Open:** the refusal of a commit without green CI, tried once on production |
| Real providers, `test:live` with email | **Open** | The email keys, which no laptop has (C-223) |
| Points and ledger add up on staging (reconciliation) | **Open** | Part of `gate:phase` |
| Demo 6 on video | **Open** | Recorded with `gate:phase` |

## 3. Security assurance statement (SECURITY §13, item 13.8)

**What the assurance rests on:** our own checklist, our own security reviews, and automated scans. It is not an outside audit.

**Done**
- Every item of `docs/SECURITY.md` has a row with its proof, its deferral or its open point; a test keeps the two files in step.
- Changes to sign-in, permissions, money, personal data and uploads get a security review before release. Serious findings are fixed first.
- Code scan (Semgrep): 0 findings. Known faults in our libraries (OSV): 0 high or critical. Both on 15 Dec 2026; repeated before launch.
- The weekly outside scan (ZAP, signed out) ran on 21 and 28 Dec. **The job passes even when it finds something, and nobody has read those two results yet (C-211).**

**Not done yet, so not claimed**
- The signed-in ZAP scan (H-78, C-228). Without it this statement is **not complete**.
- The 10 open rows of the security report, the key rotation on staging (H-104) and the separation of staging's and production's secrets (H-149).
- **No independent penetration test has been done.** It is optional and paid for by the client; the client hasn't answered yet (H-24). If one is ordered, its high and medium findings are fixed or accepted in writing before launch. If not, the client's "no" is recorded here. Until then nobody may say that the app has been pen-tested.

We recommend the Cyber Essentials certificate to the client.

**Signed off by:** __________  **Date:** __________ (only once the signed-in scan is read and no row is open)

## 4. Known issues

| Issue | Effect | What happens with it |
|---|---|---|
| One server runs everything | If it fails, the app is down until it is rebuilt. Target: about 2 hours, at most 5 minutes of data lost. An aim, not a promise | The client accepted this in writing, 10 Nov 2026 (H-21). Rebuild rehearsal open, §2 |
| The backup email provider tracks links (T-35) | Some sign-in links may pass through that provider's server | A new provider is built, not live; waits for the account (H-153) |
| Google's sign-in page links to staging (T-36) | A customer who taps "privacy" there lands on the demo | Changed once production is open (C-328) |
| Shops outside the UK (T-31) | Daily limits, streaks and expiry change day at midnight UK time | Nothing is lost or counted twice. Waits for talha.syed's yes |
| Technical faults we know | See [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md) | Mostly tests and tools |

## 5. Deferred

- **Temporary choices still open** in [`TEMPORARY.md`](TEMPORARY.md): T-1, T-2, T-3, T-5, T-11, T-20, T-23, T-24, T-26, T-27, T-28, T-29, T-31 to T-36. P5-14 can't close while a line is open. [`LAUNCH.md`](LAUNCH.md) §3 lists those proposed for the launch list; that **waits for talha.syed's yes**.
- **After launch:** the "after launch" lines of [`FOLLOWUPS.md`](FOLLOWUPS.md).
- **Google Play:** waits for the client's account (H-12), then at least 12 testers for 14 days (H-125). The web app doesn't wait for it.

## 6. What the client does

| What | Task |
|---|---|
| Company details, support and privacy email, complaints contact | H-101, H-59, H-77 |
| Solicitor's approval of the legal pages and data documents, in writing | H-15, H-23, H-74 |
| The Online Safety Act assessments | H-75 |
| ICO fee, data protection contact, an agreement with each provider | H-23 |
| Google Play account and testers | H-12 |
| Yes to fresh demo shops on production | H-99 |
| Prices outside the UK | T-29 |
| Yes or no to a penetration test | H-24 |
| The acceptance test | [`UAT.md`](UAT.md) |

## 7. Running costs

The server is the one paid item: **£9.99 a month** on the 24-month offer (£239.76 paid up front), then **£24.99 a month**. Everything else is £0 while use stays inside the free plans, each watched from 70%. Not included: the domain's renewal, Google Play's one-off fee, and a paid GitHub plan if one is chosen for the private repository. Details and the next steps up: [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md) §10 and §12.

## 8. Support

Best effort in business hours by the two developers, with uptime alerts on their phones. No cover around the clock. Support after the first two weeks is a separate agreement with the client.
