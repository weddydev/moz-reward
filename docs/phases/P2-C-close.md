# P2-C close — findings and status

Sub-phase close of P2-C (P2-12, P2-13, P2-14, P2-15), lane B. Branch `wip/P2-C-close`, claim on main 5f2ca1d3.
Reviews: code review (code-reviewer, 5 Dec 2026, on origin/main 6e660399): **APPROVE WITH FIXES**, 0 BLOCK/HIGH,
5 MEDIUM, 4 LOW; code-review done 6e660399 (P2-C merges fb559b35 P2-12, b180423f P2-14, bf7367f6 P2-13, 6e660399
P2-15). Design review (design-reviewer, on origin/main 1de6ce46): **pass with fixes**, 0 BLOCK/HIGH, 6 MEDIUM, LOWs;
no motion added in the diff.

Status: **DONE** = fixed on `wip/P2-C-close` (SHA), lands with the fix batch. **OPEN** = still to do in this close.
**FOLLOWUPS** = a LOW, written to `progress/FOLLOWUPS.md` in the close's progress commit (not fixed, unless the line is
already being changed).

## Code review — MEDIUM

| ID | Task | Finding | Fix asked | Status |
|---|---|---|---|---|
| M1 | P2-14 | `services/tag-batches.ts:284` (sendReplacement) + `0063` admin_tasks_guard: one spare tag can be linked to two open requests; the second never completes (completeReplacement CONFLICT). | Partial unique index admin_tasks(replacement_tag_id) WHERE status='open' (migration + concurrent file); 23505 → VALIDATION "That tag is already on its way for another request"; NOT EXISTS check in the guard. Test sequential + concurrent. | DONE b509397b (migration 0092 + concurrent index) |
| M2 | P2-14 | `repos/tag-batches.ts:255` (markBatchTags): "Mark active" also activates a spare already sent for an open request → completeReplacement refuses forever. | Exclude tags linked to an open request, or let completeReplacement accept an already-active linked tag. Test. | DONE b509397b |
| M3 | P2-12 | `tests/integration/admin-shops.test.ts`: no test for "a closure while customer requests are open (they expire as normal)" + PRODUCT §15 suspended-shop cell. | Test: open request, close (and separately suspend) the shop, expireDueRequests past 24 h → expired, customer notice. | DONE e1747b8c |
| M4 | P2-13 | `services/retention-job.ts:82` + `repos/retention.ts:143` (flagInactiveBatch): inactive scan restarts from the first user every run; later users may never be reached; full daily walk. | Partial expression index on stale accounts, or a keyset cursor kept between runs. Test: budget runs out, next run carries on. | DONE 18e6fb6b (job_cursors + users_inactive_scan_idx, migration 0093); job_cursors' updated_at trigger + reviewed grants in migration 0094 (CI 47502687416 red on db-foundation) |
| M5 | P2-13 | `jobs/dsar-export-job.ts:112-149` (buildZip): near the 200 MB cap holds ~3× cap in the worker → OOM stops every queue. | Stream the zip into a multipart upload, cap on streamed bytes. Test. | DONE a5061054 |

## Also in the fix batch (security-review MEDIUMs tagged [P2-C close] in FOLLOWUPS)

| ID | Finding | Status |
|---|---|---|
| P2-15 M-1 | The erasure definer never clears admin_invites. | DONE 57813fbb |
| P2-13 sec 1 | data_requests_guard: finished_at is the database's time, not the caller's. | DONE 57813fbb (migration 0091) |

## Code review — LOW (→ FOLLOWUPS at the close's progress commit)

| ID | Task | Finding |
|---|---|---|
| L1 | P2-14 | `jobs/tag-batch-run.ts:48,:71`: the batch creator loses owner/support before the job runs → job stops "not-visible", batch "Generating…" forever. Alert on skip + "Regenerate" under the clicking admin's scope. |
| L2 | P2-14 | `admin/qr-nfc/BatchesList.tsx:35` + `services/tag-batches.ts:236`: 3 s polling reloads the audited page (up to 20 admin.read rows per batch per viewer) → light unaudited status read; downloadTagSheet reads with FOR UPDATE → plain select. |
| L3 | P2-12 | `repos/admin-shops.ts:65,:152` (+5), `repos/shop-archive.ts` (×3), `repos/view-as.ts`: `as never` casts bypass branded ShopId/ShopCode (ENGINEERING §2) → parseShopId / typed params. |
| L4 | P2-15 | `services/system-page.ts:65`: olderCursor uses `>= 50` instead of fetching page size + 1; exactly 50 rows → "Older" to an empty page. Test: exactly 50 → no cursor. |

## Design review — MEDIUM

| ID | Finding | Fix asked | Status |
|---|---|---|---|
| D1 | iphone14 project only (HIGH if it reproduces in real Safari): GildedEdge gem off its card (P2-13 recovery-confirm-390--iphone14) and the dock gold indicator on the wrong item (me-export-ready-390, customers-start-320, shops-list-320, view-as-banner-320 --iphone14). Likely KI-10/KI-92 (Linux WebKit screenshot before the ResizeObserver redraw). | Screenshot helper waits 2 rAF + `document.fonts.ready` after each resize; E2E check of gem box and dock blob on webkit + iphone14; if real, GildedEdge (and useLiquidPour) redraw on `document.fonts.ready`. QA to confirm real vs artefact. | DONE (5 Dec): root cause a Linux WebKit screenshot artefact, not a Safari bug (KI-318): the shot after a live `setViewportSize` is painted before the page's ResizeObservers run, so the dock gold kept its old-width px offset and the edge's old `viewBox` was scaled into the new card (gem moved up to ~70 px; reproduced in the Linux container: gold 62 px off on iphone14, gem 206 px off before the redraw on all engines). Fix: GildedEdge draws in the card's own px (no viewBox), `shoot` waits for a ResizeObserver delivery + a frame after a viewport change (capped 15 s, added to the test's budget), then `document.fonts.ready`; recovery-confirm-390--iphone14 re-shot: gem on its corner. Tests: molten.spec "the gem stays on its card's corner…", molten-dock.spec "a screenshot after a live resize…". No fonts.ready redraw needed (dock columns are 1fr; card size changes reach the observer). |
| D2 | Phone screens use desktop tables where card lists are needed (§15 screen 19; §1.4): OverviewApplications.tsx, audit/AuditLogTable.tsx, system/FailedJobsTable.tsx (Retry/Discard off-screen at 320). | Below md render a card list like TeamBoard/ShopsBoard. | DONE (5 Dec, `c4d471f8`): below lg (the desktop query the tables already used) each row is a card, Retry/Discard on screen at 320, an audit card opens the same side panel; rows carry `failed-job-row` / `audit-row` (+ `data-action`) in both forms. Follow-up "fix(P2-C close): phone E2E after D2/D3": the phone Failed jobs list keeps its visible "Failed jobs" title and region (it had none below lg; P0-13 AC3 failed on iphone14 + pixel7), `admin-team.spec` selects audit rows by test id (CI 47512323858). |
| D3 | Admin dialogs are centred modals on phones (§6: BottomSheet on mobile, Modal from md): admin/ReasonDialog.tsx, admin/StepUpDialog.tsx, admin/customers/ConfirmDialog.tsx, admin/plans/CreditNotes.tsx, admin/team/TeamBoard.tsx (2 modals). | BottomSheet below md (shop portal precedent RequestsBoard). | DONE (5 Dec, `8e40af95`): `ResponsiveDialog` (one Overlay, kind from the desktop query, so a resize never remounts the form) in all eight admin dialog files. Follow-up (with D2's): `admin-customers.spec` recovery-dialog shots resize live on Chromium only (KI-104: Linux WebKit switched sheet↔modal late and the next click never got "stable", CI 47512323858 iphone14). |
| D4 | Touch targets < 44 px / hover-only link affordance (§13): Overview "View all" + alert links; customers page "Data requests by due date" (misaligned with the ghost button); ShopsBoard Clear filters + pager; FailedJobsTable "Older". | hit-44 + visible underline/chevron at rest. | DONE 3b1382eb |
| D5 | Raw category "cafe" in admin Shops list/detail (§14 copy). | categoryLabel() in ShopsBoard.tsx:89,210 and shops/[id]/page.tsx:146. | DONE 63dd60ab |
| D6 | Customer erase dialog at 320: label truncated, label (email) and error (member ID / email) disagree. | Short label "Email address to confirm" + help text; erasure.ts error matches the field. | DONE f2b61a0a |

Not captured by the design review (QA to take): P2-14 /admin/qr-nfc (batches, new batch, replacement requests) +
public /t/[id] and its not-found; Audit, System, admin-invite on WebKit/iPhone.

## Design review — LOW (→ FOLLOWUPS at the close's progress commit)

| ID | Finding |
|---|---|
| D7 | content/page.tsx:19 max-w-3xl centred vs max-w-6xl left elsewhere. |
| D8 | Shop detail KPI tiles not gilded (shops/[id]/page.tsx:120). |
| D9 | Overview desktop: Alerts card stretches (lg:items-start); table caption repeats the title; "Compact rows" toggle on empty/1-row tables. |
| D10 | Long filter forms at 320 on Shops/Customers/Audit → "Filters (n)" disclosure below md. |
| D11 | System: raw key "health.queue_lag"; Failed chips neutral → danger tone; "0 s ago" → "just now" (SystemView.tsx, FailedJobsTable.tsx). |
| D12 | Audit copy: "UK dates" → "Days in UK time"; Entity column shows table names → readable labels; Action select drops the "Admin reads:" group prefix. |
| D13 | Team self Manage dialog "signs them out" → "signs you out"; CreditNotes "PDF (preparing)" link before ready → plain/disabled; 2FA "Off" chips → warning tone; Team emails break mid-word at 320. |

## QA — findings

Scoped QA (qa-engineer) on `2aa38e9c`: production build, Chromium 320/1440, WebKit/iPhone. 1 HIGH, 4 MEDIUM, LOWs.

| ID | Finding | Fix | Status |
|---|---|---|---|
| Q1 HIGH | Offline submit: no feedback + unhandled rejection "Failed to fetch" (Team invite, Shop suspend, Customers search, Customer block, Audit export step-up at 320). | The shared admin dialogs (StepUpDialog, ReasonDialog, ConfirmDialog, CreditNotes' own step-up) catch a call that never reaches the server and show `networkErrorMessage()` on their field; TeamBoard `run`, ShopActions View as, CustomersLookup, OpenRecovery (find shop + open), the credit note form guard their calls (`withNetworkGuard`). Busy states always end. Tests: `network-errors.test.tsx`, a case per component (15), plus a no-unhandled-rejection check after every case. | DONE (this commit) |
| Q2 MEDIUM | `/admin/qr-nfc`: Tags per shop 99999 showed Zod's "Too big: expected number to be <=50". | `TAG_BATCH_MESSAGES` in `src/lib/nfc-tag.ts`: one plain message for too many/few/fraction/non-number, one for an over-long shop list. Unit test in `nfc-tag.test.ts`. | DONE (this commit) |
| Q3 MEDIUM | Step-up code label truncated at 320/390 ("Code from your authentic…"). | Label "Authenticator code" + help text `STEP_UP_CODE_HINT` in StepUpDialog, CreditNotes and ActivationDialogs (no E2E or unit selector used the old label). | DONE (this commit) |
| Q4 MEDIUM | `.overlay-body` (scrolls, so clips) cut the auto-focused first field's focus ring at every width. | `padding-top: 6px` (the ring reaches 5px: outline 3px out + 2px) and the header's bottom padding 12px → 6px (`Overlay.tsx` pb-1.5), so the resting layout is unchanged. The Molten reference has no dialog and the parity harness covers no overlay part (`parity-parts.ts`); no @visual snapshot shows a dialog. Lock on `src/app/globals.css` held by lane B until landing. | DONE (this commit) |
| Q5 MEDIUM | Used/invalid admin-invite link: "Ask the shop owner to send you a new one". | One neutral wording for every closed invite, on the page and in the server's `INVITE_MESSAGES.closed`: "Ask the person who invited you for a new one." The closed state carries nothing about its invite on purpose (an unknown token can't be told apart), so no team-specific wording. Unit test `src/features/staff/invite-closed.test.tsx`. | DONE (this commit) |

### QA — LOW (→ FOLLOWUPS at the close's progress commit)

| ID | Finding |
|---|---|
| Q6 | Touch targets under 44 px: back links "← Shops" / "← Customers"; Plans "Credit note" and "PDF (preparing)"; enrol "Can't scan?". |
| Q7 | Kit "Request a replacement" (KitBoard.tsx): a double tap sends twice (one request created, two toasts). |
| Q8 | Session expiry during the audit export shows "Please sign in to continue." with no sign-in link. |
| Q9 | Enrol: a wrong code doesn't mark the code field invalid. |
| Q10 | Manage dialog: the 2FA-reset help text is smaller than other help text. |
| Q11 | (Seen while fixing Q5) `/staff/security` without two-step verification still says "ask the shop owner to send you a new one"; staff-side step-up labels (StaffBoard.tsx ×2, CustomerExport.tsx) keep the long "Code from your authenticator app" label: check at 320. |

### QA — NOT VERIFIED

- The worker was not started: job-driven results (tag batch generation, DSAR export, erasure) not seen end to end.
- WebKit/iPhone covered only Audit, System and admin-invite.
- No latency or CLS verdict.
- `S3_PRIVATE_BUCKET` missing from this laptop's `.env.local` (KI-98): private-bucket paths not exercised locally.

## Close state notes

- Completeness OK. The close's progress commit removes the met CARRIED_LATER rows C-57, C-90, C-103, C-104, C-115,
  C-116, C-134, C-135 (target P2-13, met by tests in erasure/retention/admin-customers).
- Main red (47489866766) fixed by lane B in 603667d3: lane A's parseItem (P3-02b) + system-page spec iphone14 flake
  (KI-316); main CI 47495142696 green. Lane B also fixed lane A's feedback-detail unit test (KI-317, d66b0f19).
- ci:usage 946% (public repo, not billed, nothing paused).
- Staging: still 9830c965 (deploy 47487137423). Smoke NOT DONE: an agent guessed SSH user names and fail2ban banned
  this laptop from ~06:38 UTC (KI-132; lane B user badeshah@). The smoke script was local-only (scratchpad): to
  rewrite. The signed-in admin walk needs demo credentials that live only in the human's terminal (RUNBOOK) → NOT
  VERIFIED. Sentry NOT VERIFIED (human dashboard).
- Remaining: (D1 done, KI-318; D2, D3 done; QA done on 2aa38e9c, its HIGH + MEDIUMs fixed, "QA — findings" above);
  `gate:task`; landing via the slot; staging deploy + smoke inside `pnpm parallel staging freeze`;
  Sentry; the close's progress commit (FOLLOWUPS LOWs above, CARRIED_LATER cleanup, HUMAN_TASKS review, PHASES tick);
  docker tidy.

## Security review of the close fix range `65e30157..87b110b3` — APPROVE (LOWs → FOLLOWUPS at the close's progress commit)
| ID | Finding |
|---|---|
| S1 | StepUpDialog.tsx:70 / CreditNotes.tsx:272: the catch around `onConfirmed()` labels any error (not only network) "couldn't reach Moz Rewards" → report non-network errors to Sentry first. |
| S2 | CreditNotes.tsx:148: a lost response on credit-note issue says "try again" though the server may have committed it → "check the list before retrying" or a client idempotency key. |
| S3 | network-errors.test.tsx:184,301,416,426: assert `onConfirmed` is never called when `verify` throws. |
