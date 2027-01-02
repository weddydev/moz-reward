import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { testOwnerDb as db } from "@/server/db/client";

describe("[P0-18] web database sessions carry the statement limits (ENGINEERING §6)", () => {
  it("statement_timeout 5 s and idle-in-transaction 15 s on every pooled connection", async () => {
    const rows = await db().execute<{ statement_timeout: string; idle: string }>(
      sql`SELECT current_setting('statement_timeout') AS statement_timeout,
                 current_setting('idle_in_transaction_session_timeout') AS idle`,
    );
    expect([...rows]).toEqual([{ statement_timeout: "5s", idle: "15s" }]);
  });

  it("a query running past the limit is cancelled instead of holding the request", async () => {
    const err = await db()
      // Far past the 5 s limit: on a loaded laptop Postgres can be held up for over a second between the limit and the
      // sleep's end, and a 6 s sleep then simply finished (KI "Same family" notes, 11 to 13 Dec).
      .execute(sql`SELECT pg_sleep(15)`)
      .then(
        () => null,
        (e: unknown) => e,
      );
    // Drizzle wraps the driver error ("Failed query: …"); Postgres's reason is the cause.
    // The message names what came back instead (seen once in a full local run, 30 Nov: cause undefined; FOLLOWUPS).
    expect(
      String((err as { cause?: unknown } | null)?.cause),
      `the query ${err === null ? "finished without an error" : `failed with: ${err instanceof Error ? `${err.name}: ${err.message}` : typeof err}`}`,
    ).toMatch(/statement timeout/);
  }, 20_000);
});
