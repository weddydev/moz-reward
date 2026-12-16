# P5-08 · Criteria and CARRIED walk (16 Dec 2026, lane A)

Walk of every acceptance criterion, edge case, incoming CARRIED row and `[P5-08]` FOLLOWUPS line of P5-08 (`docs/phases/P5.md`, plan `docs/plans/p5-08.md` §2) on `wip/P5-08` after its rebase onto P5-07 (`28c72be7`). **MET** = evidence from a committed test, this session's `pnpm gate:task`, or a run named below. Reports live in `.artifacts/` (git-ignored, per the brief's Verify).

| # | Criterion | Verdict | Evidence |
|---|---|---|---|
| 1 | `robots.txt` per environment | MET | `src/lib/seo/robots.test.ts`: "[P5-08] allows the public pages: /, /s/*, /offers, /join, /legal/* …", "[P5-08] disallows the app, the dashboard, admin, the API and the per-user pages", "[P5-08] every signed-in portal route is disallowed and every public one allowed (follows the route table)", "[P5-08] ${appEnv}: Disallow: / for every crawler, and no sitemap line" (staging, local, test) |
| 2 | `sitemap.xml` lists only public pages | MET | `src/lib/seo/sitemap.test.ts` "[P5-08] every URL is allowed by production robots.txt (no private page is ever listed)", "… leaves out draft policy pages", "… never exceeds the sitemap protocol's 50,000 URLs"; `tests/integration/sitemap.test.ts` "[P5-08] lists shops whose landing page shows; never pending, suspended or closed" |
| 3 | Lighthouse on every customer route + key dashboard routes; budgets, judgment band or human ceiling | MET | Step C full run (37 routes, LCP 1.68–1.97 s, CLS ≤ 0.038); step D1 trims (me 260.4 → 213.5 KB …); every route over the 15% band is at a ceiling the human accepted (DECISIONS "P5-08 initial JS ceilings raised", "P5-08 step D ceilings for the remaining routes"); Claude raised none. Re-measured after the P5-07 rebase (13 routes P5-07 reaches, on the rebased build with the on-demand passkey client): me-profile 218.7 → 213.6, me-privacy-delete 218.4 → 213.9, sign-in 179.2 → 174.5 KB; LCP ≤ 2.06 s, CLS 0.000; dashboard, dashboard-scan, dashboard-offers, dashboard-customers 0.1–0.5 KB over and `/me` at its own size: ceilings accepted by the human (DECISIONS "P5-08 ceilings after the P5-07 rebase"); six in-band routes accepted (DECISIONS "P5-08 judgment-zone routes") |
| 4 | Bundle analysis per route; every module > 20 KB gzip justified or removed | MET | `.artifacts/bundle/report.md` (37 routes, 0 unexplained): React DOM 62.4, `polyfill-nomodule` 38.5 (never downloaded by a supported browser), jsQR 44.8 (scan routes only); `scripts/lib/bundle-report.test.ts`; guard `src/lib/client-bundle.guard.test.ts` (zod and the passkey client stay out of customer and dashboard JS; after the rebase the passkey client loads on demand, DECISIONS "P5-08 rebase on P5-07"; passkey E2E `tests/e2e/passkeys.spec.ts` 3/3 on the production build) |
| 5 | Every `next/image` has explicit `sizes`; AVIF/WebP; cover ≤ 120 KB (audit list) | MET (one accepted overrun) | `src/components/ui/shop-image.test.tsx` (a cover without `sizes` is a type error; `sizes` rendered); `tests/e2e/images.spec.ts` "[P5-08] demo covers are served as AVIF or WebP, each ≤ 120 KB at every srcset width" (largest 32.9 KB AVIF), "[P5-08] an uploaded cover and logo are served at the size shown …"; `.artifacts/images/audit.md` (16 raw `<img>` sites with reasons). Uploaded covers: every width ≤ 120 KB on six detailed samples except the most detailed one's 1920 AVIF (167.7 KB), accepted (DECISIONS "P5-08 step E3 cover bytes", human delegated the call 16 Dec) |
| 6 | EXPLAIN (ANALYZE) top 20 on the launch-tier seed; no seq scan on a table > 10,000 rows; p95 each | MET | Step G (`pnpm db:explain`, `.artifacts/perf/explain-2026-12-15T22-25-38.md`): 200 shops, 50,000 members, 42,999 plans; no seq scan on a table over 10,000 rows; slowest p95 2.85 ms (session refresh); table in `docs/plans/p5-08.md` §9 "Step G"; `scripts/lib/explain-report.test.ts` |
| 7 | Caching headers | MET | `tests/e2e/caching-headers.spec.ts`: "[P5-08] every customer route, signed in, is private, no-store", "… every shop route …", "… every admin route …", "[P5-08] public pages are never storable by a shared cache", "[P5-08] hashed build output is immutable; unhashed files are re-checked" |
| 8 | Log accepted overruns; fix regressions | MET | DECISIONS P5-08 entries (steps B–H, ceilings, cover bytes, rebase); regressions fixed test-first: `/me` zod + passkey leak (D1), the passkey client after the P5-07 rebase (guard red first, then on-demand `auth-client-passkey` and `prove-with-passkey`) |

## Edge cases
| Edge case | Verdict | Evidence |
|---|---|---|
| A closed shop's page not in the sitemap | MET | `tests/integration/sitemap.test.ts` "[P5-08] lists shops whose landing page shows; never pending, suspended or closed" |
| `/s/*` with an unknown code: 404, not indexed | MET | `tests/e2e/caching-headers.spec.ts` "[P5-08] an unknown /s/<code> is a 404 that is not indexed and not stored" |
| A Lighthouse score that varies run to run | MET | median of 3 per route (spec); no ceiling changed by Claude |

## Incoming CARRIED rows
| Row | Verdict | Evidence |
|---|---|---|
| C-225 (P4-10 step G) | MET | (1) `PERF=1 FPS=1 pnpm e2e --grep "@perf\|@fps" --workers 1` on `12e258e0`: 45 passed, 30 skipped (WebKit/iPhone: Chromium-only throttling), 0 failed; (2) Lighthouse full run = step C; (3) mutation on the 10 P4 rules modules ran in P4-10 step E (`3dfa9d3e`, all ≥ 80%), no module or test under `src/lib/{fraud,game,moderation,marketplace}` changed since (plan §9 "Step H"). Close at landing |

## `[P5-08]` FOLLOWUPS lines
- Motion lines L74, L80, L85, L102: closed in step H on numbers.
- L146 initial-JS trims: closed; the human accepted ceilings for every route over the band (16 Dec), the trims stay optional → `[post-launch]`.
- L141 admin plans paging, L257 scheduled.yml builds: re-homed `[post-launch]` (DECISIONS step C).
- Settings photo preview raw `<img>` (E2 LOW): stays, fixed when that line is next touched (`[when touched]`).
- Listing/gallery photos at 1280 on detailed photos (E3): `[post-launch]`; not a cover, so outside criterion 5.
- `[PD-09]` convergence p95 33.3 ms on the full tier (KI-70): the 58 fps bound passed in every run; finding the slow-runner cause → `[P5-14]`.

## Not verified
- A real phone's srcset pick (KI-265: emulation can't show WebKit's density rule on a 430/440 px iPhone).
