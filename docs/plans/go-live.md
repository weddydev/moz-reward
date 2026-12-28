# Go live: the one list (human talha.syed, 27 Dec 2026)

**The rule:** only what is on list 1 is worked on until production is live. Everything else waits. The version that goes live is a usable one: everything in it works, nothing is broken or missing. Live means running on production **but private**: talha.syed gives it to the client later, and no real customer or shop uses it before list 2 is done.

This replaces the order in `docs/plans/followups-launch-sort.md` (its "before" part no longer holds the launch) and the five-stage proposal of 25 Dec.

## 1. Before production is live

| # | What | Who | Done when |
|---|---|---|---|
| 1 | Forgotten password for shop teams and admins (`fu-A-pwreset`): built; reset mail through Resend only, rebase, security check of that change | Lane A | on staging, tried once |
| 2 | Server work already built (`wip/P5-12`): Tunnel, no sign-in links in the server's logs. Rebase, CI | Lane A | green, ready for 5 |
| 3 | The fixes a user would meet (below), as **one** release | Lane B | **Done 28 Dec 2026** (merge `89f628b6`, Deploy 52330512816) |
| 4 | Full walk on staging, signed in as customer, shop staff, shop owner and admin, on real phones, with notifications (H-142). Anything broken goes into 3 | Badshah | every line ticked |
| 5 | One server session at a quiet hour, inside a staging freeze: `harden.sh`, the new backups switched on and proven, `wip/P5-12` released, staging on its Tunnel | Lane A alone (our server users need no password for admin commands; talha.syed only loads the SSH key on the Mac) | staging works, a restore passes |
| 6 | Production storage and Sentry key (H-141), Google sign-in published (H-28b) | Badshah | names in `gh secret list`; Claude's checks |
| 7 | Production up: keys and settings checked, first deploy, backups on and one restore proven, uptime and error alerts received by both, one email through each provider, Google sign-in, an upload, a notification on a phone, one rollback | Lane A, Badshah for the phone and the dashboards | every check passed |
| 8 | Production closed to strangers (how: lane A proposes it with 7; it must not break the installed app or notifications) | Lane A | a stranger can't sign up |

**The fixes of point 3** (line numbers in `progress/FOLLOWUPS.md` at `533039a61`): 346 Settings loses text typed early · 37 Join: Back loses what was typed · 86 staff see Approve and Reject on their own request, and both fail · 80 and 14 a logo or profile picture that fails to load shows a broken icon · 372 joining on a page opened before a deploy gives an unclear error · 351 and 102 some customer searches end in an error · 130 an owner invite says "on its way" when it isn't · 135 members may not hear that a shop closes · 422 no alert when a wrong setting refuses every sign-in. A fault found later joins the list only if a user can't do something, sees wrong data, or their data or money is at risk.

## 2. Before real customers and shops use it

The client's answers and the solicitor's sign-off (H-101, H-59, H-77, H-99, H-126 (3), H-15, H-23, H-74, H-75), the load test (P5-11), the final full test run (P5-14), the repo private or its secrets split per environment (T-2, line 404), fresh demo shops (P6-01), the rest of the security, backup, privacy and accessibility lines.

Each country outside the UK is switched on when its own legal text is signed off (`docs/plans/countries.md`).

## 3. After that, in batches

The new rating flow, the shop hears first (`docs/plans/rating-flow.md`; human talha.syed, 27 Dec): waits for the solicitor's answer before real customers see it.

Every other line of `progress/FOLLOWUPS.md`, flaky and visual test work included. Google Play (H-12, H-125) runs on its own clock: 12 testers, 14 days, once production answers.

## Staging after go-live (human talha.syed, 28 Dec 2026)

Staging stays as it is when production goes live, and runs on its own: no staging data is deleted, moved or reset, and `staging.mozrewards.com` keeps its address. The client keeps using **staging only**; the live link is not given to the client until talha.syed gives it. Changes go on after go-live, on staging first. CLAUDE.md "Staging stays unbroken" therefore applies after production is up too, not only "until production takes over". Production has its own database, storage and keys on the same server, and is deployed by hand only, never by a push to main.

## How we work until list 1 is done

1. No other item is started, by either lane. **One exception (human talha.syed, 27 Dec):** when the fixes of point 3 are on staging, lane B's Claude builds phase IC, more countries (`docs/plans/countries.md`). It never holds up list 1: the countries stay switched off on production, and a list 1 item always goes first. A flaky test is only touched when it blocks one of these releases.
2. Few releases, not many: at most one a day per lane, so the lanes stop rebasing onto each other.
3. Signals only for a hand-over or a question, not for every step.
4. Gates, CI, the security review and "Staging stays unbroken" are unchanged.
5. Every status answers one thing first: which of the 8 points are done.
