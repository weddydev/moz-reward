/**
 * Notification preferences (P3-07; PRODUCT §9, COMPLIANCE §3, DECISIONS 4 Dec "P3 brief review" (5)). Shared by the
 * preferences screen and the server; no zod (client).
 *
 * Global marketing categories: a member who opted in at a shop still gets that shop's marketing only in the categories
 * they leave on. Transactional notices ignore categories. Every category is on until the customer turns it off: the
 * consent itself is the per-shop opt-in, a category only narrows it. A change is a consent change (COMPLIANCE §3: who,
 * when, how, wording version), recorded with the exact wording shown (`categoryConsentText`, hashed by the server).
 */
export const MARKETING_CATEGORIES = ["offers", "rewards", "reminders"] as const;
export type MarketingCategory = (typeof MARKETING_CATEGORIES)[number];

export const NOTIFICATION_CATEGORY_CONSENT_VERSION = "2026-12-05";

const CATEGORY_COPY: Record<MarketingCategory, { label: string; details: string }> = {
  offers: {
    label: "Offers",
    details: "Offer notifications, private offers and announcements from shops you've opted in to.",
  },
  rewards: {
    label: "Rewards",
    details: "Birthday treats, win-back offers, happy hour and your monthly recap.",
  },
  reminders: {
    label: "Reminders",
    details: "Reminders about offers you've saved and today's Daily Drop.",
  },
};

export function categoryConsentParts(category: MarketingCategory): {
  label: string;
  details: string;
} {
  return CATEGORY_COPY[category];
}

/** The exact text the server hashes into the consent record (the label and its details, as shown). */
export function categoryConsentText(category: MarketingCategory): string {
  const { label, details } = CATEGORY_COPY[category];
  return `${label}: ${details}`;
}
