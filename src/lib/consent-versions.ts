import { findLegalPage, LEGAL_PAGES, type LegalRegistry } from "@/content/legal";
import { SHOP_TERMS } from "@/content/legal/shop-terms";
import { TERMS_OF_USE } from "@/content/legal/terms-of-use";
import { CONSENT_VERSION } from "@/lib/consent";
import { MARKETING_CONSENT_VERSION } from "@/lib/marketing-consent";
import { NOTIFICATION_CATEGORY_CONSENT_VERSION } from "@/lib/notification-preferences";

/**
 * The wording versions a stored consent record may name (P5-05, COMPLIANCE §3: who, when, how, which wording). Each
 * kind of record keeps the list of every version ever shipped, oldest first; the last is the wording shown today, read
 * from its own source (the legal content registry for the Shop Terms, the wording modules for the rest). A new wording
 * appends a version and never removes one, so a record given to an earlier wording still resolves. The unit test
 * fails when a source's version changes without being appended here.
 *
 * - `marketing`: `marketing_consents.wording_version` (a shop's offers and news opt-in).
 * - `notification-category`: `notification_category_consents.wording_version` (global marketing categories).
 * - `analytics-cookie`: the `v<N>` in the analytics consent cookie (not stored in the database).
 * - `shop-terms`: `applications.terms_version` (the Shop Terms page agreed on `/join`, C-132). The database keeps the
 *   same list in the `applications_public_insert` policy (0147, C-313; the list today: 0163): appending here needs a migration in the same
 *   release that ALTERs the policy with the new list (earlier versions kept), or `/join` refuses every application.
 * - `terms-of-use`: the Terms of Use a customer agrees to at joining (IC-4). Its list starts at the first wording a
 *   record could name: the page is older, but nobody's agreement to it was stored before.
 *
 * Server and tests only (it pulls in the text of both pages); the `/join` page hands the form the version as a prop.
 */
export const CONSENT_RECORD_KINDS = [
  "marketing",
  "notification-category",
  "analytics-cookie",
  "shop-terms",
  "terms-of-use",
] as const;
export type ConsentRecordKind = (typeof CONSENT_RECORD_KINDS)[number];

export type ConsentVersionHistory = Readonly<Record<ConsentRecordKind, readonly string[]>>;

/** Every version ever shipped, oldest first. Append on a wording change; never edit or remove an entry. */
export const CONSENT_VERSION_HISTORY: ConsentVersionHistory = {
  marketing: ["2026-11-17", "2026-12-14"],
  "notification-category": ["2026-12-05"],
  "analytics-cookie": ["1", "2"],
  "shop-terms": ["2026-12-13", "2026-12-29"],
  "terms-of-use": ["2026-12-29"],
};

/** What a record of each kind stores if made now; null when the source page is missing from the registry. */
export function currentConsentVersions(
  pages: LegalRegistry = LEGAL_PAGES,
): Record<ConsentRecordKind, string | null> {
  return {
    marketing: MARKETING_CONSENT_VERSION,
    "notification-category": NOTIFICATION_CATEGORY_CONSENT_VERSION,
    "analytics-cookie": String(CONSENT_VERSION),
    "shop-terms": findLegalPage(SHOP_TERMS.slug, pages)?.version ?? null,
    "terms-of-use": findLegalPage(TERMS_OF_USE.slug, pages)?.version ?? null,
  };
}

/** Why the registry doesn't match the sources (empty = consistent). Never throws. */
export function consentVersionProblems(
  pages: LegalRegistry = LEGAL_PAGES,
  history: ConsentVersionHistory = CONSENT_VERSION_HISTORY,
): string[] {
  const current = currentConsentVersions(pages);
  return CONSENT_RECORD_KINDS.flatMap((kind) => {
    const version = current[kind];
    if (version === null) return [`${kind}: the page is missing from the legal registry`];
    if (history[kind].at(-1) !== version)
      return [
        `${kind}: the current version ${version} is not the newest in CONSENT_VERSION_HISTORY`,
      ];
    return [];
  });
}

/** The Shop Terms version `/join` shows and the application stores (C-132). */
export const SHOP_TERMS_VERSION: string = SHOP_TERMS.version;

/** The Terms of Use version the join sheet asks for and the profile stores (IC-4). */
export const TERMS_OF_USE_VERSION: string = TERMS_OF_USE.version;

/** How a record made before wording versions existed (a NULL version) is shown. */
export const LEGACY_CONSENT_VERSION = "v0";

/**
 * A stored version as shown: NULL → "v0" (known: it predates versions, not an error); a listed version → itself; any
 * other value → itself with `known: false`, for the caller to report.
 */
export function resolveConsentVersion(
  kind: ConsentRecordKind,
  stored: string | null | undefined,
  history: ConsentVersionHistory = CONSENT_VERSION_HISTORY,
): { label: string; known: boolean } {
  if (stored === null || stored === undefined)
    return { label: LEGACY_CONSENT_VERSION, known: true };
  return { label: stored, known: history[kind].includes(stored) };
}

export const isKnownConsentVersion = (kind: ConsentRecordKind, stored: string): boolean =>
  resolveConsentVersion(kind, stored).known;
