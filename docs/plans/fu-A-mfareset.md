# fu-A-mfareset: reset a shop owner's or staff member's two-step (P5-14; P5-13 B accuracy review MEDIUM 7)

**Today:** phone, passkeys and backup codes all lost = locked out for good. The password alone gives a session that can only enrol, enrolment needs an open invite (`inviteAllowsEnrolment`), and an active team member can't be invited.

**Option chosen: a small admin action that reuses the admin-team reset.** "Reset two-step" on `/admin/shops/[id]` → Team; the person gets a 24 h link on the existing invite page and enrols again. RUNBOOK gets the identity check.
- *Not RUNBOOK only:* it would mean hand-written SQL as `moz_worker` on the live database, with no step-up and an audit row only if someone remembers it, and still no way to enrol afterwards.
- *Not `admin_invites` rows for shop people:* each row carries an admin role; one bug there would make a shopkeeper an admin. The link is a `staff_invites` row of a new kind, `reenrol`.

## Rules
1. **Who:** admin **owner** only (as the admin-team reset; Support sees no button), MFA session, a fresh code or passkey step-up with its own purpose `staff-2fa-reset`, bound to shop + person. One person decides; every other admin owner is mailed. No second approver: unlike account recovery, the login email and the password don't change, so the reset alone lets nobody in.
2. **Identity check (RUNBOOK, worded for the person doing it):** "Never act on the call or email that asks. Ring back on the phone number in the shop's **application** (Applications → the shop), not one you are given and not only the number on the shop page. No application (a moved or demo shop)? The number the client already holds. Shop owner: ask for the owner's name, the address and the plan or last invoice. Staff member: ring the shop's **owner** the same way and ask them to confirm the person and the loss. No answer, a changed number or any doubt: don't reset; tell the other admin owner. Never ask for a password or a code." The dialog needs one choice, kept in the audit row: *Rang the owner back* / *Owner confirmed their staff member* / *Met in person*. No free text (no personal data in the audit).
3. **Reset, in one transaction:** authenticator secret and backup codes, all passkeys, trusted devices, all sessions (their customer session too), `two_factor_enabled` off, any earlier open `reenrol` link of that person revoked. **Not changed:** password, email, role, award limit, shop, customer data, sign-in lockout counters.
4. **Notices:** the person gets the link by email (token made at send time, never in the outbox); the shop's other active owners, at every shop the person is on, and the other admin owners get a notice without a link. **No delay:** the person is locked out already, and a hold helps only if a notice reaches someone the attacker doesn't control; the ring-back does that.
5. **Limits (fail closed):** 5 resets / hour / admin owner, 3 / 24 h / person (a lost or expired link = reset again; no separate re-send).
6. **Audit:** `staff.second_factor_reset` (shop, person, check chosen, revoked links, invite id; same transaction), then `staff.invite_sent_later`-style send row, `staff.second_factor_reenrolled` on finish. Refusals are audited with their reason.
7. **Enrolment gate:** a `reenrol` link works only for its target while active at that shop. An **active** team member may enrol only under a `reenrol` link, never under another shop's 7-day `join` invite (same idea as review L-1).

## Abuse cases
- **Social engineering:** the caller still needs the mailbox **and** the password; the ring-back stops someone who has both. Worst case from a fooled admin: the real owner is signed out until a new reset.
- **Admin owner account taken over:** the link goes only to the person's own address and is never shown or returned; damage is lock-outs, capped by rule 5 and mailed to the other owners. Support/finance/moderator takeover: no access.
- **Several shops:** two-step belongs to the person, so the dialog says "also signs them out of N other shops". Someone who is staff here but an **owner** elsewhere is refused here (`owner_elsewhere`): reset from the shop they own, with the owner's check.
- **Also an admin** (any `admin_members` row, active or not, break-glass included): refused; active admins use Admin → Team. **Yourself:** refused.
- **Shop owner abusing a link row:** a shop's owner sees it in the Staff page's invites and may revoke it; can't create or re-send one (guard).

## What the person does
Open the emailed link within 24 h → sign in with their password → connect the authenticator app → save the new backup codes → sign in again with password and code. Phone stolen, not just lost: change the email password first. **Password forgotten too: this doesn't help** (question 3).

## Changes
- **Migration: yes** (next free number, 0153 today; expand only): enum `staff_invite_kind` (`join` default, `reenrol`), `staff_invites.kind` + `target_user_id` + CHECK; `staff_invites_guard`: web may not insert a `reenrol`, and only the admin owner's mail job rotates its token (24 h, new narrow UPDATE policy); `staff_invite_preview` (drop + create, adds kind and target), `staff_invite_mark_credential` (`join` only), `staff_invite_mark_enrolled` and `staff_invite_accept` (from the 0086 body: a `reenrol` only marks itself accepted, no team change).
- **Grants: yes, no new role:** new definer `admin_reset_staff_second_factor(shop, user, invite id, token hash)` owned by the existing NOLOGIN `moz_admin_2fa_reset`, EXECUTE `moz_app` only; that role gains column grants + policies on `shop_staff`, `staff_invites`, `shops`, `data_requests`, `users`. Lock order: `invite_accept:` lock → team row → invites. **`infra/backup/checks.sql` must list the function, or backup verification fails.** **New setting: none. Host step: none.**
- **Code:** `schema/staff.ts`; `repos/{admin-shops,staff}.ts` (team rows gain user id, passkey flag); new `services/staff-second-factor.ts` and `jobs/staff-second-factor-mail.ts` + job registry/handlers; `auth/{invite-lookup,invite-enrolment,staff-invite,step-up}.ts`; `lib/{staff-invite,audit-catalog}.ts`; `features/admin/shops/` (actions, `ResetTwoStep.tsx`), the shop page; `features/staff/{InviteFlow,StaffBoard}.tsx`; email templates, registry, samples; `shop-move/plan.ts` (two new columns).
- **Docs:** RUNBOOK §63 (check, steps, "worked when"), SHOP_GUIDE §1, ADMIN_GUIDE, SECURITY §2 + §6 table, PRODUCT §16, DECISIONS.
- About 40 files, a third of them tests. `security-reviewer` checks this plan before the build and the diff after (it changes auth, though P5-14 isn't on the list).

## Acceptance criteria
1. An admin owner with a fresh step-up resets an active member; afterwards that account has 0 `two_factors`, `passkeys`, `trust-device-*` and `sessions` rows, and password, email, role and limits are byte-identical.
2. Before enrolling, the password gives no portal page (existing gate). With the link: enrol, then password + new code opens `/dashboard`; old codes, old backup codes and old passkeys are refused.
3. The link works once, for 24 h, for its target only; a second reset kills the first link. Neither the action's answer, the outbox, the audit nor the logs contains the token or the address.
4. Every other role, no step-up, a step-up for another person or shop, self, an admin, an owner elsewhere, a removed member: refused, nothing changed, reason audited.
5. All notices in rule 4 go out once each; the 6th reset in an hour and the 4th for one person in 24 h answer the rate-limit message; Redis down → 503.
6. Shop page shows "Reset two-step" to the admin owner only, at 320 and 1440, axe clean; SHOP_GUIDE §1 and RUNBOOK §63 match what the screens say.

**Edge cases:** member has only a passkey, or no factor left (allowed: that is the "new link" path); blocked, erased or deletion-pending account (refused); shop suspended (allowed) or closed (allowed for the 30 redeem-only days, so preview and accept skip `shop_closed` for `reenrol`; refused after); member removed or shop left before the link is used (link dead; a new `join` invite replaces the open row); two admins reset at once (one link survives); reset during an enrolment; mail fails (job retries, reset stands); release rolled back with a `reenrol` row open (the old code can't widen it: the walls are in the database).

**Tests (first):** *unit*: step-up target, invite rules by kind, dialog and InviteFlow words, done-path, templates, audit catalogue. *Integration* (new `staff-second-factor.test.ts`, plus `staff`, `rls`, `db-foundation`, `shop-move-import`): criteria 1–5, guard and definer refusals run as `moz_app`/`moz_auth`, races, accept changes no team row, erasure clears the row, `backup:verify` checks. *Cross-shop authz* (`admin-shops.authz`, `staff.authz`): full role matrix; a person of shop B under shop A's id → not found; shop owners and staff can't call the definer, insert, re-send or read another shop's row. *E2E* (`admin-shops.spec`): reset → mail → enrol → sign in, old code refused; Support sees no button; screenshots 320 and 1440.

## Questions only the human can decide (work proceeds on the default)
1. May **Support** reset too? *Default: no, admin owner only.* If there is one active admin owner, nobody else is alerted; keep two.
2. A second admin's approval or a waiting time when the person is a shop **owner**? *Default: no* (rules 1 and 4); it can be added later without a data change.
3. **Forgotten passwords:** staff and admins have no password reset at all (`/request-password-reset` is blocked, "comes with staff invites (P2)", and it never came). *Default: a separate P5-14 follow-up before launch, not part of this item;* one reset must not replace both password and two-step on a phone call.
4. Is the ring-back number and the three owner questions acceptable to the client's team, who will do it? *Default: yes, as in rule 2.*
