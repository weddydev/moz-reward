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
- **Extra check (step-up):** sensitive actions ask for a fresh code or your passkey even when you're signed in. Examples:
  activating or closing a shop, credit notes, erasing a customer, approving an account recovery, reversing an award,
  sending a broadcast, changing the admin team, and the audit log's CSV file.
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
is never the only protection. Each admin has exactly one role. On a page you can open, some buttons are
still for certain roles only; the sections below say which.

## 3. Daily routine

1. **Overview:** applications waiting, and the **Alerts** list: items waiting in moderation, appeals, data requests due
   within 7 days or overdue, account recoveries that need a second admin, plans that end in the next 14 days, fraud
   flags. You see the alerts for your own role.
2. **Customers → Data requests:** anything with a due date coming up (exports, deletions, complaints). The legal
   deadline is 30 days, so log an emailed request the day it arrives; complaints need a written acknowledgement within
   30 days, and a person in India gets the outcome within one month.
3. **Moderation:** reports are reviewed within 48 hours (RUNBOOK §41).
4. **Fraud monitor:** high-severity flags the same working day.

## 4. Applications and shops

- **Applications** (`/admin/applications`): each `/join` application with its details and notes. Check the
  business (Companies House number, Google listing, address). There is no separate approve step: you either activate the
  shop or reject the application.
  - **Activate shop** (owner and finance): once the payment is in, fill in the plan, its dates, the payment (amount,
    method, reference, date), the loyalty template and the NFC tag ID, then confirm (step-up). This creates the shop with
    its shop code and QR, and emails the owner an invite and the invoice. The company's **Invoice details** must be saved
    first (**Plans & payments**, owner only).
  - **Reject** (owner and support): write the reason for the applicant, because they get it by email.
  - **Re-send owner invite** (owner and support): on the same page, if the owner's link ran out. Problems: RUNBOOK §25.
- **Shops** (`/admin/shops`): search and filter; a shop's page shows its profile, plan, payments, team and stats.
  - **Suspend / restore** with a reason: a suspended shop's page says "<shop> is taking a break", nobody can join
    or earn there, and reward validity pauses (PRODUCT §15 matrix). The owner is told by email.
  - **Close shop** (admin owner only, step-up): can't be undone. Members are told and can redeem their rewards for 30 days,
    then the shop is archived. You type the shop code to confirm.
  - **Remove** a social link that shouldn't be on the shop's page. The shop isn't told, and its owner can add one again.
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
- **Plans & payments** (`/admin/plans`, owner and finance): record a renewal (each payment issues its own invoice),
  download invoices, and correct one with a credit note (step-up). An issued invoice never changes. Two cards only the
  owner can edit: **Invoice details** (company name, address, VAT), and **Prices outside the UK**, which `/join` shows to
  shops from those countries; without a price, the form says it is agreed with them before they pay. Invoices are kept for 6 years (RUNBOOK §26, §51).
- **QR & NFC** (`/admin/qr-nfc`): make a batch of tag IDs with a printable sheet, for one shop or many; mark tags shipped,
  then active. **Replacement requests** lists shops asking for a new tag: choose a spare tag, **Mark sent**, then **Mark
  replaced** (the old tag's link still opens the shop).
- **Featured slots** (`/admin/featured`, owner and finance): paid spots at the top of the Offers feed, always labelled
  "Featured"; up to 3 at a time in each country and one per shop. A slot runs from an hour up to 92 days, in UK time. Record
  its payment on the same page (once per slot).

## 5. Customers

- **Lookup** (`/admin/customers`): by name (2 letters or more), full email, mobile number or member ID. Every search is
  logged. Opening a customer's details is audited
  (admin reads of personal data are always on record). Look only when a task needs it.
- **Block account** if someone is abusing the service. Give a factual reason: the customer sees it if they ask for a copy
  of their data. They are signed out everywhere; their points and rewards are kept. **Unblock account** undoes it.
- **Who must be 18 or over:** anyone who joins a shop in **Saudi Arabia, India or Pakistan**, or joins with a mobile number
  from outside the UK. They give their birth month and year, which we don't keep. At UK shops with a UK number, customers
  confirm they are 13 or over. An existing customer who answers "under 18" can't answer again for 12 months. If they made a
  mistake, **Clear under-18 answer** on their page lets them answer again; it doesn't confirm their age.
- **Account recovery** (lost access to their email or Google account): the customer proves their member ID, the last
  shop they visited and their phone number. One admin opens the recovery; a **different** admin approves it. The new
  address must confirm too; the change then waits **72 hours**, and the old email gets a notice with a cancel link. If the final check fails, the
  developers get `recovery.failed` and you contact the customer.
- **Data requests** (`/admin/customers/requests`): exports and deletions with their due dates. Customers usually do
  this themselves in the app; you can open one on a customer's page. Support opens a deletion request; only an admin owner
  can **Erase now** (step-up, can't be undone). Export failures and refused deletions are
  emailed to the developers. Full procedure: RUNBOOK §28.
- **Complaints about data** (on the same page; customers send them from the app): click one to open it, send the written acknowledgement by email, then
  **Mark acknowledged**, investigate, reply (including that they may go to the ICO), then **Close complaint**. Neither step
  can be undone. Never copy the
  complaint text anywhere else. RUNBOOK §60.

## 6. Moderation, fraud and content

- **Moderation** (`/admin/moderation`, owner and moderator): marketplace listings, banners, reports, private offers
  flagged because they followed a customer's feedback too closely. **Queue** is what waits; **Appeals** is where a seller
  asks us to look again (within 30 days). Act with a reason: a seller is told and can appeal. If you made a decision,
  another moderator decides its appeal. Illegal content: take it down and keep the records (RUNBOOK §42).
- **Fraud monitor** (`/admin/fraud`): rule-based flags (unusually large awards, many awards to one customer, the
  same staff member and customer again and again, awards on the same device, many accounts on one device, game
  scores that can't be real, referrals that look wrong). Review each flag, then **Dismiss** it with a note, **Confirm, no
  action**, or act: **Reverse the award**, **Suspend the customer**, **Suspend the team member**, **Contact the shop**,
  **Void the game**. A moderator can dismiss or confirm; the other actions are for the owner and support. RUNBOOK §38, §43.
- **Content settings** (`/admin/content`, owner and moderator): marketplace categories, prohibited keywords and allowed
  phrases, review chips and banner texts. For the owner only: the Stack the Gold limits, the platform cap on a single award
  (step-up) and review help (how many drafts a customer can ask for a day). Changes are audited.
- **Google Play reviewers** (on the same page; only the owner can change it): lets Google's app reviewers sign in to one
  made-up test account. **Turn on** just before the app is sent to Google Play. It turns itself off after 14 days;
  **Renew for 14 days** if Google is still reviewing, and **Turn off** as soon as they have finished. "On, but closed" means
  nobody can sign in; the card says why.
- **Platform switches** (on the same page; the owner sets them, a moderator sees them): turn the **Market** or **game
  rewards** off, or pause **Stack the Gold** or **broadcasts**, for everyone at once. Each asks first and says what is
  lost: with game rewards off, bonuses still waiting are refused for good. A locked switch says why (the server's own
  setting, or a legal page that isn't live yet). RUNBOOK §39, §44, §45.
- **The Market today:** it is **off on the live site** and can't be turned on there until its legal pages are signed off.
  When it is on, it is for the **UK only**: a customer whose shops are all outside the UK sees "The Market is open in the UK
  only."
- **Never** create anything that gives a reward for a review or hides "Post on Google" for low stars: every star
  rating gets the same two choices (COMPLIANCE §1).

## 7. Admin owner only

- **Broadcasts** (`/admin/broadcasts`): a banner (shown for 1 to 14 days), an inbox message and a push to the team
  of every active shop (never email; shops in their 7 days of grace get it too).
  **Schedule** or **Send now** (step-up); each one alerts the developers (`broadcast.scheduled`) as a safety net. Cancel while it's
  ahead; emergency stop while sending (**Content settings → Platform switches → Pause broadcasts**; RUNBOOK §39).
- **Audit log** (`/admin/audit`): every admin, staff and security action, filterable by actor, action, entity and
  date; CSV export (step-up, up to 92 days). Who looked at a shop: RUNBOOK §30.
- **Team** (`/admin/team`): invite admins (the link works for 72 hours), set roles, see each person's two-step status, reset it
  for a lost phone, remove access the same day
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
