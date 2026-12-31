import "server-only";
import { createHash } from "node:crypto";
import type { ReviewAccessBlock, ReviewAccessClosed } from "@/lib/review-access";
import { publicScope } from "@/server/authz/scope";
import { findFlagSetting } from "@/server/repos/flags";
import { envOverride } from "@/server/services/flags";

/**
 * W7 (C-327, `docs/plans/review-account.md` A3): whether Google's reviewers can sign in now. Every wall around the
 * review session asks here, so switching off closes them all.
 */
type Source = Readonly<Record<string, string | undefined>>;

const FLAG_READ = publicScope("the review sign-in's switch is global configuration");

/** The switch reads as off by itself this long after it was last set; setting it again renews it (A10, choice a). */
export const REVIEW_ACCESS_MAX_MS = 14 * 24 * 60 * 60 * 1000;

const SHA256_HEX = /^[0-9a-f]{64}$/i;
/** SHA-256 of nothing: what a secret made from an empty value looks like. It would let a blank code in. */
const SHA256_EMPTY = createHash("sha256").update("").digest("hex");

/** The review code's SHA-256 (the only thing the server holds of it), or null when unset or malformed (= off). */
export function reviewCodeHash(source: Source = process.env): Buffer | null {
  const raw = source.REVIEW_CODE_SHA256?.trim() ?? "";
  if (!SHA256_HEX.test(raw) || raw.toLowerCase() === SHA256_EMPTY) return null;
  return Buffer.from(raw, "hex");
}

/** For the boot log: a set but malformed hash keeps the sign-in off and never stops the app. Never the value. */
export function reviewCodeProblem(source: Source = process.env): string | null {
  if (!source.REVIEW_CODE_SHA256?.trim() || reviewCodeHash(source)) return null;
  return "REVIEW_CODE_SHA256 is not the SHA-256 of a code (64 hex characters, not of an empty value): the review sign-in stays off";
}

type Setting = Awaited<ReturnType<typeof findFlagSetting>>;

/** Why the stored switch lets nobody in, or null while it does. The one place the 14 days are counted. */
function switchClosed(row: Setting, now: number): "off" | "no_admin" | "expired" | null {
  if (!row?.enabled) return "off";
  if (row.updatedBy === null) return "no_admin";
  return now - row.updatedAt.getTime() < REVIEW_ACCESS_MAX_MS ? null : "expired";
}

/**
 * The switch alone: stored on, set less than 14 days ago, not forced off by the environment (which can never force it
 * on). A row nobody stands behind is off too: deleting the admin who set it clears `updated_by`, and that update would
 * otherwise start the 14 days again (`set_updated_at`). The worker asks this one: it doesn't hold the code's hash, and must not end the sessions the web server allows.
 */
export async function reviewSwitchOn(now: number = Date.now()): Promise<boolean> {
  return (await reviewSwitch(now)).on;
}

/** The same answer, with since when it is off; null = not known (never set, or the environment forces it off). */
export async function reviewSwitch(
  now: number = Date.now(),
): Promise<{ on: true } | { on: false; since: Date | null }> {
  if (envOverride("review_access") === false) return { on: false, since: null };
  const row = await findFlagSetting(FLAG_READ, "review_access");
  const closed = switchClosed(row, now);
  if (closed === null) return { on: true };
  if (!row) return { on: false, since: null };
  const ranOut = closed === "expired" ? REVIEW_ACCESS_MAX_MS : 0;
  return { on: false, since: new Date(row.updatedAt.getTime() + ranOut) };
}

/** The web server's question: the switch is on and there is a code to check against. */
export async function reviewAccessOpen(now: number = Date.now()): Promise<boolean> {
  return reviewCodeHash() !== null && (await reviewSwitchOn(now));
}

/** Why this server can't let reviewers in, whatever is stored; turning the switch on is refused with it. */
export function reviewAccessBlock(): ReviewAccessBlock | null {
  if (envOverride("review_access") === false) return "forced_off";
  return reviewCodeHash() === null ? "no_code" : null;
}

export type ReviewAccessState = (
  | { state: "open"; until: Date }
  | { state: "off"; reason: ReviewAccessBlock | null }
  | { state: "closed"; reason: ReviewAccessClosed }
) & { version: string | null };

/** For the admin card: the same answer as `reviewAccessOpen`, with until when or why not. Never the hash or the code. */
export async function reviewAccessState(now: number = Date.now()): Promise<ReviewAccessState> {
  const row = await findFlagSetting(FLAG_READ, "review_access");
  const version = row?.version ?? null;
  const block = reviewAccessBlock();
  const closed = switchClosed(row, now);
  if (!row || closed === "off") return { state: "off", reason: block, version };
  const reason = block ?? closed;
  if (reason !== null) return { state: "closed", reason, version };
  return {
    state: "open",
    until: new Date(row.updatedAt.getTime() + REVIEW_ACCESS_MAX_MS),
    version,
  };
}
