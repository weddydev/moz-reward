# What still keeps phase 5 from closing

**State: 2 Jan 2027, 18:50 IST.** The next session follows this page to the close. It replaces the audit of 1 to 2 Jan (git history has it). Times and progress: `docs/PHASES.md` "Where we are now" wins. Sources: two criteria walks of 2 Jan, checked again against main. "Today" means: waits for nobody else.

## 1. Decisions, all answered 2 Jan (DECISIONS "Four answers", "Five answers")

| # | Question | Answer |
|---|---|---|
| 1 | Launch list instead of blocking P5-14? | Yes: T-1's last step, T-2, T-24, T-26 to T-29, T-34, T-35 (`progress/LAUNCH.md` §3) |
| 2 | Staging reset? | No, it stays the demo. T-23, T-32, T-33 closed |
| 3 | UK midnight for shops abroad? | Accepted, T-31 closed |
| 4 | P5-12 criterion 6, staging under k6? | Skipped; Claude looks at memory and swap with both running |
| 5 | When does the emergency admin move to the client (T-26)? | On the launch list, but **no date is written down**: §5, question 2 |

## 2. Still open, by person

### Badshah (Claude B helps and records each result)

| Step | What | Waits for | Command or click |
|---|---|---|---|
| IC-5, IC-7, P5-14 | H-150: signed-in look at staging, an old invoice's download, three countries on a real phone, Sentry, demo 5 pictures (C-224), the "Disposable vape bundle" removed, VoiceOver if an iPhone is there | today | HUMAN_TASKS H-150 |
| P5-14, C-327 | Reviewers' sign-in: the code is on staging, the sign-in itself not seen yet | today, in H-150 | `/admin/content` → "Google Play reviewers" → on; B runs `node ~/moz-review-check.mjs`; off; B deletes the secret `REVIEW_CODE_SHA256` (`staging`) |
| P5-12 K | H-156: rebuild from the real backup (criterion 1, row 13.7) | today, no heavy job beside it | `~/moz-rebuild.sh`; B writes both times into RUNBOOK §14 |
| P5-12 J | H-157: read "high" and "medium" of two scans (T-20, C-211) | today | GitHub runs 50798946754 and 52306797481, job summary |
| P5-12 J | H-104 key change, then H-78 signed-in scan (C-228; 13.8 needs it) | today; one staging job at a time | `~/moz-h104.sh --check <id>`, then PROGRESS lane B, point 2 |
| P5-12 G 7.8 | First sign-in of the emergency admin, both admins invited (H-105) | today | `docs/plans/production-open.md` |
| P5-12 I 7.9 | H-158: production's monitors on, a push on both phones (C-47, criterion 3) | today | UptimeRobot |
| P5-14 c | Yes to the visitors run on staging, in lane B's chat | 3 Jan before 14:30 | one word; B runs it |
| P5-12 | Cloudflare on production: managed WAF rules and Bot Fight Mode seen on (C-229, row 11.13) | today | Cloudflare dashboard, a screenshot |
| P5-11, P5-12 | Phone sitting on production: C-208, Gmail's unsubscribe (C-210), the restore check on the System page (C-46) | `v0.1.6` on production | HUMAN_TASKS "phone sitting" |

### Claude A

| Step | What | Waits for | Command or file |
|---|---|---|---|
| P5-12, T-5 | Delete staging's two old certificate files and the secrets `CLOUDFLARE_ORIGIN_CERT_STAGING`, `_KEY_STAGING`; Badshah revokes the certificate last; close T-5 and C-44 | a staging freeze | RUNBOOK §54 steps 10.2, 10.3 |
| P5-12 | C-229's rest: 29 CodeQL alerts in tests and tools looked at one by one (13.4), securityheaders.com report (13.6). SBOM done (10.6). Row 12.3: an hourly export seen in the bucket | today | `docs/SECURITY_REPORT.md` |
| P5-12 I | Criterion 3: raise the other alerts once on production | a freeze | list: `~/moz-night/p5-close-2027-01-02/1-p5-12-p5-11.md` |
| P5-12 | The warning for a month's error allowance (code) | by 9 Jan | RUNBOOK §59; DECISIONS "Five answers" (3) |
| P5-12 I | DMARC: `mail.` is at `p=none`, the main domain has no record; the plan wants `p=quarantine` and a record | Badshah for the DNS | `docs/plans/p5-12.md` step I |
| IC-5 | Is a UK invoice PDF the same as before the change? Only same-code runs are compared | today | `invoice-pdf.test.ts:140` |
| P5-14 c | Final gate, local part | running since 15:19 | `tail ~/moz-night/gate-phase.log` |
| P5-14 | `v0.1.6` on production | gate green, talha.syed's yes | `~/moz-night/p5-close-2027-01-02/6-production-release.md` |
| P5-14 | Demo video, release note, RELEASE_CANDIDATE finished | the gate | drafts 5a, 5b in the same folder |
| P5-D | `ci:usage`, `docker:tidy`, causes of the red scheduled runs | the gate (Docker) | `10-scheduled-runs.md` there |

### Claude B

| Step | What | Waits for |
|---|---|---|
| P5-12 | C-217: a listing's expiry and an admin's block seen on staging | H-150's sitting |
| P5-14 c | Visitors run on staging (C-223) | Badshah's yes |

### talha.syed

| Step | What | Waits for |
|---|---|---|
| all | The questions in §5; question 21 (GitHub Pro; C-238, C-43) | today |
| P5-14 | Yes to `v0.1.6` on production | the gate |
| P5-14 | Assurance statement signed (C-231, RELEASE_CANDIDATE §3) | H-78 |
| P5 | Sign-off of the phase | everything above |

## 3. The close, in order

1. Gate green, full run explained. 2. `v0.1.6` on production. 3. Phone sitting. 4. Criteria walk, tick P5-12, P5-11, P5-13, P5-14, IC-5, IC-7. 5. `/subphase-complete` for P5-D. 6. `/phase-complete` without a second gate. 7. talha.syed's sign-off.

## 4. Closed with this audit

| What | Evidence |
|---|---|
| C-100 | Receipt PDF 200 from both routes; signed out 401, photo address 404, private storage 400 (SESSION_LOG 17 Dec, 15:03) |
| C-127 | Rule `incoming/`, 2 days, read back 17 Dec (H-113) |
| C-117, criterion 9 | Rule `exports/`, 2 days: staging 1 Jan (H-152), production 28 Dec |
| C-305, criterion 10 | System page on staging with live numbers (SESSION_LOG 17 Dec, 12:50); `route-stats.test.ts` |
| C-316, criterion 13 | Yearly RUNBOOK §51 step, `retention.test.ts` |
| C-230 | RUNBOOK §57 is the one incident section; SECURITY_REPORT 12.5 |
| C-232, T-22 | Staging's own nightly check, 31 Dec and 1 Jan: deletes refused in both folders (HTTP 409); production 1 Jan, 18:57 |
| T-4 | The 04:30 UK restart stays (DECISIONS 16 Dec "P5-12 start"), RUNBOOK §53 |
| C-315, criterion 12 | Log limits of 180 days read on the server, nothing older there (SESSION_LOG 1 Jan, 23:30); COMPLIANCE_REPORT 2.6-22 |
| T-3, T-11, T-23, T-31, T-32, T-33, T-36 | TEMPORARY "Resolved", 2 Jan |
| Criterion 6 (P5-12) | 2 Jan, 18:52 IST, production, staging and the website running: 2.7 of 16 GB used, 13.3 GB available, swap 0 used and never touched since the start 33 hours before; every container below 52% of its limit; 20 containers, 0 restarts, none killed for memory |
| P5-14 b, the one flaky test | `vault.spec.ts:181`: test timing, no product fault found. The runner's WebKit drew no frames for seconds after each resize, and three scrolls waited 20 of 38 s for them (trace of run 53278573985). Fixed in the spec, KI-510, on `wip/fu-A-fix1-small` `df3eb911f`; tests only, so the candidate stays. Not measured on a real iPhone |

## 5. Questions for talha.syed (not answered anywhere yet)

1. Three criteria can only be met at the launch: Backblaze out of our records (P5-12, 21 Jan), the private repository (P5-13), Google Play (P5-14). May these tasks be ticked with the three on the launch list (C-41, C-43, C-317 to S-03)? **Recommended: yes.** Your answers so far name the temporary lines, not these criteria.
2. T-26: which date for the emergency admin's move to the client? **Recommended: the day of the handover (S-05).**
3. If no iPhone can be had now: do the iPhone checks of P5-11 (C-208, VoiceOver) move to the launch day, whose step 7 needs a real iPhone anyway? **Recommended: yes;** the last iPhone round was 13 and 14 Dec, on older code.
4. Put `mozrewards.com` on the browsers' fixed HTTPS list (preload, row 7.1)? It covers the website and every other subdomain and is slow to undo. **Recommended: not before the launch;** the app already sends the header.
5. The gate's live mail test (`test:live --require-all`, C-223): both providers delivered a real mail from production on 1 Jan, but through a script, not through our own mail code. May the phase close with that, and the exact test follow with Mailjet (H-153 part 2), which replaces Brevo anyway? **Recommended: yes;** otherwise Badshah makes two throwaway keys (10 min).
