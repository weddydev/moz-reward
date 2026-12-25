# Phone walk on staging — step by step (H-114, DR-03)

**Who:** Badshah. **When:** after talha.syed (or Claude, in `progress/SIGNALS.md`) says **"DR-02 is on staging"**.
Not before: until then staging still asks for a login and some features are switched off.
**How (human talha.syed, 17 Dec 2026): two passes, both by Badshah.**
1. **Claude drives your Android phone over USB** (Part 0 setup, then Part C): your Claude session walks Part A and
   Part B on the phone's Chrome, takes a screenshot of every step and collects console errors.
2. **You walk it yourself** by hand, Part A and Part B, as written below (the camera scan, the email link, the
   install and how it feels are things only a person can judge).

**Time:** about 1 h 15 min in total, plus about 20 min once on a fresh laptop (Part 0 15 min once, Part C 15 min, Part A 25 min, Part B 20 min).
**Why:** on 21 Dec the client hands this demo to real shop owners. This walk proves that a customer can scan,
join, earn and redeem on a real phone, and that every page opens without an error.

The site: **https://staging.mozrewards.com**. It has no login of its own any more: anyone with the address can open it.

---

## What you need

| Thing | Why |
|---|---|
| An **Android phone** with Chrome | The customer. An **iPhone** with Safari too if you can borrow one (do Part A again on it). |
| Your **laptop** | The shop's staff. It shows the shop's QR and approves points. |
| An **email inbox you can open on the phone** (e.g. your Gmail) | You join as a brand-new customer, signed in by an email link. Use an address that has never been used on staging (a Gmail `+` address works: `yourname+walk1@gmail.com`). |
| The **demo staff login for Brew & Bloom Café** | Password manager entry **"Moz Rewards staging demo accounts"**, block **"Shop staff, Brew & Bloom Café"** (email, password, and the 6-digit code from your authenticator app). If you don't have that entry, ask talha.syed to share it. Never paste it into chat. |
| This page, plus a notes file | Fill in the table at the end as you go. |

**Before you start, write down the time** (IST): talha.syed reads the error log (Sentry) for exactly that window afterwards (H-129).

---

## Fresh laptop — light setup for this walk (about 20 minutes, once)

_Human, 18 Dec 2026: Badshah's old laptop no longer has the project. On the new one, set up **only** what this
walk needs. No Docker, no database, no `.env.local`, no staging login (staging is open since DR-02)._

1. **Install Claude Code** and sign in. Windows: do everything inside **WSL2** (`wsl --install` in an admin
   PowerShell, one restart, then open "Ubuntu"); if WSL2 isn't there yet, add about 20 minutes.
2. **Get the code:** `git clone https://github.com/weddydev/moz-reward.git ~/moz-reward` (Claude can do it for you;
   pushing needs `gh auth login` once, in your browser).
3. In `~/moz-reward`, start Claude and say: **"light setup for the DR-03 phone walk (DEMO_WALK_GUIDE Fresh laptop)"**.
   Claude does the rest: Node 24 + pnpm (`corepack enable`), `pnpm install --frozen-lockfile` (this also installs
   the git hooks), and `adb` (Mac: `brew install android-platform-tools`; WSL/Linux: `sudo apt install adb`; WSL
   also needs `usbipd-win`, Part 0).
4. That's all. Claude on this laptop **does no development** (DECISIONS 18 Dec): it only drives the phone (Part C)
   and posts its report as one row in `progress/SIGNALS.md` (a docs-only push, no gate needed).

## Part 0 — Connect the phone to Claude over USB (about 15 minutes, once)

**On the Android phone:**
1. **Settings → About phone →** tap **Build number** 7 times until it says "You are now a developer".
2. **Settings → System → Developer options →** switch on **USB debugging**.
3. Plug the phone into the laptop with a USB cable that carries data (not a charge-only cable).
4. The phone asks **"Allow USB debugging?"**: tick **Always allow from this computer**, tap **Allow**.

**On the laptop, in your Claude session:** say "connect my phone for the DR-03 walk". Claude does the rest itself
and asks you only for what needs your hands:
- Windows + WSL: Claude installs `usbipd-win` (`winget install usbipd`) and `adb` in WSL (`sudo apt install adb`);
  you approve the Windows admin prompt once (`usbipd bind`, typed in an admin PowerShell if Claude asks), then Claude
  attaches the phone to WSL (`usbipd attach --wsl --busid <id>`) each time you plug it in.
- `adb devices` must list the phone as `device` (not `unauthorized`: then tap **Allow** on the phone again).

## Part C — Claude walks it on your phone (about 15 minutes)

What Claude does (Claude: this is your brief):
- Drives the phone's own Chrome through `adb` (Playwright's Android support, or `adb forward tcp:9222
  localabstract:chrome_devtools_remote` + `connectOverCDP`); keeps the phone awake while it runs.
- Walks **A3 to A11** and **B1 to B8** on the phone: opens the shop's QR link directly (what the camera would open),
  one screenshot per step (saved in the session's scratch folder, never in the repo), console errors and failed
  requests collected per page, the start and end time noted for Sentry.
- **You do by hand when Claude asks:** sign the staff in on the laptop (A1; Claude never reads or types the demo
  logins: TEMPORARY T-23), and tap the sign-in link in your email on the phone (A4).
- **Rules (T-23):** only the demo shop (Brew & Bloom Café) and your own new test customer; never open or screenshot
  a real shop owner's shop or customers; never run `pnpm demo:credentials` for staging; don't reset demo data.
- Ends with a short report: each step OK or not, screenshots of anything wrong, console errors, times. Claude posts
  it as a Signals row to talha.syed in `progress/SIGNALS.md` (no screenshots in the repo).

Then do Part A and Part B yourself, by hand, below.

## Part A — The core journey (must pass)

Tick each step. If anything looks wrong (an error page, a spinner that never ends, a button that does nothing,
text cut off, a blank screen), **take a screenshot**, write the step number and time, and carry on if you can.

### A1. Staff signs in on the laptop (3 min)
1. On the laptop, open **https://staging.mozrewards.com/staff/sign-in**.
2. Type the staff **Email** and **Password**, press **Continue**.
3. It asks for a 6-digit code: type the current code from your authenticator app.
4. ✅ You see the shop dashboard (**Overview**) for **Brew & Bloom Café**.

### A2. Show the shop's QR (2 min)
1. In the dashboard menu, open **QR & NFC kit**.
2. ✅ The page shows the shop's QR code and a print file. Open the print file once: it should download or open
   as a printable page with the QR on it.
3. Leave the QR big on the laptop screen (or print it).

### A3. Scan the QR with the phone camera (2 min)
1. On the Android phone, open the normal **Camera** app (not Chrome) and point it at the QR.
2. Tap the link that pops up.
3. ✅ The shop page opens: **Brew & Bloom Café**, a short gold "gate" animation the first time, the address,
   opening hours, **Directions** and **Call**, and a **Collect points** button. No login box appears.
4. Note which browser it opened in (Chrome, or the camera's own in-app browser). Both must work.

### A4. Sign in as a new customer (4 min)
1. Tap **Collect points**.
2. It asks you to sign in: type your fresh email address, tap **Email me a sign-in link**.
3. ✅ You see **"Check your email"**.
4. Open the email **"Sign in to Moz Rewards"** on the phone and tap the link in it.
5. ✅ You are back on Brew & Bloom Café's page, signed in. If the link opened in a different browser from step A3,
   write that down; it must still work.

### A5. Join the shop (3 min)
1. The join sheet opens: **"A few details first. You only do this once."**
2. Fill in **Full name** and **UK mobile number** (any real-looking UK number like `07400 123456`).
3. Tick **I am 13 or over**. Leave **Get offers and news from Brew & Bloom Café** as you like.
4. Tap **Join Brew & Bloom Café**.
5. ✅ You see **"You're a member"** and a **Member ID** like `K7Q-42M`. Write the Member ID down.

### A6. The member card (2 min)
1. Tap the **Wallet** tab at the bottom.
2. ✅ The Wallet shows Brew & Bloom Café's card with 0 gold. Tap the card: the shop's own page opens.
3. Open **Me** (bottom tab): ✅ your member card with its QR code shows.

### A7. Request points (2 min)
1. On Brew & Bloom Café's page (Wallet → the card), tap **Request points**.
2. ✅ A message says **"Request sent. The shop will approve it shortly."** The button shows the request is waiting.

### A8. Staff approves on the laptop (3 min)
1. On the laptop dashboard, the menu shows **Requests (1 awaiting you)**. Open **Requests**.
2. Under the **Pending** tab, your request shows with your name. Tap **Approve**.
3. The **Process request** box opens. Type an **Amount spent (£)**, e.g. `25`. Items and Note are optional.
   Confirm it.
4. ✅ The request moves to **Approved today**.
5. ✅ On the phone, **without refreshing**, the gold on Brew & Bloom Café's card goes up (a short animation plays).

### A9. Get a reward ready (3 min)
1. On the phone's shop page, look at how much gold the next reward needs.
2. If no reward is ready yet, repeat A7 and A8 with bigger amounts (e.g. `40`) until it says a reward is ready.
3. ✅ A celebration plays and the reward shows as ready (in the shop's vault and on the Wallet).

### A10. Redeem the reward (4 min)
1. On the phone, open the ready reward and tap **Redeem**, then **Redeem** in the sheet that opens.
2. ✅ A 6-character **code** shows, with a 15-minute countdown and your **Member ID** above it.
3. On the laptop, open **Requests**. In the confirm box, choose **Reward**, type the **Member ID** and the
   **Customer's code** from the phone, tap **Confirm**.
4. ✅ The laptop says **"Redeemed: …"**.
5. ✅ On the phone, without refreshing, the sheet says **Redeemed**, and the reward leaves the list.
6. Try the same code again on the laptop: ✅ it says **"Already redeemed."**

### A11. Install the app on the phone (3 min)
1. On the phone, in Chrome, open https://staging.mozrewards.com/wallet.
2. Either Chrome offers **Install** / **Add to Home screen** itself, or open Chrome's **⋮** menu → **Install app**
   (or **Add to Home screen**).
3. ✅ A **Moz Rewards** icon appears on the home screen. Open it: it opens full screen (no address bar), still
   signed in, on the Wallet.
4. Inside the installed app, do A7 once more (Request points) and approve it on the laptop: ✅ it still works.

**On an iPhone (if you have one):** repeat A3–A10 in Safari. To install: Safari's **Share** button (behind
**•••** if you can't see it) → scroll down to **Add to Home Screen** → keep **Open as Web App** on if you see it →
**Add** (the app also shows a sheet **"Add Moz Rewards to your home screen"** with these steps).

---

## Part B — Every page opens (feature tour, about 20 min)

Stay signed in as your new customer on the phone. Open each page, wait for it to load, scroll to the bottom,
and tap one thing on it. ✅ = it loads with no error page and nothing looks broken. Note anything odd.

**Customer (phone), bottom tabs and their pages:**
| # | Page | What to try |
|---|---|---|
| B1 | **Wallet** | your shops, rewards ready |
| B2 | **Offers** | open one offer; save one, then open **Saved offers** |
| B3 | **Scan** | allow the camera; also tap **Enter a shop code** and type a wrong code: ✅ "We can't find that shop" |
| B4 | **Market** (the marketplace) | browse, open one listing, open **Sell an item** (you don't have to post), **My listings** |
| B5 | **Stack the Gold** (the game) and its **Leaderboard** | play one round |
| B6 | **Notifications** and **Notification settings** | change one setting and back |
| B7 | **Me**: **Profile**, **Security**, **Privacy** | open each; don't delete the account |
| B8 | **Help**, **Privacy**, **Terms** (links at the bottom of pages) | open each |

**Shop staff (laptop), the dashboard menu:**
| # | Page | What to try |
|---|---|---|
| B9 | **Overview** | the numbers and the latest requests |
| B10 | **Requests** (all tabs) | done in Part A |
| B11 | **Scan** | open it (the laptop camera may ask for permission) |
| B12 | **Customers** | find yourself, open your customer page |
| B13 | **Offers** and **New offer** | open the form; you don't have to publish |
| B14 | **Announcements**, **Suggestions**, **Feedback**, **Analytics** | open each |
| B15 | **Loyalty programme**, **QR & NFC kit**, **Staff**, **Settings** | open each (some are the owner's only: a "not for staff" message is fine, an error page is not) |

---

## When you are done

1. Write down the **end time** (IST).
2. Fill in the table below and send it to talha.syed (or add it as a row in `progress/SIGNALS.md` if you are in a
   Claude session). Screenshots go to talha.syed directly, not into the repo.
3. talha.syed reads Sentry for your time window (H-129), and Claude fixes anything that breaks scan, join, sign-in, earn, approve
   or redeem, or shows an error page (DR-04). You may be asked to repeat one step after a fix.

| Step | Phone (Android / iPhone) | OK? | What went wrong (and the time) |
|---|---|---|---|
| Start time | | | |
| A1 … A11 | | | |
| B1 … B15 | | | |
| End time | | | |

**Don't:** reset demo data, delete the Brew & Bloom Café shop, or change the shop's loyalty settings: the client's
shop owners use staging from 21 Dec.
