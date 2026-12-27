import "server-only";
import { raiseAlert } from "@/server/ops/alerts";

/**
 * Better Auth's refusals (a foreign origin or address, a cross-site form, a broken state) are warnings, because any
 * visitor can cause one (logger.ts). A wrong APP_URL, trusted origin or state cookie would refuse everybody, though,
 * and only warnings would say so. So they are counted: REFUSAL_ALERT.count within windowMs raises one alert, then this
 * process is quiet for quietMs (all processes together deliver one a day, KIND_CEILINGS in ops/alerts.ts). The alert
 * says how many of each reason, never an address. It can't tell a wrong setting from a scanner: only a sign-in that
 * works can (RUNBOOK). State is per process, like observability/busy.ts.
 */
export const REFUSAL_ALERT = {
  count: 10,
  windowMs: 15 * 60_000,
  quietMs: 6 * 60 * 60_000,
} as const;

export type RefusalReason = "origin" | "callback" | "cross_site" | "state";
type Refusal = { at: number; reason: RefusalReason };

/** The latest refusals, oldest first, at most REFUSAL_ALERT.count. */
const recent: Refusal[] = [];
let quietUntil = Number.NEGATIVE_INFINITY;

export function countAuthRefusal(reason: RefusalReason, now = Date.now()): void {
  recent.push({ at: now, reason });
  if (recent.length > REFUSAL_ALERT.count) recent.shift();
  const first = recent[0];
  if (
    recent.length < REFUSAL_ALERT.count ||
    first === undefined ||
    now - first.at >= REFUSAL_ALERT.windowMs ||
    now < quietUntil
  ) {
    return;
  }
  quietUntil = now + REFUSAL_ALERT.quietMs;
  const of = (r: RefusalReason): number => recent.filter((x) => x.reason === r).length;
  raiseAlert({
    kind: "signin.refusals",
    category: "ops",
    detail: {
      refused: recent.length,
      windowMin: REFUSAL_ALERT.windowMs / 60_000,
      origin: of("origin"),
      callback: of("callback"),
      crossSite: of("cross_site"),
      state: of("state"),
    },
  });
}

/** Tests only: forget the window. */
export function resetAuthRefusals(): void {
  recent.length = 0;
  quietUntil = Number.NEGATIVE_INFINITY;
}
