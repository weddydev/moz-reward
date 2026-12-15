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
| P5-B close | B | wip/P5-B-close | 2026-12-14 07:31 | docs/evidence/P5-B-close.md tests/e2e/devices.spec.ts tests/e2e/wipe.spec.ts tests/e2e/celebrations.spec.ts src/content/legal/ src/app/(public)/legal/ (widened 14 Dec 13:40, review fix batch:) src/features/consent/CookieNotice.tsx src/features/consent/CookieNotice.test.tsx tests/e2e/cookie-notice.spec.ts src/features/reviews/review-incentive.test.ts src/lib/compliance/ docs/COMPLIANCE_REPORT.md src/features/game/GamePage.tsx src/features/game/game.css src/features/registration/JoinFields.tsx src/server/repos/applications.ts (widened 14 Dec 14:40, QA fixes:) src/app/(customer)/(pages)/game/leaderboard/page.tsx tests/e2e/legal-pages.spec.ts (widened 15 Dec 15:09, lane A's OK:) scripts/backup-verify.ts tests/e2e/me.spec.ts tests/integration/demo-seed.test.ts (widened 16:01, KI-368, test time limit only) |
| P5-07 | A | wip/P5-07 | 2026-12-14 22:46 | src/server/auth/ src/features/auth/ src/app/(public)/staff/ src/server/portal/ src/app/(admin)/ src/features/admin/audit/ src/server/services/audit*.ts src/server/jobs/audit-export* src/server/jobs/registry.ts src/server/repos/partitions.ts src/server/security/ src/server/env.ts src/server/boot.ts src/server/db/schema/ drizzle/ src/app/.well-known/ src/app/(public)/vulnerability-disclosure/ .github/workflows/scheduled.yml .github/workflows/codeql.yml Dockerfile scripts/ tests/integration/ tests/authz/ tests/e2e/passkey*.spec.ts docs/SECURITY.md docs/RUNBOOK.md docs/plans/p5-07.md (widened 14 Dec 23:21, step B files + step C:) docs/SECURITY_REPORT.md src/lib/bound-values* src/lib/request-id* src/lib/sentry-scrub* src/server/actionTemplate* src/server/env.test.ts src/server/log.ts src/server/db/seed.ts src/server/db/demo-seed.ts src/server/db/guards.test.ts src/server/jobs/connection* src/server/jobs/redact* src/server/observability/request-error.ts src/server/repos/moderation-report-guard.test.ts src/server/services/listing-reveal-route.ts infra/docker-compose.dev.yml scripts/services.ts src/server/jobs/handlers.ts src/server/jobs/scheduler* src/server/integrations/storage/ src/server/ops/alert-kinds.ts src/server/repos/audit-export* src/lib/audit-chain* infra/storage/ docs/COMPLIANCE.md (§2.6 line) .env.example infra/deploy/ (widened 15 Dec 09:22, step C + B finding fix:) src/server/ops/sweeps* src/server/services/retention-job.ts src/server/services/audit-export-job* infra/postgres/bootstrap.sql src/server/db/migrate.ts src/server/security/alert.ts scripts/release-db-check.ts tests/integration/audit-export.test.ts tests/integration/retention.test.ts (widened 15 Dec 09:59, red CI fix + B finding fix:) infra/backup/checks.sql src/server/repos/dsar.ts src/server/db/migrate-owner.test.ts (widened 15 Dec 12:03, step D1 files + D2:) src/server/authz/ src/lib/passkeys.ts src/lib/step-up-proof.ts src/lib/audit-catalog.ts src/server/emails/ src/server/jobs/passkey-email.ts src/server/testing/factories.ts tests/support/webauthn.ts src/features/admin/ src/features/staff/ src/features/customers/actions.ts src/features/customers/CustomerExport.tsx src/server/services/customer-export.ts (widened 15 Dec 12:18, D2:) src/app/(shop)/layout.tsx src/app/api/test/ src/features/customers/input.ts (widened 15 Dec 15:40, step E:) src/server/repos/admin-team.ts src/server/services/admin-team.ts src/server/services/break-glass-account.ts src/lib/break-glass.ts src/lib/totp-secret.ts tests/e2e/break-glass.spec.ts |
| P5-02 | B | wip/P5-02 | 2026-12-15 17:15 | public/sw.js public/icons/ public/screenshots/ src/app/manifest.ts src/app/(public)/offline/ src/features/pwa/ src/features/member-card/ src/features/wallet/ src/features/auth/CustomerSignInForm.tsx src/features/auth/SignOutButton.tsx src/features/auth/session-actions.ts src/features/auth/clear-device.ts src/features/notifications/push-client.ts src/features/notifications/PushDeviceCard.tsx src/features/notifications/PushRebind.tsx src/lib/push-support.ts src/lib/install-mode.ts tests/e2e/pwa.spec.ts tests/e2e/member-card.spec.ts docs/plans/p5-02.md (widened 15 Dec 17:25, step A + B files:) src/lib/webview* src/lib/update-hold* src/lib/use-update-hold.ts src/app/(public)/sign-in/page.tsx src/app/api/me/wallet-snapshot/ src/server/services/wallet-snapshot* src/features/rewards/use-code-flow.ts src/features/celebrations/CelebrationHost.tsx src/features/requests/ApproveForm.tsx src/features/scan/MemberScanner.tsx src/features/shop/RequestPoints.tsx src/features/portal/PortalShell.tsx src/app/apple-icon.png infra/caddy/Caddyfile.staging scripts/infra-compose.test.ts |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| package.json | A | P5-07 | 2026-12-15 10:09 |
| pnpm-lock.yaml | A | P5-07 | 2026-12-15 17:16 |
