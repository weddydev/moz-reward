/**
 * The `queue-lag` CLI's output (P2-16 step G), shared by the CLI that prints it (scripts/queue-lag.ts, in the image)
 * and `gate:phase --part staging`, which samples it over SSH during the k6 smoke. Queue names and counts only.
 */
export type QueueReading = {
  name: string;
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  lagSec: number;
};

const n = (v: number): string => String(Math.max(0, Math.floor(Number.isFinite(v) ? v : 0)));

/** One line per queue, then `queue-lag: max <seconds>` (the line the gate parses). */
export function formatQueueLag(rows: readonly QueueReading[]): string[] {
  const lines = rows.map(
    (q) =>
      `queue-lag: ${q.name} waiting ${n(q.waiting)} active ${n(q.active)} delayed ${n(q.delayed)} failed ${n(q.failed)} lagSec ${n(q.lagSec)}`,
  );
  lines.push(`queue-lag: max ${n(Math.max(0, ...rows.map((q) => q.lagSec)))}`);
  return lines;
}

/** The worst lag in seconds from one reading, or null when the output has no `max` line (the read failed). */
export function parseQueueLag(output: string): number | null {
  const m = /^queue-lag: max (\d+)$/m.exec(output);
  return m ? Number(m[1]) : null;
}
