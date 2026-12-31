import "server-only";
/**
 * Server action and route handler template (ENGINEERING §4, SECURITY §3). Every mutation runs these steps:
 *   1. authenticate   – load the session once; anonymous callers stop here unless the action is `public`
 *                       (while production is private: and `openWhilePrivate`),
 *                       and so does the synthetic checks' account (it may only load pages); the Play review
 *                       account runs only its list (`auth/review-actions.ts`), its targets checked after step 3
 *   2. validate       – strict Zod schema (lengths, ranges, enums)
 *   3. authorise      – `authorize(input, principal)` calls a require* policy and returns the scope context
 *   4. rate limit     – optional, per user (or per IP for anonymous callers) unless a key is given
 *                       (`before`, opt-in: work that commits on its own, ahead of the transaction)
 *   5. handler        – inside one transaction when it writes more than once or is audited
 *   6. audit          – optional, written in the same transaction as the change
 *   7. side effects   – `outbox(queue, name, payload)` writes the job in the same transaction; the relay
 *                       enqueues it after commit (survives a crash in between). `afterCommit` is only for
 *                       in-process follow-ups that may be lost (cache invalidation, logs), never for delivery
 *   8. Result         – `{ ok, data }` or `{ ok: false, error }`; AppErrors keep their safe message, anything
 *                       else is logged with the request id and shown as a generic message. A lock wait or statement
 *                       timeout answers UNAVAILABLE, only when all of the action's work was rolled back (C-209)
 *
 * Validation runs before authorisation because policies need the validated ids (e.g. shopId). Anonymous
 * callers are refused before validation, so they learn nothing about the schema or the data (DECISIONS).
 *
 * Usage (in a "use server" file):
 *   export const renameShop = defineAction({
 *     name: "shop.rename",
 *     input: z.object({ shopId: z.uuid(), name: z.string().min(1).max(80) }).strict(),
 *     authorize: ({ shopId }, p) => requireShopRole(shopId, ["owner"], p),
 *     rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
 *     audit: ({ shopId, name }) => ({ action: "shop.rename", entity: "shop", entityId: shopId, meta: { name } }),
 *     handler: ({ shopId, name }, scope, { tx }) => shopService.rename(scope, { shopId, name }, tx),
 *   });
 */
import { randomUUID } from "node:crypto";
import { headers } from "next/headers";
import type { AuditAction } from "@/lib/audit-catalog";
import { requestIdOr } from "@/lib/request-id";
import { assertReviewMay, assertReviewTarget } from "@/server/auth/review-actions";
import { SYNTHETIC_USER_ID } from "@/server/auth/synthetic-account";
import type { Principal } from "@/server/authz/policies";
import { currentPrincipal } from "@/server/authz/principal";
import type { Scope } from "@/server/authz/scope";
import type { Transaction } from "@/server/db/client";
import { BUSY_RETRY_AFTER_SEC, dbFailureKind, pgError } from "@/server/db/pg-error";
import { AppError, errorResult, isAppError, type Result, validationError } from "@/server/errors";
import { writeOutbox } from "@/server/jobs/outbox";
import type { JobName, JobPayload, QueueName } from "@/server/jobs/registry";
import { requestLogger } from "@/server/log";
import { captureBusy } from "@/server/observability/busy";
import { reportUnexpected } from "@/server/observability/sentry";
import { transaction, wasRolledBackWhole } from "@/server/repos/_base";
import { readBody } from "@/server/security/body";
import { ipKey, ipLimit, limitOrThrow, userKey } from "@/server/security/rate-limit";
import { assertSameOrigin, clientIp } from "@/server/security/request";
import { siteIsPrivate } from "@/server/security/site-access";
import { audit as writeAudit } from "@/server/services/audit";
import type { z } from "zod";

export type { Result } from "@/server/errors";
/** Kept for existing callers: an action's return type. */
export type ActionResult<T> = Result<T>;

/** What `authorize` returns: a scope, or an object carrying one (plus anything the handler needs). */
type ScopeContext = Scope | { scope: Scope };

const scopeOf = (ctx: ScopeContext): Scope => ("kind" in ctx ? ctx : ctx.scope);

export type AuditRecord = {
  action: AuditAction;
  entity: string;
  entityId?: string | null;
  meta?: Record<string, unknown>;
};

export type HandlerTools = {
  /** The action's transaction (undefined when the action is not transactional). Pass it to repositories. */
  tx: Transaction | undefined;
  /**
   * Writes a side effect (email, push, PDF…) to the outbox in this action's transaction (ENGINEERING §4 step 7).
   * Needs a transactional action (`transaction: true`, or `audit`).
   */
  outbox: <Q extends QueueName, N extends JobName<Q>>(
    queue: Q,
    name: N,
    payload: JobPayload<Q, N>,
  ) => Promise<string>;
  /**
   * Runs `fn` after the transaction commits (or after the handler, when not transactional). Best effort: lost
   * if the process dies, so delivery goes through `outbox`.
   */
  afterCommit: (fn: () => unknown) => void;
  requestId: string;
  /** The client address (`clientIp`: an IP, or "local" / "unknown"), for audit rows and per-IP guards. */
  ip: string;
};

type Spec<Schema extends z.ZodType, Ctx extends ScopeContext, Out> = {
  /** Stable dotted name: logs, rate-limit keys. */
  name: string;
  input: Schema;
  /** Allow anonymous callers through step 1 (`authorize` then decides with a null principal). */
  public?: boolean;
  /**
   * W3: with `public`, still open to anonymous callers while production is private. Only for what an existing
   * account, an invited person or an emailed link needs signed out; every other public action is closed then.
   */
  openWhilePrivate?: boolean;
  authorize: (input: z.infer<Schema>, principal: Principal | null) => Promise<Ctx>;
  rateLimit?: {
    max: number;
    windowSec: number;
    /**
     * Redis down (ENGINEERING §5), always stated: `"closed"` for auth and money (friendly 503, nothing written),
     * `"open"` where availability matters more than the limit (public reads, kill switches).
     */
    failMode: "open" | "closed";
    key?: (input: z.infer<Schema>, ctx: Ctx) => string;
  };
  /** Run the handler in one transaction. Defaults to true when `audit` is set. */
  transaction?: boolean;
  audit?: (input: z.infer<Schema>, ctx: Ctx, result: Out) => AuditRecord | null;
  /**
   * Opt-in step between the rate limit and the transaction, for work that must be kept when the handler then fails
   * (IC-4: an under-18 answer). It commits on its own, before the action's transaction opens, so never two connections
   * at once. It must be safe to repeat: a busy transaction after it still answers "try again".
   */
  before?: (input: z.infer<Schema>, ctx: Ctx) => Promise<void>;
  handler: (input: z.infer<Schema>, ctx: Ctx, tools: HandlerTools) => Promise<Out>;
};

type RequestFacts = { requestId: string; ip: string };

async function requestFacts(): Promise<RequestFacts> {
  try {
    const h = await headers();
    return { requestId: requestIdOr(h.get("x-request-id")), ip: clientIp(h) };
  } catch {
    // Outside a request (tests, scripts): no headers to read.
    return { requestId: randomUUID(), ip: "unknown" };
  }
}

/** Longest the response waits for all after-commit follow-ups together (they keep running; it moves on). */
export const AFTER_COMMIT_TIMEOUT_MS = 2_000;

class TimeoutError extends Error {
  constructor(ms: number) {
    super(`timed out after ${String(ms)} ms`);
    this.name = "TimeoutError";
  }
}

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new TimeoutError(ms));
    }, ms);
  });
  return Promise.race([work, timeout]).finally(() => {
    clearTimeout(timer);
  });
}

/**
 * C-209 (P5-11): what a failed action transaction answers. A lock wait (55P03) or statement timeout (57014) is busy
 * (UNAVAILABLE, try again) when the error ended the transaction before COMMIT and the action did no database work on
 * another connection: then nothing of it is saved. An error at COMMIT (outcome unknown), after separate work, or from
 * an action without the template's transaction (an earlier step may be saved) stays as it is, so INTERNAL.
 */
function busyOr(err: unknown, action: string, scope: Scope, requestId: string): unknown {
  if (isAppError(err) || dbFailureKind(err) !== "busy" || !wasRolledBackWhole(err)) return err;
  captureBusy({
    action,
    requestId,
    sqlstate: pgError(err).code ?? "unknown",
    ...(scope.kind === "shop" ? { shopId: scope.shopId } : {}),
  });
  return new AppError("UNAVAILABLE", undefined, undefined, { retryAfterSec: BUSY_RETRY_AFTER_SEC });
}

/**
 * Steps 1–8 for one call. Shared by actions and route handlers.
 * admin-scope: the action's own transaction; the repositories it calls are checked by moz/admin-read.
 */
async function execute<Schema extends z.ZodType, Ctx extends ScopeContext, Out>(
  spec: Spec<Schema, Ctx, Out>,
  raw: unknown,
  facts: RequestFacts,
): Promise<Out> {
  const principal = await currentPrincipal();
  if (!principal && !(spec.public && (spec.openWhilePrivate || !siteIsPrivate())))
    throw new AppError("UNAUTHENTICATED");
  // P5-12 (step D security review LOW 3): the synthetic checks only load pages, so a leaked session of theirs runs nothing.
  if (principal?.userId === SYNTHETIC_USER_ID) throw new AppError("FORBIDDEN");
  // W7 (A4): the Play review account runs only what its list names. Before `authorize`, so "delete my account" shows
  // the test-account note rather than a sign-in it can't repeat.
  assertReviewMay(principal, spec.name);

  const parsed = spec.input.safeParse(raw);
  if (!parsed.success) throw validationError(parsed.error);
  const input = parsed.data;

  const ctx = await spec.authorize(input, principal);
  const scope = scopeOf(ctx);
  await assertReviewTarget(principal, spec.name, input, scope);

  if (spec.rateLimit) {
    const bucket = `action:${spec.name}`;
    // Custom keys stay namespaced per action, so two actions never share a bucket by accident.
    const custom = spec.rateLimit.key?.(input, ctx);
    const { max, windowSec, failMode } = spec.rateLimit;
    const keyed =
      custom !== undefined
        ? { key: `${bucket}:${custom}`, max, windowSec }
        : principal
          ? { key: userKey(bucket, principal.userId), max, windowSec }
          : // Signed out: per IP; "unknown" is one strict shared bucket. "local" (no proxy, local/test) stays
            // one shared bucket here so action limits remain testable.
            (ipLimit(bucket, facts.ip, { max, windowSec }) ?? {
              key: ipKey(bucket, facts.ip),
              max,
              windowSec,
            });
    await limitOrThrow({ ...keyed, onError: failMode });
  }

  if (spec.before) await spec.before(input, ctx);

  const pending: Array<() => unknown> = [];
  const afterCommit = (fn: () => unknown): void => {
    pending.push(fn);
  };

  const transactional = spec.transaction ?? spec.audit !== undefined;
  const noOutbox = (): Promise<string> =>
    Promise.reject(
      new Error(`${spec.name}: outbox() needs a transactional action (transaction: true)`),
    );
  const out = transactional
    ? await transaction(scope, async (tx) => {
        const result = await spec.handler(input, ctx, {
          tx,
          outbox: (queue, name, payload) => writeOutbox(scope, tx, queue, name, payload),
          afterCommit,
          requestId: facts.requestId,
          ip: facts.ip,
        });
        const entry = spec.audit?.(input, ctx, result);
        if (entry) await writeAudit(tx, { actor: scope, ...entry, ip: facts.ip });
        return result;
      }).catch((err: unknown) => {
        throw busyOr(err, spec.name, scope, facts.requestId);
      })
    : await spec.handler(input, ctx, {
        tx: undefined,
        outbox: noOutbox,
        afterCommit,
        requestId: facts.requestId,
        ip: facts.ip,
      });

  // The change is committed: a failing or slow follow-up is logged, never turned into a failed action, and all
  // of them together hold the response for at most AFTER_COMMIT_TIMEOUT_MS (B-CR-9). They run in order.
  if (pending.length > 0) {
    const logFailure = (err: unknown): void => {
      requestLogger(facts.requestId, { action: spec.name }).error(
        { err },
        "after-commit follow-up failed or timed out",
      );
      reportUnexpected(err, { where: `${spec.name} after-commit`, requestId: facts.requestId });
    };
    const runAll = async (): Promise<void> => {
      for (const fn of pending) {
        try {
          await fn();
        } catch (err) {
          logFailure(err);
        }
      }
    };
    try {
      await withTimeout(runAll(), AFTER_COMMIT_TIMEOUT_MS);
    } catch (err) {
      logFailure(err);
    }
  }
  return out;
}

function unexpected(err: unknown, facts: RequestFacts, name: string): AppError {
  requestLogger(facts.requestId, { action: name }).error({ err }, "unexpected error");
  // P0-13 (C-03): Sentry with the request id + the developers' `error.unexpected` alert.
  reportUnexpected(err, { where: name, requestId: facts.requestId });
  return new AppError("INTERNAL");
}

/** A server action following the template. Returns a typed Result; never throws to the client. */
export function defineAction<Schema extends z.ZodType, Ctx extends ScopeContext, Out>(
  spec: Spec<Schema, Ctx, Out>,
): (raw: unknown) => Promise<Result<Out>> {
  return async (raw) => {
    const facts = await requestFacts();
    try {
      return { ok: true, data: await execute(spec, raw, facts) };
    } catch (err) {
      return errorResult(isAppError(err) ? err : unexpected(err, facts, spec.name));
    }
  };
}

/** Default JSON body limit for route handlers (P0-19, SEC-13). */
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

/** The JSON body, refused with 413 past `maxBytes` without being buffered whole (`readBody`). */
export async function readJsonBody(request: Request, maxBytes: number): Promise<unknown> {
  const body = await readBody(request, maxBytes);
  try {
    return JSON.parse(body.toString("utf8")) as unknown;
  } catch {
    throw new AppError("VALIDATION", "The request body must be JSON.");
  }
}

/**
 * A route handler following the same template, plus an `Origin` check for mutations (ENGINEERING §4).
 * Input is the JSON body for POST/PUT/PATCH/DELETE and the query string for GET. Errors become
 * `{ error: { code, message } }` with the code's HTTP status; 429s carry a Retry-After header.
 */
export function defineRoute<Schema extends z.ZodType, Ctx extends ScopeContext, Out>(
  spec: Spec<Schema, Ctx, Out> & {
    status?: number;
    /** JSON body limit in bytes (default 64 KB): route inputs are small forms, never uploads. */
    maxBodyBytes?: number;
    /** Extra headers on every response, success or error (e.g. `Cache-Control: no-store` for personal data). */
    headers?: Record<string, string>;
  },
): (request: Request) => Promise<Response> {
  return async (request) => {
    const requestId = requestIdOr(request.headers.get("x-request-id"));
    const facts = { requestId, ip: clientIp(request.headers) };
    try {
      assertSameOrigin(request);
      const raw: unknown =
        request.method === "GET" || request.method === "HEAD"
          ? Object.fromEntries(new URL(request.url).searchParams)
          : await readJsonBody(request, spec.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
      const data = await execute(spec, raw, facts);
      return Response.json({ data }, { status: spec.status ?? 200, headers: { ...spec.headers } });
    } catch (err) {
      const appError = isAppError(err) ? err : unexpected(err, facts, spec.name);
      const retryAfter =
        appError.retryAfterSec !== undefined
          ? { "Retry-After": String(appError.retryAfterSec) }
          : undefined;
      return Response.json(errorResult(appError), {
        status: appError.status,
        headers: { ...spec.headers, ...retryAfter },
      });
    }
  };
}
