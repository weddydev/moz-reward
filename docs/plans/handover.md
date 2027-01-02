# Handover to the client (S-05)

**State: draft, 2 Jan 2027. Nothing here is done yet.** The handover comes after the launch and its two weeks of S-04. The date is agreed with the client. On that day the emergency admin also moves (T-26).

Parts: [A. Accounts](#a-accounts-and-services) · [B. Passwords and keys](#b-passwords-and-keys) · [C. The day](#c-the-day-step-by-step) · [D. Running it afterwards](#d-running-it-afterwards) · [E. Gaps](#e-what-is-still-missing)

- **Operator:** the person the client names to run the app. **Developers:** the two of us. **RUNBOOK:** [`docs/RUNBOOK.md`](../RUNBOOK.md); § is its section number.
- This repository is public until the launch. No password, key, address of a person or server address is ever written here. They stand in the password manager.
- **"To confirm"** means: our documents don't say it. Look it up before the day; don't guess.

## A. Accounts and services

**Who owns it today.** Our documents say who set an account up, not always in whose name it is or whose card pays. The column says what is written down. The first step of the handover is to open each account and write the real owner into the private checklist (password manager).

Prices are from ARCHITECTURE §10, read on 16 Dec 2026. Check them again before telling the client a figure.

| Account | What it is for | Cost | Owner today | How it moves | Before | After | If it is forgotten |
|---|---|---|---|---|---|---|---|
| **Server** (Hostinger KVM 4, UK) | Runs production, staging, database and visitor statistics | £9.99 a month for the first 24 months, then £24.99 | Developers (set up by one of us); payer to confirm | Move the server to the client's Hostinger account, or change the login email and card. Which one Hostinger allows: to confirm | Fresh backup; renewal date written down | Client's card pays; panel login tried; our access removed | The bill isn't paid and everything stops. Backups are at Cloudflare, so §14 can rebuild it |
| **Cloudflare** (one account for several things) | DNS, protection, tunnel to the server, Turnstile (robot check), photo storage and backups (R2), `security@` mail forwarding, the login in front of the statistics page | Free. R2 is free up to 10 GB, then cents a month | Developers, one shared login | Make the client the top administrator, or change the login email. Then remove us (our general knowledge, not from our documents: check it in the account first) | Recovery codes saved by the client; a list of all DNS records exported | Site opens, a photo uploads, last night's backup is listed | Nobody can change DNS or reach the backups. The most important account after the server |
| **Domain** `mozrewards.com` | The address of everything | Yearly fee: to confirm | Registrar and holder: to confirm (its DNS is at Cloudflare) | At the registrar: transfer, or change holder and login | Auto-renewal on; expiry date written down | Holder's name is the client's | The domain runs out: app, email and website all stop |
| **GitHub** (repository, tests, releases, secrets) | The code, and the button that releases it | Free while public. Private needs GitHub Pro for our releases (§67); Pro's price: to confirm | One developer's account | Transfer the repository to the client's account | Client has an account with two-step and Pro. Whether the secrets in `staging` and `production` survive a transfer: to confirm, so the new values must be at hand | `gh secret list --env production` shows all names; one staging release is green; the old address in README and RUNBOOK is changed | No release and no rollback is possible |
| **Resend** (main email) | Sign-in links, password links, invoices | Free: 100 a day, 3,000 a month. Pro $20 a month | Developers | Invite the client as owner, then leave. To confirm in the account | Sending domain `mail.mozrewards.com` is verified | New key in use; one sign-in mail arrives | New customers can't sign in |
| **Backup email** (Brevo today, Mailjet planned: T-35) | Takes over when Resend fails or is full | Free: Brevo 300 a day, Mailjet 200 a day | Developers | Only the one in use on the day moves; close the other | T-35 finished | One mail sent through it arrives | Nobody notices until Resend fails |
| **Sentry** (error reports) | Tells us when the app breaks | Free: one user, 5,000 errors a month | One developer (the free plan has one user) | The free plan can't hold two people. So: the client opens a new one (case 1 below), or the login email is changed. To confirm | Personal data scrubbing is on in the new project; EU region | A test error arrives | Errors happen unseen |
| **UptimeRobot** | Calls and mails when the site is down | Free: 50 checks, every 5 minutes | Developers | Change the login email, or a new account with the same checks | List of the checks written down | Operator's phone gets a test alert | The site is down and nobody knows |
| **Google Cloud** | "Continue with Google" | Free | Developers | Add the client as owner of the project, then remove us. Keep the same project, so nothing changes for customers (our general knowledge, not from our documents: check it in the account first) | Logo and support email set (H-28b) | New client secret in use; a Google sign-in works | "Continue with Google" stops if the project is deleted |
| **Google Search Console** | Google finds the site | Free | One developer | Add the client as owner. The DNS record stays (our general knowledge, not from our documents: check it in the account first) | — | Client sees the site there | Little |
| **Google Play Console** | The Android app | One-time fee (paid or not: to confirm) | **The client, in their own name** (H-12): waiting for their answer | Nothing to move. We are invited as admins and removed at the end | App listed; upload key and its password in the client's password manager | Client can open the release page | No app update. A lost upload key can be replaced through Google |
| **Backups and their key** | Every night's copy of production, kept 35 days. Locked with a key that isn't on the server | In R2's price | Developers (shared password manager) | See part C, step 7 | Client's own copy of key and passphrase | Client restored a backup alone | **Without the key no backup can ever be opened** |
| **Old backup account** (Backblaze) | Not in use (T-1) | — | Developers | Not handed over. It is closed on 21 Jan | — | Gone from records and privacy policy | Old copies stay somewhere |
| **Password manager** | All passwords and keys | To confirm | Developers, shared | The client opens **their own**; entries are copied over, then ours are deleted | Client chose one, with two-step | Every row of part B is in it | The client depends on us for every key |
| **Alert mailbox** | Gets alerts and `security@` mail | Free | Developers, shared | A mailbox of the client's replaces it, in `ALERT_EMAILS` (both environments) and in Cloudflare's forwarding | The mailbox exists; at least two people read it | One test alert and one mail to `security@` arrive | Alerts and breach reports reach nobody |
| **Visitor statistics** (Umami) | Visits, only with the visitor's yes | Free, on our server | No outside account; its own login | New admin password; the client's address in Cloudflare's login for that page (our general knowledge, not from our documents: check it in the account first) | — | Client opens the page | Little |
| **Postcodes and maps** (postcodes.io, OpenStreetMap) | "Near me", the map in Settings and on `/join` | Free | No account, no key | Nothing to move | — | — | Nothing |
| **Renovate** (GitHub app) | Suggests updates of the parts we use | Free | Installed on the repository | The client installs it again after the transfer (our general knowledge, not from our documents: check it in the account first) | — | — | Updates are missed |
| **Marketing website** (`mozrewards.com`) | The client's own site, apart from the app | Part of the server's price | **It runs on the same server as the app**, as a project of its own with its own database and tunnel (since 24 Dec 2026); built by talha.syed. Who edits it: to confirm | With the server and Cloudflare. Its own logins (the page where texts are edited, its database) are handed over with it | Its DNS records are on the exported list; its nightly backup stays on this server only: a copy elsewhere is set up first | The website opens; its editor login works for the client | If the server moves or is rebuilt without it, the website is gone |

**Three cases that will come up**

1. **An account can't change owner.** The client opens a new one. We set it up beside the old one, put its key in, release, check. The old one stays untouched for 7 days. If nothing used it in that time, it is closed.
2. **The client has no second person.** Two owners are needed for the admin area (a lost password needs another owner) and two readers for alerts. The client names a second person before the day.
3. **The client names no operator.** talha.syed writes down that there is none and who runs releases from then on. The practice in step 9 is then recorded as "not done, and why". The accounts still move.

## B. Passwords and keys

**Rule: whatever one of us has seen is changed, not passed on.** The shared password manager counts as seen. So every row below is changed at the handover.

How each one is changed, and what it breaks, is in RUNBOOK §58. General order for a provider's key: **new key → into GitHub → release → check → only then delete the old one.** One key at a time. Staging first, then production. Never during another release or a backup.

| Order | What | How | What people notice |
|---|---|---|---|
| 1 | `CLOUDFLARE_ANALYTICS_TOKEN`, `UPTIMEROBOT_READONLY_KEY`, `SENTRY_DSN` | §58 | Nothing |
| 2 | `EMAIL_FALLBACK_API_KEY`, then `EMAIL_API_KEY` | §58. Send a mail through each before deleting the old key | Nothing |
| 3 | `GOOGLE_CLIENT_SECRET` | §58. Google allows two secrets side by side; delete the old one last | Nothing |
| 4 | `TURNSTILE_SECRET_KEY` (and `NEXT_PUBLIC_TURNSTILE_SITE_KEY` if the widget is new: both in one release) | §58 | Protected forms fail between the change and the release |
| 5 | Photos: `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_PRIVATE_ACCESS_KEY_ID`, `S3_PRIVATE_SECRET_ACCESS_KEY` | §58. Release before revoking | Nothing |
| 6 | Audit copies: `AUDIT_S3_ACCESS_KEY_ID`, `AUDIT_S3_SECRET_ACCESS_KEY` | §58, then §47's check | Nothing |
| 7 | Backups: `R2_BACKUP_ACCESS_KEY_ID`, `R2_BACKUP_SECRET_ACCESS_KEY`, and the separate read-only key for restores | §58. Make a backup by hand afterwards (§6) | Nothing |
| 8 | `CLOUDFLARE_TUNNEL_TOKEN` | §13 | The site is away until the tunnel is back: quiet hour |
| 9 | `HEALTH_TOKEN`, `UMAMI_APP_SECRET`, `DB_OWNER_PASSWORD` | §58, general steps | Nothing (the statistics page asks for a new sign-in) |
| 10 | Database and Redis passwords, and the database superuser's | §58, on the server | Short errors: quiet hour, both steps back to back |
| 11 | `MEMBER_QR_SIGNING_KEY` | §58 | Saved and printed member QR codes stop; the app makes a new one when it is online |
| 12 | `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` | §24 | Phones sign up for notifications again by themselves when the app is opened |
| 13 | `DATA_ENCRYPTION_KEY` | **Only by §18, never by simply replacing it.** The old key is kept until the last backup made with it is gone | Nothing |
| 14 | `BLIND_INDEX_KEY` | §62, production only, on **another day** than row 13. Staging's can't be changed yet; that is a follow-up | Search by phone misses people until the last command has run; old unsubscribe links stop |
| 15 | `AUTH_SECRET` | §58 | **Everybody is signed out.** Tell the shops the day before |
| 16 | Backup key pair (not a GitHub secret) | §58: a new pair made **by the client**. The old private key is kept 35 days | Nothing |
| 17 | Staging login (`BASIC_AUTH_PASSWORD`), demo accounts | §58, §16 | Whoever uses staging needs the new login |
| 18 | Play reviewers' code (`REVIEW_CODE_SHA256`) | §66 | Google's reviewers need the new code |
| 19 | `ALERT_EMAILS` | Set to the client's readers, release, test alert | Nothing |
| 20 | `DEPLOY_SSH_KEY` and our two keys on the server | §58. **Last of all**, and only when the operator's own key works | No release between the two halves of the change |
| 21 | Emergency admin account | §48: remove, create new with the client's mailbox | Nothing |

- **Not secret, only checked:** `GOOGLE_CLIENT_ID`, `S3_ENDPOINT`, the Android fingerprint.
- **Must be gone by then:** `B2_BACKUP_KEY`, `B2_BACKUP_KEY_ID` (T-1), `ACCESS_ALLOWLIST` (T-28). `DATA_ENCRYPTION_OLD_KEYS` exists only during row 13.
- **Android upload key:** a file and its password (`twa/README.md`). If one of us made it, ask Google Play for a new upload key after the client has made one.
- **Rows 1 to 7 and 9 can be done in the days before.** Rows 8, 10 and 15 need a quiet hour. Rows 13 and 14 need a day each.
- **After every row:** the app opens, one sign-in works, the System page shows nothing red. If not: stop, and use that section's way back.

## C. The day, step by step

Don't start a step before the one above has passed its check. Write the time beside each step.

| ☐ | # | Step | Who | Check |
|---|---|---|---|---|
| ☐ | 1 | No other release is running. Make a fresh backup (§6) | Developers | The new copy is listed |
| ☐ | 2 | Go through part A, account by account. The client signs in to each one alone | Client, a developer beside them | The client's name is on the account and their card pays |
| ☐ | 3 | An account that can't move: open the new one (case 1 in part A). Write down the date the old one closes, 7 days later | Client and developers | The app works with the new one |
| ☐ | 4 | Change the passwords and keys that are left in part B, in that order | Operator types, a developer reads along | After each one: site opens, sign-in works |
| ☐ | 5 | Every key is in the client's password manager, under the same name as in part B | Client | Count the names: none is missing |
| ☐ | 6 | Alerts go to the client: send a test alert; stop one test check in UptimeRobot | Operator | Mail arrived, phone rang, at two people |
| ☐ | 7 | **Backup key.** The client restores last night's backup on their own computer, with **their own** copy of the key (§6, "Prove a backup restores") | Client, alone | The last line says `backup:verify: PASS`. **Before that, ours is not deleted** |
| ☐ | 8 | The client makes their new backup key pair (part B, row 16). From the next night on, backups use it | Client and developers | The next night's backup opens with the new key |
| ☐ | 9 | The operator makes one release and one rollback with the RUNBOOK (§4, §5), on staging first. Nobody helps | Operator | Both are green. If they needed help: write down which, correct that step in the RUNBOOK, try that step again. That run doesn't count as "alone" |
| ☐ | 10 | The client has two admin owners in `/admin` → **Team**, each with a passkey | Client | Both can sign in |
| ☐ | 11 | The emergency admin moves (§48): remove the old one, create the new one with the client's mailbox, sign in once | Operator, a developer beside them | Sign-in works and its alert arrives at the client. T-26 is closed |
| ☐ | 12 | Our access ends: admin accounts, server keys, GitHub, Cloudflare and every account of part A | Client removes us | We try to sign in and are refused |
| ☐ | 13 | Our copies of the keys are deleted from our password manager and computers. Exception: the old backup key, and the old data key if row 13 was done less than 35 days ago. Delete those on the 36th day | Developers | Both say it in writing |
| ☐ | 14 | Reports are cleaned (no personal data, no server details), stored and linked (list in part E) | Developers | Every link opens |
| ☐ | 15 | The client signs the list | Client, talha.syed | Date and name on the private copy |

**After 7 days:** close the old accounts of step 3, if nothing used them. **After 35 days:** delete the last old backup key.

**If something stops working:** go back one step, not further. An old key that hasn't been deleted yet still works. So nothing old is deleted before its check has passed.

**Who helps afterwards?** Support after the handover is a separate agreement. To confirm with the client.

## D. Running it afterwards

Most things run by themselves. These are the things a person must look at.

**Every day (about 10 minutes)**

| What | Where |
|---|---|
| Read the alert mailbox. Every alert has a line that says what to do | RUNBOOK §1 |
| Overview: applications, reports, fraud flags, plans that end soon | ADMIN_GUIDE §3 |
| Reports about content: answer within 48 hours | RUNBOOK §41, §42 |
| Requests and complaints about personal data: look at the due date | RUNBOOK §28, §60 |
| High fraud flags: the same working day | RUNBOOK §38, §43 |

**Every week (about 20 minutes)**

| What | Where |
|---|---|
| System page: is anything amber or red? Is last night's backup there? | RUNBOOK §2 |
| Free limits: emails, errors, storage. From 70% on, decide: clean up or pay | RUNBOOK §11 |
| Error reports in Sentry: anything new? | RUNBOOK §1 |
| Weekly security scan: any finding goes to a developer | RUNBOOK §50 |
| Server restarts at 04:30 UK time on some nights. That is planned, 1 to 3 minutes | RUNBOOK §53 |

**Every month (about 1 hour)**

| What | Where |
|---|---|
| Prove that a backup can be restored | RUNBOOK §6 |
| Write down how long the site was up. Target: 99.5% | RUNBOOK §59 |
| Check who has access: **Team** in `/admin`, GitHub, Cloudflare, the server. Remove whoever left | ADMIN_GUIDE §7, RUNBOOK §58 |
| Look at the bills and the renewal dates | part A |

**Every year, or when it is due**

| What | Where |
|---|---|
| Renew the date in `security.txt`. Today's ends on 1 Dec 2027 | RUNBOOK §49 |
| Change keys; at once when somebody leaves | RUNBOOK §58 |
| New emergency admin account | RUNBOOK §48 |
| Server price rises after the first 24 months; domain renewal | part A |
| Shop invoices older than 6 years (first time in January 2034) | RUNBOOK §51 |

**When something goes wrong**

| What you see | Go to |
|---|---|
| You don't know where to start | RUNBOOK §61 |
| The site is bad since the last release | RUNBOOK §5 (rollback) |
| The site is gone | RUNBOOK §13, then §14 |
| Emails don't arrive | RUNBOOK §10 |
| Personal data may have been seen by a stranger | RUNBOOK §57, **at once**: 72 hours for the ICO, 6 hours for India |
| A key may have leaked | RUNBOOK §9 |

Some RUNBOOK sections need somebody who can work on a server. If the operator can't, the client needs a developer on call for those: §6, §7, §14, §18, §54, §58, §62.

## E. What is still missing

**Can be done ahead** marks what need not wait for the handover.

| # | What | Who | Ahead? |
|---|---|---|---|
| 1 | Operator named, and a second person for admin and alerts | talha.syed asks the client | yes, now |
| 2 | Real owner, payer and renewal date of every account in part A, written into the private checklist | Badshah | yes, now |
| 3 | Registrar and holder of the domain; who hosts the marketing website | Badshah looks it up, talha.syed asks the client | yes, now |
| 4 | The client opens: password manager, mailbox for alerts, GitHub (Pro), and accounts at Hostinger and Cloudflare if those are moved | talha.syed asks the client | yes, now |
| 5 | How a server moves at Hostinger; how ownership changes at Resend, Sentry, UptimeRobot and the backup email provider | Badshah, in each account's help pages | yes, now |
| 6 | Do GitHub's `staging` and `production` secrets survive a transfer? | Claude, in GitHub's documentation or with a throwaway repository | yes |
| 7 | Google Play account in the client's name (H-12) | talha.syed, client | yes, already asked |
| 8 | Support after the handover | talha.syed, client | yes |
| 9 | The operator practises a release and a rollback on staging once, with help | Operator, Badshah | yes, as soon as row 1 is known |
| 10 | The credentials checklist as a human task: parts B and C as rows in `progress/HUMAN_TASKS.md`. S-05 asks for it there | Claude | yes |
| 11 | Changing staging's `BLIND_INDEX_KEY` (§62 says it can't be done yet) | Claude | yes |
| 12 | Archive: release candidate (`progress/RELEASE_CANDIDATE.md`), compliance (`docs/COMPLIANCE_REPORT.md`), security (`docs/SECURITY_REPORT.md`), load test, rebuild and restore (H-156), penetration test if the client paid for one (H-24). Linked from PROGRESS | Claude | the reports that are final; the rest at the end |
| 13 | `code-reviewer` compares README, `.env.example`, RUNBOOK and both guides with production | Claude | at the end, on the launched version |
| 14 | The date of the handover | talha.syed, client | after the launch |
