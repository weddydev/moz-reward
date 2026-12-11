import "server-only";
import { farFromShopDistance, haversineKm, type Point } from "@/lib/fraud/distance";
import { versionActiveAt } from "@/lib/loyalty/programme";
import { londonDayStart } from "@/lib/time";
import { scheduleInShopSignal } from "@/server/auth/device-signal";
import type { CustomerScope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import type { PointRequestStatus } from "@/server/db/schema";
import { AppError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import { log } from "@/server/log";
import { publishRealtime } from "@/server/realtime/publish";
import { lockOwnAccount } from "@/server/repos/memberships";
import {
  countOwnRequestsSince,
  findOwnOpenRequest,
  findOwnRequestByKey,
  insertOwnRequest,
  lockOwnMembershipForRequest,
  type OwnRequest,
} from "@/server/repos/point-requests";
import { NOT_A_MEMBER } from "./membership";

/** Requests per customer per shop per UK day (PRODUCT §5, SECURITY §6). */
export const DAILY_REQUEST_CAP = 5;

export const DAILY_CAP_MESSAGE =
  "You've sent 5 requests here today, which is the daily limit. You can ask again tomorrow.";
export const NOT_TAKING_REQUESTS =
  "This shop isn't taking requests right now. Your gold is safe and will be here when it's back.";
export const NO_PROGRAMME_YET =
  "This shop hasn't set up its rewards yet, so there's no gold to collect. Check back soon.";
export const KEY_IN_USE = "That request couldn't be sent. Please try again.";
export const ACCOUNT_ERASED = "Your account is being deleted, so this request can't be sent.";

/** Shop states that take requests: expiring and grace behave as active, restricted still takes them (§15). */
export const TAKES_REQUESTS: ReadonlySet<string> = new Set([
  "active",
  "expiring",
  "grace",
  "restricted",
]);

export type RequestPointsResult = {
  requestId: string;
  status: PointRequestStatus;
  requestedAt: string;
  /** `created`: a new request; `duplicate`: this tap's key was seen before; `open`: one is already waiting. */
  outcome: "created" | "duplicate" | "open";
};

const result = (r: OwnRequest, outcome: RequestPointsResult["outcome"]): RequestPointsResult => ({
  requestId: r.id,
  status: r.status,
  requestedAt: r.requestedAt.toISOString(),
  outcome,
});

/**
 * "Request points" (P1-11, PRODUCT §5). The caller's own account is locked first against erasure (P2-16 K: an
 * erasure under way ends first and this is refused, or waits and cancels the request; users → memberships, the
 * order erasure takes), then the current membership, so a double tap, a retried offline send and a second device
 * are serialised (ENGINEERING §7):
 *  1. the same idempotency key again → the first request, unchanged (even past the daily cap);
 *  2. the shop must take requests (§15) and have a programme in force;
 *  3. an open request (pending or awaiting_owner) → that one, no second request;
 *  4. the 6th request in a UK day → a friendly limit;
 *  5. otherwise a new pending request, stamped by the database with its receipt time (`requested_at`); the
 *     phone's clock is stored as advisory only. The shop's queue and the member's other devices get a
 *     `request_created` hint after commit (outbox).
 * `now` decides the UK day of the cap and which programme version is in force; the stamp is always the
 * database's own `now()`.
 */
export async function requestPoints(
  scope: CustomerScope,
  input: {
    shopId: string;
    idempotencyKey: string;
    clientRequestedAt?: Date | null;
    /**
     * P4-08 rule 10 (human H2): the position the customer chose to add to this one request ("Add my location"),
     * untrusted. Used for one distance in JS and dropped: never stored, logged or queued (S4).
     */
    position?: unknown;
  },
  tx: Transaction,
  now: Date = new Date(),
  opts: { measure?: (a: Point, b: Point) => number } = {},
): Promise<RequestPointsResult> {
  if (!(await lockOwnAccount(scope, tx))) throw new AppError("CONFLICT", ACCOUNT_ERASED);
  const membership = await lockOwnMembershipForRequest(scope, input.shopId, tx);
  if (!membership) throw new AppError("NOT_FOUND", NOT_A_MEMBER);

  const seen = await findOwnRequestByKey(scope, input.idempotencyKey, tx);
  if (seen) {
    if (seen.shopId !== input.shopId) throw new AppError("CONFLICT", KEY_IN_USE);
    return result(seen, "duplicate");
  }
  if (!TAKES_REQUESTS.has(membership.shopStatus))
    throw new AppError("FORBIDDEN", NOT_TAKING_REQUESTS);
  if (!versionActiveAt(membership.versions, now)) throw new AppError("FORBIDDEN", NO_PROGRAMME_YET);

  const open = await findOwnOpenRequest(scope, membership.membershipId, tx);
  if (open) return result(open, "open");

  const today = await countOwnRequestsSince(
    scope,
    membership.membershipId,
    londonDayStart(now),
    tx,
  );
  if (today >= DAILY_REQUEST_CAP) throw new AppError("LIMIT_REACHED", DAILY_CAP_MESSAGE);

  const inserted = await insertOwnRequest(
    scope,
    {
      membershipId: membership.membershipId,
      shopId: input.shopId,
      idempotencyKey: input.idempotencyKey,
      clientRequestedAt: input.clientRequestedAt ?? null,
    },
    tx,
  );
  // Another account's key (a uuid collision or a replayed key): never reveal or reuse its request.
  if (inserted.kind === "key-taken") throw new AppError("CONFLICT", KEY_IN_USE);

  const { request } = inserted;
  // P4-08 rule 10: far from the shop → the rounded distance only, for the worker (no row within 3.0 km, none
  // without a usable position; an error while measuring counts as no position and never fails the request).
  const far = farFromShopDistance(
    input.position,
    membership.shopPoint,
    measureSafely(opts.measure ?? haversineKm),
  );
  if (far) {
    await writeOutbox(scope, tx, "fraud", "request-distance", {
      requestId: request.id,
      distanceKm: far.distanceKm,
    });
  }
  await publishRealtime(
    scope,
    tx,
    [
      { kind: "shop", id: input.shopId },
      { kind: "user", id: scope.userId },
    ],
    { type: "request_created", data: { requestId: request.id, shopId: input.shopId } },
  );
  // P4-08 (C-102): the customer's in-shop device signal, after the response and never blocking (S5).
  await scheduleInShopSignal(scope, "request");
  return result(request, "created");
}

/** The distance measure, its errors logged (without the position) and turned into "no position" (M6). */
function measureSafely(measure: (a: Point, b: Point) => number): (a: Point, b: Point) => number {
  return (a, b) => {
    try {
      return measure(a, b);
    } catch (err) {
      log().warn(
        { err: err instanceof Error ? err.name : "unknown" },
        "request distance not measured",
      );
      throw err;
    }
  };
}
