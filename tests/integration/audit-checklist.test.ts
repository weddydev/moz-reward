import { existsSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { AUDIT_CATALOG, type AuditAction, type AuditCatalogEntry } from "@/lib/audit-catalog";

/*
 * The audit checklist (P2-15 plan §3, §11; SECURITY §12; brief: "audit log complete for all P0–P2 sensitive
 * actions"). Every catalogue entry marked `sensitive` names the test that performs the action on fresh fixtures and
 * asserts its row (action, entity, actor; no PII in meta). This test proves each named test exists with that exact
 * title and that its body asserts that action, and fails when a sensitive entry has no test named here.
 * Sign-ins and view-as page views are asserted over HTTP / page renders in the files named.
 */

type Proof = { file: string; title: string };

const T = (file: string, title: string): Proof => ({ file: `tests/integration/${file}`, title });

const ADMIN_TEAM = "admin-team.test.ts";
const PASSWORD_RESET = "password-reset-service.test.ts";
const ACTIVATION = "applications-activation.test.ts";

const CHECKLIST: Partial<Record<AuditAction, Proof>> = {
  // Sign-ins (staff and admin, success and failure)
  "auth.sign_in": T(
    "auth-flows.test.ts",
    "password-only session is not MFA verified; after enrolment sign-in requires TOTP and marks the session",
  ),
  "auth.sign_in_failed": T(
    "staff-login.test.ts",
    "a wrong password on a real staff account writes auth.sign_in_failed; an unknown address writes nothing",
  ),
  "auth.lockout": T(
    "staff-login.test.ts",
    "a lockout raises one alert, writes an audit row and emails the owner once; unknown emails get no mail",
  ),
  // Google Play reviewers' sign-in (W7)
  "auth.review_sign_in": T(
    "review-sign-in.test.ts",
    "[P5-13] the right email and code give one 2-hour session for the review account, on record without either",
  ),
  // Break-glass owner (P5-07 plan row 7)
  "auth.break_glass_sign_in": T(
    "break-glass.test.ts",
    "[P5-07] a sign-in writes the audit row and the alert's outbox row; the relay's first run delivers the email",
  ),
  "auth.break_glass_created": T(
    "break-glass.test.ts",
    "[P5-07] creates a sealed owner with a verified TOTP, a password and its audit row; a second one is refused",
  ),
  "auth.break_glass_removed": T(
    "break-glass.test.ts",
    "[P5-07] remove deletes its sessions, factor, password and admin row and frees the address",
  ),
  // Passkeys (P5-07 HIGH-3)
  "auth.passkey_added": T(
    "passkey-step-up.test.ts",
    "a new passkey writes its audit row and the email in one go",
  ),
  "auth.passkey_removed": T(
    "passkey-step-up.test.ts",
    "removal needs a passkey-remove grant for that passkey; it writes the audit row and the email",
  ),
  // A forgotten password (P5-14)
  "auth.password_reset_requested": T(
    PASSWORD_RESET,
    "answers before anything is looked up; then one link, its mail and its audit row, ids only",
  ),
  "auth.password_reset_link_sent": T(
    PASSWORD_RESET,
    "the token is made when it is mailed, sits after the #, and is nowhere else; `sent` follows the provider",
  ),
  "auth.password_reset_refused": T(
    PASSWORD_RESET,
    "a removed admin, the break-glass account and someone without a password get no mail; each is on record",
  ),
  "auth.password_reset_completed": T(
    PASSWORD_RESET,
    "the new password works and still needs the code, the old one doesn't; sessions end, the factors stay",
  ),
  // Admin team, admin reads, the audit export
  "admin.invite": T(
    ADMIN_TEAM,
    "stores only the hash, queues the mail, the job mails a fresh link; audits without the address; expires in 72 h",
  ),
  "admin.invite_accepted": T(
    ADMIN_TEAM,
    "L6: each refusal is audited; `join` adds the admin row and ends the account's sessions",
  ),
  "admin.role_changed": T(
    ADMIN_TEAM,
    "M7/M9: a role change ends the target's sessions and mails them; demoting an owner revokes the invites they sent",
  ),
  "admin.removed": T(
    ADMIN_TEAM,
    "M7: removal ends sessions, revokes the invites they sent, cancels the recoveries they opened, mails them; no way back but a new invite",
  ),
  "admin.second_factor_reset": T(
    ADMIN_TEAM,
    "H2/M9: a reset clears TOTP, passkeys, trust-device records and sessions, replaces the re-enrolment invite (24 h) and alerts the owners",
  ),
  "admin.second_factor_reset_refused": T(
    ADMIN_TEAM,
    "[P5-14] a refused reset is on record with its reason, and changes nothing",
  ),
  "admin.password_reset_sent": T(
    "password-link.test.ts",
    "another admin, a shop owner and a staff member get one: ids only, on record with how they were checked, never shown",
  ),
  "staff.second_factor_reset": T(
    "staff-second-factor-reset.test.ts",
    "clears the factor and sessions, queues the mails and audits both answers, with no token or address anywhere",
  ),
  "staff.second_factor_reset_refused": T(
    "staff-second-factor-reset.test.ts",
    "a lost number with a check that rings it",
  ),
  "admin.read": T(
    "admin-customers.test.ts",
    "shows the profile with a masked phone, memberships, blocks and history, and audits the read",
  ),
  "shop.export": T(
    "shop-move-export.test.ts",
    "a real export writes one shop.export row per shop, with counts and the archive's hash, and the list 0600",
  ),
  "shop.import": T(
    "shop-move-import.test.ts",
    "dry run changes nothing; the import brings every copied value, other keys, no access, and a second one changes nothing",
  ),
  "audit.export": T(
    "audit-log-viewer.test.ts",
    "streams a formula-safe CSV with free text replaced, counted and streamed in one snapshot, and audits it",
  ),
  // Approvals and rejections, reversals, redemptions, offer publish
  "application.activate": T(
    ACTIVATION,
    "[P2-09] activation writes the shop, tag, programme v1, plan, payment, invoice, owner invite, outbox and audit rows in one go",
  ),
  "application.reject": T(
    ACTIVATION,
    "[P2-09] reject: owner/support only, reason 10–500, decided once; activation after a rejection and rejection after an activation are refused",
  ),
  "point_request.approve": T(
    "approvals.test.ts",
    "[P1-12] writes the request, ledger, membership, receipt, notice, hints and audit in one transaction",
  ),
  "point_request.reject": T(
    "approvals.test.ts",
    "[P1-12] an owner rejects an awaiting request; a blank note is stored as none",
  ),
  "ledger.reverse": T(
    "approvals.test.ts",
    "[P1-18] a member who left after the award: the reversal still goes through (leaving never dodges a correction)",
  ),
  "redemption.confirmed": T(
    "redemptions.test.ts",
    "[P1-16] confirm redeems the reward once, with a 0-gold redeem entry, an event, a notice and audit",
  ),
  "offer.publish": T(
    "offers.test.ts",
    "[P3-04] a draft saves without a banner or dates; publishing it runs every rule with the publish clock",
  ),
  // Moderation actions (P4-04)
  "moderation.decide": T(
    "moderation.test.ts",
    "remove: the listing is removed with a snapshot, audited with actor, action, target and reason; the job tells the reporter and the seller once",
  ),
  "moderation.appeal_decide": T(
    "moderation.test.ts",
    "the seller appeals once; the moderator who acted can't decide it while another exists; a different one grants: strike gone, listing live, notice",
  ),
  // Role changes in shop teams
  "staff.role_changed": T(
    "staff.test.ts",
    "role changes need the step-up; demoting the last owner is refused with a clear message",
  ),
  "staff.ownership_transferred": T(
    "staff.test.ts",
    "transfer needs the step-up and leaves exactly one owner, the old one as staff at the cap; both signed out",
  ),
  // Plans and payments
  "plan.transition": T(
    "plan-states.test.ts",
    "[P2-10] a missed week catches up in one run, audited once; a second run changes nothing",
  ),
  "plan.renew": T(
    ACTIVATION,
    "[P2-09] renewal extends a live plan from its expiry and an expired plan from today; one payment and invoice each",
  ),
  "payment.record": T(
    ACTIVATION,
    "[P2-09] renewal extends a live plan from its expiry and an expired plan from today; one payment and invoice each",
  ),
  "invoice.issue": T(
    ACTIVATION,
    "[P2-09] renewal extends a live plan from its expiry and an expired plan from today; one payment and invoice each",
  ),
  "plan_prices.save": T(
    "plan-prices.test.ts",
    "[IC-5] the owner changes and empties prices; only what changed is written and audited",
  ),
  "featured_slot.payment": T(
    "featured-slots.test.ts",
    "[P3-13] a slot's payment is recorded once and audited without its reference",
  ),
  "credit_note.issue": T(
    "credit-notes.test.ts",
    "[P2-12] finance issues a credit note: gap-free number, the invoice's customer, today's supplier, PDF job, audit",
  ),
  // Data exports
  "customer.export_requested": T(
    "customer-actions.test.ts",
    "with a grant: one pending export, one job (export id only), one audit row; the grant is used up",
  ),
  "customer.export_downloaded": T(
    "customer-actions.test.ts",
    "a token downloads the file once, stamps the download and audits it",
  ),
  "data_request.downloaded": T(
    "dsar-export.test.ts",
    "the emailed link downloads the zip once per POST; a wrong, malformed or missing token, another origin or an oversized form go back to the page",
  ),
  // Customer accounts
  "customer.block": T(
    "admin-customers.test.ts",
    "audits both actions without the reason (it stays where erasure can remove it)",
  ),
  "customer.erase": T(
    "erasure.test.ts",
    "leaves no PII in any table (after the confirmation mail), keeps ledger, audit and totals, and voids or cancels what was live",
  ),
  // View as shop
  "view_as.start": T(
    "view-as.test.ts",
    "an admin owner opens a 30-minute view of a shop, audited view_as.start; exit ends it once",
  ),
  "view_as.page": T(
    "view-as.test.ts",
    "each recorded page view is one view_as.page row naming the admin, the shop, the path and the entity",
  ),
  "view_as.end": T(
    "view-as.test.ts",
    "an admin owner opens a 30-minute view of a shop, audited view_as.start; exit ends it once",
  ),
  // Cross-shop system sweeps
  "system.sweep": T(
    "integrity.test.ts",
    "[P1-17] an admin's run and a run that only resolves are timed sweeps with a system.sweep audit row",
  ),
};

/** Each `it(…)` / `test(…)` in a file: its title and its body's source. */
function testsIn(file: string): Map<string, string> {
  const sf = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const found = new Map<string, string>();
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const callee = n.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression)
          ? callee.expression.text
          : "";
      const [title, body] = n.arguments;
      if (
        (name === "it" || name === "test") &&
        title &&
        body &&
        (ts.isStringLiteral(title) || ts.isNoSubstitutionTemplateLiteral(title))
      ) {
        found.set(title.text, body.getText());
      }
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return found;
}

const sensitive = Object.entries(AUDIT_CATALOG as Record<string, AuditCatalogEntry>)
  .filter(([, e]) => e.sensitive)
  .map(([action]) => action);

describe("[P2-15] audit checklist: every SECURITY §12 action writes its row (tested)", () => {
  it("names a test for every sensitive catalogue entry, and only for those", () => {
    const named = CHECKLIST as Record<string, Proof | undefined>;
    expect(sensitive.filter((a) => !named[a])).toEqual([]);
    expect(Object.keys(CHECKLIST).filter((a) => !sensitive.includes(a))).toEqual([]);
  });

  it.each(sensitive)("%s: the named test exists and asserts that action", (action) => {
    const proof = (CHECKLIST as Record<string, Proof | undefined>)[action];
    expect(proof, action).toBeDefined();
    if (!proof) return;
    expect(existsSync(proof.file), proof.file).toBe(true);
    const body = testsIn(proof.file).get(proof.title);
    expect(body, `${proof.file}: "${proof.title}"`).toBeDefined();
    // The action as a string literal in the test's own body (an assertion on its row).
    expect(
      [`"${action}"`, `'${action}'`, `\`${action}\``].some((q) => (body ?? "").includes(q)),
      `${proof.title} asserts ${action}`,
    ).toBe(true);
  });
});
