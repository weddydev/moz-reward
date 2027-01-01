# Follow-ups sorted into before and after launch (25 Dec 2026, lane A)

**A proposal: the after-launch part waits for talha.syed's yes** (CLAUDE.md §1 "Production first": "don't shift too much things after launch"). Nothing in `progress/FOLLOWUPS.md` has been moved or struck because of it.

Numbers are line numbers in `progress/FOLLOWUPS.md` at commit `533039a61` (`git show 533039a61:progress/FOLLOWUPS.md | sed -n '<n>p'`). S = up to an hour, M = a few hours. Counts: before 144, after 92, gone 122 (some lines are split across groups).

**Gone** needs care: 31 were checked in the code or records; the other 91 rest on the line's own "fixed" or "decided" note. Check a line before striking it.

Batches start with what production needs. Batch 1's biggest item (forgotten password) is built on `wip/fu-A-pwreset`; the front-server item of batch 2 (line 408) is built on `wip/fu-A-caddykeep`.

## BEFORE

### 1. Password reset and sign-in security (11 items: 9 S, 2 M)

`wip/fu-A-pwreset` holds most of 488: built, not on main yet.

- **488** Staff, owners and admins have no "forgot password"; built on a branch, must land · M
- **467** Decide whether admin pages are limited to known IP addresses; setting never reaches the servers · S
- **489** Removed team member can keep a password-only session after a two-step reset (needs human yes) · M
- **422** A sign-in settings mistake would refuse everyone without raising any alert · S
- **106** Re-sending an owner invite asks for no fresh two-step code · S
- **105** Decide: ask a two-step code before letting staff reveal customer phone numbers · S
- **182** Other admin owners get no alert when an owner is promoted, demoted or removed · S
- **394** Two passkeys could share one credential id: add the unique rule · S
- **395** Signing in with a code while an old session lingers may ask twice · S
- **109** Demo sign-in check skips some team accounts without two-step · S
- **444** Staging admin pages are open to the internet while staging has no login · S

### 2. Backups and deploys on the server (17 items: 13 S, 4 M)

Host work: inside a staging freeze, with the human. `wip/fu-A-caddykeep` is related to 408. 432 and 433 come first.

- **432** Backup log re-upload fix is built: switch on at the host, prove on R2 · M
- **433** Separate backup folder per database is built: switch on, prove on R2 · M
- **406b, 425b, 428b** Backup and worker-secret protections only take effect after `harden.sh` runs · S
- **404** Deploy job can read staging and production secrets together; human decides the fix · M
- **408** Every deploy restarts the front door, so visitors get errors for seconds · M
- **418** Restore test fails on a brand-new, quiet database, as production will be on day one · S
- **417a** A backup lock problem can go unreported; a wrong folder can pass the proof · S
- **417b** Runbook and security wording about backup checks is slightly wrong · S
- **20** Backup check has no download time or size limits · S
- **39a** Deploy can put an older version live after a CI re-run · S
- **39b** Rollback is not checked afterwards, and a second rollback flips back · S
- **39c** Health monitor stays silent if it can't read the backup switch · S
- **392** After a failed migration, database owner rights stay too wide until the next release · S
- **24** Deploy leaves the staging login file behind if a check fails · S
- **442** Staging checks still use the removed login; add a "not indexed" check · S
- **25** Weekly demo sign-in failure on staging reaches nobody · S
- **470** Release tag push has no CI check: decide before the release · S

### 3. Privacy: legal text, consent and how long we keep data (11 items: 9 S, 2 M)

504 needs H-117 (Cloudflare login); 405 waits for H-102b.

- **504a** Cloudflare analytics runs without consent; switch off (H-117), check staging and production · S
- **504b** Cookie Notice doesn't list Cloudflare's bot-check cookie · S
- **104** Closed staff invites keep the email address for ever · S
- **112** Finished upload records are kept for ever (human's yes asked already) · S
- **117** Deleted public photos can stay on the image network up to a year · M
- **285** Removed listing photo's time on the image network is unconfirmed (C-217) · S
- **469** Privacy Policy doesn't say the join form also shows OpenStreetMap · S
- **405** After closing Backblaze (H-102b), remove it from the code and Privacy Policy · M
- **373** Which Shop Terms version an applicant accepted is not shown or exported · S
- **102b** Customers list sends an internal user id to the shop's browser · S
- **34** Add a guard that every marketing consent matches the member's setting · S

### 4. Privacy and moderation: erasure, reports, appeals (6 items: 1 S, 5 M)

Mostly database rules; 370 needs the human's word.

- **391** Owner of a closed shop can't delete their own account · M
- **513** A report sent while an account is being erased keeps that person's id · M
- **322** Moderation records can be deleted while an appeal is open; clock starts too early · S
- **370** Shop replies to feedback could offer freebies; decide whether to flag them · M
- **347** Admins can't see or clear a shop's social links · M
- **326** Look-alike letters can still slip past the text moderation · M

### 5. Tests that block the P5-D close (11 items: 9 S, 2 M)

PD-09 first: it waits for Badshah (option A recommended in PROGRESS). 381 and 475 are one problem; so are 419 and 472.

- **381** Gate animation drops frames under a slow processor; Badshah picks the new limit · S
- **475** Same gate animation frame drop, repeated on CI · S
- **419** Gate animation "long task" test fails now and then on CI · M
- **472** Same gate animation test, earlier run · S
- **61** Gate animation timing test uses wall time; slow machines fail it · S
- **420** Wallet card stack test failed once on CI · S
- **479** 200-coin burst test failed once on CI · S
- **502** Account recovery tests failed under load, cause unknown · M
- **253** Admin overview picture test depends on which test ran first · S
- **515** Announcement test keeps running out of time in local checks · S
- **438** Request card once took over 15 seconds to appear, not looked into · S

### 6. Shop owner and team screens (14 items: 11 S, 3 M)

Dashboard, requests, customers, settings and the Market.

- **346** Settings: text typed before the page is ready can be lost · M
- **93** Owner approving a passed-on request may have to retype the staff's amount · S
- **86** Team members see Approve and Reject on their own request, which then fail · S
- **90** Reject looks like a plain link, not a button · S
- **135** Members may never hear a shop is closing if that admin lost their role · M
- **351** Some special letters turn a customer search into an error · S
- **102a** A bad page marker on the Customers list gives an error · S
- **110** Invite email says "You accepted" before they have; may not always be sent · S
- **51** Settings photo preview loads the largest file · S
- **506a** Export and plan emails show UK time to shops abroad · S
- **506b** Customers list shows £0.00 where the profile shows a dash · M
- **507** Market "Near me" and areas assume UK postcodes for everyone · S
- **487** Harmless price and size lists in listings are held for review · S
- **6b** Shop staff opening an admin sign-in link land on "No access" · S

### 7. Customer screens: join and shop page (12 items: 11 S, 1 M)

Mostly small text and layout fixes; one round of screenshots at 320, 390 and 1440 covers them.

- **37a** Join form: better phone keyboard, clearer date hints, locked after a refusal · S
- **37b** Join: Back closes the page and loses input; welcome card returns on refresh · M
- ~~**37c** Shop page heading breaks badly on the narrowest phones · S~~ done (P1-B close; checked 2 Jan)
- **80** A shop logo that fails to load shows a broken image · S
- **82** "Recent receipts" icon shows a dollar sign · S
- **349** Shop page promises a weekly game board even when the shop has none · S
- **91** Offline request card has no heading · S
- **92** Directions and Call buttons wrap unevenly on small phones · S
- **33** Shop page's tab title is just "Shop" · S
- **28** Shop landing on desktop: stretched cards and buttons · S
- **29** "Shop not found" page has no footer · S
- **372** Joining on a page opened before a deploy gives an unclear error · S

### 8. Customer screens: wallet, game, photos, updates (9 items: 8 S, 1 M)

446 also shows up as a failing Safari test.

- **446** "Update available" can stay hidden in a second Safari tab · M
- **8b, 14b** Next person on a shared phone inherits sound and motion choices · S
- **14a** A failed profile picture shows a broken icon · S
- **297** Game over picture doesn't match the score · S
- **298** "New best" sparks may stay on screen · S
- **77** Reward card may push the page down when it appears · S
- **46** Older iPhones flash a full ingot before it pours · S
- **64a** Fallback font looks wrongly bold; gold edge appears late on slow phones · S
- **250** Listing photos may be heavy on sharp phones: measure and shrink · S

### 9. Accessibility (10 items: 10 S)

Keyboard, screen readers, large text, contrast.

- **437** White text on red buttons is too faint (needs Badshah's yes) · S
- **485** At large text sizes both address fields read the same · S
- **421** Pressing Ctrl after a button goes can lose the keyboard place · S
- **99** Going back to the Wallet doesn't return to the card you opened · S
- **13a** Tabbing out of a pop-up leaves the page · S
- **14c** Closing a message by keyboard loses your place; some tabs can't be reached · S
- **15** The same message twice, or two errors, may not be read out · S
- **16** Repeated press isn't read again; pop-up ignores a late reduced-motion change · S
- **27** Today's opening hours are only bold, not announced · S
- **67a** Focus outline is faint on dark cards · S

### 10. Admin screens and shared page frame (10 items: 7 S, 3 M)

Needed for running the shops from day one.

- **307** Fraud: a "contact shop" message that fails shows no error or retry · M
- **124** Admin customer search misses accents ("Zoe" doesn't find "Zoë") · M
- **130** Owner invite past 50 sends says "on its way" but isn't · S
- **431b** 438 old failed jobs on staging hide new ones: clear them · S
- **374** Old "storage is not configured" Sentry issues: confirm the cause and resolve · S
- **11b** Safari's cancelled page loads fill Sentry with false errors · S
- **6a** "Go to my home page" can lead to another refusal · S
- **6c** A message shown while a dialog is open hides behind it · M
- **7a** Menu: switcher keeps no label when open; long menu shows no scroll hint · S
- **11c** "Not found" style messages sit at the top, not centred · S

### 11. Database and header safety (14 items: 13 S, 1 M)

One migration plus header rules. 399 restarts the staging database, so pair it with batch 2.

- **399** Worker can read more database statistics than it needs (two releases) · M
- **95** "Opening balance" entries are trusted anywhere in the points history · S
- **137** Credit notes don't check that the VAT amount matches the rate · S
- **107** Raw database helper answers about any shop's owners · S
- **183** Raw database helpers answer about admins without checking who asks · S
- **108** An invite link stays usable when the person is already in the team · S
- **146** Worker can read sign-in addresses it only needs to clear · S
- **147** No guard on which sessions the worker may delete · S
- **148** Data download holds a database lock while the file is read · S
- **40b** Shop logo and cover addresses aren't limited to our own image host · S
- **40c** Test that removed team members really are refused · S
- **88b** Check nobody but the job can run the "forfeit gold" function · S
- **5** Pages fetched in advance miss some security headers · S
- **398** Static files miss security headers; security scanner is out of date · S

### 12. Android app and Google Play (5 items: 4 S, 1 M)

Before the first signed build and upload. Needs H-125.

- **385** Android app: block device-transfer copies, open only our own address · S
- **386** Android build tools aren't pinned to exact versions · S
- **388** Signing check passes on an unsigned app; fix the steps · S
- **387** Store screenshots: cut heading, dark digits, one blank picture · M
- **464** "Get it on Google Play" link isn't set on the servers · S

### 13. Real phone and production launch checks (8 items: 7 S, 1 M)

Needs the human's phone, or production itself.

- **17** iPhone: pages load in properly; nothing sits under the notch · S
- **35** iPhone: join sheet stays at the bottom when the toolbar moves · S
- **100** iPhone screen reader says each new page's name once · S
- **382** Look at the notification icon on a real phone · S
- **476** Wallet with five shops: check speed on a mid-range phone · S
- **486** Sign-in and join on a phone with large text on · S
- **211** Weekly email's one-click unsubscribe works in Gmail (production, C-210) · S
- **214** Under heavy load the front door may mark the whole site down · M

### 14. Moved back from "after" by lane A (security, privacy, or a customer could meet it) (6)

- **436** Offline copy may not refresh if an update is ignored · S/M, size it when the batch starts
- **300** Repeat reveal may cost a slot after a cache loss · S/M, size it when the batch starts
- **397** Second wall on break-glass recovery · S/M, size it when the batch starts
- **492** Offline card may outlive a failed delete by a day · S/M, size it when the batch starts
- **494** Push on old password-only team sessions · S/M, size it when the batch starts
- **466** Staging key can't be swapped yet · S/M, size it when the batch starts

## AFTER

### Our own tests (22)

- **12** Loading marker missing on shared form parts · *only our page scanner uses it*
- **22** Same loading marker, second list · *test-only; no current failure*
- **21** Menu test flake from November · *not seen again*
- **23** Backup test leaves temp folders · *test machine only*
- **50** Gate test timing on the Windows laptop · *green on CI*
- **53** Burst test slow on the Windows laptop · *green elsewhere*
- **65** Safari frames in recorded test videos · *evidence note only*
- **72** Colour page tests close to their time limit · *developer page, never fails on CI*
- **75** One parity frame slightly over once · *passes alone; watch only*
- **78** "Leave on day 1" test failed once · *not seen in about 60 runs since*
- **103** Slow query test failed twice · *watch-only; passes alone*
- **190** Member card test fails in one local container · *CI passes*
- **230** Colour page picture test · *developer page; passes now*
- **241** Menu picture differs between Mac and Linux · *each is stable*
- **371** Blind spots in the static compliance tests · *none exists in the code today*
- **390** Wipe screenshots test slow on Windows · *laptop only*
- **427** Slider drag test fails under local load · *green on CI*
- **449** Two pictures lack review help and Google button · *covered by their own tests*
- **450** Admin picture hides the applications list · *picture test only*
- **510** Slider test with four workers on one laptop · *green on CI*
- **512** Two parity tests ran out of time once · *laptop only*
- **514** Slider picture test failed once under load · *our tile was right*

### Developer tools, CI and lint rules (21)

- **18** Extra check of the certificate's issuer · *availability only; full checking is on at Cloudflare*
- **19** Port check runs after the release · *settings are already checked before a release*
- **26** Extra limits on server services · *cosmetic while they control Docker*
- **39d** Image check misses a case and leaves a folder · *build tool only*
- **41** Push hook picks the wrong task ids · *our tooling; CI still runs*
- **54** Task file once restored itself · *never repeated; the gate notices*
- **62** Linux test browser pinned by tag · *developer laptops only*
- **68** Image scan runs only on main · *still scanned before every deploy*
- **69** Design reference counted as documents · *reference is frozen*
- **70** Unused settings in the nightly job · *no effect*
- **74** Push hook repeats a gate · *costs our time only*
- **96** Lint rule misses unusual spellings · *reviews and database rules still apply*
- **131** Overlap check gives false warnings · *our tooling*
- **133** Email lint rule covers two packages · *tidiness*
- **184** Test-only option not restricted · *tests are its only user*
- **212b, 366** Lint misses imports written as templates · *nobody writes them; guards remain*
- **217** Load test clean-up marker · *load tests run from one laptop*
- **249** Nightly run builds nine times · *speed of our tooling*
- **256** Second source for the test storage image · *line says only if the outage returns*
- **451** Wrong comment in the test settings · *comment only*

### Code tidiness (24)

- **6d** "No access" page loads the user twice · *no visible effect*
- **7b** Menu spacing off the scale; loose picture limits · *not visible*
- **8c** Sound reports "playing" when refused · *return value only*
- **11a** Developer page returns 200 for not found · *developer page*
- **13b** Pop-up repositioning, corner size, fade delay · *barely visible; works*
- **14d** Unused helper, duplicate constants, drag leftover · *not visible*
- **30** Gate frame size written twice · *no visible effect*
- **47** Load the pour animation later · *page is within its accepted size*
- **48** Gold badge borrows the happy-hour style · *naming only*
- **49** Reduced-motion ingot has no fade · *criterion is met*
- **55** Press effect on the main mouse button only · *normal behaviour*
- **56** Press point at the exact screen edge · *only at 0 pixels*
- **58** Small buttons on a developer page · *customers can't open it*
- **59** Page change covers sparks for a moment · *under half a second*
- **60** "Leave shop" is a quiet button · *intended; confirm step is red*
- **63** Animation engine split and notes · *file size and tests*
- **64b** Hard-coded colours and small style leftovers · *looks the same*
- **66b** Out-of-date comments · *comments only*
- **67b** Card lift jumps with reduced motion · *allowed by the design rules*
- **81** Name the gate's colours · *changes no pixels*
- **111** Unused invite constant · *not used*
- **129** Application id not lower-cased · *safe: finds no row*
- **367** Two demo ids look alike · *different tables*
- **501** Merge two copies of link reading · *tidiness; needs the reset branch first*

### Database and server, no visible effect (20)

- **79** Demo programmes credited to the wrong owner · *demo data only*
- **84** Admin "view as shop" member names · *must be built with an audit; no wrong data shown*
- **87** Phone's own tap time isn't bounded · *advisory only, never used for gold*
- **88a** Migration comment · *comment only*
- **89b** Heartbeat skipped if the audit write fails · *leads to an alarm, not silence*
- **118** Deleting a shop would leave its files · *no way to delete a shop exists*
- **115** Download addresses in odd spelling miss one header rule · *the download pages send the same headers themselves*
- **119** Missing headers on a blocked test address · *a 404 with no content*
- **134** Admin plan list paging; long invoice lists · *limits not reached for years*
- **245** Load test consents stay in the table · *nothing counts them*
- **282** Session helper can be called directly · *line says harmless: re-checks everything*
- **283** Session start uses the shop's stored status · *accepted in DECISIONS*
- **340** Fraud sweep runs many small queries · *only if load climbs*
- **345** Mark the social links rule as checked · *new rows are checked already*
- **352** Cap very long search terms · *already bounded*
- **363** Late write may count one extra failed attempt · *needs a cache stall at that moment*
- **396** Break-glass alert count may be low · *the alert itself is sent*
- **435** Four leftover private test images · *no personal data, never public*
- **474** Moving a second shop may refuse one person · *fails safe; runbook covers it*
- **495** Push check uses two landing requests · *well inside the limit*

### Accepted designs and larger ideas (6)

- **52** 50-card Wallet animates slowly · *no real wallet is near that size*
- **139** Optional page-size trims · *human accepted the sizes on 6 and 16 Dec*
- **448** Sign-in card without the shop's photo · *meets the design; an extra*
- **454** Two gold texts lose under 1.5 pixels · *same as the approved design*
- **456** Cloudflare check's extra Tab stops · *third party; we can't change it*
- **458** Admin postcode filter is UK only · *production is UK; demo shops are few*

## GONE

### Checked in the code or in the project records

- **8a** Sound ignores fake clicks · `src/lib/sound.ts:112` checks `isTrusted`
- **9** Delete backup key from the Windows laptop · H-26b closed 14 Dec (`HUMAN_TASKS_DONE.md:45`)
- **10** Slow security scan on Windows · `scripts/sast.ts:6` sends a tar stream, no bind mount
- **31** Validate two customer rules · `drizzle/0037_validate_checks.sql:10-11`
- **32** Export lists consents; unset marketing = no · `repos/dsar.ts` reads both; `repos/marketing.ts:27` needs `marketing_opt_in` true
- **36** Long shop name blocks joining · name limit 80 (`src/lib/registration-fields.ts:37`), join cap 200
- **37d** Member card shadow · `shadow-gold` no longer in `MemberIdCard.tsx`
- **39e** Deploy smoke didn't check the version; drill by age; image prune · `deploy.yml:326` reads `x-app-release`; the line says the other two are done
- **40a** Rename must clear the landing cache · `services/shop-landing.ts` says every writer clears it, a guard test enforces it
- **42** IngotPreview ticks · no `IngotPreview` left in `src`
- **43** Validate gold and phone rules · `drizzle/0037:9,12,13`
- **44** Shop name morph names · the old header names are gone (`shoplogo` not in `src`)
- **45** Tab order on native Windows WebKit · Windows laptop works in WSL2 (`TESTING.md:174`)
- **57** Ripple paints over button text · `molten.css:472-477` label has z-index 1
- **66a** Dead focus classes · no match in `src`
- **76** Landing over its size budget · ceilings accepted by the human (line 139 of fu.md)
- **85** Validate request rules · `drizzle/0037:14-20`
- **89a** Failed sweeps leave no audit row · `timedSweep` writes the counts with `incomplete: true`
- **101** Google sign-in "state mismatch" · `auth.ts:265` sends errors to `/sign-in`; `auth/logger.ts` logs a warning
- **102c** Form body read whole · `readForm` no longer in `src`
- **116** OpenStreetMap in the register · `PROCESSOR_REGISTER.md:39` names it (policy: line 469)
- **126** Validate outbox rule · `drizzle/0053_p2_09_billing.sql:138`
- **127** Tabs cut off at 320 · `Tabs.tsx:197-199` has edge fades
- **128** Step-up text says "Exporting" · `step-up-proof.ts:28` swaps in each action's own text
- **191** Mute test quarantined · no `fixme` left in `tests/e2e`
- **288** Reveal log lost with the listing · `drizzle/0126:33` drops the cascade; 0125 keeps it 12 months
- **306** Second connection at sign-in · `device-signal.ts:295` uses the same transaction
- **357** Devices test flake · fixed 15 Dec (`233dea3c4`, P5-B close)
- **383** P5-A close findings · P5-A closed 17 Dec (`PHASES.md:258`)
- **400** CI Chromium time limit · `ci.yml:128` now has three shards
- **498** Team push after the session limit · Badshah, 24 Dec: leave it (`AUTOPILOT_REPORT.md:85`)

### The line itself records the fix or the decision

Not re-checked in the code, except where it says "seen". Lines 406, 425 and 428 still need `harden.sh` (batch 2).

- **73** Hide "Post on Google" · "Closed P3-14 L (9 Dec):"
- **114** Reward picture (decided: keep logo) · "Re-decided P3-14 L (9 Dec):"
- **132** Plan job scope · "Fixed P3-14 L (9 Dec):"
- **136** Realtime hint targets · "Fixed P3-14 L (9 Dec):"
- **140** Demo offers · "Fixed P3-14 B2"
- **142** Offers, customer side · "P3 close (10 Dec): every part fixed or re-decided"
- **143** Offer thumbnail corners (decided: keep) · "Re-decided P3-14 (8 Dec):"
- **144** Offer banner rules · "fixed: 0117 answers only for offers the caller may read (matrix test vs RLS; one shared SQL function rejected "
- **149** Privacy line test · "Closed P3-14 L (9 Dec):"
- **150** AI provider test · "Closed P3-14 L (9 Dec):"
- **151** Review-help switch · "Fixed P3-14 L:"
- **152** Link filter · "Fixed P3-14 L:"
- **153** Feedback test · "Fixed P3-14 L:"
- **154** Phone filter removes times · "Fixed P3-14 L:"
- **155** Feedback paging · "Fixed P3-14 L:"
- **156** Feedback list dimming · "Fixed P3-14 L:"
- **157** Average rating text · "Fixed P3-14 L."
- **158** Reply filter text · "Fixed P3-14 L:"
- **159** Overview hover · "Fixed P3-14 L:"
- **160** Low-rating alert flood · "Fixed P3-14 (8 Dec, `wip/P3-14b`):"
- **161** Reply form in view-as · "Fixed P3-14 (8 Dec)."
- **162** Test alert job · "Fixed P3-14 (8 Dec, `wip/P3-14b`):"
- **163** Feedback link name · "Fixed P3-14 (8 Dec)"
- **164** Copied types · "Fixed P3-14 (8 Dec, `wip/P3-14b`):"
- **165** Reply to a member who left · "Fixed P3-14 (8 Dec, `wip/P3-14b`):"
- **166** CSS comment · "Fixed P3-14 (8 Dec)."
- **167** "phrases" wording · "Fixed P3-14 (8 Dec)."
- **168** Logo in review sheet (decided: no) · "Re-decided P3-14 L (9 Dec):"
- **169** Offline text after reconnect · "Fixed P3-14 (8 Dec)."
- **170** Note lost on expired session · "Fixed P3-14 (8 Dec, `wip/P3-14b`):"
- **171** No sending state · "Fixed P3-14 (8 Dec)."
- **172** Raw error text · "Fixed P3-14 (8 Dec)."
- **173** AI help limit · "Fixed P3-14 L (9 Dec):"
- **174** Small tap area (false alarm) · "Re-decided P3-14 L (9 Dec):"
- **175** Note label overlap · "Fixed P3-14 L (9 Dec):"
- **176** Note lost on refresh · "Fixed P3-14 L (9 Dec):"
- **177** Back leaves the review sheet · "Fixed P3-14 L (9 Dec):"
- **178** Database rights test · "Fixed P3-14 L:"
- **179** Reply race test · "Re-decided:"
- **188** Admin invite flake · "Fixed (re-checked P3-14 L, 9 Dec):"
- **189** Staff limit flake · "Fixed P3-14 L (9 Dec):"
- **192** Alert email test · "Fixed P3-14 L:"
- **193** Live request flake · "Fixed in the spec 5 Dec (KI-325):"
- **194** Push connections · "fixed: `pushAgent` per send sharing TLS sessions per origin (resumption tested on a local TLS server)."
- **195** Who used the offer notices · "Fixed P3-14 H"
- **196** Inbox repeats shop name · "Fixed P3-14 D2:"
- **199** Copied test helper · "Fixed P3-14 step E:"
- **200** Friend bonus line · "Fixed P3-14 D2:"
- **210** Unsubscribe link reuse · "Fixed 7 Dec (P3-14 step C1, `wip/P3-14`):"
- **212a** Scope import lint (`relativeScopePattern` seen in `eslint.config.mjs:235`) · "Closed P3-14 L (9 Dec):"
- **218** P3-D code review · "L1 fixed (`ownerShopNameSql`), L2 fixed (raw + decoded path); L3 and L4 are re-decisions for step H (DECISIONS"
- **219** P3-D security review · "L1 fixed (live owner re-checked after the KPI read, else skipped); L2 is a re-decision for step H (DECISIONS ""
- **221** P3-D QA · "Q3 fixed (SignInAgain in HappyHourEditor, ReferralSettings, InviteCard and every `useSettingsSave` card via `S"
- **222** Happy hour badge · "Built P3-14 D2:"
- **223** P3-D security re-review · "F-2 fixed (`ownerScopeForJob` throws in the web process)."
- **224** Vault parity flake · "Fixed in the harness 7 Dec (KI-225, `wip/P3-14`):"
- **225** P3-14 review A–C2 · "L1 fixed (bucket keyed per token `iat`; int `[P3-14] replays of a dead older token…`); L2 accepted (DECISIONS "
- **226** Scripts lint · "Fixed P3-14 L (9 Dec):"
- **227** P3-14 review C2–D2 · "Fixed P3-14 (8 Dec):"
- **232** Retention of notice slots · "Fixed P3-14 (8 Dec):"
- **234** Mutation false survivors (re-check note kept in KI-228) · "Re-decided P3-14 L (9 Dec):"
- **240** Happy hour flake · "Fixed 9 Dec (KI-322):"
- **242** Referral flake · "Fixed P3-14 (9 Dec, `wip/P3-14-req`):"
- **243** Tap lost before ready · "Fixed P3-14 (9 Dec, `wip/P3-14-ki321`):"
- **255** Wipe flake · "Proven:"
- **258** Review sheet flake · "Fixed P3-14 L (9 Dec):"
- **259** Requests flake · "Fixed P3-14 L (9 Dec, `2383a37c`):"
- **260** Vault perf (74 ms allowed by the human) · "Human, 10 Dec: option (b)"
- **261** Celebration perf (74 ms allowed by the human) · "Fixed 10 Dec (`wip/P3-close-sound` `7ec8e0ca`):"
- **262** Recovery flake (limiter cause, KI-324; newer sighting is line 502) · "root cause: KI-324 class; line 363 says KI-324 is fixed for the limiter"
- **263** Button roll flake · "Fixed P3-14 L (9 Dec, late):"
- **264** Gate WebKit trio (closed after a green full run) · "scheduled 5-project run green: closed unless it shows again"
- **265** P3-14 L review · "Fixed:"
- **280** Shops list click lost · "Fixed P3-14 (10 Dec, `wip/P3-14-L`):"
- **406a** Backup downgrade guard (code) · "Fixed (fu-A-p512host C, 23 Dec):"
- **425a** Backup account pin (code) · "Fixed (fu-A-p512host C, 23 Dec):"
- **428a** Worker holds the sign-in database login (code) · "Fixed (fu-A-p512host D, 23 Dec):"
- **429** Synthetic test wording · "Fixed (fu-A-p512host D, 23 Dec)."
- **430** Synthetic run settings · "Fixed (fu-A-p512host D, 23 Dec):"
- **431a** Unknown schedules after rollback · "First part fixed (fu-A-p512host G, 23 Dec):"
- **452** semver and minimatch (both overrides seen in `pnpm-workspace.yaml:21-23`) · "the ids were swapped: semver is GHSA-rfgr-cjwv-66j6 (moderate, fixed in 7.8.6), GHSA-3924-r96c-gp9w is minimat"
- **471** Names allowed in env files · "Done for caddy, cloudflared and umami (fu-A-p512host E, 23 Dec);"
- **473** Demo notice flake · "Fixed (23 Dec, `b4bdfea6` + `836ca208`):"
- **477** Page-size sweep in tests · "On main 24 Dec (`84224315`, CI 51412800102 green, no flaky test)."
- **478** Applications flake · "Fixed (`fu-B-ki112`, 23 Dec):"
- **483** Three iPhone test retries · "On main 24 Dec (`84224315`, CI 51412800102 green, no flaky test)."
- **484** Three test retries · "fixes on wip/fu-B-flakes2 and fu-B-p513low; PROGRESS says the latter landed 24 Dec"
- **490** Offer claims flake · "On main 24 Dec (`84224315`, CI 51412800102 green, no flaky test)."
- **503** Loops-sleep flake · "Fixed (lane B, `fu-B-flakes4`, 24 Dec):"
- **505** Slider and card flakes · "Fixed (`fu-B-flakes4`, 24 Dec, KI-394):"
- **511** Card sway flake · "Fixed (`fu-B-flakes5`, 24 Dec):"
