import "server-only";

/** Postgres SQLSTATEs the services map to user words (anything else is re-thrown). */
export const PG = {
  CHECK_VIOLATION: "23514",
  UNIQUE_VIOLATION: "23505",
  EXCLUSION_VIOLATION: "23P01",
  FOREIGN_KEY_VIOLATION: "23503",
  /** Also what a Row-Level Security WITH CHECK refuses with. */
  INSUFFICIENT_PRIVILEGE: "42501",
  /** A statement over its `statement_timeout` (P4-01 marketplace search). */
  QUERY_CANCELED: "57014",
  /** A guard refusing a step whose time hasn't come or has passed (P4-09 `broadcasts_status_guard`). */
  NOT_IN_PREREQUISITE_STATE: "55000",
} as const;

/** The SQLSTATE and constraint of a database error (postgres-js puts them on the error or Drizzle's `cause`). */
export function pgError(err: unknown): { code?: string; constraint?: string } {
  const e = err as {
    code?: unknown;
    constraint?: unknown;
    constraint_name?: unknown;
    cause?: { code?: unknown; constraint?: unknown; constraint_name?: unknown };
  };
  const src = e.cause ?? e;
  const code = typeof src.code === "string" ? src.code : undefined;
  const c = src.constraint_name ?? src.constraint;
  return { ...(code ? { code } : {}), ...(typeof c === "string" ? { constraint: c } : {}) };
}

/** Two transactions on the same rows at once (serialisation failure, deadlock): the caller may retry. */
const PG_CONTENTION = new Set(["40001", "40P01"]);
/**
 * Waited too long (C-209): a lock wait past a transaction's `lock_timeout` (55P03) or a statement past the
 * session's `statement_timeout` (57014). A transaction it happened in rolls back whole; whether that was all the
 * work is the caller's to know (`wasRolledBackWhole`, repos/_base.ts).
 */
const PG_BUSY = new Set(["55P03", "57014"]);
/** Retry-After of a busy answer, in seconds, where a route sends one. */
export const BUSY_RETRY_AFTER_SEC = 5;

/** C-209: whether a database error is contention, busy, or neither (null: not one a caller answers here). */
export function dbFailureKind(err: unknown): "contention" | "busy" | null {
  if (typeof err !== "object" || err === null) return null;
  const { code } = pgError(err);
  if (code === undefined) return null;
  if (PG_CONTENTION.has(code)) return "contention";
  return PG_BUSY.has(code) ? "busy" : null;
}
