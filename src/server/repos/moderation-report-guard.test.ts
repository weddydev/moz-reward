import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * P5-07 (FOLLOWUPS L379, P4-10 A4 security review L2): the offer-report visibility rule (an offer the reporter can't
 * see answers `not_found` through RLS) lives only in `callReport` (repos/moderation.ts); `public.moderation_report`
 * is still granted to `moz_app`, so any other caller would skip that read and learn an offer's status. Only
 * `callReport` may call the definer.
 */
describe("[P5-07] only callReport calls the moderation_report definer (offer visibility rule, L379)", () => {
  it("no other app file calls public.moderation_report(…)", () => {
    const files = readdirSync("src", { recursive: true, encoding: "utf8" }).filter(
      (f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f),
    );
    expect(files.length).toBeGreaterThan(100);
    const call = /\bmoderation_report\s*\(/;
    const callers = files.filter((f) => call.test(readFileSync(path.join("src", f), "utf8")));
    expect(callers).toEqual([path.join("server", "repos", "moderation.ts")]);
  });

  it("in repos/moderation.ts the one call sits inside callReport, after its RLS read of the offer", () => {
    const source = readFileSync("src/server/repos/moderation.ts", "utf8");
    const calls = [...source.matchAll(/\bmoderation_report\s*\(/g)];
    expect(calls).toHaveLength(1);
    const at = calls[0]?.index ?? -1;
    const fn = source.indexOf("export async function callReport(");
    const next = source.indexOf("\nexport ", fn + 1);
    expect(fn).toBeGreaterThanOrEqual(0);
    expect(at).toBeGreaterThan(fn);
    expect(next === -1 || at < next).toBe(true);
    const visibility = source.indexOf('if (a.kind === "offer" && scope.kind === "customer")', fn);
    expect(visibility).toBeGreaterThan(fn);
    expect(visibility).toBeLessThan(at);
  });
});
