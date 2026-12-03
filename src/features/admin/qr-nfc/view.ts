/**
 * Admin QR & NFC page views (P2-14): what the server page hands the client cards, already formatted, plus the
 * pure wording helpers (unit-tested in view.test.ts).
 */

export type TaskView = {
  id: string;
  shop: string;
  code: string;
  tag: string;
  status: "replacement_requested" | "replacement_sent" | "other";
  requestedBy: string;
  /** "3 Dec 2026, 14:05". */
  requestedAt: string;
  sentTag: string | null;
  spares: { id: string; label: string }[];
};

export type BatchView = {
  id: string;
  ready: boolean;
  /** "3 Dec 2026, 14:05". */
  created: string;
  createdBy: string;
  tags: number;
  shops: { id: string; code: string; name: string }[];
  /** "2 generated · 1 shipped · 3 active". */
  progress: string;
  canShip: boolean;
  canActivate: boolean;
};

const ORDER = [
  "generated",
  "shipped",
  "active",
  "replacement_requested",
  "replacement_sent",
  "replaced",
] as const;
const LABEL: Record<(typeof ORDER)[number], string> = {
  generated: "generated",
  shipped: "shipped",
  active: "active",
  replacement_requested: "replacement asked",
  replacement_sent: "replacement sent",
  replaced: "replaced",
};

/** The batch's tags by where they are now, in lifecycle order: `2 generated · 1 shipped`. */
export function batchProgress(counts: Record<string, number>): string {
  const parts = ORDER.flatMap((s) => {
    const n = counts[s] ?? 0;
    return n > 0 ? [`${String(n)} ${LABEL[s]}`] : [];
  });
  return parts.length ? parts.join(" · ") : "No tags yet";
}

/** The shops of a batch for one line: up to three codes, then "+ N more". */
export function batchShopsLine(codes: readonly string[]): string {
  if (codes.length <= 3) return codes.join(", ");
  return `${codes.slice(0, 3).join(", ")} + ${String(codes.length - 3)} more`;
}

export const pluralTags = (n: number): string => `${String(n)} ${n === 1 ? "tag" : "tags"}`;
