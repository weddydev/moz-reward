/**
 * The one consent rule for every notification channel (P3-07, security design MUST 9; PRODUCT §9, COMPLIANCE §3).
 * Pure: the database predicates (`marketingConsentSql`, `transactionalPushSql` in src/server/repos/marketing.ts) say the
 * same thing in SQL, and the integration matrix test checks the two agree. Checked at send time, never only when a
 * message is scheduled, so a later opt-out, mute, category change, plan change, leave or erasure always wins.
 *
 * - Marketing (inbox and push alike): a current member (not left), opted in (`true`, never `null` = not asked), shop
 *   not muted, the type's global category on, and the shop's plan allowing marketing (C-140: refused when restricted,
 *   suspended or closed). Never email (the class table refuses it).
 * - Transactional to a customer: always in the inbox; by push unless the shop is muted (muted → inbox only).
 * - Transactional to a shop team: always in the inbox and badge; by push only while the shop's Settings switch for that
 *   notice is on (C-126).
 * - An erased account gets nothing.
 * - An account an admin has blocked (P2-13 `users.blocked_at`) gets no marketing; transactional notices still go
 *   (P3-14, P3-D close security L6).
 */
export type NotificationClass = "transactional" | "marketing";
export type NotificationChannel = "inbox" | "push";

export type ConsentFacts = {
  kind: NotificationClass;
  channel: NotificationChannel;
  recipient: "member" | "team";
  /** `memberships.marketing_opt_in`: null = not asked yet (treated as no). */
  optedIn: boolean | null;
  muted: boolean;
  left: boolean;
  erased: boolean;
  /** `users.blocked_at` is set (an admin block, P2-13). */
  blocked: boolean;
  /** The marketing type's global category is on for this customer (no preferences row = on). */
  categoryOn: boolean;
  /** `planAllows("push-marketing", status)` for the shop. */
  planAllowsMarketing: boolean;
  /** The shop's Settings switch for this team notice (C-126); true when the notice has none. */
  teamSettingOn: boolean;
};

export function mayNotify(f: ConsentFacts): boolean {
  if (f.erased) return false;
  if (f.kind === "marketing") {
    return (
      f.recipient === "member" &&
      !f.left &&
      !f.blocked &&
      f.optedIn === true &&
      !f.muted &&
      f.categoryOn &&
      f.planAllowsMarketing
    );
  }
  if (f.channel === "inbox") return true;
  return f.recipient === "team" ? f.teamSettingOn : !f.muted;
}
