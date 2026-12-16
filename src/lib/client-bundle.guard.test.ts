import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { directiveOf, packagesReached } from "../../scripts/lib/client-graph";

/**
 * P5-08 step D: what customer and shop-dashboard client code may ship (initial JS budgets, DESIGN §12). Read from the
 * source, so a leak fails here before any Lighthouse run. zod (31 KB gzip) is a server-side tool here: client code
 * that needs a limit, a list or a pure helper imports a zod-free module (DECISIONS 14 Dec P4-10, P5-08 step D). The
 * passkey client (`@better-auth/passkey` + `@simplewebauthn`, ~11–17 KB) loads only when a passkey ceremony starts.
 */
const ROOT = path.resolve(__dirname, "../..");
const SRC = path.join(ROOT, "src");

/** The admin portal (staff-only, desktop, no initial-JS budget) validates forms with the shared schemas. */
const ZOD_EXEMPT_DIRS = ["src/features/admin/"];

/**
 * No client module loads the passkey client up front: the two passkey ceremonies (sign-in on `StaffSignInForm`,
 * enrolment on `PasskeyManager`) import `@/lib/auth-client-passkey` with `import()`, and the step-up prompt imports
 * `@simplewebauthn/browser` the same way (P5-08, after the P5-07 rebase). A dynamic import is not followed here.
 */

const clientModules = (): string[] =>
  readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => path.join(SRC, f))
    .filter((abs) => directiveOf(readFileSync(abs, "utf8")) === "client")
    .sort();

const rel = (abs: string): string => path.relative(ROOT, abs).split(path.sep).join("/");

describe("[P5-08] client bundles: no server-only weight in customer and dashboard code", () => {
  const modules = clientModules();

  it("finds the client modules", () => {
    expect(modules.length).toBeGreaterThan(100);
  });

  it("no client module outside the admin portal reaches zod", () => {
    const leaks = modules
      .filter((abs) => !ZOD_EXEMPT_DIRS.some((d) => rel(abs).startsWith(d)))
      .flatMap((abs) => packagesReached(ROOT, abs, ["zod"]).map((r) => r.via.join(" → ")));
    expect(leaks).toEqual([]);
  });

  it("no client module reaches the passkey client before a passkey ceremony starts", () => {
    const leaks = modules.flatMap((abs) =>
      packagesReached(ROOT, abs, ["@better-auth/passkey", "@simplewebauthn/browser"]).map((r) =>
        r.via.join(" → "),
      ),
    );
    expect(leaks).toEqual([]);
  });
});
