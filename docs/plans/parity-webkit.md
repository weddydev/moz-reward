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

## Runs (spec-repeat on `wip/parity-webkit` `4e0ef9d2`, project `parity-webkit`, repeat 5, 8 Dec)

| Spec | Run | Result |
|---|---|---|
| static.spec.ts (grep "Wallet stack matches") | 48154223469 | 10/10 red: 0.055664 ×9, 0.056133 ×1 (limit 0.05) |
| frames.spec.ts:117 (grep "Shop page moves like") | 48154229510 | 5/5 red at 0 ms: 0.021040 ×4, 0.021200 ×1 (limit 0.02) |
| intro.spec.ts:99 (grep "intro's beats") | 48154235489 | 4 red, 1 green: 700 ms 0.0532 / 0.0563 / 0.0563; one 1150 ms 0.986 (limit 0.05) |

## Next

1. Wallet stack and shop 0 ms (1, 2): the evidence is in (diff maps: photos only, plus documented AA colours).
   Options for the human or the design owner, not a blind widening: (a) a WebKit allowance for the stack
   measured on CI (5.6% → e.g. 6%) and a `shop` WebKit allowance for 0 ms, each with a DECISIONS line citing
   this evidence; or (b) mask the photos in the static and 0 ms comparisons (they are images, not CSS) so the
   limits keep guarding layout and text; or (c) make `/dev/molten`'s greeting and count use the reference's
   colours (dev page only) so only the photos remain. (b) keeps the strictest check.
2. Intro (3): a probe on `wip/dbg-parity-intro` (no tolerance change): log on both pages, per stop, the canvas
   loop count, `t0`, each frame's `now` and `t`, and `W, H, cx, cy, dpr`; spec-repeat ×5.
3. fx (4): spec-repeat `fx.spec.ts` grep "Seal checkbox" ×10 on parity-webkit.
