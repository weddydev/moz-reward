# P5-13 · Criteria and CARRIED walk (1 Jan 2027, lane B)

Walk of every acceptance criterion, edge case, test and incoming CARRIED row of P5-13 (`docs/phases/P5.md`), on main `f4fb695e` plus `wip/P5-13-close`. **MET** = evidence named here; times are UTC.

## Acceptance criteria

| # | Criterion | Verdict | Evidence / what is missing |
|---|---|---|---|
| 1a | Dry run to production, rolled back, smoke green, time recorded | MET, behind the maintenance page | `v0.1.3` (`44b36b9ee`) deployed by run 53172513097: 17:25:24 to 17:29:00, 3 min 36 s. Back to `v0.1.2` (`e18589b1a`) by run 53173773734: job 17:34:47 to 17:35:28, 41 s. Forward again by run 53174381054 (a second rollback, which flips back): 17:46:06 to 17:46:48, 42 s. Lane A's checks after each: nine containers, no error, page 503, staging's rows and photos unchanged (SESSION_LOG 1 Jan, 23:18). **Limit:** in maintenance the smoke expects the 503, so the synthetic pages have not run on production yet; they do from the release that opens the page (RUNBOOK §5 step 3) |
| 1b | Free mode: a deploy of a commit without green CI is refused (tested once) | MET | GitHub refused a dispatch on 15 Nov 2026 (run 43735061182, `d7d42573`: "has no successful CI run for its push to main"; deploy job skipped; staging, with the check as it was then). Today's check: `scripts/deploy-env.test.ts` "[P5-13] … is refused" runs the job's own script; it turns red when the branch condition or the refusal is taken out. The same script run on a laptop on 1 Jan against GitHub's real API for production: `587ba3ec` (green on its branch only) refused, a commit not on main refused, `44b36b9ee` accepted |
| 2a | Support model confirmed in writing (H-24) | MET | DECISIONS 23 Dec "H-24 item 4" |
| 2b | Every procedure names its alert and owner | MET | `scripts/runbook.test.ts` |
| 3a | `ci:usage` estimate bounded | MET | Time box of 6 minutes, a count that didn't finish reads at least `warn` (DECISIONS 21 Dec "P5-13 step A"; its unit tests) |
| 3b | Repo private, minutes planned, the `budget` job inside 10 minutes there (C-43, T-2) | **OPEN, a human's step** | Public today. Decided 29 Dec (talha.syed): the same repo goes private at launch. See "Step D" |
| 4 | Docs reviewed by `code-reviewer` | MET for 23 Dec's text; MET for this branch | Review of 23 Dec, findings fixed (FOLLOWUPS "P5-13 B accuracy review"). RUNBOOK §4 and §68 of this branch were reviewed on 2 Jan (approve with fixes) and the fixes are in |

## Edge cases

| Case | Verdict | Evidence |
|---|---|---|
| Rollback across a migration | MET | RUNBOOK §5 step 4. Real: between the two releases lies `drizzle/0169_w7_review_account.sql`, which only adds things; the older release started on the newer schema on production |
| A tag for a commit whose CI still runs | MET | Refused (no conclusion yet): the test of 1b |
| Repo made private while a workflow runs | OPEN with step D | Do it with no run in progress (`gh run list --status in_progress` and `gh run list --status queued` are both empty) |

## CARRIED rows

| Row | Verdict |
|---|---|
| C-222 (rollback rehearsal for the P4 release, with the RUNBOOK dry run) | Can be closed with 1a: production ran the RUNBOOK's rollback with a later release that holds all of P4. A rehearsal of the P4 release itself on staging was never found |
| C-43, T-2 | Open, step D |

## Step D: what is ready, what is not

- **Ready:** the bounded `ci:usage`; the deploy's checks, which need no paid plan; the pre-push hook as the guard.
- **To settle before the switch:**
  1. **Environment secrets.** On GitHub Free a private repo has no environments (looked up 9 Nov 2026, HUMAN_TASKS_DONE). H-149 moves the secrets into environments: after the switch the deploy would find none of them. RUNBOOK §67 says GitHub Pro first; without it the secrets go back to repository secrets before the switch.
  2. **Minutes.** A full branch run is about 157 job minutes, Free has 2,000 a month (DECISIONS 29 Dec): about 12 releases. Trim the scheduled runs, count the shards again, and have a way to deploy when they run out.
  3. **CodeQL.** Code scanning may not be included for a private repo on Free: look it up; if so, `codeql.yml` goes off in the same change.
- **After it:** `gh repo view --json visibility` says PRIVATE, one scheduled `budget` job ends inside 10 minutes, one staging deploy is green. **Undo:** make it public again.
