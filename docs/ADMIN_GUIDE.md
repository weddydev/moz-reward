# Moz Rewards: guide for the platform team (`/admin`)

For the people who run the platform day to day: approving shops, helping customers, moderating, finance and the
admin owners. Operations on the server (deploys, backups, incidents) are in `docs/RUNBOOK.md`; this guide points to
it where a task crosses over. Product rules: `docs/PRODUCT.md` §16; security rules: `docs/SECURITY.md`.

---

## 1. Signing in and staying safe

- **Where:** https://app.mozrewards.com/staff/sign-in (the same page as shop staff). Email, password, then the 6-digit
  code from your authenticator app. Admin sessions last at most 2 hours.
- **Admin owners must have a passkey.** Without one, every admin page sends you to **Two-step verification**
  (`/staff/security`) to add one first. Other admin roles may add a passkey too; it then works for sign-in and for
  the extra check before sensitive actions.
- **Extra check (step-up):** sensitive actions (activating a shop, credit notes, exports, audit CSV) ask for a fresh
  code or your passkey even when you're signed in.
- **Allowed networks (optional, off today):** the app can limit admin sign-in to the addresses in
  `ADMIN_IP_ALLOWLIST`, and each refusal is emailed to the developers (`auth.admin_ip_denied`). It is set on
  neither staging nor production yet (whether launch needs it is a FOLLOWUPS line for P5-14). Once it is on,
  ask a developer before working from a new place.
- **Forgotten your password?** The sign-in page can't send an admin a link. Ask another admin **owner** to send you one
  (**Team → Manage → Send password link**). It works once, for 30 minutes, signs you out everywhere, and you still need
  your code. Because of this, **keep at least two admin owners**.
- **Never** share an account, forward a sign-in link or put a code, password or a customer's details in chat or
  email. Everything you do in `/admin` is written to the audit log.
- **Break-glass:** one sealed owner account exists for when no admin owner can sign in. Its credentials are in the
  password manager and any use alerts both developers (RUNBOOK §48). Don't use it for normal work.

## 2. Roles: who can open what

| Page | Owner | Support | Moderator | Finance |
|---|---|---|---|---|
| Overview | ✓ | ✓ | ✓ | ✓ |
| Applications | ✓ | ✓ | | ✓ |
| Shops (incl. View as shop) | ✓ | ✓ | | |
| Plans & payments | ✓ | | | ✓ |
| QR & NFC | ✓ | ✓ | | |
| Customers, Data requests, Complaints | ✓ | ✓ | | |
| Moderation | ✓ | | ✓ | |
| Fraud monitor | ✓ | ✓ | ✓ | |
| Featured slots | ✓ | | | ✓ |
| Content settings | ✓ | | ✓ | |
| Broadcasts, Audit log, Team, System | ✓ | | | |

The server checks every page and action against your role (and the database checks again), so a hidden menu item
is never the only protection. Each admin has exactly one role.

## 3. Daily routine

1. **Overview:** applications waiting, open reports, fraud flags, plans about to expire.
2. **Customers → Data requests:** anything with a due date coming up (exports, deletions, complaints). The legal
   deadline is 30 days, so log an emailed request the day it arrives; complaints need a written acknowledgement within
   30 days, and a person in India gets the outcome within one month.
3. **Moderation:** reports are reviewed within 48 hours (RUNBOOK §41).
4. **Fraud monitor:** high-severity flags the same working day.

## 4. Applications and shops

- **Applications** (`/admin/applications`): each `/join` application with its details and notes. Check the
  business (Companies House number, Google listing, address), then **approve** or **reject** with a reason. To
  activate: record the payment (amount, method, reference, date), set the plan and dates, then **Activate**
  (step-up). Activation creates the shop, its shop code, QR and NFC tag ID, and emails the owner an invite and the
  invoice. Problems: RUNBOOK §25.
- **Shops** (`/admin/shops`): search and filter; a shop's page shows its profile, plan, payments, staff and stats.
  - **Suspend / restore** with a reason: a suspended shop's page says "<shop> is taking a break", nobody can join
    or earn there, and reward validity pauses (PRODUCT §15 matrix). The owner is told by email.
  - **View as shop:** opens the shop's dashboard read-only for 30 minutes, with a banner. It can't change
    anything, can't see invoices, plans or customer exports, and every page you open is recorded (RUNBOOK §30).
    Use it only to help the shop with a question.
  - **Reset two-step** (admin owner only, in the **Team** list): for a shop owner or staff member who lost their phone
    and their backup codes. **Check who they are first** and never act on the call or email that asks: the steps are in
    RUNBOOK §63. It signs them out everywhere and emails them a link that works for 24 hours; the Team list says whether
    it went out. **Ask first if they know their password.** If not, the password comes first, and the two-step reset 3 days
    after they have changed it. Support passes these requests to an admin owner.
  - **Send password link** (admin owner only, in the **Team** list): for someone who forgot their password and can't use
    **Forgotten your password?** on the sign-in page themselves. The same check of who they are comes first (RUNBOOK
    §64). The link goes to their own email only, works once, for 30 minutes, and never skips two-step.
- **Plans & payments** (`/admin/plans`, owner and finance): record payments, issue and re-issue invoices, credit
  notes (step-up). **Prices outside the UK** on the same page are what `/join` shows to shops from those countries; an
  empty one reads as "agreed before you pay". Invoices are kept for 6 years (RUNBOOK §26, §51).
- **QR & NFC** (`/admin/qr-nfc`): generate batches of shop codes and tag IDs with printable sheets; mark batches
  shipped; replace a tag (the old link redirects to the new tag).
- **Featured slots** (`/admin/featured`, owner and finance): paid spots at the top of the Offers feed; up to 3 at a
  time in each country and one per shop.

## 5. Customers

- **Lookup** (`/admin/customers`): by name, email, phone or member ID. Opening a customer's details is audited
  (admin reads of personal data are always on record). Look only when a task needs it.
- **Block** an account that is abusing the service (with a reason).
- **Account recovery** (lost access to their email or Google account): the customer proves their member ID, the last
  shop they visited and their phone number. One admin opens the recovery; a **different** admin approves it. The new
  address must confirm too; the change then waits **72 hours**, and the old email gets a notice with a cancel link. If the final check fails, the
  developers get `recovery.failed` and you contact the customer.
- **Data requests** (`/admin/customers/requests`): exports and deletions with their due dates. Customers usually do
  this themselves in the app; you can open one on a customer's page. Export failures and refused deletions are
  emailed to the developers. Full procedure: RUNBOOK §28.
- **Complaints about data** (on the same page): open one, send the written acknowledgement by email, mark it
  **Acknowledged**, investigate, reply (including that they may go to the ICO), mark it **Closed**. Never copy the
  complaint text anywhere else. RUNBOOK §60.

## 6. Moderation, fraud and content

- **Moderation** (`/admin/moderation`, owner and moderator): marketplace listings, banners, reports, private offers
  flagged because they followed a customer's feedback too closely. Act with a reason; the person is told and can
  appeal. Illegal content: take it down and keep the records (RUNBOOK §42).
- **Fraud monitor** (`/admin/fraud`): rule-based flags (unusually large awards, many awards to one customer, the
  same staff member and customer again and again, awards on the same device, many accounts on one device, game
  scores that can't be real). Review each flag, then dismiss it or act (reverse awards, block, talk to the shop).
  RUNBOOK §38, §43.
- **Content settings** (`/admin/content`, owner and moderator): marketplace categories, prohibited keywords, review
  chips, banner templates, game settings; the platform cap on a single award and review help (owner only). Changes
  are audited.
- **Platform switches** (on the same page; the owner sets them, a moderator sees them): turn the **Market** or **game
  rewards** off, or pause **Stack the Gold** or **broadcasts**, for everyone at once. Each asks first and says what is
  lost: with game rewards off, bonuses still waiting are refused for good. A locked switch says why (the server's own
  setting, or a legal page that isn't live yet). RUNBOOK §39, §44, §45.
- **Never** create anything that gives a reward for a review or hides "Post on Google" for low stars: every star
  rating gets the same two choices (COMPLIANCE §1).

## 7. Admin owner only

- **Broadcasts** (`/admin/broadcasts`): a banner, inbox message and push to the staff of every shop whose plan is
  active (never email).
  Schedule or "Send now"; each one alerts the developers (`broadcast.scheduled`) as a safety net. Cancel while it's
  ahead; emergency stop while sending (Content settings → Pause broadcasts; RUNBOOK §39).
- **Audit log** (`/admin/audit`): every admin, staff and security action, filterable by actor, action, entity and
  date; CSV export (step-up, up to 92 days). Who looked at a shop: RUNBOOK §30.
- **Team** (`/admin/team`): invite admins, set roles, see each person's two-step status, remove access the same day
  someone leaves. **Manage → Send password link** (admin owner only) is for another admin who forgot their password;
  after they have used it, their two-step can't be reset for 3 days. You get a notice when another admin's password was
  changed this way: if you didn't expect it, tell the developers at once.
- **System** (`/admin/system`): the health of the platform (queues, failed jobs, backups, disk, email and quota
  use, synthetic checks). Red items are explained in RUNBOOK §2.

## 8. When something goes wrong

- A shop or customer reports a problem you can't solve from `/admin`: pass it to the developers with what happened,
  when, and the shop or member ID (never a password or a full phone number).
- You think personal data may have been exposed, or an account was misused: tell the developers **at once**. The
  72-hour clock for telling the ICO starts when we know (RUNBOOK §57).
- Support is best effort in business hours by the two developers, with uptime alerts on both phones and no 24/7
  rota; support after launch is a separate agreement with the client.
