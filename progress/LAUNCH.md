# Launch list (S-03)

**State: draft, 1 Jan 2027. Nothing here is signed off.** Three parts: what must be true before (§1), the day itself in order (§2), and lines proposed to move here (§3).

"Claude" means the lane that does the release. Commands are in [`docs/RUNBOOK.md`](../docs/RUNBOOK.md). Human tasks are Badshah's; the word to launch is talha.syed's.

## 1. Go or no-go

Every box needs its proof beside it. One empty box means no launch.

| ☐ | What | Who | Proof | Today |
|---|---|---|---|---|
| ☐ | The release candidate is complete and its gates are green | Claude | [`RELEASE_CANDIDATE.md`](RELEASE_CANDIDATE.md) | open |
| ☐ | Only what changed since then was tested again: `pnpm gate:task` per area | Claude | SESSION_LOG | open |
| ☐ | The client's test is done, no blocker or major point open | client | [`UAT.md`](UAT.md) | open |
| ☐ | The client approved the legal pages in writing, after their solicitor | talha.syed | the written agreement | open |
| ☐ | The draft marks are off the legal pages, for all countries | Claude, on talha.syed's word | the pages on production | open |
| ☐ | The client's company details, contacts and prices outside the UK are in | talha.syed, then Claude | the pages and `/join` | open |
| ☐ | Penetration test: findings fixed or accepted, or the client's "no" in writing | talha.syed | H-24 | open |
| ☐ | Backups: last night's copy is there, the restore check is at most a month old | Claude | System page | first restores passed 1 Jan |
| ☐ | The rebuild on a new server was rehearsed with a real backup | Badshah, Claude | times in the RUNBOOK | open; a trial with made-up data passed 2 Jan (H-156 is the real one) |
| ☐ | Every alert arrived: both inboxes, both phones | Badshah | H-118 | open |
| ☐ | Free plans under 70% of their limits | Claude | System page | open |
| ☐ | The server answers only through Cloudflare | Claude | check from outside | staging and production seen closed 1 Jan; look again |
| ☐ | Rollback was rehearsed | Claude | SESSION_LOG 1 Jan, 23:18; C-222 | done: production 1 Jan, behind the maintenance page; staging 2 Jan, while open (runs 53213006220, 53214571917) |
| ☐ | Mail: Mailjet has replaced Brevo on both (T-35); a production mail arrived through each provider | Badshah, Claude | both mails seen | open |
| ☐ | Support hours are known to the client | talha.syed | RUNBOOK §57 | wording agreed between the developers 23 Dec |
| ☐ | Google Play: 14 days of testing done, or the launch is web only | Badshah | Play Console | open |
| ☐ | Every line of §3 is closed, or talha.syed agreed to its later date | talha.syed | TEMPORARY.md | open |
| ☐ | GitHub Pro is on, the repository is private, and CI, a staging and a production deploy were green after that (T-2, C-43) | talha.syed, Claude | the three runs | open, question 21 |
| ☐ | Production already runs the launch's code, still private; the launch commit changes settings only | Claude | `launch-before.sh`: 0 BAD | open |
| ☐ | Test shops on production are closed | Badshah | the shop lines of `launch-before.sh` | open |
| ☐ | Three monitors on production, seen on both phones (H-158) | Badshah | a test alarm | open |
| ☐ | Both developers are reachable all day; this sign-off is at most 7 days old and no code changed since | both | date and time below | – |

**Go / no-go:** __________  **Signed (talha.syed):** __________  **Date and time:** __________

## 2. The day, in order

Choose a weekday, start about 11:30 IST (06:00 UK; not 07:30 to 10:30 IST, backups and reboot). Don't start a step before the one above is checked.

| # | Step | Who | Checked by | Undone by |
|---|---|---|---|---|
| 1 | Staging freeze on, nothing else lands. It is a flag only: step 3 still deploys staging by itself | Claude | `pnpm parallel status` | open the freeze |
| 2 | Fresh backup: `sudo moz-backup run production` | Claude | it ends with "dumps uploaded and checked" | – |
| 3 | **Go (talha.syed, in writing).** Land the launch commit: `SITE_ACCESS=open`, the `# AT LAUNCH` values in **both** env files, the three tests in `scripts/deploy-env.test.ts`. From here every production deploy of main opens the site | talha.syed, Claude | CI green on that commit; staging's own deploy has ended green | revert it on main |
| 4 | `launch-before.sh <launch commit> <tag running now>`; result in SESSION_LOG | Claude | 0 BAD | – |
| 5 | Tag it, deploy to production (RUNBOOK §4) | talha.syed clicks or says go, Claude | the deploy is green | `launch-undo.sh close`, then `launch-undo.sh private <tag from before>` |
| 6 | Look from outside, signed out: `launch-after.sh <run>`, again after 10 minutes; start `watch.sh 240` | Claude | 0 BAD | as step 5 |
| 7 | An address that was never on the list signs up by email, another by Google | talha.syed | the mail arrives, the account opens | as step 5 |
| 8 | Walk it on an Android phone and an iPhone: scan, join, points, reward. iPhone also: install guide, push when installed, VoiceOver, camera scan | Badshah | each step works, a notification arrives | as step 5 if a main step fails |
| 9 | 30 minutes without a trigger; Sentry, alerts, System page, both mail providers; integrity check by hand | Claude | nothing new, no open issue | as step 5 |
| 10 | Give the address to the client | talha.syed | the client opens it | ask the client to wait |
| 11 | End the freeze | Claude | staging answers | – |
| 12 | Look after 1, 4 and 24 hours, each time with an integrity check | Claude; both phones for uptime | inside our targets, no trigger | the trigger's action |
| 13 | Sitemap to Google (H-108); Google Play with a small share, only if its testing time is over. Any day from now | Badshah | accepted; rolling out | remove; halt |
| 14 | After the 24 hours: `gh secret delete ACCESS_ALLOWLIST --env production`, and `gh secret delete ACCESS_ALLOWLIST_PRODUCTION` while the old copy exists; the line in the password manager; close T-28 | Badshah | neither name is listed | type the list again |

### When to close, without discussion

Any **one** of these:
- more than 1% errors for 5 minutes
- actions slower than 600 ms (p95) for 5 minutes
- any alert that points, ledger or receipts don't add up; then also RUNBOOK §20

With fewer than 100 requests in those 5 minutes: look at the error itself; act if a main step fails for a real user. A deploy still running: wait for its end, never two at once.

**What to do:** the launch changes settings only, so the previous version is the same code and a rollback changes nothing. Make the site private: `launch-undo.sh private <tag from before>` (about 8 minutes). Strangers see data they shouldn't: first `launch-undo.sh close` (seconds). Then revert the launch commit on main. Only if a release **with new code** went out after the launch and causes it: rollback (RUNBOOK §5). People who signed up meanwhile keep their accounts.

If a release can't be rolled back because of its database change, RUNBOOK §5 step 4 says what to do; that is known before the go. The scripts named here are ready but never ran; they lie on talha.syed's Mac (`~/moz-night/launch-day/`, with `DAY.md`, one page for the day) and are tried before the sign-off.

The launch is done when the 24 hours are over with no trigger hit. Then the two weeks of S-04 begin.

## 3. Temporary lines that close at the launch

From `docs/plans/p5-close.md` §1, row 1. They can only close at the launch or through the client. **Decided: yes (talha.syed, 2 Jan 2027).** They no longer block P5-14; they stay open in [`TEMPORARY.md`](TEMPORARY.md), and the launch can't be signed off while one is open.

| Line | What | Closes when | State |
|---|---|---|---|
| T-1, last step | The old backup provider | its account is closed on 21 Jan, and the records and privacy policy no longer name it | on this list since 2 Jan |
| T-2 | The repository is public | done days before the day, §1 (GitHub Pro first) | on this list since 2 Jan |
| T-24 | The Market runs with draft rules | the solicitor's approval (H-74) | on this list since 2 Jan |
| T-26 | The emergency admin belongs to us | the handover to the client, S-05. This is after the launch, its date is agreed: the day of the handover (talha.syed, 2 Jan) | on this list since 2 Jan |
| T-28 | Production is closed to strangers | steps 5 and 14 | on this list since 2 Jan |
| T-29 | Our own prices outside the UK, and the privacy contact | the client's written answer | on this list since 2 Jan |
| T-27 | Staging has most of the daily emails | step 3, after T-35 | on this list since 2 Jan (question 23) |
| T-34 | The one-off tool that would move demo shops | the client's yes to fresh demo shops (H-99, P6-01), then the tool is removed | on this list since 2 Jan (question 23) |
| T-35 | The backup email provider tracks links | Mailjet has approved our account, its test mail arrived and it has replaced Brevo | on this list since 2 Jan (question 23) |

**Criteria of phase 5 that close here too (talha.syed, 2 Jan 2027, DECISIONS "Six answers" (1), (3)):** C-41, Backblaze out of our records (with T-1) · C-43, the private repository (with T-2) · C-317, the Google Play part (H-12, H-125) · the iPhone checks: push on an installed iPhone, the guide before "Add to Home Screen", VoiceOver, a scan with the camera (C-208, C-114). The launch can't be signed off while one is open.

**For the sign-off:** T-26 closes after the launch and T-28 on the day after it, so T-26 needs its agreed date (the handover, S-05) and T-28 its steps in §2.
