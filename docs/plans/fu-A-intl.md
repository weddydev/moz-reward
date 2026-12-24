# fu-A-intl: non-UK shops' dates and texts, two small display fixes

Lane A, from `progress/FOLLOWUPS.md` (DI-03 steps B, C, D; P5-10 design review). No migration, no new setting, no dependency, no
change to a business rule (T-31 stands). Logic: failing test first. All five lines still hold in the code on 24 Dec.

## Acceptance criteria
1. **Times on the shop's clock.** At a shop in SA, IN or PK these read on its own clock, through DI-03's helpers (`formatDate` and
   friends with a country, `shopDate`): inbox rows (heading, time, detail), notice and push texts (new rewards, gold expiring, redeem
   codes paused, happy hour's end), feedback (list, detail, Overview, the customer's own on the shop page), suggestions, staff invites,
   the loyalty settings' saved and "apply from" dates, the Customers list's "as of", the Wallet's recent activity.
   UK shops, and rows with no shop, read byte for byte as before.
   Unchanged on purpose: reward "valid until", the CSV export, the Overview chart's days, filters counted in UK days, calendar days
   without a time (plan end, closures, birthdays), a person's own account dates (devices, passkeys, data copy, recovery).
2. **Award cap card** (editable and read-only) says what the cap is at a shop in SAR, INR and PKR, from `CURRENCY_INFO.perPound`, held at
   the 10,000,000 minor units `award_cap()` holds it at. The rule itself isn't touched.
3. **Area errors** for a listing not priced in pounds never name a postcode district, NW1 or Camden; pounds keep today's words. The
   offers feed's near-me box tells someone whose device isn't on a UK clock that it takes a UK postcode; on a UK clock, today's words.
4. **Wallet card name**: from 768 px (the grid) up to two lines, then an ellipsis; phones keep the one-line strip of the stack.
5. **CRM profile**: visits but no amount recorded → "—" for total and average; amounts that were all reversed → £0.00 for both.

## Edge cases
- One inbox, shops in two zones: a row's heading and time come from the same clock, and each heading shows once, rows newest first
  under it. Near midnight in Riyadh is the next day there. A shop the customer can't read any more → UK.
- A cap whose equal passes 10,000,000 minor units shows the held amount. A seller switches currency with an area error on screen → it goes.
- A very long shop name, one with no spaces, with the happy-hour flag and gold count beside it, at 768, 1280 and 1440.
- No visits: total £0.00, average "—", as today.

## Tests
Unit: `notification-inbox`, `push-payload`, `feedback/inbox`, `suggestions/view`, `customers/view`, `wallet/view`, `award-cap`, `area`,
`listing`; components: inbox view, staff board, feedback list, own feedback, sell form, offers browser, award cap card. Integration: the
inbox of a member of a UK and a Riyadh shop; a push to a Riyadh shop's member; the CRM profile's amounts flag (none, some, all reversed).
E2E: the wallet card's name at 320, 390 and 1440.

## Verify
Screens at 320, 390 and 1440 (customer) and 320 and 1440 (dashboard, admin), `gate:task P5-14`, CI. Locks: `src/styles/molten.css`, and
the visual snapshots folder only if screen 3 or 16 changes.
