# Autopilot report

_Written by autopilot while it runs (`.claude/commands/autopilot.md`, PX-02); read first by the morning `/resume` (your lane's section first). Each lane edits only its own section, on main, in its progress commits. A new run resets its own section from the template below; the last run's text stays in git history._

<!-- Template for a lane section:
## Lane <id> · <developer>
Run: <YYYY-MM-DD> · started <HH:MM> · ended <HH:MM> (<soft stop | usage limit | autopilot off | nothing ready>)
### Summary
<2–4 lines: what got done, what stopped the run, anything still running (CI, deploy)>
### Done
- <task> — <commit on main>, CI <run id>
### Parked (needs you)
- <task> — why — what you must do or decide — suggested answer
### Decisions to review
- <decision> — instead of <alternative> — undo: <how> (DECISIONS <date> "<title>")
### Questions
- <question> — went with: <default taken>
### Awaiting sign-off
- <phase close, or "none">
-->

## Lane A · talha.syed
Run: 2026-12-07 · started 21:40 · running (human 21:40: keep going across the 23:00 and 04:00 usage resets; scope P2 + P3 closes only, no P4; stop when P2 and P3 are done or nothing is ready; no 09:30 soft stop)
### Summary
Running: P3-14 (claimed 21:40), parts independent of lane B's P2-16 first.
### Done
### Parked (needs you)
### Decisions to review
### Questions
### Awaiting sign-off
- none

## Lane B · Badshah
Run: 2026-12-07 · started 09:03 IST (03:33 UTC) · running (soft stop 8 Dec 07:15 IST; restart timer 13:41 IST)
### Summary
P2-16: code on main (no tick). Step M run 1 (H-88) exit 1: ZAP pass; k6 smoke, rollback rehearsal failed, reconciliation not verified — all root-caused and fixed in step K (`wip/P2-16-K`, security APPROVE). Next: land K and the two flake fixes, H-89 (harden.sh on the VPS), build N's LOAD_TEST_IP, then the H-88 re-run.
### Done
- 13:41 restart: H-80 done (branches deleted), two confirmed WebKit flakes fixed (spec-repeat 20/20 each), step M run 1 with you, step K gate fixes (`4d813476`)
### Parked (needs you)
### Decisions to review
- k6 smoke paced to RATE 30 req/s (VUS/RATE s per request) — instead of 1 s per iteration, which offered ~200 req/s, far past the launch peak; VUs and thresholds unchanged — undo: revert the pacing in step K (DECISIONS 7 Dec "P2-16 K")
- Demo seed's C-07 two-step check skips only credential-less load staff, only on staging while the load backstop timer runs — instead of giving load staff a discarded TOTP secret — security design + diff review APPROVE (DECISIONS 7 Dec "P2-16 K")
- Staging frozen at 14:53 while lane A held the landing slot (their landing waited ~45 min) so your H-88 run didn't wait for their CI and deploy
- P2-16's code lands on main before its staging steps (no tick until T) — instead of running M–S on old main — undo: revert the merge (DECISIONS 7 Dec "P2-16 M–S")
- `LOAD_SEED_ALLOWED` passed per CLI process (`docker exec -e`), never in staging's env files — instead of the F1 env-file route — security review APPROVE (DECISIONS 7 Dec "P2-16 M–S")
- Erasure race also closed for redeem codes, offer claims and new claim codes (account lock first) — instead of leaving the LOW open (DECISIONS 7 Dec "P2-16 T")
### Questions
### Awaiting sign-off
- none
