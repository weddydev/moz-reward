# fu-A-pwreset: a forgotten password for shop owners, shop staff and admins (P5-14)

Plan, 23 Dec 2026, stacked on fu-A-mfareset. Security design check before step A; full review of the diff before landing.

**Today:** a forgotten password locks a shop owner, staff member or admin out for good. The library's endpoints answer 404 (`routes.ts:67-69`) and nothing replaced them. Customers have no password.

**Option chosen: our own token, as with invites, in a small table, spent by one database function.** Better Auth 1.7.18's endpoints stay blocked, because (read in `dist/api/routes/password.mjs` and `utils/password.mjs`):
- the token sits in plain text in `verifications.identifier`; the option that hashes it covers the table's other rows too, unless each prefix is excepted, and our resets find `trust-device-%` by name;
- a reset **creates** a password for an account without one, so a customer would become a "staff" account (`privilegedKind`);
- a known address does extra writes before the answer, and trusted devices and half-finished sign-ins survive;
- the binding condition can't be checked in the same transaction as the password change.

## Rules
1. **Who.** *Shop owners and staff:* by themselves, from "Forgotten your password?" on the staff sign-in page. *Admins (any `admin_members` row): never from the public form.* Another active admin **owner** presses "Send password link" on `/admin/team`, behind a step-up of its own (`admin-password-reset`, bound to that person); never for yourself. The break-glass account: never (CLI only).
2. **Two-step is never skipped.** A reset signs nobody in and touches no authenticator, backup code or passkey. Sign-in then asks for the new password **and** the code. Link plus mailbox opens nothing.
3. **No confirmed factor** (`factorState`): no link, and a mail that says why. One exception: an active shop member whose last two-step reset is over 72 h old, with no link open. They may set a password, but the sign-in wall (`second-factor-wall.ts`) still opens nothing until an admin resets their two-step again, at least 72 h later. Without it they would be locked out for good. Never for admins, invitees or former members.
4. **Binding condition, both ways, in the database.** *Password reset refused* while any `reenrol` row of the person (`staff_invites` or `admin_invites`) is open, or was created in the last 72 h: checked when the link is asked for, when it is mailed and when it is used. *Two-step reset refused* (both definers, new answer `password_reset`) for 72 h after a **used** password reset; it also revokes any open password link. Only a used link counts, or a stranger's request could block a two-step reset. All of them check after locking the `users` row, so of two at once the second is refused. The second-admin way round is not built (question 2).
5. **Same answer, same time.** The request does the security check and the limits, then answers the same for every address. Lookup, row and mail run after the response (`after()`, as `magic-link.ts`). Unknown and customer addresses: no row, no mail, no audit row.
6. **Token.** 32 random bytes; only the SHA-256 is stored; made by the mail job when it sends, so never in a queue, log or audit row; works once, for 30 minutes; a new request, a use or a two-step reset kills the older one. The link is `/staff/reset-password#<token>`: a fragment never reaches a server, Caddy's log, a Referer or Umami (`data-exclude-hash`), and Sentry drops it. The page takes it out of the address bar at once, is `no-referrer`, `no-store`, `noindex`, and changes nothing on load (mail scanners).
7. **Using it, one transaction:** new Argon2id hash on the existing password row (never a new row); link used; **all** sessions, trusted devices and pending two-step sign-ins (`verifications` rows whose value is the user) deleted; audit row and mails queued. Before it: 12 to 128 characters and the breached-password check, as for invites. After it: this address's failed sign-in counters are cleared, for the account and this IP.
8. **Limits, all fail closed (503).** Request: Turnstile always (Cloudflare down = refused), 10 / h per IP (unknown IP: the strict bucket), 3 / h and 5 / 24 h per address, known or not. Mails: 40 / 24 h platform-wide, links and "can't reset" together; at that cap nothing is sent and the developers get an alert. The database counts links again (5 / 24 h per person, 40 in all). Use: 10 / 10 min per IP. Admin button: 5 / h per admin owner.
9. **Mails** (`security_notice`, critical). *Link*; *can't reset* (no two-step; two-step reset in the last 3 days; or an admin: "ask another admin owner"); *changed*: "Your password was changed. Not you? Reply straight away." To the person every time, and without a link to the other active owners of their shops: on a stolen phone the mailbox and the authenticator are together, so someone else must hear of it. Developers' ops alert for a shop owner or an admin; the other admin owners for an admin.
10. **Audit:** `auth.password_reset_requested`, `_link_sent`, `_refused` (reason), `_completed`; `admin.password_reset_sent`; reason `password_reset` on the two-step refusals. Ids only.

## Accounts and abuse cases
| Case | Result |
|---|---|
| Blocked, erased, deletion pending; customer only; synthetic | No link, no mail; checked again on use |
| Removed from every team, two-step on | Link works; sign-in still needs the code; opens no shop |
| Removed, no two-step | Refused (question 4) |
| Shop suspended or closed | Link works; what the shop pages allow is unchanged |
| Invited, password set, two-step not finished | Refused: mailbox + link would finish the enrolment. The hourly sweep removes the password after the invite ends; then invite again |
| Mailbox stolen | Password changed, owner signed out, nobody in. Two-step can't be reset for 72 h, and the shop's other owners know |
| Mailbox stolen and an admin fooled | At least 72 h, two sets of notices and the RUNBOOK §63 check in between |
| Unlocked phone stolen with mail **and** authenticator | Gets in: true of any emailed reset. Rule 9's notices, and RUNBOOK: the owner removes them at once |
| Stranger asks again and again | At most 3 mails an hour and 5 a day; the newest link always works |
| Old password typed just before the reset, code after | Pending sign-in deleted. A sign-in written in the same instant still needs a valid code: accepted, recorded |

## Page copy
- *Sign-in page:* link "Forgotten your password?". Notice after a reset: "Your password is changed and you're signed out everywhere. Sign in with your new password and the code from your app."
- *`/staff/forgot-password`:* "Forgotten your password?" · "Enter the email you sign in with. If it belongs to a shop team account, we'll email you a link to choose a new password." · **Email me a link** · "Moz Rewards admin? Ask another admin owner to send you a link." · "Customer? You don't have a password. Sign in with an email link or Google."
- *After sending:* "Check your email" · "If that address belongs to a shop team account, an email is on its way. The link works once, for 30 minutes. You'll also need your authenticator app or a backup code to sign in. Lost those too? Change your password first, then contact us: we can reset two-step 3 days later."
- *`/staff/reset-password`:* "Choose a new password" · "Use between 12 and 128 characters. This signs you out everywhere." · **Save new password** · every dead link: "This link no longer works. Ask for a new one."

## Build steps (failing tests first; one commit each)
**A. Database.** Migration 0157 (next free), expand only, no new role, setting or host step. Table `password_resets` (`user_id`, `channel` self/admin, `requested_by`, `token_hash`, `created_at`, `mailed_at`, `expires_at`, `used_at`, `revoked_at`; one open row per person; RLS forced; no direct access for `moz_app` or `moz_auth`). Definers owned by `moz_admin_2fa_reset`, which gains a few column reads and, on `accounts`, UPDATE (password, updated_at): `password_reset_open` and `password_reset_complete` (for `moz_auth`), `password_reset_mail` (for `moz_worker`: puts the hash on, starts the 30 min, only within 2 h of the request), `admin_password_reset_open` (for `moz_app`). Both two-step definers get rule 4 (bodies otherwise word for word). The worker deletes rows older than 30 days; a trigger refuses it younger ones, which rule 4 needs. Each EXECUTE is granted by the step that first uses it. Also: `infra/backup/checks.sql`, `repos/dsar.ts`, `repos/retention.ts`, `shop-move/plan.ts`.
**B. Service, mails, jobs.** `services/password-reset.ts`, `repos/password-reset.ts`, `jobs/password-reset-mail.ts`, templates, samples and registries, audit catalogue, alert kinds, limits; message for `password_reset` in `staff-second-factor.ts` and `admin-team.ts`; reasons in `routes.ts`, comment in `mfa.ts`.
**C. Pages.** The two pages, `features/auth/{ForgotPasswordForm,ResetPasswordForm}.tsx` and their actions, the link and notice in `StaffSignInForm.tsx`, `no-store` in `proxy.ts`.
**D. Admin button.** `/admin/team` "Send password link", step-up purpose, admin IP allowlist checked again when the link is used.
**E. Docs and E2E.** SECURITY §2 and §6, RUNBOOK §63 (ask "do you know your password?" **before** a two-step reset; if not, password first, two-step 3 days later) and a new section, SHOP_GUIDE, ADMIN_GUIDE, PRODUCT, DECISIONS, FOLLOWUPS.

**Rolling deploy.** After A alone nothing changes: no rows, nobody may execute. An old worker holds the unknown mail job for up to an hour, hence the 2 h window. Old web code meeting `password_reset` refuses with a general message (`admin-team.ts:409`, `refusedStatus`). Rollback: the pages go, the database rules stay.

## Acceptance criteria
1. Full path: ask → mail → new password → old password refused → new password **and** code → `/dashboard`. The link alone gives no session, no `/me`, no portal.
2. After a use: 0 sessions, 0 trusted devices, 0 pending sign-ins; `two_factors`, `passkeys`, team rows and email byte-identical; a second use changes nothing.
3. Known, unknown, customer, admin, blocked and limited-in-the-database addresses: same status, body and headers, and no account lookup before the response (asserted by a spy, not by a stopwatch).
4. Rule 4 both ways at 71 h 59 min and 72 h, for staff and admin, on request, mailing and use; two at once: exactly one wins; an unused request blocks nothing.
5. Every limit refuses at its number + 1; Redis down or Turnstile down → 503 and nothing sent.
6. Token and address are in no log line, outbox row, audit row, request URL or Sentry event.
7. `/api/auth/request-password-reset` and `/reset-password` still answer 404; a customer account never gains a password row.

**Edge cases:** mail job retried (new token, old one dead); link opened twice or reloaded (fragment gone: "open the link from your email again"); password in the breach list, 11 or 129 characters; the breach service down (allowed, as today); address in capitals or with spaces; signed in as someone else; two tabs; member removed, blocked or made an admin between mail and use; an admin owner demoted before their link is mailed.
**Tests.** *Unit:* forms, copy, templates, limit keys, URL shape. *Integration* (as `moz_auth`, `moz_app`, `moz_worker`): criteria 2 to 7, every row of the table above, grants, retention guard. *Authz:* the admin action for every role, self, break-glass, no or another's step-up; no direct table access. *E2E:* criterion 1; admin button hidden from Support; axe; screenshots 320, 390 and 1440.
**Size:** 1 migration (about 400 lines, half of it the two repeated definers), about 25 files, about 1,200 lines of code and as many of tests; 5 commits. D can land after A to C.

## Questions only the human can decide (work proceeds on the default)
1. May admins reset their own password by email? *Default: no, another admin owner sends the link.* Keep two admin owners; with one, the break-glass account sends it.
2. Someone who lost **both** waits 3 days between the two resets. Build a faster way with a second admin's approval? *Default: no, they wait.*
3. Tell the shop's other owners each time a team member's password is reset? *Default: yes.*
4. A former team member without two-step can't reset, so can't reach their own customer account. *Default: refused, until the open FOLLOWUPS question (email sign-in for former members) is answered.*
5. Are 30 minutes and the limits in rule 8 right for launch? *Default: yes.*
