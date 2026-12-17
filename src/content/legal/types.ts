/**
 * Policy pages (COMPLIANCE §8; P4-05). Each page is a typed module rather than MDX: the project has no MDX pipeline,
 * and a module can quote the live constants (the review timeframe, the appeal window) so a changed value reaches the
 * page without an edit (DECISIONS "P4-05"). Pure data, safe on the client.
 */

/** Shown at the top of every draft page (COMPLIANCE §8). Never removed by Claude: only after the solicitor signs off. */
export const LEGAL_DRAFT_MARKER = "Draft — requires legal review";

/**
 * Under the draft marker while staging is the client's demo (DR-02, human 17 Dec 2026, T-23/T-24): real shop owners
 * and customers read these drafts, so each says plainly that the site is a demo and the text isn't final. Goes with
 * the marker when the solicitor signs the page off (H-74).
 */
export const LEGAL_DEMO_NOTE =
  "This is a demo version of Moz Rewards. This page is a draft: its final text will follow a legal review before launch.";

export type LegalBlock =
  | { kind: "p"; text: string }
  | { kind: "list"; items: readonly string[] }
  /** A link to another legal page, by slug (the page renders the address). */
  | { kind: "see"; text: string; slug: string };

export type LegalSection = { heading: string; blocks: readonly LegalBlock[] };

export type LegalPage = {
  slug: string;
  title: string;
  /** One sentence under the title (also the page's meta description). */
  summary: string;
  /** Last change to the text, UK format (`12 Dec 2026`). */
  updated: string;
  /**
   * Wording version (ISO date of the change, 1–32 characters): what a consent record stores when someone agrees to
   * this page (P5-05, C-132). A new wording gets a new version; records already stored keep theirs.
   */
  version: string;
  /** Every page here is a draft until the solicitor review (H-74) says otherwise. */
  draft: boolean;
  sections: readonly LegalSection[];
};
