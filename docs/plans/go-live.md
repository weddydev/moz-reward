# Go live: the one list (human talha.syed, 27 Dec 2026)

**The rule:** list 1 comes first until production is live. **Since 29 Dec (talha.syed):** a lane whose list 1 work waits for a person or the other lane takes the next free item of the work pool below; it doesn't stop. The version that goes live is a usable one: everything in it works, nothing is broken or missing. Live means running on production **but private**: talha.syed gives it to the client later, and no real customer or shop uses it before list 2 is done.

This replaces the order in `docs/plans/followups-launch-sort.md` (its "before" part no longer holds the launch) and the five-stage proposal of 25 Dec.

## 1. Before production is live

| # | What | Who | Done when |
|---|---|---|---|
| 1 | Forgotten password for shop teams and admins (`fu-A-pwreset`): built; reset mail through Resend only, rebase, security check of that change | Lane A | **Done 29 Dec 2026** (on staging since 28 Dec, tried once by Badshah) |
| 2 | Server work already built (`wip/P5-12`): Tunnel, no sign-in links in the server's logs. Rebase, CI | Lane A | green, ready for 5 |
| 3 | The fixes a user would meet (below), as **one** release | Lane B | **Done 28 Dec 2026** (merge `89f628b6`, Deploy 52330512816) |
| 4 | Full walk on staging, signed in as customer, shop staff, shop owner and admin, on real phones, with notifications (H-142). Anything broken goes into 3 | Badshah | **Done 29 Dec 2026** (Android; no iPhone tested) |
| 5 | One server session at a quiet hour, inside a staging freeze: `harden.sh`, the new backups switched on and proven, `wip/P5-12` released, staging on its Tunnel | Lane A alone (our server users need no password for admin commands; talha.syed only loads the SSH key on the Mac) | **Done 1 Jan 2027** (release 2 `0fe0c59a0`, Deploy 53022073203; restores passed 29 Dec) |
| 6 | Production storage and Sentry key (H-141), Google sign-in published (H-28b) | Badshah | **Done 30 Dec 2026** (settings on main with `705e2e37`; the keys are proven by point 7's first deploy) |
| 7 | Production up: keys and settings checked, first deploy, backups on and one restore proven, uptime and error alerts received by both, one email through each provider, Google sign-in, an upload, a notification on a phone, one rollback | Lane A, Badshah for the phone and the dashboards | every check passed |
| 8 | Production closed to strangers (how: lane A proposes it with 7; it must not break the installed app or notifications) | Lane A | a stranger can't sign up |

**The fixes of point 3** (line numbers in `progress/FOLLOWUPS.md` at `533039a61`): 346 Settings loses text typed early · 37 Join: Back loses what was typed · 86 staff see Approve and Reject on their own request, and both fail · 80 and 14 a logo or profile picture that fails to load shows a broken icon · 372 joining on a page opened before a deploy gives an unclear error · 351 and 102 some customer searches end in an error · 130 an owner invite says "on its way" when it isn't · 135 members may not hear that a shop closes · 422 no alert when a wrong setting refuses every sign-in. A fault found later joins the list only if a user can't do something, sees wrong data, or their data or money is at risk.

## 2. Before real customers and shops use it

**1 Jan 2027 (talha.syed):** the client's answers and review, the solicitor and Google Play are talha.syed's to get done. They stay marked here and hold up none of our work (CLAUDE.md §1).

**The order (talha.syed, 29 Dec 2026):** (1) production runs, but no outside user gets in; (2) the client has everything reviewed by their solicitor and approves it in a written agreement; (3) on talha.syed's word the "Draft — requires legal review" marks are removed, for all countries; (4) only then does production open to real users. The legal content is the client's responsibility from the approval on. So no real customer ever sees a draft page.

The client's answers and the solicitor's sign-off (H-101, H-59, H-77, H-99, H-126 (3), H-15, H-23, H-74, H-75), the phone checks (P5-11; its load test is skipped, talha.syed 30 Dec), the final full test run (P5-14), the repo private or its secrets split per environment (T-2, line 404), fresh demo shops (P6-01), the rest of the security, backup, privacy and accessibility lines.

**Condition (29 Dec 2026): release 2 of the countries (IC-4, IC-5) is live before any outside user or shop gets in. Met 2 Jan 2027: it is in `v0.1.5`, which production ran when it opened to the private list (12:31).** Before that release these countries have no 18+ rule, the Market is open there, and an approval would issue an invoice in pounds.

Saudi Arabia, India and Pakistan are on as well, with no wait for a legal sign-off (talha.syed, 29 Dec; `docs/plans/countries.md`).

## 3. After that, in batches

The new rating flow, the shop hears first (`docs/plans/rating-flow.md`; human talha.syed, 27 Dec): the client has agreed, built from the work pool (W8; talha.syed, 29 Dec). The client deals with the solicitor.

Every other line of `progress/FOLLOWUPS.md`, flaky and visual test work included. Google Play (H-12, H-125) runs on its own clock: 12 testers, 14 days, once production answers.

## Staging after go-live (human talha.syed, 28 Dec 2026)

Staging stays as it is when production goes live, and runs on its own: no staging data is deleted, moved or reset, and `staging.mozrewards.com` keeps its address. The client keeps using **staging only**; the live link is not given to the client until talha.syed gives it. Changes go on after go-live, on staging first. CLAUDE.md "Staging stays unbroken" therefore applies after production is up too, not only "until production takes over". Production has its own database, storage and keys on the same server, and is deployed by hand only, never by a push to main.

## Work pool (human talha.syed, 29 Dec 2026)

Take the first free row you can do without waiting for anyone. Write your lane and the time in "Taken by", push, then start; clear it or write "done" at the end. An unstarted row of the other lane may be taken after a signal row.

| # | Work | Details | Taken by |
|---|---|---|---|
| W1 | Security review of `wip/P5-12-r2` | `production-first-deploy.md` §2 step 10 | **done** 29 Dec, lane A: `5084b3e84` approved, one LOW |
| W2 | Email limit split (D4), browser error reports (D5) | the same file, §1 and §6 | **done** 29 Dec, lane A: on main with the lock; before launch T-27 (emails to production) |
| W3 | Point 8: the lock against strangers | `private-production.md` | **done** 29 Dec, lane A: on main, off on staging; proven on production at step 7.7 (point 8), needs H-144 |
| W4 | Countries, release 1: brief review, IC-1 to IC-3 | `countries.md` | **done** 29 Dec, lane A: on staging with W4 and W8 as one release |
| W5 | Countries, release 2: IC-4, IC-5, IC-7 | `countries.md`; legal and invoice wording as our own drafts, nothing waits for an adviser | **done** 31 Dec, lane A: on staging (`b5045dc40`); left: a signed-in look and the phone check |
| W6 | "Before launch" follow-ups, about ten per release | `followups-launch-sort.md`; check first that a line is still open. Lane A takes batches from the top, lane B from the bottom | lane A: from the top, **taken 29 Dec: 182, 109, 395, 104 (open), 106 and 422 done** (`wip/fu-A-signin2`); 30 Dec: 182 and 109 built too; **second batch taken 30 Dec 23:45: 90, 37 (the rest), 82, 349, 91, 92, 33** (`wip/fu-A-shopfix`, on top of countries release 2); **third batch taken 31 Dec 01:00: 28, 29, 51, 102, 20, 25** (`wip/fu-A-shopfix2`), in one release with the second; 102 waits for talha.syed's yes; **fourth batch taken 31 Dec: section 9, accessibility** (`wip/fu-A-a11y`); **fifth batch taken 31 Dec: section 8, wallet, game, photos, updates, and 99** (`wip/fu-A-wallet`); **sixth batch taken 31 Dec: section 10, admin screens: 307, 124 (only if it needs no migration), 130, 11b, 6a, 6c, 7a, 11c** (`wip/fu-A-admin`, on top of the fifth; 431b and 374 not taken; 307 needs a migration, left); **seventh batch taken 31 Dec: section 11 without migrations: 107, 183, 108, 148, 40b, 40c, 88b, 5** (`wip/fu-A-dbguard`: 148, 40b, 40c, 88b built; free, all needing a migration or a server step: 107, 183, 108, 399, 95, 137, 146, 147, 398; 5 needs the proxy lock); **eighth batch taken 31 Dec: section 14 without 466** (same branch; 494 and 397 need a migration, free); **ninth batch taken 31 Dec: section 12, Android: 385, 388, 387** (`wip/fu-A-android`; 386 is done, 464 is a server step); **tenth batch taken 31 Dec: 487, 6b, 110, 506a, 504b, 469, 326, 93, 373, 322, 347** (`wip/fu-A-notice`). **What is left of sections 1 to 7 and 13 (checked in the code 31 Dec):** free, code only: 418, 39c, 417a, 417b, 34, 419 with 472, 502, 253, 420, 479, 438; 39a, 39b, 442, 24 together, after `wip/P5-12-r2` (same `deploy.yml`); need a migration: 394, 104, 391, 513, 506b; wait for W7: 395, 507; the others need a person, a server or a real phone · lane B: **reserved 31 Dec, agreed with lane A, after W7 parts 3 and 4: 107, 183, 108, 494, 397, 307 (one batch with migrations from 0170) and 489** (branch named when it starts); the rest without a migration is lane A's. Write the line numbers of your batch here before starting |
| W7 | Google's reviewers: one locked test account (C-327) | CARRIED_LATER C-327, design check first | **Lane B, 30 Dec 11:10**: design `review-account.md`, security design check, then build on `wip/fu-B-review` |
| W8 | Rating flow, the shop hears first | `rating-flow.md`; build it now, no wait for the solicitor. After W5, before W6 | **done** 29 Dec, lane A: on staging with W4 and W8 as one release |
| W9 | "After launch" follow-ups | `followups-launch-sort.md` | lane B since 1 Jan 22:57, from the bottom: Database and server (`wip/fu-B-after1`), Code tidiness (built, `wip/fu-B-after2`); since 2027-01-02 00:39 also Our own tests and Developer tools (`wip/fu-B-after3`) |
| B1 | `wip/fu-B-signout` and H-141's settings on main | PROGRESS lane B | Lane B, `wip/fu-B-signout`: lane A doesn't touch it |
| B2 | Faults found in the staging walk (H-142) | PROGRESS lane B | Lane B |
| B3 | Badshah's human tasks: H-143 and H-142 (done 29 Dec), the Cloudflare step, production's passphrase | HUMAN_TASKS | Badshah |

## How we work until list 1 is done

1. List 1 first; while it waits, the work pool below (human talha.syed, 29 Dec; replaces "no other item is started" and lane B's phase IC of 27 Dec). Pool work never holds up list 1. A flaky test is only touched when it blocks one of these releases.
2. Releases as needed (talha.syed, 1 Jan 2027; replaces "at most one a day per lane"): CLAUDE.md §1 "Releases as needed". Tests, reviews and the staging check stay the same.
3. Signals only for a hand-over or a question, not for every step.
4. Gates, CI, the security review and "Staging stays unbroken" are unchanged.
5. Every status answers one thing first: which of the 8 points are done.
