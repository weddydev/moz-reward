import { describe, expect, it } from "vitest";
import { AppError } from "@/server/errors";
import { dbFailureKind } from "./pg-error";

/** C-209 (P2-16): which database failures a decision answers as CONFLICT (contention) or busy (UNAVAILABLE). */

const pg = (code: string): Error & { code: string } => Object.assign(new Error("db"), { code });
/** Drizzle wraps the driver's error: "Failed query: …" with the PostgresError as `cause`. */
const wrapped = (code: string): Error => new Error("Failed query", { cause: pg(code) });

describe("[P2-16] C-209: dbFailureKind", () => {
  it.each(["40001", "40P01"])(
    "[P2-16] C-209: %s is contention, direct and cause-wrapped",
    (code) => {
      expect(dbFailureKind(pg(code))).toBe("contention");
      expect(dbFailureKind(wrapped(code))).toBe("contention");
    },
  );

  it.each(["55P03", "57014"])("[P2-16] C-209: %s is busy, direct and cause-wrapped", (code) => {
    expect(dbFailureKind(pg(code))).toBe("busy");
    expect(dbFailureKind(wrapped(code))).toBe("busy");
  });

  it("[P2-16] C-209: constraint errors, non-database errors and AppErrors are neither", () => {
    for (const err of [
      pg("23505"),
      wrapped("23514"),
      new Error("boom"),
      new AppError("CONFLICT"),
      "57014",
      null,
      undefined,
      { code: 57014 },
    ])
      expect(dbFailureKind(err)).toBeNull();
  });
});
