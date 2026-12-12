/**
 * Private feedback (PRODUCT §7). The chips come from the admin's `review_chips` content setting (P4-09); PRODUCT's
 * list is its default. A chip is never deleted (COMPLIANCE §1, P4-09 security check MUST 6): removing one retires it,
 * and a new label is a new chip, so an id always means what the customer chose.
 */
export const NOTE_MAX = 500;

/** A chip as the customer saw it: the label stays readable after the list changes. */
export type FeedbackChip = { id: string; label: string };

/** A chip in the `review_chips` setting: a retired one is off the review sheet but still names old feedback. */
export type ReviewChip = { id: string; label: string; retired?: true | undefined };

/**
 * A retired chip past the 200 labelled entries keeps only its id (P4-C close code review L1): nothing reads a
 * retired label (every feedback row keeps the label the customer saw), and the id stays so it is never minted again.
 */
export type ReservedChip = { id: string; retired: true };

/** An entry of the stored `review_chips` list. */
export type StoredChip = ReviewChip | ReservedChip;

const labelled = (c: StoredChip): c is ReviewChip => "label" in c;

/** Server-set from the label on add, then immutable. */
export const CHIP_ID = /^[a-z][a-z0-9-]{0,39}$/;
const CHIP_ID_MAX = 40;
export const CHIP_LABEL_MAX = 30;
export const CHIPS_ACTIVE_MAX = 20;
/** Labelled entries (active and retired) in the stored list; past it the oldest retired keep only their id. */
export const CHIPS_TOTAL_MAX = 200;
/**
 * Id-only (reserved) entries; past it the oldest go, so a save never runs out. An id is its label's words
 * (`chipIdFor`), so one minted again after a thousand rewordings can only name the same words.
 */
export const CHIPS_RESERVED_MAX = 1000;

/** PRODUCT §7's chips: the `review_chips` default. */
export const FEEDBACK_CHIPS: readonly ReviewChip[] = [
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

const plain = ({ id, label }: ReviewChip): FeedbackChip => ({ id, label });

/** What the review sheet offers: the chips not retired, in order. The same for every rating. */
export const activeChips = (list: readonly StoredChip[]): FeedbackChip[] =>
  list.filter((c): c is ReviewChip => labelled(c) && c.retired !== true).map(plain);

/** The chosen chips in list order, retired ones included (old feedback keeps its meaning); an unknown id is left out. */
export const chipsById = (list: readonly StoredChip[], ids: readonly string[]): FeedbackChip[] =>
  list.filter((c): c is ReviewChip => labelled(c) && ids.includes(c.id)).map(plain);

/** What "Post on Google" copies: the customer's own words, else the chips they chose. */
export const reviewText = (
  list: readonly StoredChip[],
  note: string,
  chipIds: readonly string[],
): string =>
  note.trim() ||
  chipsById(list, chipIds)
    .map((c) => c.label)
    .join(", ");

/** A new chip's id: the label as lower-case words joined by "-", a letter first, ≤ 40, "-2", "-3"… past `taken`. */
export function chipIdFor(label: string, taken: ReadonlySet<string>): string {
  const words = label
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "");
  const base = words || "chip";
  const cut = (s: string, max: number): string => s.slice(0, max).replace(/-+$/, "");
  let id = cut(base, CHIP_ID_MAX);
  for (let n = 2; taken.has(id); n++) {
    const suffix = `-${String(n)}`;
    id = cut(base, CHIP_ID_MAX - suffix.length) + suffix;
  }
  return id;
}

/**
 * The stored list after an edit (P4-09 plan §2 decision 5). `input` is the editor's active list in its new order:
 * an active chip sent back with its label unchanged stays; one with a new label is retired and a new chip minted; an
 * entry without an id (or with one that isn't an active chip: ids are never revived or reused) is a new chip; an
 * active chip left out is retired. Active chips first, in input order, then every retired chip, newest first (the
 * stored order), then the reserved ids, newest first: past `CHIPS_TOTAL_MAX` labelled entries the oldest retired
 * keep only their id, and past `CHIPS_RESERVED_MAX` reserved ids the oldest go (P4-C close code review L1). The
 * caller re-checks the result against the key's schema.
 */
export function mergeChips(
  current: readonly StoredChip[],
  input: readonly { id?: string | undefined; label: string }[],
): StoredChip[] {
  const taken = new Set(current.map((c) => c.id));
  const active = new Map(
    current.filter((c): c is ReviewChip => labelled(c) && c.retired !== true).map((c) => [c.id, c]),
  );
  const kept = new Set<string>();
  const next: ReviewChip[] = [];
  for (const entry of input) {
    const label = entry.label.trim();
    const was = entry.id === undefined ? undefined : active.get(entry.id);
    if (was && !kept.has(was.id) && was.label === label) {
      kept.add(was.id);
      next.push({ id: was.id, label });
      continue;
    }
    const id = chipIdFor(label, taken);
    taken.add(id);
    next.push({ id, label });
  }
  const gone = current.filter((c) => !kept.has(c.id));
  const retired = gone
    .filter(labelled)
    .map((c): ReviewChip => ({ id: c.id, label: c.label, retired: true }));
  const room = Math.max(0, CHIPS_TOTAL_MAX - next.length);
  const reserved: ReservedChip[] = [
    ...retired.slice(room).map((c): ReservedChip => ({ id: c.id, retired: true })),
    ...gone.filter((c) => !labelled(c)).map((c): ReservedChip => ({ id: c.id, retired: true })),
  ].slice(0, CHIPS_RESERVED_MAX);
  return [...next, ...retired.slice(0, room), ...reserved];
}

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
