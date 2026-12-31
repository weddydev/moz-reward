/**
 * The audit catalogue (P2-15, plan docs/phases/P2-15-plan.md §3; SECURITY §12): every action the code writes to
 * `audit_logs`, with its label for the Audit log page, the entity it names, its category, whether SECURITY §12 lists
 * it (`sensitive`: the checklist test `tests/integration/audit-checklist.test.ts` proves each one writes its row) and
 * which meta keys hold typed text (`freeText`: masked by the viewer, replaced by a placeholder in the CSV export,
 * design check MEDIUM 2).
 *
 * `AuditAction` (the keys) is the type of every audit writer's `action`, and the static test
 * (`audit-catalog.test.ts`) fails when an audit entry in `src/` passes an action that isn't a literal (design check
 * LOW 5) or a catalogue entry has no use, so the Audit log's action filter always lists exactly what can be found.
 */

export const AUDIT_CATEGORIES = {
  "sign-in": "Sign-ins",
  "role-change": "Role changes",
  approval: "Approvals and rejections",
  reversal: "Reversals",
  redemption: "Redemptions",
  offer: "Offers",
  billing: "Plans and payments",
  "data-export": "Data exports",
  "view-as": "View as shop",
  "admin-read": "Admin reads",
  system: "System sweeps and jobs",
  "admin-team": "Admin team",
  account: "Customer accounts",
  "shop-team": "Shop teams",
  shop: "Shops and settings",
  membership: "Memberships",
  tags: "Tags and kits",
  security: "Security and flags",
  moderation: "Moderation",
} as const;
export type AuditCategory = keyof typeof AUDIT_CATEGORIES;

export type AuditCatalogEntry = {
  label: string;
  /** The entity the row names; null when it varies by call (admin reads, view-as pages, key rotation). */
  entity: string | null;
  category: AuditCategory;
  /** Listed in SECURITY §12: the checklist test proves the row is written. */
  sensitive: boolean;
  /** Meta keys that hold text a person typed (masked at read, placeholder in the export). */
  freeText: readonly string[];
};

const entry = (
  label: string,
  entity: string | null,
  category: AuditCategory,
  opts: { sensitive?: boolean; freeText?: readonly string[] } = {},
): AuditCatalogEntry => ({
  label,
  entity,
  category,
  sensitive: opts.sensitive ?? false,
  freeText: opts.freeText ?? [],
});
const S = { sensitive: true } as const;

export const AUDIT_CATALOG = {
  // Sign-ins (SECURITY §12: staff and admin, success and failure)
  "auth.sign_in": entry("Signed in", "session", "sign-in", S),
  "auth.sign_in_failed": entry("Sign-in failed", "user", "sign-in", S),
  "auth.lockout": entry("Account locked after failed sign-ins", "user", "sign-in", S),
  // Google Play reviewers' sign-in (W7): one row per judged try, the outcome only.
  "auth.review_sign_in": entry("Play review sign-in tried", "user", "sign-in", S),
  // Break-glass owner (P5-07 plan row 7): every sign-in alerts; made and removed only by the break-glass CLI.
  "auth.break_glass_sign_in": entry("Break-glass sign-in", "user", "sign-in", S),
  "auth.break_glass_created": entry("Break-glass account created", "user", "admin-team", S),
  "auth.break_glass_removed": entry("Break-glass account removed", "user", "admin-team", S),
  // Passkeys (P5-07 plan row 6, HIGH-3): adding or removing one is a step-up change, audited and emailed.
  "auth.passkey_added": entry("Passkey added", "passkey", "security", S),
  "auth.passkey_removed": entry("Passkey removed", "passkey", "security", S),
  // A forgotten password, by emailed link (P5-14, docs/plans/fu-A-pwreset.md rule 10)
  "auth.password_reset_requested": entry("Password link asked for", "user", "security", S),
  "auth.password_reset_link_made": entry("Password link made for its email", "user", "security"),
  "auth.password_reset_link_sent": entry("Password link emailed", "user", "security", S),
  "auth.password_reset_refused": entry("Password link refused", "user", "security", S),
  "auth.password_reset_completed": entry(
    "Password changed with an emailed link",
    "user",
    "security",
    S,
  ),

  // Admin team (P2-15)
  "admin.invite": entry("Admin invited", "admin_invite", "admin-team", S),
  "admin.invite_link_made": entry("Admin invite link made", "admin_invite", "admin-team"),
  "admin.invite_sent": entry("Admin invite emailed", "admin_invite", "admin-team"),
  "admin.invite_resent": entry("Admin invite re-sent", "admin_invite", "admin-team"),
  "admin.invite_revoked": entry("Admin invite revoked", "admin_invite", "admin-team"),
  "admin.invite_enrolled": entry(
    "Authenticator set up under an admin invite",
    "admin_invite",
    "admin-team",
  ),
  // Accepting grants admin rights (or re-activates them): a role change (P2-15 security review L-5).
  "admin.invite_accepted": entry("Admin invite accepted", "admin_invite", "role-change", S),
  "admin.invite_accept_refused": entry("Admin invite accept refused", "admin_invite", "admin-team"),
  "admin.invite_credential_swept": entry(
    "Unused admin invite password removed",
    "user",
    "admin-team",
  ),
  "admin.role_changed": entry("Admin role changed", "admin_member", "role-change", S),
  "admin.removed": entry("Admin removed", "admin_member", "admin-team", S),
  "admin.second_factor_reset": entry(
    "Admin two-step verification reset",
    "admin_member",
    "admin-team",
    S,
  ),
  "admin.second_factor_reset_refused": entry(
    "Admin two-step verification reset refused",
    "admin_member",
    "admin-team",
    S,
  ),
  "admin.password_reset_sent": entry("Password link sent by an admin", "user", "admin-team", S),
  "recovery.cancelled": entry("Account recovery cancelled (opener removed)", "user", "admin-team"),
  "admin.read": entry("Admin read", null, "admin-read", S),
  "audit.export": entry("Audit log exported", "audit_logs", "data-export", S),

  // Applications, plans and billing
  "application.activate": entry(
    "Application approved and shop activated",
    "application",
    "approval",
    S,
  ),
  "application.reject": entry("Application rejected", "application", "approval", S),
  "application.note": entry("Application note added", "application", "shop"),
  "plan.transition": entry("Plan state changed", "shop", "billing", S),
  "plan.renew": entry("Plan renewed", "plan", "billing", S),
  "payment.record": entry("Payment recorded", "payment", "billing", S),
  "invoice.issue": entry("Invoice issued", "invoice", "billing", S),
  "invoice.download": entry("Invoice downloaded", "invoice", "billing"),
  "invoice.download_not_ready": entry("Invoice download asked before ready", "invoice", "billing"),
  "invoice_settings.save": entry("Invoice settings saved", "invoice_settings", "billing"),
  "plan_prices.save": entry("Prices outside the UK saved", "plan_prices", "billing", S),
  "credit_note.issue": entry("Credit note issued", "credit_note", "billing", S),
  "credit_note.download": entry("Credit note downloaded", "credit_note", "billing"),
  "featured_slot.create": entry("Featured slot booked", "featured_slot", "billing"),
  "featured_slot.update": entry("Featured slot moved", "featured_slot", "billing"),
  "featured_slot.cancel": entry("Featured slot cancelled", "featured_slot", "billing"),
  "featured_slot.payment": entry("Featured slot payment recorded", "featured_slot", "billing", S),
  "credit_note.download_not_ready": entry(
    "Credit note download asked before ready",
    "credit_note",
    "billing",
  ),

  // Shops (admin) and shop settings
  "shop.tax_number": entry("Shop tax number set or cleared", "shop", "billing"),
  "shop.suspend": entry("Shop suspended", "shop", "shop", { freeText: ["reason"] }),
  "shop.restore": entry("Shop restored", "shop", "shop", { freeText: ["reason"] }),
  "shop.close": entry("Shop closed", "shop", "shop", { freeText: ["reason"] }),
  "shop.social_link_removed": entry("Shop social link removed", "shop", "shop", {
    freeText: ["reason"],
  }),
  "shop.archive": entry("Shop archived", "shop", "shop"),
  // TEMPORARY (T-34, P6-01): the one-off move of the UK demo shops to production; written by its CLI.
  "shop.export": entry("Shop's data exported for the move to production", "shop", "data-export", S),
  "shop.import": entry("Shop moved in from staging", "shop", "shop", S),
  "shop.move_sign_in_closed": entry(
    "Staging sign-in closed for people moved to production",
    "system",
    "account",
  ),
  "shop.owner_invite_sent": entry("Shop owner invite emailed", "staff_invite", "shop-team"),
  "shop.owner_invite_resend": entry("Shop owner invite re-sent", "staff_invite", "shop-team"),
  "shop.settings.profile": entry("Shop profile saved", "shops", "shop"),
  "shop.settings.location": entry("Shop location saved", "shops", "shop"),
  "shop.settings.business": entry("Shop business details saved", "shops", "shop"),
  "shop.settings.quick-picks": entry("Quick picks saved", "shops", "shop"),
  "shop.settings.social": entry("Shop social links saved", "shops", "shop"),
  "shop.settings.hours": entry("Opening hours saved", "shop_hours", "shop"),
  "shop.settings.closures": entry("Closures saved", "shop_closures", "shop"),
  "shop.settings.notifications": entry("Shop notifications saved", "shops", "shop"),
  "shop.settings.gallery-order": entry("Gallery reordered", "shop_gallery", "shop"),
  "shop.settings.gallery-remove": entry("Gallery photo removed", "shop_gallery", "shop"),
  "shop.settings.logo-remove": entry("Logo removed", "shops", "shop"),
  "shop.settings.cover-remove": entry("Cover photo removed", "shops", "shop"),
  "loyalty_programme.save": entry("Loyalty programme saved", "shop", "shop"),
  "loyalty_programme.happy_hours_save": entry("Happy hours saved", "shop", "shop"),
  "referral_settings.save": entry("Referral bonus saved", "shop", "shop"),
  "game_reward_settings.update": entry("Game reward settings saved", "shop", "shop"),
  "game_board.opt_in": entry("Leaderboard switched on (consent)", "user", "account"),
  "game_board.opt_out": entry("Leaderboard switched off", "user", "account"),
  "happy_hour.notice_skipped": entry("Happy hour notice not sent", "shop", "offer"),

  // Shop teams
  "staff.invite": entry("Staff invited", "staff_invite", "shop-team"),
  "staff.invite_resent": entry("Staff invite re-sent", "staff_invite", "shop-team"),
  "staff.invite_sent_later": entry("Staff invite emailed", "staff_invite", "shop-team"),
  "staff.invite_revoked": entry("Staff invite revoked", "staff_invite", "shop-team"),
  "staff.invite_accepted": entry("Staff invite accepted", "staff_invite", "shop-team"),
  // An admin owner's two-step reset of a shop member, its link, and the new authenticator (P5-14).
  "staff.second_factor_reset": entry("Two-step verification reset", "user", "shop-team", S),
  "staff.second_factor_reset_refused": entry(
    "Two-step verification reset refused",
    "user",
    "shop-team",
    S,
  ),
  "staff.second_factor_link_made": entry("Two-step reset link made", "staff_invite", "shop-team"),
  "staff.second_factor_link_sent": entry(
    "Two-step reset link emailed",
    "staff_invite",
    "shop-team",
  ),
  "staff.second_factor_enrolled": entry(
    "New authenticator set up after a two-step reset",
    "staff_invite",
    "shop-team",
  ),
  "staff.second_factor_reenrolled": entry(
    "Two-step verification back on after a reset",
    "staff_invite",
    "shop-team",
  ),
  "staff.invite_password_set": entry("Password set under a staff invite", "user", "shop-team"),
  "staff.invite_credential_removed": entry(
    "Unused staff invite password removed",
    "user",
    "shop-team",
  ),
  "staff.role_changed": entry("Staff role changed", "shop_staff", "role-change", S),
  "staff.ownership_transferred": entry(
    "Shop ownership transferred",
    "shop_staff",
    "role-change",
    S,
  ),
  "staff.updated": entry("Staff permissions changed", "shop_staff", "shop-team"),
  "staff.deactivated": entry("Staff removed", "shop_staff", "shop-team"),

  // Requests, approvals, reversals, redemptions
  "point_request.approve": entry("Points request approved", "point_request", "approval", S),
  "point_request.reject": entry("Points request rejected", "point_request", "approval", S),
  "point_request.route_to_owner": entry(
    "Points request sent to the owner",
    "point_request",
    "approval",
  ),
  "ledger.reverse": entry("Award reversed", "receipt", "reversal", S),
  "redemption.code_created": entry("Reward code created", "reward", "redemption"),
  "redemption.confirmed": entry("Reward redeemed", "reward", "redemption", S),
  "redemption.budget_exhausted": entry("Wrong-code budget used up", "shop", "redemption"),
  "fraud_flag.raise": entry("Fraud flag raised", "receipt", "security"),
  "fraud_flag.raise_referral": entry("Referral fraud flag raised", null, "security"),
  "fraud_flag.raise_game": entry("Game score fraud flag raised", "game_player_day", "security"),
  "fraud_flag.raise_request": entry("Far-from-shop fraud flag raised", "point_request", "security"),
  "fraud_flag.raise_device": entry("Device fraud flag raised", null, "security"),
  // P4-08 (plan §4): the fraud monitor's review outcomes (admin) and the worker's finish of a money or team action.
  "fraud_flag.dismiss": entry("Fraud flag dismissed", "fraud_flag", "security", {
    freeText: ["note"],
  }),
  "fraud_flag.confirm": entry("Fraud flag confirmed, no action", "fraud_flag", "security", {
    freeText: ["note"],
  }),
  "fraud_flag.reverse": entry(
    "Award reversal asked for from a fraud flag",
    "fraud_flag",
    "reversal",
  ),
  "fraud_flag.act": entry("Customer suspended from a fraud flag", "fraud_flag", "security"),
  "fraud_flag.suspend_staff": entry(
    "Team member suspension asked for from a fraud flag",
    "fraud_flag",
    "security",
    { freeText: ["note"] },
  ),
  "fraud_flag.contact_shop": entry("Shop contacted about a fraud flag", "fraud_flag", "security"),
  "fraud_flag.void_game_session": entry(
    "Game session void asked for from a fraud flag",
    "fraud_flag",
    "security",
    { freeText: ["note"] },
  ),
  "fraud_flag.retry": entry("Failed fraud flag action retried", "fraud_flag", "security"),
  "fraud_flag.action_done": entry("Fraud flag action carried out", "fraud_flag", "security"),
  "fraud_flag.action_failed": entry("Fraud flag action failed", "fraud_flag", "security"),

  // Offers
  "offer.create": entry("Offer created", "offer", "offer"),
  "offer.update": entry("Offer updated", "offer", "offer"),
  "offer.publish": entry("Offer published", "offer", "offer", S),
  "offer.end_early": entry("Offer ended early", "offer", "offer"),
  "offer.notice_not_sent": entry("Offer notification not sent", "offer", "offer"),
  "offer.delete_draft": entry("Offer draft deleted", "offer", "offer"),
  "offer.removed": entry("Offer removed", "offer", "offer"),
  "offer.private_sent": entry("Private offer sent", "offer", "offer"),
  "announcement.scheduled": entry("Announcement scheduled", "announcement", "offer"),
  "announcement.cancelled": entry("Announcement cancelled", "announcement", "offer"),
  "announcement.not_sent": entry("Announcement not sent", "announcement", "offer"),
  "offer.claimed": entry("Offer claimed", "offer", "offer"),
  "offer.claim_code_created": entry("Offer claim code created", "offer", "offer"),
  "offer.claim_confirmed": entry("Offer claim confirmed", "offer", "offer"),
  "suggestion.sent": entry("Suggestion sent", "suggestion", "offer"),
  "suggestion.closed": entry("Suggestion closed unsent", "suggestion", "offer"),
  "suggestion.skipped": entry("Suggestion skipped", "suggestion", "offer"),
  "suggestion.settings_saved": entry("Suggestions settings saved", "shop", "offer"),

  // Memberships
  "membership.join": entry("Joined a shop", "membership", "membership"),
  "membership.leave": entry("Left a shop", "shop", "membership"),
  "membership.mute": entry("Shop notifications muted", "shop", "membership"),
  "membership.unmute": entry("Shop notifications unmuted", "shop", "membership"),
  "feedback.replied": entry("Feedback replied to", "feedback", "membership"),

  // Customers (shop side) and customer accounts (admin)
  "customer.export_requested": entry(
    "Customer list export requested",
    "customer_export",
    "data-export",
    S,
  ),
  "customer.export_ready": entry("Customer list export ready", "customer_export", "data-export"),
  "customer.export_failed": entry("Customer list export failed", "customer_export", "data-export"),
  "customer.export_downloaded": entry(
    "Customer list downloaded",
    "customer_export",
    "data-export",
    S,
  ),
  "customer.phone_search": entry("Customers searched by phone", "shop", "account"),
  "customer.note_saved": entry("Customer note saved", "membership", "account"),
  "customer.note_removed": entry("Customer note removed", "membership", "account"),
  "customer.search": entry("Customer search (admin)", "user", "account"),
  "customer.search_refused": entry("Customer search refused", "user", "account"),
  "customer.block": entry("Customer account blocked", "user", "account", S),
  "customer.unblock": entry("Customer account unblocked", "user", "account"),
  "customer.age_refusal_cleared": entry("Under-18 answer cleared", "user", "account"),
  "customer.recovery_open": entry("Account recovery opened", "user", "account"),
  "customer.recovery_refused": entry("Account recovery refused", "user", "account"),
  "customer.recovery_email_confirmed": entry(
    "Recovery email confirmed",
    "account_recovery",
    "account",
  ),
  "customer.recovery_approve": entry("Account recovery approved", "user", "account"),
  "customer.recovery_approve_refused": entry(
    "Account recovery approval refused",
    "user",
    "account",
  ),
  "customer.recovery_cancel": entry("Account recovery cancelled", "user", "account"),
  "customer.recovery_complete": entry("Account recovery completed", "user", "account"),
  "customer.recovery_failed": entry("Account recovery failed", "user", "account"),
  "customer.erase_requested": entry("Erasure requested", "user", "account"),
  "customer.deletion_requested": entry(
    "Account deletion requested by the customer",
    "user",
    "account",
  ),
  // P5-01 (C-314): a data protection complaint; meta carries its id only, never the text.
  "customer.complaint_made": entry("Data protection complaint made", "data_complaint", "account"),
  "admin.complaint_acknowledged": entry(
    "Data protection complaint acknowledged",
    "data_complaint",
    "account",
  ),
  "admin.complaint_closed": entry("Data protection complaint closed", "data_complaint", "account"),
  "profile.updated": entry("Profile updated by the customer", "user", "account"),
  "customer.erase_refused": entry("Erasure refused", "user", "account"),
  "customer.erase": entry("Customer account erased", "user", "account", S),
  "data_request.opened": entry("Data request opened", "data_request", "data-export"),
  "data_request.ready": entry("Data export ready", "data_request", "data-export"),
  "data_request.failed": entry("Data export failed", "data_request", "data-export"),
  "data_request.cancelled": entry("Data request cancelled", "data_request", "data-export"),
  "data_request.downloaded": entry("Data export downloaded", "data_request", "data-export", S),

  // View as shop (SECURITY §12)
  "view_as.start": entry("View as shop started", "shop", "view-as", S),
  "view_as.page": entry("Page viewed as shop", null, "view-as", S),
  "view_as.end": entry("View as shop ended", "shop", "view-as", S),

  // Tags and kits
  "nfc_tag_batch.created": entry("Tag batch created", "nfc_tag_batch", "tags"),
  "nfc_tag_batch.tags_written": entry("Tag batch written", "nfc_tag_batch", "tags"),
  "nfc_tag_batch.regenerated": entry("Tag batch regenerated", "nfc_tag_batch", "tags"),
  "nfc_tag_batch.sheet_downloaded": entry("Tag sheet downloaded", "nfc_tag_batch", "tags"),
  "nfc_tag_batch.sheet_not_ready": entry("Tag sheet asked before ready", "nfc_tag_batch", "tags"),
  "nfc_tag_batch.marked_shipped": entry("Tag batch marked shipped", "nfc_tag_batch", "tags"),
  "nfc_tag_batch.marked_active": entry("Tag batch marked active", "nfc_tag_batch", "tags"),
  "nfc_tag.replacement_requested": entry("Tag replacement requested", "nfc_tag", "tags"),
  "nfc_tag.replacement_sent": entry("Replacement tag sent", "nfc_tag", "tags"),
  "nfc_tag.replaced": entry("Tag replaced", "nfc_tag", "tags"),
  "nfc_tag.replacement_cancelled": entry("Tag replacement cancelled", "nfc_tag", "tags"),

  // System and security
  "system.sweep": entry("System sweep", "outbox", "system", S),
  "system.replay": entry("Outbox replayed", "outbox", "system"),
  "integrity.run_requested": entry("Reconciliation run requested", "integrity_issues", "system"),
  "load_seed.run": entry("Load-test data seeded or removed (staging)", "load_seed", "system"),
  "synthetic.check": entry(
    "Synthetic check ran (test account session minted and removed)",
    "synthetic_check",
    "system",
  ),
  "demo.seed_as_owner": entry("Demo seed published offers as the demo owner", "shop", "system"),
  "demo.seed_market": entry(
    "Demo seed wrote the Market and the game board as demo people",
    "marketplace",
    "system",
  ),
  "job.retry": entry("Failed job retried", "failed_job", "system"),
  "job.discard": entry("Failed job discarded", "failed_job", "system"),
  "job.discard_like": entry("Failed file jobs discarded in bulk", "failed_job", "system"),
  "job.retry_succeeded": entry("Retried job succeeded", "failed_job", "system"),
  "job.retry_failed_again": entry("Retried job failed again", "failed_job", "system"),
  "job.retry_unavailable": entry("Retry not possible (job data expired)", "failed_job", "system"),
  "job.retry_stuck": entry("Retry didn't report back", "failed_job", "system"),
  "keys.reencrypt": entry("Data re-encrypted under a new key", null, "security"),
  "keys.rehash": entry("Phone lookup values made again with a new key", null, "security"),
  "feature_flag.set": entry("Feature flag set", "feature_flag", "security"),
  "content.review_help_daily_update": entry(
    "Review help drafts per customer per day changed",
    "content_setting",
    "security",
  ),
  "content.award_cap_update": entry(
    "Platform cap per award changed",
    "content_setting",
    "security",
  ),
  // P4-09 (plan §2 decision 8): a Content settings save. Full from/to, or for the keyword lists the capped diff with
  // counts and sha-256 fingerprints; both versions (`fromUpdatedAt`, `toUpdatedAt`) on every row.
  "content.setting_update": entry("Content setting changed", "content_setting", "security"),
  "game.platform_settings_update": entry(
    "Stack the Gold platform settings changed",
    "game_platform_settings",
    "security",
  ),
  // P4-09 (plan §4): a platform broadcast scheduled (or sent now) and cancelled by an admin owner, and sent by the job
  // (shops reached and notices written). The text stays on the broadcast row.
  "broadcast.scheduled": entry("Broadcast scheduled", "broadcast", "security"),
  "broadcast.cancelled": entry("Broadcast cancelled", "broadcast", "security"),
  "broadcast.sent": entry("Broadcast sent", "broadcast", "system"),
  // P4-04 (plan §7; SECURITY §12 "moderation actions"): a decision on a queue item, an appeal's decision, and a
  // moderator opening a listing or seller without a report. The reason is the moderator's own words.
  "moderation.decide": entry("Moderation decision", "moderation_item", "moderation", {
    ...S,
    freeText: ["reason"],
  }),
  "moderation.appeal_decide": entry("Appeal decided", "moderation_appeal", "moderation", {
    ...S,
    freeText: ["reason"],
  }),
  "moderation.on_sight_open": entry(
    "Opened for moderation without a report",
    "moderation_item",
    "moderation",
  ),
} as const satisfies Record<string, AuditCatalogEntry>;

export type AuditAction = keyof typeof AUDIT_CATALOG;

export const AUDIT_ACTIONS = Object.keys(AUDIT_CATALOG) as AuditAction[];

export const isAuditAction = (value: string): value is AuditAction =>
  Object.prototype.hasOwnProperty.call(AUDIT_CATALOG, value);

/** The catalogue entry, or a neutral one for a historical action no longer written. */
export function auditEntry(action: string): AuditCatalogEntry {
  return isAuditAction(action) ? AUDIT_CATALOG[action] : entry(action, null, "system");
}

/** Entities named by calls whose entity varies (`admin.read`, `view_as.page`, `keys.reencrypt`, `keys.rehash`). */
const VARYING_ENTITIES = [
  "admin_member",
  "application",
  "credit_note",
  "customers",
  "data_request",
  "invoice",
  "nfc_tag",
  "offer",
  "overview",
  "plan",
  "shop",
  "user",
  "audit_logs",
  "system",
] as const;

/** Every entity the Audit log's entity filter offers, sorted. */
export const AUDIT_ENTITIES: readonly string[] = [
  ...new Set([
    ...Object.values(AUDIT_CATALOG as Record<string, AuditCatalogEntry>).flatMap((e) =>
      e.entity ? [e.entity] : [],
    ),
    ...VARYING_ENTITIES,
  ]),
].sort();
