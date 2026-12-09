/**
 * The fan-out timer's pure parts (P3-14 criterion 4: one announcement to 10,000 seeded members completes in < 10 min,
 * push + inbox only, zero email outbox rows). No server imports, so unit tests load it without a database.
 */

/** The criterion's limit. */
export const FANOUT_LIMIT_MS = 10 * 60_000;
/** The timer gives up here (FAIL), whatever the send is doing. */
export const FANOUT_STOP_MS = 15 * 60_000;
/** Between two read-only polls. */
export const FANOUT_POLL_MS = 5_000;

/** What one poll reads (counts only; never an id, name or email). */
export type FanoutSnapshot = {
  /** The announcement's status (`scheduled` → `sending` → `sent`; `not_sent` or `missing` end it as a FAIL). */
  status: string;
  /** Members the send reached so far (the announcement's own count, page by page). */
  recipients: number;
  /** Inbox rows of this announcement. */
  inbox: number;
  /** `notifications:push-system` outbox rows written since the send, and how many of them are settled. */
  pushJobs: number;
  pushSettled: number;
  /** Of the settled push jobs, those parked by quiet hours (21:00–08:00 UK; they deliver at 08:00). */
  pushDeferred: number;
  /** `email` outbox rows written since the send (the criterion: zero). */
  emailRows: number;
  /** Milliseconds from the send to its last inbox row (null: no inbox row yet). */
  inboxMs: number | null;
};

/** Over: sent with every push job settled, or the send ended without sending. */
export function fanoutOver(s: FanoutSnapshot): boolean {
  if (s.status === "not_sent" || s.status === "missing" || s.status === "cancelled") return true;
  return s.status === "sent" && s.pushSettled >= s.pushJobs;
}

export type FanoutVerdict = { pass: boolean; reasons: string[] };

/**
 * PASS: sent, every expected member has the inbox row (and the send counted each once), all push jobs settled, no
 * email outbox row, and the whole fan-out (wall clock to the poll that saw it over) inside the limit.
 */
export function fanoutVerdict(
  s: FanoutSnapshot,
  expected: number,
  elapsedMs: number,
  limitMs: number = FANOUT_LIMIT_MS,
): FanoutVerdict {
  const reasons: string[] = [];
  if (expected < 1)
    reasons.push("the fan-out shop has no opted-in member (run `seed --fanout` first)");
  if (s.status !== "sent") reasons.push(`announcement ${s.status}, not sent`);
  if (s.inbox !== expected)
    reasons.push(`${String(s.inbox)} inbox rows, expected ${String(expected)}`);
  if (s.recipients !== s.inbox)
    reasons.push(
      `the send counted ${String(s.recipients)} recipients for ${String(s.inbox)} inbox rows`,
    );
  if (s.pushSettled < s.pushJobs)
    reasons.push(
      `${String(s.pushJobs - s.pushSettled)} of ${String(s.pushJobs)} push jobs not settled`,
    );
  if (s.emailRows !== 0) reasons.push(`${String(s.emailRows)} email outbox rows (expected 0)`);
  if (elapsedMs >= limitMs) reasons.push(`took ${formatMs(elapsedMs)}, limit ${formatMs(limitMs)}`);
  return { pass: reasons.length === 0, reasons };
}

/** `9 min 58.2 s`, `41.0 s`. */
export function formatMs(ms: number): string {
  const s = Math.max(0, ms) / 1000;
  const min = Math.floor(s / 60);
  const rest = (s - min * 60).toFixed(1);
  return min > 0 ? `${String(min)} min ${rest} s` : `${rest} s`;
}

/** One progress line per poll. */
export function progressLine(s: FanoutSnapshot, elapsedMs: number, expected: number): string {
  return `load-fanout: ${formatMs(elapsedMs)} ${s.status} ${String(s.recipients)}/${String(expected)} members, push jobs ${String(s.pushSettled)}/${String(s.pushJobs)} settled`;
}

/** The result lines: what the SESSION_LOG evidence line quotes. */
export function resultLines(
  s: FanoutSnapshot,
  expected: number,
  elapsedMs: number,
  verdict: FanoutVerdict,
): string[] {
  return [
    `load-fanout: ${verdict.pass ? "PASS" : "FAIL"} ${String(expected)} members in ${formatMs(elapsedMs)} (limit ${formatMs(FANOUT_LIMIT_MS)})`,
    `load-fanout: inbox rows ${String(s.inbox)} (last ${s.inboxMs === null ? "none" : `${formatMs(s.inboxMs)} after the send`}), recipients counted ${String(s.recipients)}, status ${s.status}`,
    `load-fanout: push jobs ${String(s.pushJobs)} (${String(s.pushSettled)} settled, ${String(s.pushDeferred)} held for quiet hours), email outbox rows ${String(s.emailRows)}`,
    ...verdict.reasons.map((r) => `load-fanout: FAIL: ${r}`),
  ];
}
