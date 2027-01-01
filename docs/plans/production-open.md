# Opening production to the private list (steps 7.7 to 7.10)

Lane A, prepared 2 Jan 2027. Order of the morning; the why is in `production-first-deploy.md` §3 and §5, the commands for the secrets in RUNBOOK §67. The scripts (`before.sh`, `after.sh`, `lock.sh`, `undo.sh`) are on talha.syed's Mac, outside the repository. Times are IST; Claude's steps are its own working time plus the jobs'.

**True before the opening (step 6):** `before.sh` says 0 BAD · the release before it runs in production **behind the page** and has the lock (it is the way back) · the server's `moz-deploy` equals main (a release that changes `infra/host/` needs `harden.sh` first, in a staging freeze) · Badshah has seen both test mails and the test alert (H-118, 2 min): otherwise production can't tell us that it is broken · the other lane knows, no Deploy is running.

**Not between 07:30 and 10:30** (02:00 to 05:00 UK: both backups, the base backup on Sundays, a reboot at 04:30 UK when one is waiting).

| # | Who | Step | Check | Undo |
|---|---|---|---|---|
| 1 | Badshah | H-149: "the token is in" | – | delete the token |
| 2 | Claude | §67 steps 3 and 4: names, then the copy. No Deploy meanwhile, no secret changed until the old ones are gone | four green jobs; 31 and 33 names | delete the copies |
| 3 | Badshah, Claude | §67 step 5: the token goes, on GitHub and as `ENV_COPY_TOKEN` | the name is gone | – |
| 4 | Claude; talha.syed's click for the production deploy | §67 step 6: land the clean-up; staging deploys by itself; then the next tag to production, **page still on**. This also brings the releases since v0.1.3 and their migrations to production behind the page | staging's usual checks; production's deploy green, page on | revert the clean-up commit; the old secrets still exist |
| 5 | Claude | `before.sh`. Land the 7.7 commit (**only now**, see "Traps") | 0 BAD; CI green on main | revert it |
| 6 | talha.syed's click | **7.7:** tag the 7.7 merge, start the production deploy with its SHA (RUNBOOK §4) | the Deploy runs the synthetic checks itself | "Undo", below |
| 7 | Claude | **Proof at once:** `after.sh <run>`; again after 10 minutes for the timer's first synthetic run | 0 BAD | "Undo" |
| 8 | talha.syed (any browser) | **The lock:** `lock.sh start`, paste the made-up address, send, `lock.sh end`. Then `lock.sh start`, Google sign-in with an account that is **not** on the list, `lock.sh end google` | "Check your email" as for everybody; refused; no account, no session, no mail | `undo.sh close` |
| 9 | Badshah's laptop | **7.8** (RUNBOOK §48): their Claude pipes the waiting file to `create`, then deletes it; Badshah signs in once and, within the session's 30 minutes, invites both real admins as owners | the alert mail; the audit row; both invites arrive | `remove --confirm` |
| 10 | Badshah | **7.9:** three UptimeRobot monitors as on staging (RUNBOOK §3: `ready`, `worker`, keyword on `live`), both phones | pause production's monitor for a test: down and up arrive | delete them |
| 11 | Badshah, 45 min | **The sitting:** accept the admin invite, password, authenticator, passkey · email sign-in with a listed address · Google sign-in (H-139), then the old Google secret off (H-154) · a test shop made in admin, a photo in it, seen on `cdn.` · install, allow notifications, one with the app closed · Google's three links (H-28b) | each line said "fine"; Claude reads logs and Sentry meanwhile | per line; the test shop is closed again |
| 12 | Claude | 7.10: `after.sh` once more (staging's counts), progress files | 0 BAD | – |

**Side by side:** H-118 and 1 to 3 with the 7.7 branch's own CI · 8 and 9 once 7 is clean · 10 with 11. **Never side by side:** two Deploys, or a Deploy and step 2.

**If the token doesn't come:** the opening doesn't need it. The deploy reads the old repository-wide secrets, and the copy alone protects nothing: staging's jobs lose sight of production's secrets with the clean-up (4), other branches' workflows only when the old secrets are deleted (§67 step 7, which waits for question 21). Then step 4 is the production deploy with the page on, without the clean-up. Recommended: wait for the token until midday, then open without it.

## Undo
1. `undo.sh close`: production's Tunnel stops, closed in seconds (Cloudflare's error page). For anything that shows data to strangers.
2. `undo.sh page <tag of step 4>`: deploys the release before, whose settings have the page on; about 8 minutes, the Tunnel comes back after the page. No new commit, no waiting for CI.
3. Revert the 7.7 commit on main, or the next production deploy opens again.

**Never "rollback" for this:** it keeps the last deployed settings, so the page stays off.

## Traps and contradictions found
- **Once the 7.7 commit is on main, every production deploy from it opens the app,** §67 step 6's too. So that deploy comes first, and the commit lands last.
- From landing 7.7 until its deploy, a production rollback ends red: the job reads main's settings and expects 200, the page answers 503. Nothing is broken then.
- A red 7.7 deploy doesn't prove that the page is still on: the new settings are written first, and putting the old release back can start Caddy with them. Look (`undo.sh check`). The lock is in the older release too.
- H-149's row says "before the maintenance page comes off"; technically only the clean-up would have to, and not even that (above).
- `production-first-deploy.md` §3 names "deploy a commit with `MAINTENANCE=on`" as the undo: as a new commit that waits for CI; the older tag doesn't. RUNBOOK §65's "never deploy an older SHA" means releases without the lock; v0.1.0 and everything since have it.
- The plan puts Badshah's passkey in the sitting but not the admin account it belongs to: that needs 7.8's invite first. A photo needs a shop, so the sitting needs a test shop.
- The lock's proof can't be scripted: the form has Cloudflare's human check. Hence a person in step 8.
