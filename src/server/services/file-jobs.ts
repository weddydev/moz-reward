import "server-only";
import { DOWNLOAD_COPY } from "@/lib/file-download";
import type { CustomerScope, ShopScope, AdminScope } from "@/server/authz/scope";
import { env } from "@/server/env";
import { AppError } from "@/server/errors";
import type { FileJob } from "@/server/repos/file-jobs";
import { limitOrThrow, limiterRedis, userKey } from "@/server/security/rate-limit";

/**
 * fix-qa-1212 group 1 (plan "Security design check" M6): the guard every file screen's "Try again" passes before
 * it asks the worker again. The caller has already checked, server side, that the file isn't ready and that its
 * newest job failed for good (`readFailedFileRefs`); the new job it then writes makes the newest row "not failed",
 * so a second press is refused until that job fails too (at most one retry per failed row, DECISIONS 12 Dec).
 * - Own limit (`limitFileRetry`, first), fail closed: FILE_RETRY_MAX per FILE_RETRY_WINDOW_SEC per user and, for a shop's team, per shop.
 * - Two presses at once: a short Redis claim per (job, owner, ref) lets one through; Redis down → UNAVAILABLE.
 */
export const FILE_RETRY_MAX = 10;
export const FILE_RETRY_WINDOW_SEC = 600;
/** Longer than any request takes; shorter than a job's retries take to dead-letter it again. */
export const FILE_RETRY_CLAIM_SEC = 60;

type RetryScope = CustomerScope | ShopScope | AdminScope;

/** Every press counts (before any read), so a client can't spin the failed-state read either. */
export async function limitFileRetry(scope: RetryScope): Promise<void> {
  const window = {
    max: FILE_RETRY_MAX,
    windowSec: FILE_RETRY_WINDOW_SEC,
    onError: "closed" as const,
  };
  await limitOrThrow({ key: userKey("file-retry", scope.userId), ...window });
  if (scope.kind === "shop")
    await limitOrThrow({ key: `file-retry:shop:${scope.shopId}`, ...window });
}

/** After the caller has seen the file failed and not ready: true for exactly one of two concurrent presses. */
export async function claimFileRetry(
  scope: RetryScope,
  job: FileJob,
  ref: string,
): Promise<boolean> {
  const owner = scope.kind === "shop" ? `shop:${scope.shopId}` : `${scope.kind}:${scope.userId}`;
  try {
    return (
      (await limiterRedis().set(
        `${env().REDIS_KEY_PREFIX}file-retry:${job}:${owner}:${ref}`,
        "1",
        "EX",
        FILE_RETRY_CLAIM_SEC,
        "NX",
      )) === "OK"
    );
  } catch {
    throw new AppError("UNAVAILABLE");
  }
}

/** S5: one fixed code and sentence for a file whose job failed for good, never the job's error. */
export const FILE_FAILED_MESSAGE = DOWNLOAD_COPY.failed;
/** For a caller who can't ask again (a shop owner's invoice): the dead letter is on the admins' System page. */
export const FILE_FAILED_TEAM_TOLD = DOWNLOAD_COPY.failedTeamTold;

export const fileFailed = (message: string = FILE_FAILED_MESSAGE): Response =>
  Response.json(
    { error: { code: "FILE_FAILED", message } },
    {
      status: 409,
      headers: { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" },
    },
  );

/** S2: the page's button asks with `Accept: application/json` (a signed URL back instead of a 303). */
export const wantsJson = (request: Request): boolean =>
  (request.headers.get("accept") ?? "").includes("application/json");

/**
 * A file route's Try again: `?retry=1` on the same GET (the server still decides, M6). P4-10 (fix-qa-1212-1 security
 * L4): only the page's own fetch counts, so a link elsewhere can't queue a job with the visitor's Lax cookie: it asks
 * for JSON (a navigation can't), and its Fetch Metadata, when sent, says same-origin.
 */
export const wantsRetry = (request: Request): boolean => {
  if (new URL(request.url).searchParams.get("retry") !== "1" || !wantsJson(request)) return false;
  const site = request.headers.get("sec-fetch-site");
  return site === null || site === "same-origin";
};
