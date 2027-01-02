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
| ☐ | Production gets nearly all of the daily emails (T-27) | Claude | a staging mail leaves through the backup provider | open |
| ☐ | Support hours are known to the client | talha.syed | RUNBOOK §57 | wording agreed between the developers 23 Dec |
| ☐ | Google Play: 14 days of testing done, or the launch is web only | Badshah | Play Console | open |
| ☐ | Every line of §3 is closed, or talha.syed agreed to its later date | talha.syed | TEMPORARY.md | open |

**Go / no-go:** __________  **Signed (talha.syed):** __________  **Date and time:** __________

## 2. The day, in order

Choose a weekday morning with both developers there for the rest of the day. Don't start a step before the one above is checked.

| # | Step | Who | Checked by | Undone by |
|---|---|---|---|---|
| 1 | Stop all other releases: staging freeze on | Claude | `pnpm parallel status` shows the freeze | open the freeze |
| 2 | Make a fresh backup of production | Claude | the run ends without an error, the new copy is listed | nothing to undo |
| 3 | Write down the "before" state: release, row counts, open alerts | Claude | SESSION_LOG | nothing to undo |
| 4 | Make the repository private, with no workflow running (T-2) | talha.syed | GitHub shows "Private", and a CI run starts | make it public again |
| 5 | Release the launch commit: `SITE_ACCESS=open` (RUNBOOK §4, §65). Maintenance is already off and the regular checks are on since the private phase | talha.syed says go, Claude releases | CI green on that exact commit, the deploy green, health pages 200 | `SITE_ACCESS=private` and a deploy. **Faster: a deploy with `MAINTENANCE=on`.** A rollback alone does not close the site |
| 6 | Look from outside, signed out | Claude | `/offers` opens, `robots.txt` no longer refuses everything, an address that isn't on the list gets a sign-in link | as step 5 |
| 7 | Walk it on a real Android phone and a real iPhone: scan, join, points, reward | Badshah | each step works, a notification arrives | as step 5 if a main step fails |
| 8 | Look at errors, alerts and both mail providers | Claude | no new error, no alert, one mail delivered | roll back (RUNBOOK §5) |
| 9 | Give the site's address to the client | talha.syed | the client opens it | ask the client to wait |
| 10 | Send the sitemap to Google (H-108) | Badshah | Search Console accepts it | remove the sitemap there |
| 11 | Google Play: start with a small share of users, only if its testing time is over | Badshah | the release shows as rolling out | halt the rollout in the Play Console |
| 12 | End the freeze | Claude | staging answers as before | nothing to undo |
| 13 | Watch for 24 hours: after 1, 4 and 24 hours | Claude; Badshah's phone for uptime | figures inside our targets, no trigger below was hit | the trigger's own action |
| 14 | After those 24 hours, delete the private list (`ACCESS_ALLOWLIST_PRODUCTION`) and its line in the password manager, and close T-28 | Badshah | the secret is gone from GitHub's list | type the list again; needed before closing the site again |

Step 14 waits a day on purpose: without the list the site can't go back to private.

### When to roll back, without discussion

Any **one** of these means: back to the previous version at once (RUNBOOK §5), then find out why.
- more than 1% errors for 5 minutes
- actions slower than 600 ms (p95) for 5 minutes
- any alert that points, ledger or receipts don't add up; then also RUNBOOK §20, because a rollback doesn't repair data.

If the fault is the opening itself (strangers see what they shouldn't), use step 5's undo: a rollback keeps the site open. Never go back past the first release that has the lock (RUNBOOK §65). If a release can't be rolled back because of its database change, RUNBOOK §5 step 4 says what to do.

The launch is done when the 24 hours are over with no trigger hit. Then the two weeks of S-04 begin.

## 3. Temporary lines that close at the launch

From `docs/plans/p5-close.md` §1, row 1. They can only close at the launch or through the client. **Decided: yes (talha.syed, 2 Jan 2027).** They no longer block P5-14; they stay open in [`TEMPORARY.md`](TEMPORARY.md), and the launch can't be signed off while one is open.

| Line | What | Closes when | State |
|---|---|---|---|
| T-1, last step | The old backup provider | its account is closed on 21 Jan, and the records and privacy policy no longer name it | on this list since 2 Jan |
| T-2 | The repository is public | step 4 | on this list since 2 Jan |
| T-24 | The Market runs with draft rules | the solicitor's approval (H-74) | on this list since 2 Jan |
| T-26 | The emergency admin belongs to us | the handover to the client, S-05. This is after the launch, its date is agreed: the day of the handover (talha.syed, 2 Jan) | on this list since 2 Jan |
| T-28 | Production is closed to strangers | steps 5 and 14 | on this list since 2 Jan |
| T-29 | Our own prices outside the UK, and the privacy contact | the client's written answer | on this list since 2 Jan |
| T-27 | Staging has most of the daily emails | the launch values in both environment files are switched on, after T-35 | on this list since 2 Jan (question 23) |
| T-34 | The one-off tool that would move demo shops | the client's yes to fresh demo shops (H-99, P6-01), then the tool is removed | on this list since 2 Jan (question 23) |
| T-35 | The backup email provider tracks links | Mailjet has approved our account, its test mail arrived and it has replaced Brevo | on this list since 2 Jan (question 23) |

**Criteria of phase 5 that close here too (talha.syed, 2 Jan 2027, DECISIONS "Six answers" (1), (3)):** C-41, Backblaze out of our records (with T-1) · C-43, the private repository (with T-2) · C-317, the Google Play part (H-12, H-125) · the iPhone checks: push on an installed iPhone, the guide before "Add to Home Screen", VoiceOver, a scan with the camera (C-208, C-114). The launch can't be signed off while one is open.

**For the sign-off:** T-26 closes after the launch and T-28 on the day after it, so T-26 needs its agreed date (the handover, S-05) and T-28 its steps in §2.
