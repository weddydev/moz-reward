# fu-A-pwreset: a forgotten password for shop owners, shop staff and admins (P5-14)

Plan, 23 Dec 2026, stacked on fu-A-mfareset. Revised after the security design check of the same day (CHANGE FIRST on aa7b04d8); its points are marked [n]. No second design check; full `security-reviewer` review of the diff before landing.

**Today:** a forgotten password locks a shop owner, staff member or admin out for good. The library's endpoints answer 404 (`routes.ts:67-69`) and nothing replaced them. Customers have no password.

**Option chosen: our own token, as with invites, in a small table, spent by one database function.** Better Auth 1.7.18's endpoints stay blocked, because (read in `dist/api/routes/password.mjs` and `utils/password.mjs`):
- the token sits in plain text in `verifications.identifier`; the option that hashes it covers the table's other rows too, unless each prefix is excepted, and our resets find `trust-device-%` by name;
- a reset **creates** a password for an account without one, so a customer would become a "staff" account (`privilegedKind`);
- a known address does extra writes before the answer, and trusted devices and half-finished sign-ins survive;
- the binding condition can't be checked in the same transaction as the password change.

## Rules
1. **Who.** *Shop owners and staff:* by themselves, from "Forgotten your password?" on the staff sign-in page. *Admins (any `admin_members` row): never from the public form.* Another active admin **owner** presses "Send password link" on `/admin/team`, behind a step-up of its own (`admin-password-reset`, bound to that person); never for yourself. The same button is on a shop's **Team** row, for a member the public form doesn't reach [1]. The link goes only to the person's own mailbox and is never shown. A removed admin: refused both ways [8]. The break-glass account: never (CLI only).
2. **Two-step is never skipped.** A reset signs nobody in and touches no authenticator, backup code or passkey. Sign-in then asks for the new password **and** the code. Link plus mailbox opens nothing.
3. **No confirmed factor** (`factorState`): no link, and a mail that says why. One exception: an active shop member whose last two-step reset is over 72 h old, with no link open. They may set a password, but the sign-in wall (`second-factor-wall.ts`) still opens nothing until an admin resets their two-step again, at least 72 h later. Without it they would be locked out for good. Never for admins, invitees or former members. An admin whose two-step was reset first and who then forgot the password is therefore stuck: RUNBOOK says password first, and if it is too late, invite them at another address [8].
4. **Binding condition, both ways, in the database.** *Password reset refused* while any `reenrol` row of the person (`staff_invites` or `admin_invites`) is open (not accepted, not revoked, `expires_at > now()`), or was **created** in the last 72 h, whatever became of it [2]: checked when the link is asked for, when it is mailed and when it is used. *Two-step reset refused* (both definers, new answer `password_reset`) for 72 h after a **used** password reset; it also revokes any open password link. Only a used link counts, or a stranger's request could block a two-step reset. *Invites too* [3]: for 72 h after a used reset, no second factor is enrolled under **any** invite, and an invite is accepted only by someone whose confirmed factor predates the reset (`factor_confirmed`, written when the link is used). Checked in `enrolmentInvite` and in the staff and admin mark-enrolled and accept definers. *One lock order for all of them* [4]: read without a lock, then the account's `invite_accept:` lock, team and admin rows, the `users` row, then the reset row again `FOR UPDATE` with every check repeated; of two at once the second is refused. The second-admin way round is not built.
5. **Same answer, same time.** The request does the security check and the limits, then answers the same for every address. Lookup, row and mail run after the response (`after()`, as `magic-link.ts`). Unknown and customer addresses: no row, no mail, no audit row.
6. **Token.** 32 random bytes; only the SHA-256 is stored; made by the mail job when it sends, so never in a queue, log or audit row; works once, for 30 minutes; a use or a two-step reset kills every open one. A new request kills the older link only once the new one has been **mailed**; a refused or limited request never does [6]. The link is `/staff/reset-password#<token>`: a fragment never reaches a server, Caddy's log, a Referer or Umami (`data-exclude-hash`), and Sentry drops it. The page reads it once and takes it out of the address bar (`FragmentLinkForm.tsx`'s pattern [10]), is `no-referrer`, `no-store`, `noindex`, and changes nothing on load (mail scanners).
7. **Using it, one transaction:** new Argon2id hash on the existing password row (never a new row); link used; **all** sessions, trusted devices and pending two-step sign-ins (`verifications` rows whose value is the user) deleted; audit row and mails queued. Before it, in this order [7]: is the link live, then 12 to 128 characters and the breached-password check as for invites, then Argon2. One answer for every dead link. After it: this address's failed sign-in counters are cleared, for the account and this IP.
8. **Limits, all fail closed (503); nothing here lets a stranger use up someone else's [1].** Request: Turnstile always (Cloudflare down = refused); 10 / h and 20 / 24 h per IP (unknown IP: the strict bucket); 3 / h per address **and** IP; 10 / 24 h per address in all, known or not. The database counts a person's self-service links again (10 / 24 h). Self-service links platform-wide: ops alert at 40, stop at 100 / 24 h (`EMAIL_DAILY_CAP` is 400). "Can't reset" mails: 1 per person / 24 h and 20 / 24 h in all, on their own counter. Admin-sent links: 5 / h per admin owner; they never count towards the public caps nor stop at them. Use: 10 / 10 min per IP, no Turnstile [10].
9. **Mails** (`security_notice`, critical). *Link*; *can't reset* (no two-step; two-step reset in the last 3 days; or an admin: "ask another admin owner"); *changed*: "Your password was changed. Not you? Reply straight away." To the person every time, and without a link to the other active owners of their shops: on a stolen phone the mailbox and the authenticator are together, so someone else must hear of it. A notice names only the shop its reader owns, never another one [10]. Developers' ops alert for a shop owner or an admin; the other admin owners for an admin.
10. **Audit:** `auth.password_reset_requested`, `_link_sent`, `_refused` (reason), `_completed`; `admin.password_reset_sent`; reason `password_reset` on the two-step refusals. Ids only.

## Accounts and abuse cases
| Case | Result |
|---|---|
| Blocked, erased, deletion pending; customer only; synthetic | No link, no mail; checked again on use. An erasure also closes open links [5] |
| Removed admin | Refused, from the form and from the button |
| On a team, but no password set | Refused and audited: a reset never adds a password |
| Removed from every team, two-step on | Link works; sign-in still needs the code; opens no shop |
| Removed, no two-step | Refused (default 4) |
| Shop suspended or closed | Link works; what the shop pages allow is unchanged |
| Invited, password set, two-step not finished | Refused: mailbox + link would finish the enrolment. The hourly sweep removes the password after the invite ends; then invite again |
| Mailbox stolen | Password changed, owner signed out, nobody in. Two-step can't be reset for 72 h, and the shop's other owners know |
| Mailbox stolen and an admin fooled | At least 72 h, two sets of notices and the RUNBOOK §63 check in between |
| Unlocked phone stolen with mail **and** authenticator | Gets in: true of any emailed reset. Rule 9's notices, and RUNBOOK: the owner removes them at once |
| Stranger asks again and again | 3 mails an hour from one IP, 10 a day in all; the last mailed link always works. At the cap an admin owner can still send one |
| Mailbox thief, exception of rule 3, then removed and invited again | The `join` link can't enrol for 72 h [3] |
| Old password typed just before the reset, code after | Pending sign-in deleted. A sign-in written in the same instant still needs a valid code: accepted, recorded |

## Page copy
- *Sign-in page:* link "Forgotten your password?". Notice after a reset: "Your password is changed and you're signed out everywhere. Sign in with your new password and the code from your app."
- *`/staff/forgot-password`:* "Forgotten your password?" · "Enter the email you sign in with. If it belongs to a shop team account, we'll email you a link to choose a new password." · **Email me a link** · "Moz Rewards admin? Ask another admin owner to send you a link." · "Customer? You don't have a password. Sign in with an email link or Google."
- *After sending:* "Check your email" · "If that address belongs to a shop team account, an email is on its way. The link works once, for 30 minutes. Nothing after 5 minutes? Ask again. You'll also need your authenticator app or a backup code to sign in. Lost those too? Change your password first, then contact us: we can reset two-step 3 days later."
- *`/staff/reset-password`:* "Choose a new password" · "Use between 12 and 128 characters. This signs you out everywhere." · **Save new password** · every dead link: "This link no longer works. Ask for a new one."

## Build steps (failing tests first; one commit each)
**A. Database.** One migration (0157, or the next free), expand only, no new role, setting or host step. Table `password_resets`: `user_id` (cascade), `channel` self/admin, `requested_by` (ON DELETE SET NULL), `token_hash`, `created_at`, `mailed_at`, `expires_at`, `used_at`, `factor_confirmed`, `revoked_at`; RLS forced; nothing for `moz_app` or `moz_auth`. Several rows of one person may be open (rule 6).
- Definers owned by `moz_admin_2fa_reset`: `password_reset_open`, `password_reset_live`, `password_reset_complete`, `password_reset_hold` (for `moz_auth`); `password_reset_token` (puts the hash on, starts the 30 min, only within 2 h of the request) and `password_reset_mailed` (a provider took it: the older links end), for `moz_worker`; `admin_password_reset_open` (for `moz_app`).
- **No half-open state:** no login role may EXECUTE any of them in A; each step grants what it first uses. With the table empty every shared function answers as before.
- New rights of that role: `expires_at` on both invite tables and `admin_invites.created_at` [2], `verified`, `two_factor_enabled`, `break_glass`; pending sign-ins (`2fa-%`) in `verifications`; on `accounts` SELECT (user_id, provider_id) and UPDATE (password, updated_at), its policies limited to `provider_id = 'credential'`. It can't read a password hash [9].
- Rule 4 in both two-step resets, both mark-enrolled and both accept functions (bodies otherwise word for word; the two that lacked the account's lock take it first [4]). `customer_erase` closes open links and takes the same lock.
- Purge after 30 days (`repos/retention.ts`, a COMPLIANCE §2.6 row [10]). The guard refuses anyone an earlier delete, but lets the cascade through once the `users` row is gone, or `db:seed --reset` (`demo-seed.ts:1079`) would fail [5].
- Also `infra/backup/checks.sql`, `repos/dsar.ts`, `shop-move/plan.ts`, types in `repos/password-reset.ts`.
**B. Service, mails, jobs.** Its first commit: the grants for `moz_auth` and `moz_worker`, `enrolmentInvite` asking `password_reset_hold`, and `services/password-reset.ts`; then `jobs/password-reset-mail.ts`, templates, samples and registries, audit catalogue, alert kinds, limits; message for `password_reset` in `staff-second-factor.ts` and `admin-team.ts`; reasons in `routes.ts`, comment in `mfa.ts`. Check that click tracking is off at Resend and Brevo for these links: a rewritten link would send the token through them.
**C. Pages.** The two pages, `features/auth/{ForgotPasswordForm,ResetPasswordForm}.tsx` and their actions, the link and notice in `StaffSignInForm.tsx`, `no-store` in `proxy.ts`.
**D. Admin button.** "Send password link" on `/admin/team` and on the shop's Team row, its EXECUTE grant, step-up purpose, admin IP allowlist checked again when the link is used.
**E. Docs and E2E.** SECURITY §2 and §6, RUNBOOK §63 (ask "do you know your password?" **before** a two-step reset, of an admin too; if not, password first, two-step 3 days later) and a new section, SHOP_GUIDE, ADMIN_GUIDE, PRODUCT, DECISIONS (the defaults below; advise keeping two admin owners), FOLLOWUPS.

**Rolling deploy.** After A alone nothing changes: no rows, nobody may execute. An old worker holds the unknown mail job for up to an hour, hence the 2 h window. Old web code meeting `password_reset` refuses with a general message (`admin-team.ts:409`, `refusedStatus`). Rollback: the pages go, the database rules stay.

## Acceptance criteria
1. Full path: ask → mail → new password → old password refused → new password **and** code → `/dashboard`. The link alone gives no session, no `/me`, no portal.
2. After a use: 0 sessions, 0 trusted devices, 0 pending sign-ins; `two_factors`, `passkeys`, team rows and email byte-identical; a second use changes nothing.
3. Known, unknown, customer, admin, blocked and limited-in-the-database addresses: same status, body and headers, and no account lookup before the response (asserted by a spy, not by a stopwatch).
4. Rule 4 both ways and for invites at 71 h 59 min and 72 h, with an expired, unrevoked `reenrol` row, for staff and admin, on request, mailing and use; two at once: exactly one wins; an unused request blocks nothing.
5. Every limit refuses at its number + 1; an admin-sent link still goes out with the public caps used up; Redis down or Turnstile down → 503 and nothing sent.
6. Token and address are in no log line, outbox row, audit row, request URL or Sentry event.
7. `/api/auth/request-password-reset` and `/reset-password` still answer 404; a customer account never gains a password row.

**Edge cases:** mail fails (older link still works); mail job retried (new token, old one dead); link opened twice or reloaded (fragment gone: "open the link from your email again"); password in the breach list, 11 or 129 characters; the breach service down (allowed, as today); address in capitals or with spaces; signed in as someone else; two tabs; member removed, blocked or made an admin between mail and use; an admin owner demoted before their link is mailed.
**Tests.** *Unit:* forms, copy, templates, limit keys, URL shape. *Integration* (as `moz_auth`, `moz_app`, `moz_worker`): criteria 2 to 7, every row of the table above, grants, retention guard, `requested_by` deleted, `db:seed --reset` with a fresh row. *Authz:* the admin action for every role, self, break-glass, no or another's step-up; no direct table access. *E2E:* criterion 1; admin button hidden from Support; axe; screenshots 320, 390 and 1440.
**Size:** 1 migration (about 900 lines, two thirds of it seven repeated function bodies), about 25 files, about 1,200 lines of code and as many of tests; 5 commits. D can land after A to C.

## Defaults taken (23 Dec, coordinator; recorded in DECISIONS in step E; the human may change any)
1. Admins can't reset their own password by email: another admin owner sends the link. Keep two admin owners; with one, the break-glass account sends it.
2. No faster way with a second admin's approval: someone who lost **both** waits 3 days between the two resets.
3. The shop's other owners are told each time a team member's password is reset.
4. Former members without two-step stay refused until the human answers the open FOLLOWUPS question (email sign-in for former members).
5. 30 minutes, with the limits of rule 8.
