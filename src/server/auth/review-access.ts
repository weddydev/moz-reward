import "server-only";
import { createHash } from "node:crypto";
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

/**
 * The switch alone: stored on, set less than 14 days ago, not forced off by the environment (which can never force it
 * on). A row nobody stands behind is off too: deleting the admin who set it clears `updated_by`, and that update would
 * otherwise start the 14 days again (`set_updated_at`). The worker asks this one: it doesn't hold the code's hash, and must not end the sessions the web server allows.
 */
export async function reviewSwitchOn(now: number = Date.now()): Promise<boolean> {
  if (envOverride("review_access") === false) return false;
  const row = await findFlagSetting(FLAG_READ, "review_access");
  if (!row?.enabled || row.updatedBy === null) return false;
  return now - row.updatedAt.getTime() < REVIEW_ACCESS_MAX_MS;
}

/** The web server's question: the switch is on and there is a code to check against. */
export async function reviewAccessOpen(now: number = Date.now()): Promise<boolean> {
  return reviewCodeHash() !== null && (await reviewSwitchOn(now));
}
