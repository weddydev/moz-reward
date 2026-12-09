# Parity on CI Linux WebKit: the four red checks (FOLLOWUPS "[P2 close] … [parity-webkit]")

Step 1 (8 Dec, lane B): make each one reproducible on CI alone and measure; no product, tolerance or reference
change. Rules: TESTING §7 and §10 (one spec at a time on `spec-repeat.yml`, fix attempts on `wip/dbg-*`).

## What the history says

- The last green WebKit parity run, scheduled 45042543781 (22 Nov), ran on `9ec3855b`. At that commit
  `wallet-stack` and `shop` were `status: "pending"` (PD-08 made them required on 23 Nov, `933e3396`), the intro
  parity spec didn't exist (PD-09, `e37678bf`, 24 Nov) and `fx.spec` was rewritten after it (C-92/C-93,
  `17e5be11`, 26 Nov). CI's per-push parity job runs `parity-chromium` only; `pnpm e2e:ci-webkit` never runs
  `tests/parity`. **So none of the four checks has ever passed on CI Linux WebKit.** Their limits come from
  laptop runs. The likeliest reading is "never calibrated on CI WebKit", not drift since 22 Nov.
- Same Playwright on both sides (1.65.0 in the lockfile on 22 Nov and now), so it's the same WebKit build. The
  runner's apt libraries (image decoding, fonts) are the only browser-side input that can have moved.
- Candidates named in the brief, checked against the parity pages:
  - `57821822` / `2ffdd09c` (happy-hour badge): `ShopCard` gained an optional `flag`; `/dev/molten`'s
    `PhoneSection` doesn't pass it, so the parity DOM is unchanged. **Excluded.**
  - `8994f33e` (C-106): changes only `startGate` and `runGateMorph` (the real gate). `/dev/molten`'s intro runs
    `playGateScene`, which is untouched. **Excluded for intro parity.**
  - `1b8f1329` (`holdNew`, 7 Dec): only `vault.spec` turns it on. **Excluded.**

## One hypothesis per spec (updated with the runs below)

1. **`static.spec.ts:83` wallet stack, 1440 + 390: 5.57% vs the WebKit allowance of 5%. Confirmed: photo
   rasterisation only, never calibrated on CI.** The 4.3% in the allowance (DECISIONS 23 Nov "PD-08 wipe parity"
   (6)) was measured on a laptop. Run 48154223469: 10/10 red, 0.055664 nine times and 0.056133 once (the
   reference shots are byte-identical across attempts; the app's vary by 0.05%). The diff map (computed from the
   run's ref/app pair) is red only inside the Camden and Brew & Bloom photos and the two photo logos; text, gold
   counts, the bar, the label and the rings are clean, and the darker Pedal photo is almost clean. So it is the
   allowance's own cause (WebKit's `<img>` `object-fit: cover` downsampling vs the reference's
   `background-size: cover`) on CI's Linux WebKit, ~1.3 points more than on the laptop. No commit since 22 Nov
   is involved (`2ffdd09c`'s `flag` isn't rendered on `/dev/molten`).
2. **`frames.spec.ts:117` shop at 0 ms: 2.10% vs 2% (WebKit gets the plain harness limit). Confirmed: the same
   photos, plus two deliberate AA colour changes.** Run 48154229510: 5/5 red, 0.021040 ×4, 0.021200 ×1. At 0 ms
   the frame is still the wallet screen. Split of the diff map (share of the frame's pixels): stack photos
   0.0189, greeting "Good evening" 0.0014 (the app's `.m-hi` is `--ink-2`, the reference's `.hi` `--ink-3`: AA at
   13 px, DECISIONS 22 Nov "PD-05 secondary text", in place since PD-08), the bell's count 0.0004 (obsidian, not
   the reference's white: `d687c1b9`, 6 Dec, P3-C close Q2, AA), the dock's Scan icon 0.0003. The photos alone
   (0.0189) are under 2%; the documented AA departures tip it over. Suspect commit for the "drift" part:
   `d687c1b9` (+0.04 pt); the rest has been there since 23 Nov.
3. **`intro.spec.ts:99` particles at 700 ms: not deterministic.** Run 48154235489: 4 of 5 red, 1 passed. 700 ms
   lit-cell diffs 0.0532, 0.0563, 0.0563; one attempt passed 700 ms and failed at 1150 ms with 0.986 (almost
   every lit cell different). Same seed and page clock on both pages should give the same number every time, so
   the first hypothesis (a fixed geometry difference: `runGateCanvas` reads `W`, `H` and the coin's `cx`, `cy`
   from layout) can only explain part of it. New hypothesis: something in the canvas's time base isn't on the
   page clock, or two loops draw one canvas (the on-load intro's loop not stopped before `replay`, on either
   page), so real time between the steps leaks in; the 0.986 at 1150 ms looks like one canvas cleared (or
   handed off) while the other still draws. Suspect commit: none since 22 Nov (`8994f33e` changes only
   `startGate`/`runGateMorph`; `/dev/molten` runs `playGateScene`); the spec has never been green on CI WebKit.
4. **`fx.spec.ts:167` seal checkbox burst 0, x 3.9 / y 3.6 px vs 2 (flaky; not re-run in step 1).** The
   burst's origin is read from the box while the checkbox's own press animation runs on the real timeline; a
   frame-starved Linux WebKit (KI-10) reads it at a different progress than the reference. Suspect: `17e5be11`
   (C-92, the burst-origin check, never run on CI WebKit). Check: repeat 10 and see whether the offset varies
   (KI-10) or is constant (a layout difference).

## Step 2 (8 Dec, lane B): intro and seal checkbox root causes, both fixed in the specs

CI 48153874919 (`4e0ef9d2`) green. Probes on the scratch branch `wip/dbg-parity-intro` (never lands).

**Intro (3): confirmed, two harness causes, neither in product or reference code.** Probe 48157903396 (log per
page: each canvas start with `t0`, `W × H`, `dpr`, every frame's `now`, the glow's `cx, cy`, IO deliveries,
clicks): geometry is identical on both pages (canvas 716 × 1040, W 358 × H 520, dpr 2, cx 179.00, cy 218.39), so
the first step-1 hypothesis (layout) is out. What differs:
- **Frame phase.** Both pages share the context's page clock (KI-47) and sat exactly 1000 ms apart (ref 3008,
  app 2008, every attempt). Playwright's faked rAF fires on each page's own 16 ms grid, and 1000 ≡ 8 (mod 16): the
  reference's frames came at t = 16k (+ 0…1), the app's at t = 16k + 8 (or the reverse with the trigger's own
  phase), so the trailed particles sat apart: 0.044, 0.0544, 0.0563 of lit cells at "700 ms". Padding the first
  page's clock by 8 ms before the second open didn't move the distance (48161278538 and chromium 48161288504:
  "page clocks a whole number of frames apart" got 8, every attempt), so the reference now has **its own
  context** (own clock), each clock is moved onto the frame grid before its trigger (`onFrameGrid`), and a guard
  checks both triggers sit on the same phase.
- **Late first play.** The stage's own first play starts from an IntersectionObserver; in 1 of 5 attempts the
  reference's came at 4408 (1400 ms of page time after the replay's click at 3008) and restarted its canvas with
  other particles: 0.987 at "1150 ms", and 0.969 / 0.049 on the 1150 / 1450 frames. The spec now waits (polled,
  15 s) for each page's first play before the replay (`playedOnce`: canvas sized for a run).
- Also: the stops ran each shared clock twice (KI-47), so "700 ms" was 1400 ms of page time (now - trigger = 1400
  in the probe). With one clock per context the stops are the times the spec names.
- Fix on the probe branch, 41860a77: parity-webkit 48164949156 **10/10** (both intro tests × 5; particles 0 and 0
  at 700 / 1150 ms, frames 0.0003–0.0007 at every stop, identical in all 5), parity-chromium 48164957047 6/6.
  Ported to `wip/parity-webkit` without the probe (see the runs below).

**Seal checkbox (4): KI-10, but not the press animation.** 48155903010 (`2f1ae392`, × 10): ticking 5/10 red,
burst 0 x off by 3.9, 3.6, 3.6, 3.9, 3.6 px (the x check fails first; y untested); unticking 10/10 green. Probe
48159588676 ended the box's own press animation before measuring: still 5/10 red, so the step-1 reading (box read
mid press) is **rejected** (the press is paused at 0 on both pages, scale .72, equal). Probe 48163117617 (scroll
and raw burst origins): no scroll moved (scrollY the same at trigger and read), but the burst started at one of two
places on either page, (55.68, 421.67) or (52.11, 385.08): 3.57 / 36.6 px apart, the box 27.3 px wide in the
first, 28 px in the second. That is the lab tile's scroll-driven `rise` (`translateY(36px) scale(.975)` → none on
a view timeline, both pages): `fire` pauses only document-timeline animations, and Linux WebKit moves a view
timeline only on its next rendering update (KI-10), which came after the trigger on one page and before it on the
other. Fix: after `capture` the spec waits (polled, 15 s) for the rise's own end state, an identity transform on
every element of the part's chain that a scroll-driven animation moves (`risen`), before recording and firing.
First cut compared with `none` and timed out on every part on both engines (48166821489, 48166827567): the risen
tile computes as `matrix(1, 0, 0, 1, 0, 0)` (local Chromium check), so the wait compares with the identity.

## Runs (spec-repeat, project `parity-webkit` unless named, 8 Dec)

| Spec | Run | Result |
|---|---|---|
| static.spec.ts (grep "Wallet stack matches") | 48154223469 | 10/10 red: 0.055664 ×9, 0.056133 ×1 (limit 0.05) |
| frames.spec.ts:117 (grep "Shop page moves like") | 48154229510 | 5/5 red at 0 ms: 0.021040 ×4, 0.021200 ×1 (limit 0.02) |
| intro.spec.ts:99 (grep "intro's beats") | 48154235489 | 4 red, 1 green: 700 ms 0.0532 / 0.0563 / 0.0563; one 1150 ms 0.986 (limit 0.05) |
| fx.spec.ts grep "Seal checkbox" × 10 (`2f1ae392`) | 48155903010 | ticking 5/10 red (x 3.9, 3.6, 3.6, 3.9, 3.6 px); unticking 10/10 |
| intro probe (dbg 5f49efaa) | 48157903396 | 5/5 red; frame phase 8 ms apart; one late first play (0.987) |
| fx probe, press ended first (dbg b0b03222) | 48159588676 | still 5/10 red: press-animation reading rejected |
| intro fix v1, 8 ms pad (dbg 18ef6d65) | 48161278538 / 48161288504 | webkit 10 red, chromium 6 red: clocks stay ≡ 8 apart |
| fx probe, scroll + raw origins (dbg 4de8e010) | 48163117617 | 4/10 red; origins (55.68, 421.67) vs (52.11, 385.08): pre-rise tile |
| intro fix v2, own context + frame grid (dbg 41860a77) | 48164949156 / 48164957047 | webkit 10/10, chromium 6/6; particles 0 |
| fx rise wait, `none` check (`30f43c8f`) | 48166821489 / 48166827567 | every part timed out in the wait (risen tile = identity matrix, not `none`) |
| **intro on `wip/parity-webkit` (`41962ace`)** | 48168331743 | **10/10** (both intro tests × 5) |
| **fx seal checkbox × 10 (`b3e5f0c8`)** | 48170720924 | **20/20** (ticking and unticking × 10) |
| **fx whole spec × 2, webkit / chromium (`b3e5f0c8`)** | 48170727817 / 48170735667 | **28/28** / **28/28** |

## Next

1. Wallet stack and shop 0 ms (1, 2): unchanged, the human's or design owner's decision (options a–c below, kept
   from step 1). (a) a WebKit allowance measured on CI with a DECISIONS line each; (b) mask the photos in the
   static and 0 ms comparisons; (c) the reference's colours for `/dev/molten`'s greeting and count (dev page only).
   (b) keeps the strictest check.
2. Intro (3) and seal checkbox (4): fixed in the specs (step 2); the final runs on `wip/parity-webkit` are in the
   table above (intro 10/10, seal checkbox 20/20, whole fx spec 28/28 on both engines). Then the branch's own
   green CI, and the FOLLOWUPS line can close for 3 and 4 once it lands; 1 and 2 stay open for the decision.

## Step 3 (9 Dec, lane B): wallet stack and shop 0 ms, the human's choice (a)

H-94 answered "a": allowances measured on CI with a DECISIONS line (DECISIONS 9 Dec "H-94"). `parity-parts.ts`:
`wallet-stack` WebKit 5% → **6%** (CI max 5.61%); `shop` gains a WebKit allowance of **2.4% in the frames check
only** (CI max 2.12% at 0 ms), so the static shop check on WebKit stays at 1%. A part's `tolerance` may be a list,
each allowance optionally limited to `static` or `frames` (`parityLimit(part, browser, harness, check)`,
`parityWhy` for the failure message; unit tests `[H-94]`). Proof: spec-repeat on `wip/parity-webkit-allow` for both
specs (runs below), then the next scheduled run's parity-webkit job.
