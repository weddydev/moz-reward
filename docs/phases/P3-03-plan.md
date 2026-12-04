# P3-03 plan: feedback inbox, replies, low-rating alert

_Written 5 Dec 2026 (step A, lane A). Brief: `docs/phases/P3.md` P3-03. Not on the security-relevant list: the diff is
reviewed at the P3-A close._

**Rule that shapes everything (COMPLIANCE §1).** A rating changes nothing for the customer. The only code that reads the
stars to decide something is the worker job that alerts the shop (step C). The customer's send path stays the same for
1 to 5 stars, down to the job it writes.

## 1. What the code says today
- `feedback` (0081): customers insert and read their own; no app role can update or delete. The shop can't read it yet.
- `shop_member_cards` gives a team the names of its own members, 100 ids a call, and skips erased people. It also serves
  an admin's read-only view of the shop.
- A customer's request can't write notices (`notify()` takes a team, an admin or a job), so the alert is a worker job.
- `notifications` are readable by their recipient only. The customer inbox page and push arrive with P3-07.
- `/dashboard/feedback` is a placeholder, open to owner and staff (DECISIONS 28 Nov).

## 2. Data flow
1. **Feedback arrives** (as today). After step C the same transaction also writes one `notifications:feedback-received`
   job with the feedback id, for every rating. A retried send (same key) writes none.
2. **Worker** re-reads the row, checks that the job's customer wrote it, and for 1 or 2 stars puts one
   `feedback_alert` notice in the inbox of each active team member. Fixed id, so a re-run adds nothing.
3. **Inbox** reads `feedback` + reply + receipt number or last visit, newest first, 25 a page, keyset on (time, id).
   Only the first name leaves the server.
4. **Reply** (one transaction): plan check → feedback of this shop → customer still a member → insert → audit (length
   only) → `feedback_reply` notice with ids only. The text is read from `feedback_replies`, so erasure reaches it.

## 3. Schema (migration 0084, step B)
`feedback_replies`: `feedback_id` (primary key, so one reply each), `shop_id`, `body` (1–500 characters, null once the
customer is erased), `replied_by`, `created_at`. No UPDATE or DELETE for any app role. `replied_by` isn't readable by the
app (no column grant): the customer sees the shop, not the person.
- `feedback_team_read`, `feedback_replies_team_read`: `shop_id = app_read_shop_id()` (the team, or an admin's read-only view).
- `feedback_replies_team_insert`: own shop, author = caller, stamped by the database, and the feedback is that shop's.
- `feedback_replies_own_read`: the customer who wrote the feedback.
- Data rights: the reply joins the `feedback` part of the export; `customer_erase` empties its text; it goes with its
  feedback after 24 months (foreign key; the worker can't delete a reply by itself).

## 4. Who may do what
| | Read inbox | Reply | Change or delete | Read the reply |
|---|---|---|---|---|
| Owner, staff of the shop | yes | yes, once each | no | yes |
| Other shop's team | no | no (NOT_FOUND) | no | no |
| Customer who wrote it | own only | no | no | yes |
| Other customer, visitor | no | no | no | no |
| Admin | only through "view as shop", read-only | no | no | same |

## 5. Steps (each ends in a pushed commit that builds)
- **A** This plan, DECISIONS, H-62.
- **B** Server: migration 0084, data rights, inbox reads (`repos/feedback-inbox.ts`), reply (`services/feedback-inbox.ts`),
  `replyToFeedbackAction`, `feedback_reply` notice.
- **C** Low-rating alert: `feedback-received` job, `feedback_alert` notice, nav badge (the caller's own unread alerts at
  this shop), opening the page marks them read.
- **D** Dashboard page: inbox, filters (stars, last 7/30/90 days, replied), detail with reply form, average, "Latest
  feedback" card on Overview, plan lock. Static guard test. `design-reviewer` on the page.
- **E** Customer side: "Your feedback" on the shop page, with the shop's reply.
- **F** E2E, screenshots at 320 and 1440 (customer part also at 390), `pnpm gate:task`.
- **G** Optional and not needed for the tick: replies to Google reviews (§8).

## 6. Failure modes
| What goes wrong | What happens |
|---|---|
| Two people reply at once | The primary key lets one in; the other gets "already replied" and the page shows that reply |
| Customer left or was erased | Feedback still shows; a reply is refused, because they would never see it |
| Shop restricted, suspended or closed | Reply refused with the plan message; reading follows the dashboard gate |
| Worker down | Feedback is safe in the inbox; the alert comes when the job runs |
| Job runs twice, or late | Same notice id and time: nothing twice |
| Badge read fails | No badge; the page works (as for Requests) |
| Cursor edited by hand | Ignored: first page |
| Markup or emoji in the reply | Stored as text, escaped by React |

## 7. Criteria and edge cases → step and test
| Criterion (P3.md) | Step | Test |
|---|---|---|
| No UPDATE/DELETE for a shop role; shop B can't read or reply | B | `feedback-inbox.test.ts`, `feedback-inbox.authz.test.ts`, grants in `db-foundation.test.ts` |
| Customer sees own feedback and reply only | B, E | `feedback-inbox.test.ts` (RLS), E2E |
| 1 and 2 stars raise one alert each, 3–5 none; pref off keeps row and badge | C | unit (rule), `feedback-alert.test.ts` |
| No offer, claim or ledger action reachable from the feedback pages; no audience uses stars | D | static guard test (imports and fields) |
| Second reply refused; text escaped | B, D | `feedback-inbox.test.ts`, component test |
| Average equals a hand-computed value; none → "No ratings yet" | B, D | `feedback-inbox.test.ts`, component test |
| Erased customer: "Former member", note and reply empty | B | `erasure.test.ts`, `feedback-inbox.test.ts` |
| Member who left: still shown | B | `feedback-inbox.test.ts` |
| Over 1,000 rows: no duplicate or gap across pages | B | `feedback-inbox.test.ts` (same-instant rows too) |
| Two staff replying at once | B | `feedback-inbox.test.ts` (parallel) |
| Restricted shop: reply refused with the plan message | B, D | `feedback-inbox.test.ts`, component test |
| Reply in the customer's data export | B | `dsar-export.test.ts` |
| 1-star feedback → badge → reply → customer sees it | F | `feedback-inbox.spec.ts` |
| Inbox and detail screenshots | F | 320 and 1440, inspected |

## 8. Google
There is no Google rating summary: plan v5 uses no Places API (PRODUCT §7). Replying to Google reviews needs Google's
approval for the Business Profile API and an owner's sign-in with Google, so it is step G: an interface with a fake, behind
the flag `google_review_replies`, off everywhere. **H-62** asks the human whether the client wants it. No step before G
depends on it, and no Google key or call exists until then.

## 9. Simplest defaults taken (DECISIONS 5 Dec)
The shop's notification preference only controls push (P3-07), so an alert always reaches the inbox and the badge. Any
active team member may reply, in the shop's name.
