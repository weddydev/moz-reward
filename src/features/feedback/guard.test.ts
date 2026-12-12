import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** COMPLIANCE §1, the review-incentive guard, read from the source. */
const SRC = join(process.cwd(), "src");
const read = (file: string): string => readFileSync(file, "utf8");
const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => join(dir, f));

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? join(SRC, spec.slice(2))
    : spec.startsWith(".")
      ? resolve(dirname(from), spec)
      : null;
  if (!base) return null;
  return (
    [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), join(base, "index.tsx")].find((f) =>
      existsSync(f),
    ) ?? null
  );
}

/** Every module the files import, directly or not. */
function reachable(entries: string[]): string[] {
  const seen = new Set(entries);
  for (const file of seen)
    for (const [, spec] of read(file).matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g)) {
      const next = resolveImport(file, spec ?? "");
      if (next) seen.add(next);
    }
  return [...seen].map((f) => relative(SRC, f));
}

describe("[P3-03] review-incentive guard", () => {
  it("[P3-03] no offer, claim or ledger action is reachable from the Feedback pages", () => {
    const modules = reachable([
      ...files(join(SRC, "app/(shop)/(pages)/dashboard/feedback")),
      ...files(join(SRC, "features/feedback")),
    ]);
    expect(modules).toContain("server/services/feedback-inbox.ts");
    expect(modules.filter((f) => /^\s*"use server";/m.test(read(join(SRC, f)))).sort()).toEqual([
      "features/feedback/actions.ts",
      // P4-04: the team reports abusive feedback (moderation); it reaches no decision, offer or claim (below).
      "features/moderation/report-action.ts",
    ]);
    expect(
      modules.filter((f) =>
        /^server\/services\/.*(offer|claim|approval|award|redempt|reward|ledger)/.test(f),
      ),
    ).toEqual([]);
  });

  it("[P3-03] the star rating of feedback is read by the feedback code only, never by a segment or an audience", () => {
    const mentions = (file: string): boolean =>
      /\b(stars|ratings?)\b/i.test(read(file).replace(/\/\*[\s\S]*?\*\/|(\/\/|--).*/g, ""));
    const readers = ["server", "lib", "features"]
      .flatMap((dir) => files(join(SRC, dir)))
      .filter(mentions)
      .map((f) => relative(SRC, f))
      .filter((f) => !/^(lib\/motion|server\/testing|features\/(dev|feedback|reviews))\//.test(f))
      .sort();
    expect(readers).toEqual([
      "features/admin/content/ReviewChipsCard.tsx", // P4-09: says "Same chips for every rating" and the chip rule; reads no rating
      "features/admin/content/content-editor-model.ts", // P4-09 NOTE 14: the chip rule's words ("stars"); reads no rating
      "lib/content-settings.ts", // P4-09 NOTE 14: refuses chip labels that say "star(s)"; reads no rating
      "lib/feedback.ts", // C-207: the sheet's "choose N out of 5 stars" line
      "lib/low-rating.ts",
      "server/db/demo-engagement.ts", // P3-14: writes the demo regulars' feedback (one per rating); reads none
      "server/db/schema/feedback.ts",
      "server/integrations/ai/draft-writer.ts", // P3-02b: formats "N out of 5" only
      "server/integrations/ai/types.ts", // P3-02b: the draft request's type
      "server/jobs/feedback-alert-job.ts",
      "server/repos/dsar.ts",
      "server/repos/feedback-inbox.ts",
      "server/repos/feedback.ts",
      "server/services/feedback.ts",
      "server/services/review-help.ts",
    ]);
    // Segments and audiences are SQL functions too.
    const drizzle = join(process.cwd(), "drizzle");
    const migrations = readdirSync(drizzle).filter(
      (f) => f.endsWith(".sql") && mentions(join(drizzle, f)),
    );
    expect(migrations.filter((f) => !/_p3_0[13]_/.test(f))).toEqual([]);
    expect(migrations).not.toEqual([]);
  });
});
