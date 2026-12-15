/**
 * The retention schedule as the code applies it (P2-13 step F; COMPLIANCE §2.6; plan docs/phases/P2-13-plan.md §7).
 * Every row of the COMPLIANCE table maps to the daily `scheduled:retention` job's rule, another job that already
 * removes it, the task that will add the table, or the infrastructure that keeps it (a unit test reads the table and
 * fails on a row nobody handles). Pure data; the statements live in `src/server/repos/retention.ts`.
 */

/** Row rules of the daily retention job, in the order it runs them. */
export const PURGE_RULE_KEYS = [
  "verifications",
  "sessions",
  "deviceSignals",
  "closedRequests",
  "expiryWarnings",
  "revealLogs",
  "fraudFlags",
  "rejectedApplications",
  "recoveries",
  "dataRequests",
  "savedOffers",
  "offerClaims",
  "privateOffers",
  "privateOfferTargets",
  "feedback",
  "suggestions",
  "referrals",
  "pushSubscriptions",
  "pushDeliveries",
  "marketingPushLedger",
  "monthlyRecaps",
  "weeklyOwnerSends",
  "gameSessions",
  // P4-01 step F: a purged listing's photos are released first, then the listing goes (its photo rows and reveals by
  // cascade), then the job deletes the released photos' files.
  "listingPhotos",
  "listings",
  "listingReveals",
  // P4-03: an under-18 answer's date (the 12-month lock), then it goes and the customer may answer again.
  "ageRefusals",
  // P4-08: hashed device signals (C-102) and the fraud rules' marker and counters.
  "deviceSignalRows",
  "fraudAwardEvents",
  "fraudShopAwardDays",
  "fraudCustomerDays",
  "fraudStaffCustomerWeeks",
  // P4-04 (D9): moderation records 2 years after the decision (actions, reports, appeals and strikes go with their
  // item); removal snapshots 2 years after the removal.
  "moderationItems",
  "moderationSnapshots",
  // P4-09: platform broadcasts 24 months after the banner's last day (deliveries first, then the broadcast).
  "broadcastShops",
  "broadcasts",
  // P5-01 (C-314): a data protection complaint 3 years after it was closed (open and acknowledged ones stay).
  "dataComplaints",
] as const;
export type PurgeRuleKey = (typeof PURGE_RULE_KEYS)[number];

export type RetentionHandling =
  | {
      by: "retention";
      rules: readonly (PurgeRuleKey | "notificationMonths" | "auditMonths" | "inactiveFlagged")[];
    }
  | { by: "job"; job: string; note: string }
  | { by: "later"; task: string; note: string }
  | { by: "kept"; note: string };

/** COMPLIANCE §2.6 "Data" column → who removes it. Keys are the table's first column, word for word. */
export const RETENTION_SCHEDULE: Record<string, RetentionHandling> = {
  "Magic-link tokens": { by: "retention", rules: ["verifications"] },
  Sessions: { by: "retention", rules: ["sessions"] },
  "Notifications (inbox)": { by: "retention", rules: ["notificationMonths"] },
  "Rejected / expired requests": { by: "retention", rules: ["closedRequests"] },
  "Cancelled requests and expiry warnings": {
    by: "retention",
    rules: ["closedRequests", "expiryWarnings"],
  },
  "Private feedback": { by: "retention", rules: ["feedback"] },
  Suggestions: { by: "retention", rules: ["suggestions"] },
  // P3-11: invite codes go with their membership and at once on erasure (0108 trigger); referrals by this rule.
  Referrals: { by: "retention", rules: ["referrals"] },
  // P4-07: kept longer while an open fraud flag points to one (0121 guard); erasure deletes them at once (trigger).
  "Game sessions": { by: "retention", rules: ["gameSessions"] },
  // P4-01: the row, its sealed number, photo rows and files 30 days after it ended (sold, ended, removed) or, never
  // ended, expired; erasure deletes a customer's listings at once (0125 trigger).
  "Marketplace listings": { by: "retention", rules: ["listingPhotos", "listings"] },
  // Staff phone reveals (C-116) and marketplace number reveals (P4-03). C-215: a marketplace reveal log outlives its
  // listing's purge and the seller's erasure (no foreign key), pseudonymous, for its own 12 months.
  "Reveal logs": { by: "retention", rules: ["revealLogs", "listingReveals"] },
  // P4-03: only the date of an under-18 answer (the 18+ check never stores the birth month or year); erasure deletes
  // it at once (0126 trigger).
  "Age-check refusals": { by: "retention", rules: ["ageRefusals"] },
  // P4-04: an item whose action still holds a suspension is skipped (the suspension names the action); erasure cuts
  // identities at once (0129 trigger).
  "Moderation records": { by: "retention", rules: ["moderationItems", "moderationSnapshots"] },
  "Device signals": {
    by: "retention",
    // Sessions' raw IP and user agent, and P4-08's hashed device signals (C-102). Push subscriptions (P3-07) have
    // their own row below; marketplace device hashes (P4) join when they arrive.
    rules: ["deviceSignals", "deviceSignalRows"],
  },
  "Fraud flags": { by: "retention", rules: ["fraudFlags"] },
  // P4-09: admins' broadcasts to shops and which shops each reached; the team's inbox rows are notifications.
  "Platform broadcasts": { by: "retention", rules: ["broadcastShops", "broadcasts"] },
  // P4-08: ids, days and counts only; erasure deletes a customer's counters at once (0127 trigger).
  "Fraud rule counters": {
    by: "retention",
    rules: [
      "fraudAwardEvents",
      "fraudShopAwardDays",
      "fraudCustomerDays",
      "fraudStaffCustomerWeeks",
    ],
  },
  "Rejected shop applications": { by: "retention", rules: ["rejectedApplications"] },
  "Account recoveries and data requests": {
    by: "retention",
    rules: ["recoveries", "dataRequests"],
  },
  "Receipts and receipt PDFs": {
    by: "job",
    job: "shops-archive",
    note: "removed with the shop's receipts when a closed shop is archived (P2-12)",
  },
  "Receipt photos": {
    by: "job",
    job: "uploads-sweep",
    note: "variants deleted 12 months after upload (P2-05); the row keeps ids only",
  },
  // Whole monthly partitions past 2 years; P5-07 makes the drop wait for the hourly export (CARRIED).
  "Audit logs": { by: "retention", rules: ["auditMonths"] },
  "Application logs": { by: "kept", note: "infrastructure: log rotation on the host (30 days)" },
  "Backups (dumps, base backups and WAL)": {
    by: "kept",
    note: "infrastructure: backup pruning (P0-15 / P5-12), 35 days",
  },
  "Shop invoices and payment records": {
    by: "later",
    task: "P5-12",
    note: "kept 6 years; no row reaches it before 2032, the removal rule is added with production infrastructure",
  },
  "Inactive customer accounts": { by: "retention", rules: ["inactiveFlagged"] },
  // C-200 (P3-05's bookmarks): erasure deletes them at once; otherwise 30 days after the offer ends.
  "Saved offers": { by: "retention", rules: ["savedOffers"] },
  // C-204 (P3-06's tables): 24 months after the offer ends; erasure deletes a customer's private offers at once.
  "Offer claims and private offers": {
    by: "retention",
    rules: ["offerClaims", "privateOffers", "privateOfferTargets"],
  },
  // P3-07 (MUST 16): subscriptions also go with their session (foreign key) and at once on erasure.
  "Push subscriptions and push records": {
    by: "retention",
    rules: ["pushSubscriptions", "pushDeliveries", "marketingPushLedger"],
  },
  // P3-12: erasure deletes a customer's recaps at once (0109 trigger); otherwise 13 months after each was made.
  "Monthly recaps": { by: "retention", rules: ["monthlyRecaps"] },
  // P3-12: ids and times only; a removed shop or account takes its rows with it (foreign keys).
  "Weekly owner email records": { by: "retention", rules: ["weeklyOwnerSends"] },
  // P3-14 (security design check LOW, DECISIONS 8 Dec): no pruning job; the author link follows the account.
  "Announcements and notice slots": {
    by: "kept",
    note: "with the shop's records, removed with the shop; an erased author stays a scrubbed name, a deleted account clears the link (foreign key)",
  },
  // P5-01 (C-314): erasure removes the text at once (0140 trigger); the record stays pseudonymous until then.
  "Data protection complaints": { by: "retention", rules: ["dataComplaints"] },
  "Notification preferences": {
    by: "kept",
    note: "the customer's own settings while the account exists; deleted on erasure (0099 trigger); category changes are consent records, kept pseudonymous like marketing consents",
  },
  // P5-02: on the customer's phone, not on our servers, so no job: the service worker and the cookie's own lifetime.
  "Copies on the customer's own phone": {
    by: "kept",
    note: "on the device only: public/sw.js stops using a copy after a day and deletes it when the app next opens, sign-out removes all; the moz-push cookie expires after 30 days",
  },
};
