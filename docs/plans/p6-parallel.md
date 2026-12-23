# P6 (P5-D) in parallel mode: plan (human talha.syed, 23 Dec 2026)

_Approved by talha.syed 23 Dec 2026 ~00:24 IST after lane B's status (SIGNALS 23 Dec 00:22). Rules, tooling, Merge Steward, Lane Watcher, landing slot: `docs/plans/parallel-mode.md`, unchanged. Every criterion, gate, review and test stays._

## Why only parts
P5-12 → P5-11 → P5-13 step C → P6-01 → P5-14 is a chain, and P5-12's next step (F, the Tunnel) needs H-110. P5-D can't close until that is done. These are the parts that need neither production nor a human. A part never ticks its parent task: its evidence goes in the parent's plan or CARRIED row.

## Queues
| Order | Lane A (talha.syed) | Lane B (Badshah) |
|---|---|---|
| 1 | `fu-A-c313`: C-313, `applications.terms_version` enforced by the database for new rows (P5-14) | `P5-13` step B on `wip/P5-13`: RUNBOOK, ADMIN_GUIDE, SHOP_GUIDE, accuracy review; then release the claim (steps C–E wait) |
| 2 | `fu-A-c231`: C-231, input-schema sweep test, option inventories + Renovate guard (P5-14); the assurance statement stays with P5-14 | `fu-B-p601tool`: the tool that moves the UK demo shops staging → production (C-233), with a dry run, tested on local data only |
| 3 | `fu-A-p512k`: P5-12 step K, rebuild-and-restore scripts, dress rehearsal on a local VM with generated data | `fu-B-c114`: C-114 / T-13, the quarantined WebKit scanner camera test (P5-14) |
| 4 | `fu-A-p511prep`: P5-11 k6 profiles, restart and reconcile scripts, written and checked locally, not run on staging | follow-ups in its own area |
| 5 | follow-ups in its own area: `fu-A-p514low` (C-231/C-313 review LOWs, script guards, one test database set per checkout, KI-275), `fu-A-p514low2` (older review LOWs of P5-01, P5-07, P5-A and P2-16, no migration), `fu-A-p514db` (the follow-ups that need a migration: passkeys, self-deletion confirm, auth role grants, device signals) | |

## Rules for this run
- **Security:** `fu-B-p601tool` (personal data) gets the `security-reviewer` design check before building and a full diff review. `fu-A-c313` (public insert policy) gets a diff review before landing.
- **`docs/RUNBOOK.md` is lane B's** until P5-13 step B is on main. Lane A keeps runbook text for step K in `docs/plans/p5-12.md` and signals it.
- **Staging is live for shop owners:** no host step, `harden.sh`, load test, seed reset or real shop-data move tonight. Landings deploy as usual, each followed by the staging check (CLAUDE.md "Staging stays unbroken").
- **P5-12 F–L is not a fallback item tonight** (needs H-110, H-104, H-105), even if `pnpm parallel next` offers it.
- **Dress rehearsal is not the rehearsal:** P5-12 criterion 1 stays open until the real dump is restored (the private key is in the password manager).
- Migrations: the second lander rebases and runs `pnpm parallel:migrations`.
