import "server-only";

/** Postgres SQLSTATEs the services map to user words (anything else is re-thrown). */
export const PG = {
  CHECK_VIOLATION: "23514",
  UNIQUE_VIOLATION: "23505",
  EXCLUSION_VIOLATION: "23P01",
  FOREIGN_KEY_VIOLATION: "23503",
  /** Also what a Row-Level Security WITH CHECK refuses with. */
  INSUFFICIENT_PRIVILEGE: "42501",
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
