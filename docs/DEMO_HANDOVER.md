# Demo handover (DR-05, 21 Dec 2026)

Two parts: the message talha.syed sends to the client (with `docs/DEMO_SHOP_GUIDE.md` attached as a PDF or
pasted), and the steps a developer follows when a demo shop applies.

## 1. Message to the client

> Subject: Moz Rewards demo is ready for your shop owners
>
> Hi,
>
> The demo version of Moz Rewards is ready at **https://staging.mozrewards.com**. You can give it to the shop
> owners now.
>
> **For each shop owner:**
> 1. Send them this link to apply: **https://staging.mozrewards.com/join**, plus the attached shop guide.
> 2. Please tell them it's a demo: data may be reset before launch, there's no Play Store app yet, and the legal
>    texts are drafts waiting for the solicitor.
> 3. Let us know when someone has applied. We approve applications within a day, and the owner then gets an email
>    to set up their account.
> 4. Each shop prints its own QR code from its dashboard (**QR & NFC kit**) and puts it at the till. Customers scan
>    it with their phone camera to join. They don't need to download anything.
>
> **What the demo covers:** customers joining by QR, requesting points, staff approving them, rewards and redeem
> codes, offers, the customer wallet, and the Marketplace (its rules are drafts too).
>
> **Not in the demo:** the Android app on Google Play, game rewards, and real billing (shops aren't charged).
>
> If an owner hits a problem, please send us what they were doing, roughly when, and a screenshot if they have one.
>
> Thanks,
> badeshah

## 2. Approving a demo shop (developers)

1. Staging admin (passkey) → **Applications** → open the application → check the details look real (not spam).
2. Activate with these values (DR-02 item 5: the plan must not lapse or send reminders during the demo):
   - **Plan:** Monthly, **starts** today, **expires 31 Mar 2027** (reminders start 14 days before, after the demo).
     **Change the Expires box by hand:** it starts one month ahead, and leaving it gives a plan that ends a month
     from today (found 20 Dec with the test shop, which ended up on 20 Jan 2027). It can't be set to an exact date
     after activation: admin → Plans → **Renew** only adds whole months and sends another invoice email.
   - **Check after activating:** admin → Plans (or the owner's Settings → Plan) shows "ends on 31 Mar 2027".
   - **Payment:** amount **£0.01** (the form needs at least 1p), method **Other**, reference **Demo – no charge**,
     paid on today.
3. **Activate shop**. The owner gets "<shop> is approved: welcome to Moz Rewards" (invite link valid 7 days) and
   "Moz Rewards invoice <number>" (the guide tells them there's nothing to pay).
4. If the owner's invite expires: the application → **Re-send owner invite**.
5. Moderation: while the Marketplace is on, badeshah checks **/admin/moderation** daily (T-24).
