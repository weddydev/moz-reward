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

## Demo 4 — 10 Dec 2026 — Offers, reasons to come back, and reviews (Phase 3)
Staging link: https://staging.mozrewards.com (login details shared separately)

What's new:
- **Rate your visit, fairly.** After a visit a customer can give 1 to 5 stars. Every rating gets exactly the same two choices: "Post on Google" or "Send to the shop privately". Nobody is steered away from Google after a low score and nobody is rewarded for a review, as UK rules require.
- **Help writing a review.** "Help me write it" turns the phrases a customer picked into a short draft they can edit before posting. The app writes it itself; nothing is sent to an outside AI service.
- **The shop's feedback inbox.** Owners read every private note, reply to it, get an alert when a low rating comes in, and see a summary of their ratings.
- **Offers and the Daily Drop.** Owners make offers with a ready-made banner design, including the Daily Drop: one special offer a day. Customers browse offers, see the ones near them (by location, or by postcode if they'd rather not share it), save them and get a reminder.
- **Claiming an offer.** A customer claims an offer on their phone and shows it at the counter; staff confirm it, and it can't be used twice. Shops can also send private offers to chosen customers, and our team can remove any offer. Our team can also feature a shop at the top of the offers page for a set time, with a limited number of places.
- **Notifications.** An inbox in the app, plus phone notifications and email, with each customer choosing what they get. Marketing messages never go out at night (9pm to 8am UK time) and are capped, so nobody is flooded, even by several shops at once. Shops can send a short announcement to all their members a couple of times a week.
- **Happy hour.** Owners pick times when visits earn extra gold (1.5×, 2× or 3×). Customers see "Happy hour now" on their card, and staff see it when they approve a visit.
- **Suggestions inbox.** The app suggests who to treat: customers with a birthday coming up, and regulars who haven't been in for a while. The owner sends a treat or skips it; only what they send reaches the customer.
- **Refer a friend.** Customers share an invite link; when the friend makes their first visit, both get bonus gold.
- **Share cards and recaps.** Customers can share a picture card of a reward (to WhatsApp or anywhere else) and see a monthly recap of their visits. Owners get a weekly summary email, with a one-click way to stop it.

Try this (5-minute script):
1. As a customer on a phone, open a shop you belong to and rate your visit: try 1 star, then 5 stars, and see that the choices are exactly the same. Pick a few phrases, tap "Help me write it", then "Post on Google".
2. As the shop owner, create a Daily Drop with one of the banner designs and publish it. On the customer's phone, open Offers, choose "Near me", find the Drop and claim it. As staff, confirm the claim at the counter.
3. As the owner, switch on a happy hour. As staff, approve a customer's visit: the gold shown is multiplied.
4. As the owner, open the Suggestions inbox: send a birthday treat to one customer and skip a win-back for another. Only the birthday treat reaches a customer, in their inbox and as a notification on their phone (Android and iPhone).
5. As the customer, share a reward card to WhatsApp, then open the monthly recap on the Me page.

Known limitations (coming next):
- Phone notifications have been tested in a desktop browser, not yet on a real Android phone or on an iPhone with the app added to the Home Screen. We'll check both on real phones before the demo, and again before launch (Phase 5).
- Sharing to WhatsApp opens the phone's own share menu, so it can only be checked on a real phone; we'll do that before the demo.
- On the staging site, offer banners need the file storage that is being set up in Phase 4 (as with photo uploads in Demo 3). Until then a new offer with a banner can't be finished there and the offers page has few offers. The full build does it, and the rehearsal recordings show step 2 working.
- Emails go through our test mail setup for now; the live email service and its backup are switched on and checked before launch.
- Review help is switched on for the demo; on the live site it stays off until launch.
- Next: Phase 4 brings the marketplace (listings, with moderation and reporting), the "Stack the Gold" mini game with leaderboards, the fraud monitor and platform content settings.

Real-device checklist (human): Android phone ☐ iPhone Safari ☐ iPhone installed app ☐ Desktop ☐

_For the developer, not the client: rehearsal videos (177, iPhone 14 + desktop 1440, recorded on a local production build, indexed by script step in `demo4-index.md`) are on talha.syed's Mac under `.artifacts/P3-14/demo/Demo4/`; the real-device checks are H-72._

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

_For the developer, not the client: rehearsal videos (23, by script step, iPhone 14 + desktop 1440) were on Badshah's laptop in `.artifacts/P2-16/demo/Demo3/` (DECISIONS 9 Dec "P2-16 S"); H-84 watched by talha.syed 9 Dec. **Deleted 10 Dec** in a laptop disk clean-up (Claude's list wrongly included `.artifacts/P2-16`); to re-record, run the P2-16 step S journey videos on a production build of `785f6781` (same script)._
