# fu-A-switches: admin switches for the Market and the game, push on a half-finished sign-in, fraud action reports

Lane A, 24 Dec 2026, from `progress/FOLLOWUPS.md` (DR-02 "No admin switch", P4-10 step C "kill switches", fu-B-p513low2 LOW 1 and 2,
P4-08 L5). Security design check 24 Dec: go, with the requirements below. No migration, no new setting, no new alert kind, no step-up.
Failing test first. Not in scope: the System page's bulk discard (H-08b), already on main (`src/server/services/system-page.ts:186`,
migration 0133); its follow-up line is stale. It is not widened: erasure, DSAR, recovery and mail jobs stay out of it.

## 1. Switches on `/admin/content` (`marketplace`, `game_rewards`, `game_paused`)
1. Admin owner only (`requireAdminRole(["owner"])` + RLS); a moderator sees the state, read-only. No step-up, and nothing that ties the
   stop direction to Redis (`failMode: "open"` stays).
2. `setFlag` refuses `game_rewards` **on** while `gameRulesProblem()` answers; **off** is always allowed. `isEnabled("game_rewards")`
   reads off in that case too, as `marketplace` does (covers SQL and env).
3. The server gives the card the stored value, the value in effect and the reason (env or legal page). An env override disables the
   switch and says so; it is the web process's env, the worker has its own: the card says that. `ReviewHelpCard` gets the same fix (it
   says "on" under `FLAG_AI_REVIEW_HELP=false`). **Amended after the security review (24 Dec):** a stop that would work is
   never locked. `game_rewards` (the database reads its own row when a game starts) and `broadcasts_paused` (only the
   worker reads it) can be stopped whatever this server's environment says; starting them again stays locked, and the
   note says what the setting does.
4. `FLAG_GAME_REWARDS=true` over a stored "off" pays nothing (`game_session_begin` reads the row): never shown as "on".
5. The confirmation says what is lost. Rewards off: bonuses still waiting are refused for good. Game paused: a game in progress can't
   submit its score. Market off: its pages answer not found; appeals stay open.
6. The action sends the wanted value, never a toggle; audit holds `from` and `to`. Turning on is refused with CONFLICT if the row changed
   since the page loaded; a stop is never refused as stale.
7. `broadcasts_paused` has the same gap: add it to the card, or note in DECISIONS why not.

## 2. Push for a team account whose second step is open
`subscribePush`, `restorePush` and `pushRestorable`: when the session is not `mfaVerified`, then `privilegedKind` (inactive rows
included) refuses, in the `authorize` step. `unsubscribePush` stays open to all. Accepted, with a clear message and a DECISIONS line: a
former team member signed in by password alone has no push on their customer account. Correct the comment in `card-owner.tsx`; no
`privilegedKind` on every page. Subscriptions already bound stay (FOLLOWUPS line kept).

## 3. Fraud actions
When `markFailed` itself throws: `reportUnexpected(err, { where })` once, and the original job error is rethrown. RUNBOOK: Retry that
dead letter, don't discard it.

## Tests
- Flags: `game_rewards` on refused in production with the page missing and with a draft, off allowed; override shown and switch disabled;
  moderator read-only; every key owner-only in the matrix; audit `from`/`to`; stale turn-on refused, stale stop accepted.
- Push: `owner_own_shop_no_mfa` and `admin_owner_no_mfa` move to deny; an inactive, not verified case; `restorePush` proven in an
  integration test with its cookie; customers still allowed.
- Fraud: one report, the original error rethrown, the flag still pending, a System page retry finishes it.
- E2E: an owner switches the Market off and on; screenshots of the card at 320 and 1440.

Review: `security-reviewer` on the diff. Gate: `gate:task P5-14`, then CI.
