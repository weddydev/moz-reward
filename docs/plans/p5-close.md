# What still keeps the project from closing (audit, night of 1 to 2 Jan 2027, lane A)

Read from main, the logs and CI. It covers P5-11 to P5-14, the P5-D and P5 closes, IC-5, IC-7, P6-01 and S-01 to S-05. The state moves quickly: `docs/PHASES.md` "Where we are now" wins over this page.

**In short:** P5-14, P5-D and P5 can't be ticked before production is open to the private list (step 7.7). One rule is nearly a circle: P5-14 wants no open line in `progress/TEMPORARY.md`, T-28 closes only when production opens to real users, and the launch (S-03) wants P5-14 first.

## 1. Decisions for talha.syed

| # | Question | Suggested answer |
|---|---|---|
| 1 | May lines that can only close at the launch or by the client (T-2, T-24, T-26, T-28, T-29, and T-1's last step on 21 Jan) move to a launch list, so that P5-14 can close before them? | **Yes.** They stay open and tracked in `progress/LAUNCH.md`; the launch can't be signed off while one is open |
| 2 | T-23, T-32 and T-33 expect staging to be reset, its demo shops outside the UK deleted and the demo mode switched off. Your rule of 28 Dec says staging stays as it is. Which one holds? | **Your rule.** The three lines are closed as "staging stays the demo"; nothing is deleted. A new login password is made only if staging ever gets a login again (T-11) |
| 3 | T-31: daily limits, streaks and expiry change day at midnight UK time in Saudi Arabia, India and Pakistan too. Accept it, or change about 69 files? | **Accept.** Checked 30 Dec: nothing is lost or counted twice (`countries.md` "Left as it is, on purpose") |
| 4 | P5-12 criterion 6 also asks for staging under a k6 load while production runs. Your "no large load test" of 30 Dec doesn't name it. Skip it too? | **Yes,** and look at memory and swap with both running normally |
| 5 | T-26: when does the emergency admin move to a mailbox of the client's? P5-14 needs the agreed date only | On the day of the handover (S-05) |

## 2. Item by item

| Item | Open | Waits for |
|---|---|---|
| P5-12 | Real rebuild from the real backup (1) | Badshah: key, passphrase |
| | Drill result seen on production's System page (2) | production open |
| | Every alert fired once and received (3) | Claude, then Badshah's inboxes and phones |
| | Production's origin closed, statistics behind Access, pages never cached (4) | Claude |
| | Containers within their limits, no swap (6) | Claude; decision 4 |
| | One-click unsubscribe in Gmail (7) | production open, Badshah |
| | Backblaze out of our records and the policy (8, T-1) | the account's closing on 21 Jan |
| | Log listing (12), host and edge rows of the security report (C-229) | Claude |
| | The spare backup key off the Windows laptop (11, T-3) | Badshah, 2 min |
| | Signed-in ZAP, key rotation on staging (C-228) | H-78, H-104 |
| P5-11 | Notifications, iPhone, VoiceOver (C-208) | production open, Badshah. No iPhone tested yet |
| P5-13 | Practice rollback on production; a commit without green CI is refused | Claude |
| | The repo private | the launch, talha.syed |
| P5-14 | The full test run and its video | code that has stopped changing |
| | `test:live` with email (C-223) | the email keys, which no laptop has |
| | Demo 5 pictures (C-224), email split (C-235) | Claude |
| | Backup email provider without tracking (C-326) | Badshah's Mailjet account (H-153) |
| | Google's three links (C-328) | production open, Badshah |
| | Google Play (C-317) | the client's account, then at least 14 days |
| IC-5, IC-7 | A signed-in look on staging, a real phone | Badshah (H-150) |
| P6-01 | Fresh demo shops on production; the shop-move tool removed (T-34) | production open; the client's yes (H-99) |
| S-01 to S-05 | Client's test, launch, two weeks of care, handover | client, launch |

## 3. What Claude can do without anyone, in this order

1. Production: test alert, rollback, limits, outside check.
2. H-149, Claude's part: the secrets kept apart. It must be finished before step 7.7.
3. Host evidence for C-229 and C-315.
4. Staging's old certificate deleted (RUNBOOK §54 step 10.2), then T-5 and C-44 with point 1.
5. Both waiting batches landed.
6. The failing nightly tests (issue `scheduled-ci`): `gate:phase` fails on any flake.
7. Drafts: release candidate, UAT, launch list, README.
8. Demo 5 pictures; the email split.
9. `gate:phase`, once, after 5 and 6.

## 4. Closed with this audit

| What | Evidence |
|---|---|
| C-100 | Receipt PDF 200 from both routes; signed out 401, photo address 404, private storage 400 (SESSION_LOG 17 Dec, 15:03) |
| C-127 | Rule `incoming/`, 2 days, read back 17 Dec (H-113) |
| C-117, criterion 9 | Rule `exports/`, 2 days: staging 1 Jan (H-152), production 28 Dec |
| C-305, criterion 10 | System page on staging with live numbers (SESSION_LOG 17 Dec, 12:50); `route-stats.test.ts` |
| C-316, criterion 13 | Yearly RUNBOOK §51 step, `retention.test.ts` |
| C-230 | RUNBOOK §57 is the one incident section; SECURITY_REPORT 12.5 |
| C-232, T-22 | Staging's own nightly check, 31 Dec and 1 Jan: deletes refused in both folders (HTTP 409); production 1 Jan, 18:57 |
| T-4 | The 04:30 UK restart stays (DECISIONS 16 Dec "P5-12 start"), RUNBOOK §53 |

**Looked at and left open**
- **C-211, T-20 (weekly ZAP):** the job ran and passed on 21 and 28 Dec (runs 50798946754 and 52306797481). It passes even when it finds something; the counts stand only in the job summary, which needs a signed-in browser. Someone opens both pages and reads "high" and "medium".
- **C-217 (listing photos):** no location data in the picture; the address of a removed photo still answered on 17 Dec and was gone on 21 Dec. Not seen: the cache time itself, and removal after expiry or an admin's block.
- **C-46 (production backups):** first dump, both restores and the switch are done; its last proof, production's own health page, hasn't been looked at.
- **C-41, T-1:** both environments back up to R2, but the processor register, ROPA and privacy policy still name Backblaze, rightly until its copies are gone on 21 Jan.
- **C-222 (rollback):** only rehearsals from 8 and 9 Dec were found, none of the P4 release.
