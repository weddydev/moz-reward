import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { directiveOf, filesReached, packagesReached } from "../../scripts/lib/client-graph";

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

  // Every shop page loads the shell, so what it reaches is in all of their initial JS (follow-up 507).
  it("[P5-14] the shop and admin shell doesn't reach code only another portal, or a press, needs", () => {
    const reached = filesReached(ROOT, path.join(SRC, "features/portal/StaffShell.tsx"));
    expect(reached).toContain("src/features/auth/SignOutButton.tsx");
    expect(reached).toContain("src/components/motion/RouteContent.tsx");
    const kept = [
      "src/features/auth/clear-device.ts", // sign-out's clean-up: on the press
      "src/features/member-card/card-cache.ts",
      "src/lib/motion/wipe-stage.ts", // the Wallet's gold wipe: the customer shell's
      "src/lib/map-tiles.ts", // the pin map: Settings and /join
      "src/features/portal/shell/CustomerHeader.tsx", // with the install store and chip, and the bell's words
      "src/features/install/store.ts",
      "src/lib/notification-inbox.ts",
      "src/features/portal/routes.ts", // every portal's route table: the menus get their items as props
    ];
    expect(reached.filter((f) => kept.includes(f))).toEqual([]);
  });

  // error.tsx and the root layout put both in every page; the customer shell is in every signed-in one.
  it.each([
    [
      "features/consent/CookieNotice.tsx",
      ["src/components/ui/Button.tsx", "src/lib/motion/press.ts", "src/lib/motion/fx.ts"],
    ],
    [
      "features/portal/RouteError.tsx",
      ["src/components/ui/Button.tsx", "src/lib/motion/press.ts", "src/lib/motion/fx.ts"],
    ],
    [
      "features/install/InstallGuide.tsx",
      ["src/features/install/InstallGuideSheet.tsx", "src/components/ui/BottomSheet.tsx"],
    ],
    ["features/portal/shell/CustomerDock.tsx", ["src/features/portal/routes.ts"]],
    ["features/portal/shell/CustomerRail.tsx", ["src/features/portal/routes.ts"]],
    ["components/motion/WipeStage.tsx", ["src/lib/motion/wipe-stage.ts"]],
  ])("[P5-14] %s doesn't reach what it loads later, or never needs", (entry, kept) => {
    const reached = filesReached(ROOT, path.join(SRC, entry));
    expect(reached.length).toBeGreaterThan(1);
    expect(reached.filter((f) => kept.includes(f))).toEqual([]);
  });

  // The root layout is in every page: with DEMO_MODE off (production) none of them ships the demo's notice.
  it("[P5-14] the root layout doesn't reach the demo notice, which only DEMO_MODE shows", () => {
    const reached = filesReached(ROOT, path.join(SRC, "app/layout.tsx"));
    expect(reached).toContain("src/features/demo/DemoNoticeLoader.tsx");
    expect(
      reached.filter((f) =>
        ["src/features/demo/DemoNotice.tsx", "src/lib/demo-notice.ts"].includes(f),
      ),
    ).toEqual([]);
  });

  // Turbopack merges what one Market page imports into chunks they all load, so the sell pages fetch theirs on demand.
  it("[P5-14] the sell pages' own code is no part of what the Market pages load at once", () => {
    const pages = ["page", "[id]/page", "mine/page", "sellers/[code]/page", "sell/page"].map((p) =>
      path.join(SRC, `app/(customer)/(pages)/market/${p}.tsx`),
    );
    const reached = new Set(pages.flatMap((p) => filesReached(ROOT, p)));
    expect(reached).toContain("src/features/marketplace/SellLazy.tsx");
    const kept = [
      "src/features/marketplace/SellForm.tsx",
      "src/features/marketplace/PhotoSlots.tsx",
      "src/features/uploads/upload-client.ts",
      "src/features/age/SellAgeGate.tsx",
      "src/features/age/AgeCheck.tsx",
      "src/components/ui/Radio.tsx",
      "src/components/ui/Checkbox.tsx",
      "src/components/ui/Select.tsx",
    ];
    expect([...reached].filter((f) => kept.includes(f))).toEqual([]);
  });

  // A page that imports one small server component also ships every client component its file imports.
  it("[P5-14] the listing and seller pages reach no code only the Market's home, or each other, needs", () => {
    const reachedBy = (page: string): string[] =>
      filesReached(ROOT, path.join(SRC, `app/(customer)/(pages)/market/${page}.tsx`));
    const home = [
      "src/features/marketplace/MarketPage.tsx",
      "src/features/marketplace/MarketBrowser.tsx",
      "src/features/marketplace/MarketSearch.tsx",
      "src/features/marketplace/SellPage.tsx",
      "src/features/marketplace/SellLazy.tsx",
      "src/components/ui/TextField.tsx",
      "src/components/ui/SegmentedControl.tsx",
      "src/components/ui/EmptyState.tsx",
    ];
    const listing = [
      "src/features/marketplace/ListingDetailPage.tsx",
      "src/features/marketplace/RevealNumber.tsx",
      "src/features/marketplace/ListingGallery.tsx",
    ];
    expect(reachedBy("page")).toEqual(expect.arrayContaining(home.slice(0, 3)));
    expect(reachedBy("[id]/page")).toEqual(expect.arrayContaining(listing));
    expect(reachedBy("[id]/page").filter((f) => home.includes(f))).toEqual([]);
    expect(
      reachedBy("sellers/[code]/page").filter((f) => [...home, ...listing].includes(f)),
    ).toEqual([]);
    expect(reachedBy("page").filter((f) => listing.includes(f))).toEqual([]);
  });
});
