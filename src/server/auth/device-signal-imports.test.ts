import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * [P4-08] C-102 / DPIA F2 (static test): device signals serve fraud and security only (COMPLIANCE §2.8). Whatever
 * the ESLint rule says, this reads every source file and lists who imports the device-signal module: exactly the
 * fraud rule jobs (incl. the device sweep), the sign-in hook and the two in-shop capture services, and nothing in marketing, analytics,
 * segments, notifications or exports.
 */

const ROOT = join(process.cwd(), "src");
const MODULE =
  /from\s+["'](?:@\/server\/auth\/device-signal|\.\/device-signal|(?:\.\.\/)+auth\/device-signal)["']|import\(\s*["'][^"']*device-signal["']\s*\)/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return sources(path);
    return /\.(ts|tsx|mts)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name) ? [path] : [];
  });
}

const importers = sources(ROOT)
  .filter((file) => MODULE.test(readFileSync(file, "utf8")))
  .map((file) => relative(process.cwd(), file).replaceAll("\\", "/"))
  .sort();

describe("[P4-08] device signals are imported by fraud and security code only (static)", () => {
  it("lists exactly the allowed importers", () => {
    expect(importers).toEqual([
      "src/server/auth/auth.ts",
      "src/server/jobs/fraud-award-check.ts",
      "src/server/jobs/fraud-device-sweep.ts",
      "src/server/jobs/fraud-referral.ts",
      "src/server/services/approvals.ts",
      "src/server/services/point-requests.ts",
    ]);
  });

  it("no marketing, analytics, segment, notification or export code imports it", () => {
    const forbidden = /market|campaign|analytic|segment|notif|push|export|offer|email|insight/i;
    expect(importers.filter((f) => forbidden.test(f))).toEqual([]);
  });
});
