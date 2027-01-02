# Staging's and production's secrets kept apart (404, H-149)

**Before** (until 2 Jan 2027) every deploy job could read both environments' secrets: they were repository-wide, `<KEY>_STAGING` and `<KEY>_PRODUCTION`. **Goal:** two GitHub environments, so a staging job can't read a production secret at all. The commands are in RUNBOOK §67.

**Where each goes** (the list: what `deploy.yml` reads, plus `BASIC_AUTH_PASSWORD` for the weekly ZAP; the environment says which one it is, so names lose their ending)
- `staging` (31): the 28 both have, `BASIC_AUTH_PASSWORD`, `DEMO_EMAIL_BASE`, `DEPLOY_SSH_KEY`. `production` (33): the same 28, `ACCESS_ALLOWLIST`, `CLOUDFLARE_ANALYTICS_TOKEN`, `UMAMI_APP_SECRET`, `UPTIMEROBOT_READONLY_KEY`, `DEPLOY_SSH_KEY`.
- `DATA_ENCRYPTION_OLD_KEYS` and `REVIEW_CODE_SHA256` are copied when they are set. `CLOUDFLARE_ORIGIN_CERT_STAGING` and `_KEY_STAGING` have had no use since the Tunnel (RUNBOOK §54): deleted, not copied.

**What GitHub does** (docs.github.com, read 1 Jan 2027)
- An environment's secret wins over a repository-wide one of the same name. Only a job that names the environment gets it. A job without one sees the repository-wide ones only.
- Naming an environment that doesn't exist creates it, without any rule: so ours are made first. A rule "only `main`" is matched against the run's own branch; for `workflow_run` that is `main`.
- Repository-wide secrets are read when a run is queued, an environment's when its job starts.
- Free plan: environments work in **public** repositories only. **Once the repository is private, their secrets and rules are ignored** unless the account has GitHub Pro.

| # | Who | Step | Deploys meanwhile | Undo |
|---|---|---|---|---|
| 1 | Claude | Make both environments, `main` only | unchanged | delete them |
| 2 | Claude | Security review, then land this branch: the jobs name their environment and read `X`, else `X_<ENV>` | on the old secrets (the new places are empty) | revert the commit |
| 3 | Badshah | H-149: `ENV_COPY_TOKEN`, one day | unchanged | delete the token |
| 4 | Claude | Start `secrets-copy.yml` (both values are compared, names only) | on the copies, secret by secret; the old ones are the fallback | delete the copies in the environments |
| 5 | Badshah | Delete the token on GitHub; Claude deletes `ENV_COPY_TOKEN` | on the copies | not needed |
| 6 | Claude | Land the clean-up: no fallback, no copy workflow. One staging deploy, one production deploy | on the copies only; a required one that is missing stops the deploy before a release starts (env files or the image may already be on the server) | revert the commit: the old secrets still exist |
| 7 | Claude | After talha.syed's answer on GitHub Pro: delete the old repository-wide secrets | on the copies only | none at GitHub; the values are in the password manager |

Staging goes on deploying from main by itself and production by hand in every row. **No secret is changed between 4 and 7** (a change in one place only would be lost or hide behind the other); if one must be, set it in both.

**Not solved by this:** both environments hold the same `DEPLOY_SSH_KEY`. With it a staging job can't read production's secrets, but it could ask the server to release something there. Two keys, each limited to one environment on the server, are a change of `infra/host` (FOLLOWUPS).
