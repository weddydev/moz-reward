# Release candidate (P5-14)

**State: draft, 2 Jan 2027, 15:25 IST. The candidate is chosen, but not approved.** Its final tests are running and none of them has finished. Production is open to our private list only, and still runs the version before this one. Nothing below is called done unless its proof is named; everything else says **open**, with who does it.

The day-by-day state is in [`docs/PHASES.md`](../docs/PHASES.md) "Where we are now". The launch steps are in [`LAUNCH.md`](LAUNCH.md), the client's test in [`UAT.md`](UAT.md). "Claude A" works with talha.syed, "Claude B" with Badshah.

## 1. The candidate

| | |
|---|---|
| Commit | `cbac5b7dc`, 2 Jan 2027. No more code changes since then. If a test or review leads to a fix, the candidate is a new commit and the final tests start again |
| Tag | **Open.** `v0.1.6` is planned, set when it goes to production |
| Staging | Runs the candidate since 2 Jan, 14:19 (Deploy 53273943395). In daily use by the client and demo shops. **Not looked at yet:** the signed-in pages and the error reports (H-150, Badshah) |
| Production | Runs `v0.1.5` (`d5b9082d5`), **open to the private list since 2 Jan, 12:31**. Strangers are refused: two email addresses and one Google account tried, 13:08. No real customer or shop is on it. The Market is switched off there |
| The candidate on production | **Open.** After the final gate and talha.syed's yes (Claude A). It brings no database change and no change to the server's setup |

## 2. Gates

| Gate | Result | Proof, or what is missing | Who |
|---|---|---|---|
| Final gate, `pnpm gate:phase`, local part | **Running** since 2 Jan, 15:19 | No verdict yet; it takes 4 to 5 hours. A rehearsal that morning, on older code, showed 16 of 39 pages too big or too slow; they were changed before the candidate | Claude A |
| Final gate, staging part (short load check, outside scan, points and ledger add up) | **Open** | Not started; needs a yes for the time on staging | talha.syed, then Claude A and Badshah |
| Full test run in five browsers | **Running** since 2 Jan, 15:13 | Run 53278573985, no result yet. The last full run (53217024922, older code) had no failed test, but 3 that passed only on a second try, so it counted as failed; those were fixed since | Claude A |
| CI on the candidate | Passed | Branch run 53269928075 and main run 53273577576, both green | – |
| Code review | **Partly open** | The last release (`d5b9082d5` to `cbac5b7dc`): no serious finding, 4 small ones. Older code since 21 Dec has no recorded code review for most parts; it is being read now and is not finished | Claude A |
| Security review | Passed for the last release | No serious finding, 2 small ones. Earlier sensitive changes had their reviews at their own releases (SESSION_LOG) | – |
| Security checklist (P5-07) | **Partly open** | 117 items: 98 with evidence, 9 deferred, 10 open ([`SECURITY_REPORT.md`](../docs/SECURITY_REPORT.md)). See §3 | Claude A and B, Badshah |
| Compliance rules (P5-06) | **Partly open** | 125 rules: 116 met, 6 deferred to the client or solicitor, 3 open ([`COMPLIANCE_REPORT.md`](../docs/COMPLIANCE_REPORT.md)) | talha.syed brings the answers; Claude A |
| Performance (P5-08) | **To be measured again** in the final gate | Dec 2026, 13 routes: largest paint at most 2.06 s, layout shift 0.000. On the candidate all 39 pages are within their size limits (SESSION_LOG 2 Jan, 14:20); some of those limits are above the first budget, with the human's yes | Claude A |
| Accessibility (P5-09) | Passed in Dec 2026, **partly open** | Automated checks on every route; TalkBack on Android heard by a person, 25 Dec (H-127). **Open:** VoiceOver on an iPhone | Badshah, if an iPhone can be had |
| Load (P5-11) | **Not done, by decision** | talha.syed, 30 Dec 2026: no large load test before launch. The last short load run, on staging on 8 Dec, missed its targets on an overloaded server. Load numbers are a guide, not a gate (human, 8 Dec). **So nobody has measured the launch size of 200 shops and 50,000 members on production.** Open: whether the smaller check, a load on staging beside production, is skipped too (question 25) | talha.syed |
| Phones (P5-11) | **Partly open** | Android walked on staging, 29 Dec; iPhone last on 13 and 14 Dec, before this code. **Open:** one sitting on production, with notifications, once it runs the candidate | Badshah |
| Countries (IC-5, IC-7) | **Partly open** | One journey per country (Saudi Arabia, India, Pakistan) is in the green CI. **Open:** a signed-in look on staging and a walk on a real phone (H-150) | Badshah |
| Backups (P5-12) | Restore proven | Production's first backup restored twice on a laptop, the newest copy and a chosen point in time, every check passed (H-147, 1 Jan). **Open:** the restore check seen on production's System page | Badshah |
| Full rebuild on a new server (P5-12) | **Open** | A trial with made-up data passed on 2 Jan: rebuilt in 22 min 20 s, 31 seconds of data lost. The run with the real backup can start now (H-156). **Until then the targets "back within 2 hours, at most 5 minutes of data lost" are not proven** | Badshah, Claude B |
| Alerts (P5-12) | **Partly open** | One test alert from production arrived in both inboxes (1 Jan, seen 2 Jan). **Open:** the other alerts seen once; the uptime monitors on both phones (H-158); whether the monthly look at the error allowance is enough for now (question 26) | Badshah, Claude B; talha.syed for question 26 |
| Admins on production (P5-12) | **Partly open** | The emergency admin was made on 2 Jan, 12:35. **Open:** its first sign-in, and the two real admins' invites (H-105) | Badshah, Claude B |
| Rollback (P5-13) | Proven behind the maintenance page | Release to production 3 min 36 s, back to the older version 41 s, forward again 42 s, 1 Jan (runs 53172513097, 53173773734, 53174381054) | – |
| A release without green CI is refused (P5-13) | Proven on staging and by a test | GitHub refused one on 15 Nov 2026 (run 43735061182); a test runs today's check. Never tried on production itself | – |
| Email: real providers, `test:live` | **Open** | Two real test mails (H-155). One mail through each provider did arrive from production, 1 Jan | Badshah |
| Email: Gmail's unsubscribe button | **Open** | Built and tested in code, not yet seen in a real Gmail inbox. Part of the phone sitting | Badshah, Claude B |
| Demo 6 on video, release note | **Open** | Drafts are written; recorded and finished with the close | Claude A |

## 3. Security assurance statement (SECURITY §13, item 13.8)

**What the assurance rests on:** our own checklist, our own security reviews, and automated scans. It is not an outside audit.

**Done**
- Every item of `docs/SECURITY.md` has a row with its proof, its deferral or its open point; a test keeps the two files in step.
- Changes to sign-in, permissions, money, personal data and uploads get a security review before release. Serious findings are fixed first.
- Code scan (Semgrep): 0 findings. Known faults in our libraries (OSV): 0 high or critical. Both on 15 Dec 2026; repeated before launch.
- Staging's and production's secrets are kept apart since 2 Jan 2027 (H-149). The old shared copies, no longer used, are deleted after question 21 (talha.syed).
- The server answers only through Cloudflare, staging and production, checked from outside on 1 Jan.

**Not done yet, so not claimed**

| What | Who |
|---|---|
| The signed-in outside scan (ZAP, H-78, C-228). Without it this statement is **not complete** | Badshah, Claude B |
| The weekly outside scan (ZAP, signed out) ran on 21 and 28 Dec. **The job passes even when it finds something, and nobody has read those two results yet** (H-157, C-211) | Badshah |
| The key change on staging (H-104) | Badshah, Claude B |
| The 10 open rows of the security report | Claude A and B, Badshah for what needs a provider's site |
| **No independent penetration test has been done.** It is optional and paid for by the client; the client hasn't answered yet (H-24). If one is ordered, its high and medium findings are fixed or accepted in writing before launch. If not, the client's "no" is recorded here. Until then nobody may say that the app has been pen-tested | the client, through talha.syed |

We recommend the Cyber Essentials certificate to the client.

**Signed off by:** __________  **Date:** __________ (talha.syed; only once the signed-in scan is read and no row is open)

## 4. Known issues

| Issue | Effect | What happens with it | Who |
|---|---|---|---|
| One server runs everything | If it fails, the app is down until it is rebuilt. Target: about 2 hours, at most 5 minutes of data lost. An aim, not a promise | The client accepted this in writing, 10 Nov 2026 (H-21). The rebuild with the real backup is open, §2 | Badshah, Claude B |
| The backup email provider tracks links (T-35) | Some sign-in links may pass through that provider's server | A new provider is built in, not switched on; it is still checking our account (H-153) | Badshah, then Claude A |
| Google's sign-in page links to staging (T-36) | A customer who taps "privacy" there lands on the demo | Can be changed since production opened (H-28b) | Badshah |
| Shops outside the UK | Daily limits, streaks and expiry change day at midnight UK time | Accepted by talha.syed, 2 Jan. Nothing is lost or counted twice | – |
| Premium-rate phone numbers | Refused since this release, but only when a number is saved; one saved earlier stays until it is edited | Count them, then ask those shops. Not counted yet | Claude A |
| The camera scanner on a weak connection | If a part of the scanner can't be loaded, the page shows no error and reads no code. Typing the code still works | Found by the code review on 2 Jan by reading, not reproduced. Recommended: in the next fix release, before the launch (FOLLOWUPS); talha.syed may want it earlier | talha.syed, Claude A |
| Technical faults we know | See [`KNOWN_ISSUES.md`](KNOWN_ISSUES.md) | Mostly tests and tools | Claude A and B |

## 5. Deferred

**Temporary choices still open** in [`TEMPORARY.md`](TEMPORARY.md): 13.

On the launch list ([`LAUNCH.md`](LAUNCH.md) §3, talha.syed's yes of 2 Jan). They don't block P5-14, but the launch can't be signed off while one is open:

| Line | What | Who |
|---|---|---|
| T-1, last step | The old backup provider's account closes on 21 Jan, then the records and the privacy policy | Badshah, Claude A |
| T-2 | The repository goes private | talha.syed |
| T-24 | The Market's rules are drafts | the solicitor, through talha.syed |
| T-26 | The emergency admin moves to the client at the handover; **the date isn't written down yet** | talha.syed |
| T-28 | Production opens to everybody | talha.syed |
| T-29 | Prices outside the UK and the privacy contact | the client, through talha.syed |

**These still block P5-14:**

| Line | What is left | Who |
|---|---|---|
| T-5 | Old certificate files and their two stored copies, no longer used, are deleted | Claude A, then Badshah |
| T-11 | Staging's old site login, no longer in use: close the line, or renew it (question 24) | talha.syed |
| T-20 | The two weekly scan results are read (H-157) | Badshah |
| T-27 | How the daily emails are split between staging and production; waits for the new provider. Onto the launch list? (question 23) | talha.syed |
| T-34 | The tool that would move demo shops; waits for the client (H-99). Onto the launch list? (question 23) | talha.syed |
| T-35 | The new backup email provider. Onto the launch list? (question 23) | talha.syed; Badshah for the account |
| T-36 | Google's three links (H-28b) | Badshah |

**After launch:** the "after launch" lines of [`FOLLOWUPS.md`](FOLLOWUPS.md) (Claude A and B).

**Google Play:** waits for the client's account (H-12, through talha.syed), then at least 12 testers for 14 days (H-125, Badshah). The web app doesn't wait for it.

## 6. What the client does

talha.syed asks the client and the solicitor, and brings the answers.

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
| The acceptance test, after phase 5 is closed | [`UAT.md`](UAT.md) |

## 7. Running costs

The server is the one paid item: **£9.99 a month** on the 24-month offer (£239.76 paid up front), then **£24.99 a month**. Everything else is £0 while use stays inside the free plans, each watched from 70%. Not included: the domain's renewal, Google Play's one-off fee, and a paid GitHub plan if one is chosen for the private repository (question 21, talha.syed). Details and the next steps up: [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md) §10 and §12.

## 8. Support

Best effort in business hours by the two developers, with uptime alerts on their phones (production's monitors are not switched on yet: H-158, Badshah). No cover around the clock. Support after the first two weeks is a separate agreement with the client.
