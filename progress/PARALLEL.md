# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: free
Main: green
Staging: open
Done: PX-01, PX-02, P3 brief, fix-parallel-slot, ci-webkit-5, weekly-unsubscribe, fu-B-p4idle, P4 brief, PX-03, fix-rate-google, fu-A-p410a, fix-qa-1212-storage, fu-A-p410b, fix-qa-1212-1, fix-qa-1212-2, fix-qa-1212-4, fix-qa-1212-3, fix-qa-1212-5, fu-B-steward, fix-seed-reset, fu-B-ki359, P5 brief, fu-B-pwa-staging, fu-B-idle4, fix-main-1213

## Lanes
| Lane | Developer | Match | IDs |
|---|---|---|---|
| A | talha.syed | talha | C-200–299, KI-200–299, H-60–79, H-100–119, T-20–29 |
| B | Badshah | badeshah | C-300–399, KI-300–399, H-80–99, H-120–139, T-30–39 |

## Queues
_In order (human-approved split, 3 Dec 2026; P4 split approved 10 Dec 2026, `docs/plans/p4-parallel.md`; P5 split 13 Dec 2026 on the human's word, `docs/plans/p5-parallel.md`, P5 may start before the P4 close). A lane takes its first unfinished item whose requirements are on main; else a later own item that is ready; else the other lane's last ready, unclaimed plain task (fallback). Closes, phase hardening, briefs and process items stay with their lane._

Lane A queue: PX-01, P2-10, PX-02, P2-B close, P2-14, P3 brief, P3-04, P3-05, P3-06, P3-B close, P3-01, P3-02, P3-03, P3-A close, P3-02b, P3-13, P3-10, P3-07, P3-08, P3-C close, P3-09, P3-11, P3-12, P3-D close, P3-14, P3 close, PX-03, P4 brief, P4-01, P4-03, P4-02, P4-04, P4-05, P4-A close, P4-10, P5 brief, P4 close, P5-07, P5-08, P5-12, P5-11, P5-13, P5-14, P5-D close, P5 close
Lane B queue: P2-12, P2-13, P2-15, P2-C close, P2-16, P2 close, P4-06, P4-07, P4-B close, P4-08, P4-09, P4-C close, P5-05, P5-06, P5-B close, P5-02, P5-01, P5-03, P5-04, P5-A close, P5-09, P5-10, P5-C close

## Claims
| Item | Lane | Branch | Since | Areas |
|---|---|---|---|---|
| P5-08 | A | wip/P5-08 | 2026-12-16 03:08 | src/app/robots.ts src/app/sitemap.ts tests/perf/ next.config.ts(lock) src/components/ui/image* src/features/**/images drizzle/ src/server/db/schema/ docs/plans/p5-08.md tests/integration/caching-headers* tests/e2e/caching* src/app/robots.test.ts src/app/sitemap.test.ts (widened 16 Dec 03:27, step B:) src/lib/seo/ src/server/repos/sitemap.ts src/server/services/sitemap.ts tests/integration/sitemap* (widened 16 Dec 04:12, step G:) scripts/db-explain.ts scripts/db-explain-seed.ts scripts/lib/explain-report* package.json(script line; lock held under P5-07) scripts/release-db-check.ts(exports only; in P5-07 claim) (widened 16 Dec 04:35, steps E/E2:) src/components/ui/ShopImage.tsx src/components/ui/shop-image.test.tsx src/components/ui/cover-photo.test.tsx tests/e2e/images.spec.ts src/server/repos/shops.ts src/server/repos/wallet.ts src/features/wallet/view.ts src/lib/uploads.ts src/server/images/ src/components/motion/GildedGate.tsx (widened 16 Dec 04:57, E2:) src/server/jobs/images-pipeline.ts tests/integration/uploads.test.ts (widened 16 Dec 06:08, lane watcher:) src/lib/uploads-srcset.test.ts (widened 16 Dec 07:01, step H:) tests/e2e/celebrations.spec.ts (widened 16 Dec 07:31, steps C/D:) scripts/bundle-report.ts scripts/lib/bundle-report* (widened 16 Dec 09:59, step D1:) scripts/lib/client-graph* src/lib/client-bundle.guard.test.ts src/lib/share-cards* src/lib/complaints* src/lib/offers/banner-spec* src/lib/auth-sign-out* src/features/share-cards/{deliver.ts,ShareCardButton.tsx} src/features/me/ComplaintForm.tsx src/features/offers/{editor-model.ts,BannerBuilder.tsx} src/features/auth/SignOutButton* (not src/features/{portal,install,pwa}/: lane B's P5-03) |
| P5-04 | B | wip/P5-04 | 2026-12-16 04:14 | twa/ src/app/.well-known/assetlinks.json/ src/lib/android-app* src/lib/install-prepaint.ts src/lib/head-script.test.ts src/features/install/store* src/server/env.ts src/server/env.test.ts scripts/twa* scripts/deploy-env* scripts/check-authz-coverage.ts scripts/infra-compose.test.ts infra/caddy/Caddyfile.staging infra/deploy/staging.env infra/deploy/production.env .env.example .gitignore docs/ARCHITECTURE.md docs/plans/p5-04.md tests/e2e/asset-links.spec.ts tests/e2e/install.spec.ts tests/integration/asset-links.test.ts tests/integration/caddy-mtls.test.ts (P5-A close flakes, wip/P5-A-offline-flake:) tests/e2e/requests.spec.ts tests/e2e/scan.spec.ts tests/e2e/shop-landing.spec.ts tests/integration/fraud-award-check.test.ts tests/support/explain.ts (P5-A review fixes, wip/P5-A-close:) src/content/legal/cookie-notice.ts src/features/me/ src/features/preferences/ src/app/(customer)/(pages)/me/privacy/ src/app/(public)/delete-account/ src/server/authz/ src/server/jobs/erasure* src/features/install/ src/server/repos/account-deletion.ts src/content/legal/site-legal.test.ts tests/e2e/me.spec.ts tests/integration/account-deletion.test.ts (CI setup fix, wip/ci-apt-vendor:) scripts/ci/playwright-install.sh scripts/ci/playwright-install.test.ts |
| P5-09 | B | wip/P5-09 | 2026-12-16 09:14 | docs/plans/p5-09.md tests/e2e/a11y src/components/ui/ src/features/ |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| package.json | A | P5-08 | 2026-12-16 11:23 |
| .github/workflows/ci.yml | B | P5-04 | 2026-12-16 12:01 |
