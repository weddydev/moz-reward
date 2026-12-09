# DEMO NOTES — for client demos

Written by `/demo` at the end of each phase. Plain, client-friendly language. Newest first.

```
## Demo N — <date> — <phase name>
Staging link: https://staging.<domain> (login details shared separately)
What's new:
- …
Try this (5-minute script):
1. …
Known limitations (coming next):
- …
Real-device checklist (human): Android phone ☐ iPhone Safari ☐ iPhone installed app ☐ Desktop ☐
```

---

## Demo 3 — 9 Dec 2026 — Running a shop, joining Moz Rewards, and the admin side (Phase 2)
Staging link: https://staging.mozrewards.com (login details shared separately)

What's new:
- **A café can join on its own.** The public "Join" page lets a shop apply from a phone in a couple of minutes: address with a map pin, the plan, and the terms. They get a confirmation email straight away.
- **We approve and switch shops on.** The admin team reviews each application, records the payment, and activates the shop. The owner gets an invite email and an invoice, and signs in with a password plus an authenticator app.
- **The shop owner sets everything up themselves:** opening hours, contact details, logo and photos, and their QR and NFC kit (printable poster and table tent).
- **Staff award points two ways:** approve customers' requests on the Requests page, or scan a customer's member QR with the phone camera. The same QR can't be used twice.
- **Owners see their customers and their numbers:** a searchable customer list with profiles (phone numbers stay hidden unless the owner allows a logged reveal), and Analytics for the last 7, 30 or 90 days.
- **Plans look after themselves.** Before a plan runs out the shop sees a reminder, then a short grace period, then a "restricted" mode where customers still get their points and rewards but the shop can't change settings until it renews.
- **The admin side:** view any shop exactly as its owner sees it (read-only, clearly marked), suspend or restore a shop, and a full audit log of every sensitive action, which can be filtered and exported.

Try this (5-minute script):
1. On a phone, open the Join page and apply as a new café. Note the confirmation screen.
2. As admin, open Applications, review the new café, record the payment and activate it. The owner invite and invoice are sent.
3. As the demo shop owner, open Settings and change the opening hours, then open QR & NFC kit and download the poster.
4. As staff, open Requests and approve a waiting request; then tap "Scan member QR" and scan a customer's member card.
5. As the owner, open Customers, search for a member and open their profile; then open Analytics and switch between 7, 30 and 90 days.
6. As admin, open Shops, pick a shop and choose "View as shop"; then open the Audit log and filter it.

Known limitations (coming next):
- On the staging site, photo uploads (logo, cover, gallery) and receipt PDFs are switched off until file storage is set up there (planned for Phase 4). They work in the full build and are shown in the rehearsal videos.
- Payments are recorded by our team (bank transfer, card, cash or other, taken outside the app); customers and shops don't pay online in the app.
- The legal pages and privacy documents are drafts until the solicitor has reviewed them (planned for Phase 4).
- Next: Phase 3 brings offers, announcements to members, feedback and reviews, push notifications and the monthly recap.

Real-device checklist (human): Android phone ☐ iPhone Safari ☐ iPhone installed app ☐ Desktop ☐

_For the developer, not the client: rehearsal videos (23, by script step, iPhone 14 + desktop 1440) are on Badshah's laptop in `.artifacts/P2-16/demo/Demo3/` (DECISIONS 9 Dec "P2-16 S"); H-84 watched by talha.syed 9 Dec._
