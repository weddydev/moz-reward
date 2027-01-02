# Moz Rewards

A loyalty app for shops, cafés, restaurants and hotels. A customer scans a shop's QR code or taps its NFC tag, joins, asks for points after paying, and watches gold fill an ingot. A full ingot unlocks a reward. Customers can also rate a visit, browse offers, play a short game and use a small marketplace.

It is a web app that can be installed on a phone (PWA), with an Android app for Google Play built from the same site. The main market is the United Kingdom.

**State:** in its last phase before launch. What is done and what is open: [`docs/PHASES.md`](docs/PHASES.md), "Where we are now".

## The parts

One codebase, three portals and a background worker:

| Part | For | Where it starts |
|---|---|---|
| Customer app | customers, on a phone first | `/`, a shop's page is `/s/<code>` |
| Shop dashboard | shop owners and staff | `/staff/sign-in` |
| Super admin | the platform team | `/staff/sign-in`, then `/admin` |
| Worker | emails, notifications, scheduled jobs, clean-up | `src/worker` |

Built with Next.js, React and TypeScript, Tailwind CSS, Postgres with PostGIS (Drizzle ORM), Redis (BullMQ) and Better Auth. Tests run with Vitest and Playwright.

| Folder | What is in it |
|---|---|
| `src/app` | pages and routes |
| `src/features`, `src/components` | screens and shared building blocks |
| `src/server` | data access, permissions, business rules, jobs |
| `src/lib`, `src/content` | shared helpers; texts, legal pages included |
| `drizzle` | database migrations |
| `tests` | integration, permission, browser and load tests |
| `infra` | containers, server scripts, deployment settings |
| `twa` | the Android app ([`twa/README.md`](twa/README.md)) |
| `scripts` | the tools behind the `pnpm` commands |
| `design/reference` | the approved design (`molten/` is the exact one) |
| `docs`, `progress` | the specification, and where the work stands |

To find a feature in the code, start with [`progress/MAP.md`](progress/MAP.md).

## Local setup (run the app on a machine)

Do this once per machine, from a fresh clone. Every step was followed literally on Windows 11 (P0-02).

**You need:** Node.js 24 (see `.nvmrc`), pnpm 12 (`corepack enable` picks the pinned version from `package.json`), Git, and Docker Desktop **running**.

1. Clone and install (this also installs the pre-commit hook):
   ```
   git clone https://github.com/weddydev/moz-reward.git
   cd moz-reward
   pnpm install
   ```
2. Create your local environment file. This copies `.env.example` to `.env.local` and generates fresh local secrets (`AUTH_SECRET`, `DATA_ENCRYPTION_KEY`, `BLIND_INDEX_KEY`, `MEMBER_QR_SIGNING_KEY`) and a key pair for push notifications (`VAPID_…`). It never overwrites an existing `.env.local` and never prints values:
   ```
   pnpm setup:env
   ```
   Leave the provider keys (Google, Resend, Turnstile, Sentry…) empty until a HUMAN_TASKS item asks for them; the app runs locally without them.
3. Start the local services (Postgres 17 + PostGIS, Redis 7, Mailpit, MinIO with the `moz-rewards` bucket created automatically):
   ```
   pnpm services:up
   ```
   This checks Docker and the ports first, then runs `docker compose -f infra/docker-compose.dev.yml up -d --wait`.
4. Create the database tables: `pnpm db:migrate`. For demo shops and accounts to try, also run `pnpm db:seed`.
5. Start the app: `pnpm dev`, then open http://localhost:3000.
6. Check everything works: `pnpm check` (no Docker needed), `pnpm check:full` (adds integration tests). For browser tests, run `pnpm exec playwright install` once, then `pnpm e2e`.

**Local services** (bound to `127.0.0.1` only):

| Service | Port | Use |
|---|---|---|
| Postgres | 5432 | app DB `moz`, test DB `moz_test` (user/password `moz`/`moz`) |
| Redis | 6379 (queue), 6380 (cache) | password `moz` |
| Mailpit | 1025 (SMTP), 8025 (web) | every email the app sends locally: http://localhost:8025 |
| MinIO | 9000 (S3 API), 9001 (console) | file storage: http://localhost:9001 (`moz` / `moz-minio-local`) |

Stop the services with `pnpm services:down`. Wipe all local data with `docker compose -f infra/docker-compose.dev.yml down -v`.

**Port conflicts.** If `pnpm services:up` says a port is already in use, another program holds it. The usual one is a locally installed PostgreSQL on 5432.
- Find it. Windows: `netstat -ano | findstr :5432`, then look up the PID in Task Manager. macOS: `lsof -i :5432`.
- Windows PostgreSQL service: open *Services*, find `postgresql-x64-…`, click **Stop** and set *Startup type* to **Manual**. Or, in an admin PowerShell: `Get-Service postgresql* | Stop-Service`.
- macOS Homebrew: `brew services stop postgresql`.
- Do not change the ports in the compose file: `.env.example` and the test setup expect these defaults.

**Troubleshooting.**
- *"Docker is installed but not running"*: start Docker Desktop, wait until it says *running*, and run the command again.
- *"Invalid server environment. Fix these variables"*: the app checks its configuration at startup and stops, naming each missing or invalid variable (never its value). Compare `.env.local` with `.env.example`. After a pull that adds variables to `.env.example`, copy the new lines into `.env.local` yourself (`pnpm setup:env` will not overwrite it).

## Working on it

- **Before you push:** `pnpm check` (types, lint, format, unit tests). `pnpm gate:task` is the full local check for sensitive changes. What runs when: [`docs/TESTING.md`](docs/TESTING.md) §4.
- **Branches:** work happens on a `wip/` branch. It reaches `main` only after CI is green on that exact commit, and the commit hooks are never skipped.
- **`main` is live on staging:** every green push to `main` deploys there, and people use it daily. Production is released by hand.
- **Secrets never go into this repository.** It is public. Only `.env.example` is committed; laptops hold development keys only.
- **Found a security problem?** Please don't open a public issue. Use the contact in the site's `/.well-known/security.txt`.

Two developers work here with Claude Code. Its rules are in [`CLAUDE.md`](CLAUDE.md), the everyday commands in [`docs/WORKFLOW.md`](docs/WORKFLOW.md) §5. A session starts with `/resume`.

## Where the documents are

| You want to know | Read |
|---|---|
| What the app does, every rule | [`docs/PRODUCT.md`](docs/PRODUCT.md) |
| How it is built and hosted | [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) |
| How it looks and moves | [`docs/DESIGN.md`](docs/DESIGN.md) |
| Code standards, when something is done | [`docs/ENGINEERING.md`](docs/ENGINEERING.md) |
| Tests and gates | [`docs/TESTING.md`](docs/TESTING.md) |
| Security rules, and their proof | [`docs/SECURITY.md`](docs/SECURITY.md), [`docs/SECURITY_REPORT.md`](docs/SECURITY_REPORT.md) |
| Legal rules, and their proof | [`docs/COMPLIANCE.md`](docs/COMPLIANCE.md), [`docs/COMPLIANCE_REPORT.md`](docs/COMPLIANCE_REPORT.md) |
| How to deploy, roll back, restore, handle an alert | [`docs/RUNBOOK.md`](docs/RUNBOOK.md) |
| How shop owners and the platform team use it | [`docs/SHOP_GUIDE.md`](docs/SHOP_GUIDE.md), [`docs/ADMIN_GUIDE.md`](docs/ADMIN_GUIDE.md) |
| How everything passes to the client | [`docs/plans/handover.md`](docs/plans/handover.md) |
| The tasks and their state | [`docs/PHASES.md`](docs/PHASES.md), details in `docs/phases/` |
| Why something was decided | [`progress/DECISIONS.md`](progress/DECISIONS.md) |
| A test or tool fails | [`progress/KNOWN_ISSUES.md`](progress/KNOWN_ISSUES.md) |
| What is left before launch | [`progress/RELEASE_CANDIDATE.md`](progress/RELEASE_CANDIDATE.md), [`progress/LAUNCH.md`](progress/LAUNCH.md), [`progress/UAT.md`](progress/UAT.md) |
