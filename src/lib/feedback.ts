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

/** The customer's words after "Post on Google": on the clipboard, none to carry, or theirs to copy by hand. */
export type GoogleWords = "copied" | "none" | "copy-yourself";

/**
 * What is left on Google after "Post on Google" (C-207, H-62): Google's review link carries neither stars nor words,
 * so the sheet names both. One template for every rating, only the number changes (COMPLIANCE §1): "N out of 5
 * stars" reads right for 1 to 5 without choosing a word by the rating.
 */
export function googleSteps(stars: number, words: GoogleWords): string {
  const choose = `choose ${String(stars)} out of 5 stars`;
  switch (words) {
    case "copied":
      return `Your words are copied. On Google, ${choose}, paste, then Post.`;
    case "none":
      return `On Google, ${choose}, then Post.`;
    case "copy-yourself":
      return `Copy your words, then open Google: ${choose}, paste, then Post.`;
  }
}

/** Every failed draft says the same, for every rating (P3-02). */
export const NO_DRAFT = "We couldn't write a draft. You can type your own.";
