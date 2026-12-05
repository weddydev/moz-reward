/** Private feedback (PRODUCT §7). The chip list is PRODUCT's default until the admin's content settings (P4-09). */
export const NOTE_MAX = 500;

/** A chip as the customer saw it: the label stays readable after the list changes. */
export type FeedbackChip = { id: string; label: string };

export const FEEDBACK_CHIPS: readonly FeedbackChip[] = [
  { id: "friendly-staff", label: "Friendly staff" },
  { id: "great-coffee", label: "Great coffee" },
  { id: "quick-service", label: "Quick service" },
  { id: "cosy-space", label: "Cosy space" },
  { id: "clean", label: "Clean" },
  { id: "value-for-money", label: "Value for money" },
  { id: "long-wait", label: "Long wait" },
  { id: "order-wrong", label: "Order wrong" },
  { id: "too-noisy", label: "Too noisy" },
];

/** The chosen chips in list order; an unknown id is left out. */
export const chipsById = (ids: readonly string[]): FeedbackChip[] =>
  FEEDBACK_CHIPS.filter((c) => ids.includes(c.id));

/** What "Post on Google" copies: the customer's own words, else the chips they chose. */
export const reviewText = (note: string, chipIds: readonly string[]): string =>
  note.trim() ||
  chipsById(chipIds)
    .map((c) => c.label)
    .join(", ");

export const googleReviewUrl = (placeId: string): string =>
  `https://search.google.com/local/writereview?placeid=${encodeURIComponent(placeId)}`;

/** Every failed draft says the same, for every rating (P3-02). */
export const NO_DRAFT = "We couldn't write a draft. You can type your own.";
