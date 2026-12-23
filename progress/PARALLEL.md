# PARALLEL — two developers at once (parallel mode)

_Rules: `docs/plans/parallel-mode.md`. Procedures: `.claude/commands/parallel.md`. Edited only through `pnpm parallel …` (each edit is one commit straight onto main; a rejected push means the other lane got there first). Read by `/resume`, `/checkpoint`, `clear:check`, the pre-push hook and the `merge-steward` agent._

Mode: parallel
Landing: fu-A-p514visual by talha.syed since 2026-12-23 14:03
Main: green
Staging: open
Done: PX-01, PX-02, P3 brief, fix-parallel-slot, ci-webkit-5, weekly-unsubscribe, fu-B-p4idle, P4 brief, PX-03, fix-rate-google, fu-A-p410a, fix-qa-1212-storage, fu-A-p410b, fix-qa-1212-1, fix-qa-1212-2, fix-qa-1212-4, fix-qa-1212-3, fix-qa-1212-5, fu-B-steward, fix-seed-reset, fu-B-ki359, P5 brief, fu-B-pwa-staging, fu-B-idle4, fix-main-1213, PX-04, fu-B-contrast, fix-osv-domutils, fu-A-c313, fu-A-c231, fu-A-p512k, fu-A-p511prep, fu-A-p514low, fu-A-p514low2, fu-A-p514db, fu-A-p514ui, fu-B-p601tool

## Lanes
| Lane | Developer | Match | IDs |
|---|---|---|---|
| A | talha.syed | talha | C-200–299, KI-200–299, H-60–79, H-100–119, T-20–29 |
| B | Badshah | badeshah | C-300–399, KI-300–399, H-80–99, H-120–139, T-30–39 |

## Queues
_In order (human-approved split, 3 Dec 2026; P4 split approved 10 Dec 2026, `docs/plans/p4-parallel.md`; P5 split 13 Dec 2026 on the human's word, `docs/plans/p5-parallel.md`, P5 may start before the P4 close; P6 split 23 Dec 2026, `docs/plans/p6-parallel.md`). A lane takes its first unfinished item whose requirements are on main; else a later own item that is ready; else the other lane's last ready, unclaimed plain task (fallback). Closes, phase hardening, briefs and process items stay with their lane._

Lane A queue: PX-01, P2-10, PX-02, P2-B close, P2-14, P3 brief, P3-04, P3-05, P3-06, P3-B close, P3-01, P3-02, P3-03, P3-A close, P3-02b, P3-13, P3-10, P3-07, P3-08, P3-C close, P3-09, P3-11, P3-12, P3-D close, P3-14, P3 close, PX-03, P4 brief, P4-01, P4-03, P4-02, P4-04, P4-05, P4-A close, P4-10, P5 brief, P4 close, P5-07, P5-08, PX-04, fu-A-c313, fu-A-c231, fu-A-p512k, fu-A-p511prep, fu-A-p514low, fu-A-p514low2, fu-A-p514db, fu-A-p514ui, fu-A-p514tools, fu-A-p514visual, fu-A-p512host, fu-A-rehash, fu-A-p6low, P5-12, P5-11, P5-14, P5-D close, P5 close
Lane B queue: P2-12, P2-13, P2-15, P2-C close, P2-16, P2 close, P4-06, P4-07, P4-B close, P4-08, P4-09, P4-C close, P5-05, P5-06, P5-B close, P5-02, P5-01, P5-03, P5-04, P5-A close, P5-09, P5-13, fu-B-p601tool, fu-B-c114, fu-B-c323, fu-B-ki112, fu-B-c324

## Claims
| Item | Lane | Branch | Since | Areas |
|---|---|---|---|---|
| fu-B-c114 | B | wip/fu-B-c114 | 2026-12-23 06:58 | tests/e2e/scan.spec.ts |
| fu-A-p514tools | A | wip/fu-A-p514tools | 2026-12-23 08:08 | tests/scale/ tests/support/explain.ts scripts/load-seed.ts src/server/ops/sweeps.ts src/server/jobs/ docs/SECURITY.md docs/COMPLIANCE.md docs/RUNBOOK.md |
| fu-A-p514visual | A | wip/fu-A-p514visual | 2026-12-23 10:47 | src/features/celebrations/ src/features/game/ src/features/registration/JoinPhoneMock.tsx src/styles/tokens.css public/icons/ tests/e2e/ public/sw.js src/features/auth/AuthCard.tsx scripts/twa-graphics.ts infra/caddy/Caddyfile.staging |
| fu-A-p512host | A | wip/fu-A-p512host | 2026-12-23 11:19 | infra/host/moz-deploy infra/host/moz-backup infra/postgres/moz-walg scripts/moz-deploy.test.ts scripts/synthetic-check.test.ts scripts/deploy-env.mjs src/server/jobs/schedules* docs/RUNBOOK.md docs/plans/ |
| fu-B-c323 | B | wip/fu-B-c323 | 2026-12-23 12:45 | drizzle/ src/server/db/schema/ src/server/shop-move/ src/server/repos/shop-move.ts scripts/ tests/integration/ tests/authz/ tests/rehearsal/ docs/plans/ |
| fu-A-rehash | A | wip/fu-A-rehash | 2026-12-23 12:46 | src/server/jobs/rehash.ts scripts/keys-rehash.ts src/server/security/key-rotation.ts scripts/bundle-cli.ts src/lib/audit-catalog.ts docs/RUNBOOK.md docs/SECURITY.md docs/plans/ |
| fu-A-p6low | A | wip/fu-A-p6low | 2026-12-23 12:54 | src/lib/sentry-scrub.ts src/server/jobs/redact.ts src/lib/moderation/contact.ts src/server/jobs/erasure-backstop.ts src/server/jobs/handlers.ts src/features/join src/features/auth src/features/offline docs/plans/ |
| fu-B-ki112 | B | wip/fu-B-ki112 | 2026-12-23 13:50 | tests/e2e/support/ tests/support/ |

## Shared-file locks
_Files in `LOCK_REQUIRED` (scripts/lib/parallel.ts): package.json, pnpm-lock.yaml, CLAUDE.md, AGENTS.md, root layout, globals.css, molten.css, proxy, next/playwright/eslint/prettier/ts config, tests/e2e/fixtures/, visual snapshots, .github/workflows/. A path ending in `/` locks the folder._

| Path | Lane | Item | Since |
|---|---|---|---|
| tests/e2e/visual-screens.spec.ts-snapshots/ | A | fu-A-p514visual | 2026-12-23 10:51 |
| tests/e2e/tokens.spec.ts-snapshots/ | A | fu-A-p514visual | 2026-12-23 10:51 |
| package.json | A | fu-A-p514tools | 2026-12-23 12:51 |
