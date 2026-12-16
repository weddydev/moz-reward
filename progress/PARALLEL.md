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
| P5-07 | A | wip/P5-07 | 2026-12-14 22:46 | src/server/auth/ src/features/auth/ src/app/(public)/staff/ src/server/portal/ src/app/(admin)/ src/features/admin/audit/ src/server/services/audit*.ts src/server/jobs/audit-export* src/server/jobs/registry.ts src/server/repos/partitions.ts src/server/security/ src/server/env.ts src/server/boot.ts src/server/db/schema/ drizzle/ src/app/.well-known/ src/app/(public)/vulnerability-disclosure/ .github/workflows/scheduled.yml .github/workflows/codeql.yml Dockerfile scripts/ tests/integration/ tests/authz/ tests/e2e/passkey*.spec.ts docs/SECURITY.md docs/RUNBOOK.md docs/plans/p5-07.md (widened 14 Dec 23:21, step B files + step C:) docs/SECURITY_REPORT.md src/lib/bound-values* src/lib/request-id* src/lib/sentry-scrub* src/server/actionTemplate* src/server/env.test.ts src/server/log.ts src/server/db/seed.ts src/server/db/demo-seed.ts src/server/db/guards.test.ts src/server/jobs/connection* src/server/jobs/redact* src/server/observability/request-error.ts src/server/repos/moderation-report-guard.test.ts src/server/services/listing-reveal-route.ts infra/docker-compose.dev.yml scripts/services.ts src/server/jobs/handlers.ts src/server/jobs/scheduler* src/server/integrations/storage/ src/server/ops/alert-kinds.ts src/server/repos/audit-export* src/lib/audit-chain* infra/storage/ docs/COMPLIANCE.md (§2.6 line) .env.example infra/deploy/ (widened 15 Dec 09:22, step C + B finding fix:) src/server/ops/sweeps* src/server/services/retention-job.ts src/server/services/audit-export-job* infra/postgres/bootstrap.sql src/server/db/migrate.ts src/server/security/alert.ts scripts/release-db-check.ts tests/integration/audit-export.test.ts tests/integration/retention.test.ts (widened 15 Dec 09:59, red CI fix + B finding fix:) infra/backup/checks.sql src/server/repos/dsar.ts src/server/db/migrate-owner.test.ts (widened 15 Dec 12:03, step D1 files + D2:) src/server/authz/ src/lib/passkeys.ts src/lib/step-up-proof.ts src/lib/audit-catalog.ts src/server/emails/ src/server/jobs/passkey-email.ts src/server/testing/factories.ts tests/support/webauthn.ts src/features/admin/ src/features/staff/ src/features/customers/actions.ts src/features/customers/CustomerExport.tsx src/server/services/customer-export.ts (widened 15 Dec 12:18, D2:) src/app/(shop)/layout.tsx src/app/api/test/ src/features/customers/input.ts (widened 15 Dec 15:40, step E:) src/server/repos/admin-team.ts src/server/services/admin-team.ts src/server/services/break-glass-account.ts src/lib/break-glass.ts src/lib/totp-secret.ts tests/e2e/break-glass.spec.ts (widened 15 Dec 18:06, step E2 LOW-7:) src/server/services/account-recovery.ts src/server/ops/alert-kinds.ts (widened 15 Dec 22:07, step F1:) src/lib/security-txt* tests/e2e/vulnerability-disclosure.spec.ts tsconfig.json (locked) (widened 15 Dec 22:49, lane watcher: E2 evidence row 2.6-21 since 173b6076:) docs/COMPLIANCE_REPORT.md (rows 2.6-21 and P5-07's own; lane B's P5-02 rows untouched, second lander keeps both) (widened 15 Dec 22:53, step G1:) pnpm-workspace.yaml (widened 16 Dec 06:40, step I:) progress/TEMPORARY.md (widened 16 Dec, step J review LOW:) infra/host/moz-deploy |
| P5-08 | A | wip/P5-08 | 2026-12-16 03:08 | src/app/robots.ts src/app/sitemap.ts tests/perf/ next.config.ts(lock) src/components/ui/image* src/features/**/images drizzle/ src/server/db/schema/ docs/plans/p5-08.md tests/integration/caching-headers* tests/e2e/caching* src/app/robots.test.ts src/app/sitemap.test.ts (widened 16 Dec 03:27, step B:) src/lib/seo/ src/server/repos/sitemap.ts src/server/services/sitemap.ts tests/integration/sitemap* (widened 16 Dec 04:12, step G:) scripts/db-explain.ts scripts/db-explain-seed.ts scripts/lib/explain-report* package.json(script line; lock held under P5-07) scripts/release-db-check.ts(exports only; in P5-07 claim) (widened 16 Dec 04:35, steps E/E2:) src/components/ui/ShopImage.tsx src/components/ui/shop-image.test.tsx src/components/ui/cover-photo.test.tsx tests/e2e/images.spec.ts src/server/repos/shops.ts src/server/repos/wallet.ts src/features/wallet/view.ts src/lib/uploads.ts src/server/images/ src/components/motion/GildedGate.tsx (widened 16 Dec 04:57, E2:) src/server/jobs/images-pipeline.ts tests/integration/uploads.test.ts (widened 16 Dec 06:08, lane watcher:) src/lib/uploads-srcset.test.ts (widened 16 Dec 07:01, step H:) tests/e2e/celebrations.spec.ts (not src/features/{portal,install,pwa}/: lane B's P5-03) |
| P5-04 | B | wip/P5-04 | 2026-12-16 04:14 | twa/ src/app/.well-known/assetlinks.json/ src/lib/android-app* src/lib/install-prepaint.ts src/lib/head-script.test.ts src/features/install/store* src/server/env.ts src/server/env.test.ts scripts/twa* scripts/deploy-env* scripts/check-authz-coverage.ts scripts/infra-compose.test.ts infra/caddy/Caddyfile.staging infra/deploy/staging.env infra/deploy/production.env .env.example .gitignore docs/ARCHITECTURE.md docs/plans/p5-04.md tests/e2e/asset-links.spec.ts tests/e2e/install.spec.ts tests/integration/asset-links.test.ts tests/integration/caddy-mtls.test.ts (P5-A close flakes, wip/P5-A-offline-flake:) tests/e2e/requests.spec.ts tests/e2e/scan.spec.ts tests/e2e/shop-landing.spec.ts tests/integration/fraud-award-check.test.ts tests/support/explain.ts |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| package.json | A | P5-07 | 2026-12-15 10:09 |
| pnpm-lock.yaml | A | P5-07 | 2026-12-15 17:16 |
| tsconfig.json | A | P5-07 | 2026-12-15 22:04 |
| .github/workflows/codeql.yml | A | P5-07 | 2026-12-15 23:34 |
| .github/workflows/deploy.yml | A | P5-07 | 2026-12-15 23:34 |
| .github/workflows/scheduled.yml | A | P5-07 | 2026-12-15 23:34 |
| next.config.ts | A | P5-08 | 2026-12-16 03:11 |
