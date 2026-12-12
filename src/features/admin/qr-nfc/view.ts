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
  /** Its job failed for good (fix-qa-1212): "Couldn't generate", and "Regenerate" at once. */
  failed: boolean;
  /** Still generating 10 minutes on (P2-16), or failed: "Regenerate" is offered. */
  canRegenerate: boolean;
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

/**
 * The page's status poll while batches are generating (P2-16, P2-C close code review L2): every 3 s it asks the
 * light status read (`tagBatchStatusAction`, unaudited) about the generating batches, never reloading the audited
 * page; when one is ready (or gone) the page refreshes once. It stops when nothing is generating, or after 10
 * minutes (then refreshes once, so a stuck batch shows "Regenerate").
 */
export const BATCH_POLL_MS = 3_000;
export const BATCH_POLL_FOR_MS = 10 * 60_000;
/** Same as the status read's cap (`BATCH_STATUS_MAX_IDS`): the newest 20 generating batches are polled. */
export const BATCH_POLL_MAX_IDS = 20;

/**
 * The ids to poll: the generating batches, newest first (the page's order), at most 20. A stuck one (offering
 * "Regenerate") isn't polled; once regenerated it is again (the page's refresh changes the list, restarting the poll).
 */
export function pollIds(
  batches: readonly Pick<BatchView, "id" | "ready" | "canRegenerate">[],
): string[] {
  return batches
    .filter((b) => !b.ready && !b.canRegenerate)
    .slice(0, BATCH_POLL_MAX_IDS)
    .map((b) => b.id);
}

/** Whether to ask again: something is generating and the 10 minutes since polling began aren't up. */
export function shouldPoll(ids: readonly string[], elapsedMs: number): boolean {
  return ids.length > 0 && elapsedMs < BATCH_POLL_FOR_MS;
}

/** True when a polled batch is ready, failed for good or no longer listed: time to refresh the page once. */
export function anyFinished(
  ids: readonly string[],
  statuses: readonly { id: string; status: "generating" | "ready" | "failed" }[],
): boolean {
  const byId = new Map(statuses.map((s) => [s.id.toLowerCase(), s.status] as const));
  return ids.some((id) => byId.get(id.toLowerCase()) !== "generating");
}
