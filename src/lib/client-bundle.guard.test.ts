import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { directiveOf, packagesReached } from "../../scripts/lib/client-graph";

/**
 * P5-08 step D: what customer and shop-dashboard client code may ship (initial JS budgets, DESIGN §12). Read from the
 * source, so a leak fails here before any Lighthouse run. zod (31 KB gzip) is a server-side tool here: client code
 * that needs a limit, a list or a pure helper imports a zod-free module (DECISIONS 14 Dec P4-10, P5-08 step D). The
 * passkey client (`@simplewebauthn`, 17 KB) ships only with the flows that sign in or re-authenticate.
 */
const ROOT = path.resolve(__dirname, "../..");
const SRC = path.join(ROOT, "src");

/** The admin portal (staff-only, desktop, no initial-JS budget) validates forms with the shared schemas. */
const ZOD_EXEMPT_DIRS = ["src/features/admin/"];

/** Client modules that sign in or re-authenticate, so they carry the full auth client (passkey + 2FA + magic link). */
const PASSKEY_CLIENT = new Set([
  "src/features/auth/CustomerSignInForm.tsx",
  "src/features/auth/StaffSignInForm.tsx",
  "src/features/auth/EnrolTotp.tsx",
  "src/features/auth/PasskeyManager.tsx",
  "src/features/me/DeleteAccountForm.tsx",
  "src/features/me/FreshSignIn.tsx",
  "src/features/staff/InviteFlow.tsx",
]);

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

  it("only the sign-in and re-authentication flows reach the passkey client", () => {
    const reach = modules.flatMap((abs) =>
      packagesReached(ROOT, abs, ["@better-auth/passkey", "@simplewebauthn/browser"]).map(
        (r) => r.via,
      ),
    );
    expect(
      reach.filter((via) => !PASSKEY_CLIENT.has(via[0]!)).map((via) => via.join(" → ")),
    ).toEqual([]);
    // Every listed flow still exists and still needs it (a stale entry would hide a new leak's lookalike).
    expect(
      [...new Set(reach.map((via) => via[0]!))].filter((m) => PASSKEY_CLIENT.has(m)).sort(),
    ).toEqual([...PASSKEY_CLIENT].sort());
  });
});
