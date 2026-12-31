# Retention schedule

**Status: Draft — requires legal review (H-23). Not legal advice.** Source: COMPLIANCE §2.6. Last updated 10 Nov 2026.

Removal is a scheduled job that deletes or anonymises row by row, except audit logs, which are removed a whole month at a time. The daily retention job is built in task P2-13; data kinds that arrive later are added to it by the task that creates them. Each period has a boundary test (one day before, one day after).

## 1. Periods set in the product rules

| Data | Kept for | Starts from | Removed by | Why this long |
|---|---|---|---|---|
| Sign-in link tokens | 24 hours | Creation | Retention job (P2-13) | Links are valid 15 minutes; a day covers investigation |
| Sessions | The role's session lifetime + 30 days | Expiry | Retention job | Lets a person see recent devices; security review |
| Inbox notifications | 12 months | Creation | Monthly partitions dropped | Reference for the customer |
| Rejected and expired points requests | 24 months | Decision | Retention job | Disputes and fraud patterns |
| Private feedback | 24 months | Creation; text is redacted at once on account deletion | Retention job | Lets a shop see trends; rating and date kept for averages |
| Game sessions and scores | 12 months | Creation | Retention job (added in P4-07) | Leaderboards are weekly; a year covers abuse review |
| Marketplace listings and seller contact number | 30 days after the listing ends | Expiry, sale or removal | Retention job (added in P4-01) | Appeals and reports after a listing ends |
| Number-reveal logs | 12 months | Reveal | Retention job (added in P4-03) | Safety investigations |
| Device signals | 90 days | Last sighting (a repeat capture of the same signal moves it); account erasure deletes them at once | Retention job (added in P4-08, with a guard that refuses younger rows) | Fraud patterns are short-lived |
| Receipt photos | 12 months | Upload | Retention job | Refund and dispute window |
| Audit logs | 2 years | Month of the event | Whole monthly partition dropped | Accountability; security investigations |
| Application logs | 180 days | Written | Log rotation on the server | Fault finding, security investigations; India asks for 180 days (DPIA section 5H) |
| Backups (dumps, base backups, write-ahead logs) | 35 days | Creation | Storage lifecycle rule and wal-g retention | Recovery; this is why erasure completes in backups within 35 days |
| Shop invoices and payment records (with the tax number printed on them) | 6 years | End of the financial year | Retention job | Accounting records |
| Tax number saved for a shop outside the UK (`shop_tax_numbers`) | Until the shop removes it, or 30 days after the shop closes | The shop empties the field, or its closed record is archived | The shop's owner or our admin owner or finance; the archive job (daily) | Only for the next invoice; the copy on an issued invoice follows the row above |
| Address on a closed team invite | 30 days, then a placeholder; the record itself stays with the shop's records | The invite was accepted, revoked or expired | The hourly invite sweep (`staff-invites-sweep`) | Lets an owner see and re-send a recent invite; after that nothing needs the address. An invite that expired unused is closed (revoked) at the same time, so it leaves the owner's Staff list and can't be re-sent. An expired owner invite of a new shop with no active owner keeps it while an admin may still re-send it, at most until 30 days after the shop closed. Two-step set-up links and admin invites are not covered yet |
| Saved offers (a customer's bookmarks) | 30 days after the offer ends, is stopped or is removed | The offer's end | Retention job (P2-13) | A bookmark of an offer that has ended has no use and no dispute value |
| Offer claims (with their claim codes), private-offer responses and targets | 24 months after the offer ends, is stopped or is removed (proposed in G3; solicitor to confirm) | The offer's end | Retention job (P2-13) | Disputes about a claim and repeat patterns, as rejected requests; a customer's private-offer responses go at once on deletion |
| Inactive customer accounts | Reviewed at 24 months without activity | Last activity | Notice to the customer, then erasure; never automatic without notice | Data minimisation |
| Frozen progress after leaving a shop | 30 days | Leaving | Points expiry job (P1-13) | Lets a customer rejoin |
| Redemption codes | 15 minutes live | Creation | Voided on expiry | Single use |
| Points ledger | Not removed | — | — | Holds no personal data: membership IDs only. Erasure leaves it pseudonymous |

## 2. Gaps: data with no period in the product rules

These appear in the ROPA with a ⚠. We propose a period for each so the retention job has something to enforce. The solicitor confirms or changes them; COMPLIANCE §2.6 is then updated.

| # | Data | Proposed period | Reasoning |
|---|---|---|---|
| G1 | Approved points requests and receipt records (not the photo) | Life of the account, then anonymised with the profile; README question 7 asks whether shops need longer for their own accounts | The customer's purchase history is part of the service |
| G2 | Push subscriptions | Removed when the browser reports them gone, on sign-out, on account deletion, or after 90 days without use | They stop working on their own; no reason to keep dead ones |
| G3 | Offer claims, private-offer responses | 24 months after the offer ends (applied from P2-13 step H2, §1; solicitor to confirm) | Same as rejected requests: disputes and patterns (saved offers: §1, 30 days) |
| G4 | Birthday and win-back suggestion drafts | 12 months | Only needed to stop a repeat in the same cycle |
| G5 | Reports, moderation decisions, strikes, appeals, review-rule flags | 24 months after the decision | Online Safety Act record-keeping; repeat-offender history |
| G6 | Fraud flags and their evidence | 24 months after the flag is closed | Repeat patterns; evidence for a reversal dispute |
| G7 | Analytics events | 13 months | Year-on-year comparison; already anonymised |
| G8 | Data export files | 7 days, then deleted from storage | The download link expires; the file is sensitive |
| G9 | Records of rights requests and data protection complaints | Rights requests: 24 months after they finish. Complaints: 3 years after closure | Evidence that deadlines were met |
| G10 | Rejected shop applications | 12 months | Duplicate and abuse checks |
| G11 | Incident and breach records | 6 years | Accountability to the regulator |

## 3. What erasure does to each kind

An account deletion does not wait for these periods. See [DSAR_AND_ERASURE.md](DSAR_AND_ERASURE.md) §5 for the full cascade. In short: the profile is anonymised at once, listings are removed, feedback text is redacted, live codes are voided, sessions and push subscriptions are revoked; the ledger and audit rows stay because they hold only IDs; backups age out within 35 days.

## 4. Suspended and closed shops

- A closed shop's page shows the closure notice and reward deadline for 30 days, then is archived.
- Member data for a closed shop follows the customer's account, not the shop.
- Shop invoices and payment records stay 6 years whatever the shop's state.
