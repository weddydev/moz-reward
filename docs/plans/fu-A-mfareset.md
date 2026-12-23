# fu-A-mfareset: reset a shop owner's or staff member's two-step (P5-14; P5-13 B accuracy review MEDIUM 7)

Revised after the security design check of 23 Dec 2026 (CHANGE FIRST on b9ebe378); its points are marked [n].

**Today:** phone, passkeys and backup codes all lost = locked out for good. Enrolment needs an open invite (`inviteAllowsEnrolment`), and an active team member can't be invited.

**Option chosen: a small admin action that reuses the admin-team reset.** "Reset two-step" on `/admin/shops/[id]` → Team; the person gets a 24 h link on the existing invite page and enrols again. RUNBOOK gets the identity check.
- *Not RUNBOOK only:* hand-written SQL as `moz_worker` on the live database, no step-up, an audit row only if someone remembers it, and still no way to enrol.
- *Not `admin_invites` rows for shop people:* each row carries an admin role; one bug there makes a shopkeeper an admin. The link is a `staff_invites` row of a new kind, `reenrol`.

## Rules
1. **Who:** admin **owner** only (Support sees no button), MFA session, a fresh code or passkey step-up with its own purpose `staff-2fa-reset`, bound to shop + person. One person decides.
2. **Identity check (RUNBOOK, worded for the person doing it) [3]:** "Never act on the call or email that asks. **First ask: is the number in the shop's application the phone that was lost, or has its SIM been swapped or moved?** *If yes, or they aren't sure:* don't ring it. Check in person, or through another contact you already knew before today. *If no:* ring back on the application's number (Applications → the shop), not one you are given and not only the number on the shop page. No application (a moved or demo shop)? The number the client already holds. Shop owner: ask for the owner's name, the address and the plan or last invoice. Staff member: ring the shop's **owner** the same way and ask them to confirm the person and the loss. No answer, a changed number or any doubt: don't reset; tell the other admin owner. Never ask for a password or a code." The dialog asks both things and the audit row keeps both answers: is that number lost (yes/no), and how it was checked (*Rang the owner back* / *Owner confirmed their staff member* / *Met in person* / *Another contact we already knew*). "Yes" leaves only the last two. No free text.
3. **Reset, in one transaction:** authenticator and backup codes, passkeys, trusted devices, all sessions, `two_factor_enabled` off; every open invite row for that shop + email, expired ones too, and the person's `reenrol` rows at every shop, revoked [4]. **Not changed:** password, email, role, award limit, shop, customer data, lockout counters.
4. **The password alone opens nothing [1]:** an active team member with no verified factor (no TOTP, no passkey) gets a session from `/sign-in/email` only when the browser holds that person's own open `reenrol` cookie. `/change-password` is refused until they have enrolled. Accepting a `reenrol` deletes all their sessions, so they sign in again with password and code.
5. **Enrolment:** a `reenrol` link works only for its target. Preview, enrolment gate, mark-enrolled and accept each re-check in the database: target, current email, active at that shop, not an admin, not blocked, erased or deletion-pending, shop not past its 30 redeem-only days [7]. An **active** team member enrols only under a `reenrol`, never under another shop's `join`; the database's mark-enrolled refuses it too.
6. **Notices:** the person gets the link by email (token made at send time); the shop's other active owners (every shop the person is on) and the other admin owners get a notice without a link; **both developers always get an ops alert** [6]. All in the `critical` budget class (`security_notice`, `ops_alert`) [8]. No delay: the person is locked out already.
7. **Limits, fail closed [6]:** per admin owner 5 / hour and 10 / 24 h; per person 3 / 24 h; platform-wide 20 / 24 h. A lost or expired link = reset again; no separate re-send.
8. **Audit:** `staff.second_factor_reset` (shop, person, both check answers, revoked links, invite id), `staff.second_factor_link_sent`, `staff.second_factor_enrolled` in the same transaction as the mark [8], `staff.second_factor_reenrolled` on accept. Refusals are audited with their reason.
9. **Binding for later (SECURITY §2):** when an emailed password reset exists, it is refused while a `reenrol` is open and for 72 h after a two-step reset, and a two-step reset is refused for 72 h after a password reset; the only other way is a second admin's approval. One mailbox must never replace both.

## Abuse cases
- **Social engineering:** the caller still needs the mailbox **and** the password; the check stops someone who has both. Worst case from a fooled admin: the real owner is signed out until a new reset.
- **Admin owner account taken over:** the link goes only to the person's address, never shown or returned; damage is lock-outs, capped by rule 7 and seen by the developers at once. Other admin roles: no access.
- **Several shops:** the dialog says "also signs them out of N other shops". Staff here but an **owner** elsewhere is refused (`owner_elsewhere`): reset from the shop they own. All the person's team rows are locked before this check and the active check [7].
- **Also an admin** (any `admin_members` row, active or not, break-glass included): refused. **Yourself:** refused.
- **A shop owner** sees the row in the Staff page's invites and may revoke it; can't create, re-send or alter one (guard). Kind and target never change, for any role [5].

## What the person does
Open the emailed link within 24 h → sign in with their password → connect the authenticator app → save the new backup codes → sign in again with password and code. Phone stolen, not just lost: change the email password first. Password forgotten too: this doesn't help (FOLLOWUPS P5-14, no staff password reset).

## Build steps (each: failing tests first, own commit; `security-reviewer` on the whole diff before landing)
**A. Database** (migrations 0153 and 0154, or the next free, expand only; no new role, setting or host step). 0154 validates 0153's constraints: the backup check refuses a dump with an unvalidated foreign key.
- `staff_invite_kind` (`join` default, `reenrol`), `staff_invites.kind` + `target_user_id`, CHECK, index. Definer `admin_reset_staff_second_factor(shop, user, invite id, token hash)` owned by `moz_admin_2fa_reset`, with its column grants and policies. Lock order: `invite_accept:` lock → all the person's team rows → invites.
- Guard: only that definer inserts a `reenrol`; kind and target immutable; a `reenrol` is rotated only by the admin owner who made it, for exactly 24 h, never once it was used to enrol [5][8]. `kind = 'join'` added to `staff_invites_admin_reissue`, `staff_invites_admin_activate`, `owner_invite_plan` and the `repos/owner-invites.ts` queries [5].
- `staff_invite_preview` (drop + create: owner `moz_invite`, PUBLIC revoke and `moz_auth` grant restored), `_mark_credential` (`join` only), `_mark_enrolled`, `_accept`. `infra/backup/checks.sql` lists the new function; `shop-move/plan.ts` the two columns.
- **No half-open state:** nobody may EXECUTE the reset definer until step B's own migration grants it to `moz_app`, and the guard refuses a `reenrol` from every other role, so no such row can exist while only A is deployed.
- *Criteria:* a reset leaves 0 `two_factors`, `passkeys`, `trust-device-*`, `sessions` rows, everything else byte-identical; each refusal changes nothing; the release now running works on the new schema. *Tests* (integration, as `moz_app` / `moz_auth` / `moz_worker`): every write path of [5], every re-check of rule 5, expired rows revoked, two resets at once leave one open link, a deactivation racing a reset, shop B's person under shop A's id, no EXECUTE for anyone, grants after drop + create.

**B. Auth walls and enrolment.** First the walls, **last** a migration that grants EXECUTE to `moz_app`.
- `session.create.before` and `/change-password` (rule 4); `inviteAllowsEnrolment` and `inviteUnusableFor` by kind; `startInviteAccount` never sets a password under a `reenrol`; the enrolled audit row in the mark's transaction (`invite-enrolment.ts:66`).
- `privilegedTotpCheck` (`demo-seed.ts:1107`, `seed.ts:122`, run by every staging deploy) exempts an account whose **latest** `reenrol` is unaccepted, whether open, expired or revoked, in the same commit as the walls or later, never before [2].
- *Criteria:* after a reset, the right password without the link = no session, no `/me`, no password change, the same with another person's link; with the link: enrol, accept, 0 sessions, then password + new code opens `/dashboard`. A deploy's seed check passes with an open, expired and revoked `reenrol`, and still fails for a team account with no factor and none. *Tests:* unit (invite rules by kind, path rules) and integration (Better Auth handler), an enrolment verify racing the reset (never a factor or a flag left on), old code / backup code / passkey / trusted device refused.

**C. Admin action, UI, mail and alert.** `services/staff-second-factor.ts`, step-up purpose, limits, audit catalogue; `ResetTwoStep.tsx` on the shop page; `jobs/staff-second-factor-mail.ts`, templates, samples, registry; `StaffBoard` shows the row without Re-send; `createInvite` replaces a leftover `reenrol` of someone no longer on the team.
- The mail job rotates the token as the queuing admin owner; if they lost the role the mail is skipped and the shop page says **"Link not sent: reset again"** (open row still at `send_count` 1 after 5 minutes) [8]. A retry finds a used link and stops [8].
- *Criteria:* every other role, no or another's step-up, self, admin, owner elsewhere, removed member: refused, unchanged, audited; neither answer, outbox, audit nor logs hold the token or address; each notice and the ops alert go out once; the 6th in an hour, 11th in a day, 4th for a person and 21st platform-wide are refused; Redis down → 503. *Tests:* integration, `admin-shops.authz` and `staff.authz` matrices, dialog and template units.

**D. Docs.** RUNBOOK §63 (rule 2, steps, "worked when"), SHOP_GUIDE §1, ADMIN_GUIDE, SECURITY §2 (rules 4 and 9) and §6 table, PRODUCT §16, DECISIONS. `RECOVERY_MESSAGES.privileged` says "they reset their password", which doesn't exist: new words, with its test. *Criterion:* the docs match the screens word for word.

**E. E2E and wording.** `admin-shops.spec`: reset → mail → enrol → sign in; old code refused; password without the link refused; Support sees no button. `InviteFlow` / sign-in notices by kind. *Criterion:* axe clean, screenshots inspected at 320 and 1440 (admin) and 390 (invite page); `gate:task`, then CI.

**Edge cases:** member has no factor left (allowed: that is the "new link" path); shop suspended (allowed) or closed ≤ 30 days (allowed, so `reenrol` skips `shop_closed`); member removed before the link is used (link dead); mail fails (job retries, reset stands); release rolled back with a `reenrol` row open (the database walls stay; the old web code lacks rule 4, so revoke open `reenrol` rows on a rollback past B: RUNBOOK §63).

## Questions only the human can decide (work proceeds on the default)
1. May **Support** reset too? *Default: no.* With one active admin owner nobody else on the team is told; keep two.
2. A second admin's approval or a waiting time when the person is a shop **owner**? *Default: no;* can be added later without a data change.
3. Forgotten staff passwords: *default: its own P5-14 item before launch* (recorded in FOLLOWUPS), under rule 9.
4. Is the identity check acceptable to the client's team, who will do it? *Default: yes, as in rule 2.*
5. Are the caps in rule 7 right for launch? *Default: yes.*
