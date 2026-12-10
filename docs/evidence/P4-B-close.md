# P4-B close — review and QA findings (11 Dec 2026, lane B autopilot)
## security-reviewer (P4-06) — PASS, 0 BLOCK/HIGH/MEDIUM
- LOW S1 game/page.tsx:27 test hook off in staging/prod only by reading env.ts → extract gameTestHookOn(appEnv) + unit test
- LOW S2 best.ts:6 localStorage key holds account UUID after sign-out → clear moz.game.best.* on sign-out or hash
- LOW S3 game/page.tsx:20 paused → 404 + wallet card hidden: no E2E → add one
- LOW S4 repos/game.ts:34 ordered by shops.name, shows tradingName → order by coalesce(trading_name, name)
## design-reviewer — PASS with fixes, 0 BLOCK/HIGH
- MED D1 game.css:60-77 game surface flat --surface-2 (v1 token) → --surface + --edge + --inner + --lift, GildedEdge on an outer wrapper (surface clips)
- MED D2 game.css:35-42,17-22 desktop: margin-top:auto leaves ~350px gap → md+: two columns (game area/static stack left, intro+lines+buttons right), keep thumb layout below md
- MED D3 stack.ts:28 perfectPx 3u = ±20ms base/±7ms max (< a frame) → time-based perfect = max(3, speedAt(score)*0.025) capped at w−minOverlap; shared land() keeps server replay in sync; tests + DECISIONS
- MED D4 stack.ts:33 minOverlap 3u = 1.9px sliver at 320 → raise to ~6–8u; tests + DECISIONS (check anti-cheat bounds/pace limits derived from geometry)
- MED D5 GamePage.tsx:423-460 game over appears in one frame → content rise 8px + fade (--dur-expressive, ease-out, 60ms stagger; RM from visible state), score count-up 650ms cubic-out (§7.4), one burst() on "A new best!"
- MED D6 evidence: re-shoot P4-07 game-reward-settings-1440 chromium after the scroll rise ends (identity transform), P4-06 wallet-game-card-1440 with mouse off the rail, mobile shots at 320x720
- LOW D7 stack.ts:37 RM fadeMs 160 > §7.2 150 → 150 (trivial: fold into batch)
- LOW D8 game.css:75-77 hand-rolled focus box-shadow → global :focus-visible ring
- LOW D9 GameCard.tsx:20-24,36 title wraps "Stack / the Gold" at desktop column → lg:w-16 ingot or nowrap; no gilded edge (§6.2 hero tile)
- LOW D10 copy.ts:18 "Reach 5 for +10 gold…" → "Stack 5 bars for +10 gold at X (once a day)"; game-over two colons → "Next game is for the board: today's bonus at X is already earned"
- LOW D11 320x640 game-over "See the leaderboard" link under the dock → pair with Share/Wallet or move up
- LOW D12 COMPLIANCE §5 Game Rules page not linked from /game or leaderboard → CARRIED row to P5 (link it from both) — C-310
- LOW D13 GameBoardView.tsx:122 rank 1–3 plain → small metal rank coin
## code-reviewer — APPROVE WITH FIXES, 0 BLOCK/HIGH
- MED C1 pending.ts:194, GamePage.tsx:183-195 kept score re-sent with no age limit → past PLAY.maxAgeMs answers expired + raises game_score_implausible (honest offline player flagged). Fix: keptAt in PendingSubmit; drop (don't send) bodies older than maxAgeMs − slack; game over after > 30 min wall time → "too long to count", don't send; GamePage unit test each
- MED C2 GamePage.tsx:279,:188 dropPending unconditional → late answer for game 1 deletes kept game 2. Fix: dropPending(storage,key,sessionId) compare-and-delete; pending.test case
- MED C3 services/game.ts:77-94 loadGameStart: 5 parallel reads + one game_board definer per joined shop (each own connection, 51 rows for a rank) → pool of 10 saturates at ~10 shops. Fix: one definer game_board_ranks(p_week) returning caller rank per joined shop (or sequential reads in one tx); integration case with several shops
- LOW C4 docs/phases/P4.md:151 stale "1 px (continues)" → reword to minOverlap (fold into batch: doc line)
- LOW C5 GamePage.tsx:462 Play again: no loading, start() guarded by state not ref → double tap spends two plays → inFlight ref + loading (fold into batch: same code as C1/C2)
- LOW C6 plausibility.ts:62-65 fast tapping child flagged → P4-08 note: lower severity for low-score too_fast/burst
- LOW C7 GamePage.tsx:231-235 server-refused reward starts silently → announce reason when it differs
- LOW C8 GameRewardCard.tsx:68-70 no focus to first invalid field (shared fix with sibling forms)
- LOW C9 startAfterPending re-sends an in-flight body → await the in-flight promise (fold into batch with C2)
## qa-engineer — no BLOCK/MAJOR
- MIN Q1 /game start 320/390 long shop name: "Play for <name>" wraps 4 lines, spills out of the pill → clamp/ellipsis or "Play" (batch)
- MIN Q2 picker chips (/game) + shop chips (/game/leaderboard): long name chip no max-width/ellipsis, cut mid-word; selected chip off screen at 320 → shared ChipGroup max-width + ellipsis (FOLLOWUPS: shared primitive)
- MIN Q3 start + game over at 320x640 and iPhone 14 390x664: lower controls under the fixed dock before scrolling → dock height as bottom padding/scroll-padding + occlusion check in the at-320 spec (batch; same as D11)
- MIN Q4 session expired mid-game → "We couldn't verify this score", kept score deleted, "Next game" line still shown → UNAUTHENTICATED answer: sign-in line, keep the score (batch; GamePage sendScore ~84)
- MIN Q5 game over focus falls to BODY → focus "Play again" (or the result heading) on game over (batch); Escape does nothing during play (note only)
## Batch plan (wip/P4-B-close)
- A logic: C1, C2, C3, C5, C9, Q4, D3, D4, D7, C4
- B visual: D1, D2, D5, D6 re-shoots, D9, D10, D11/Q3, Q1, Q5
- FOLLOWUPS: S1, S2, S3, S4, D8, D13, C6, C7, C8, Q2; CARRIED C-310 (D12) → P5 Game Rules link from /game + leaderboard
