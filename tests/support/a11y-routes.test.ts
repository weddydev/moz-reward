import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PORTAL_ROUTES } from "@/features/portal/routes";
import { pageRoutes, sweepProblems } from "./a11y-routes";

describe("[P5-09] the accessibility sweep covers the app's route tree", () => {
  it("every page route is in one sweep area, or exempt with a reason", () => {
    expect(sweepProblems(pageRoutes())).toEqual([]);
  });

  it("the route tree holds every portal route", () => {
    expect(pageRoutes()).toEqual(expect.arrayContaining(PORTAL_ROUTES.map((r) => r.path)));
  });

  it("reads patterns off disk: groups dropped, params kept, only page files", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "a11y-routes-"));
    try {
      for (const file of [
        "page.tsx",
        "layout.tsx",
        "(shop)/(pages)/dashboard/offers/[id]/page.tsx",
        "(shop)/(pages)/dashboard/offers/[id]/homepage.tsx",
        "(admin)/admin/[...rest]/page.tsx",
        "api/thing/route.ts",
      ]) {
        mkdirSync(path.join(dir, path.dirname(file)), { recursive: true });
        writeFileSync(path.join(dir, file), "");
      }
      expect(pageRoutes(dir)).toEqual(["/", "/admin/[...rest]", "/dashboard/offers/[id]"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails on a new page, a removed page, a double listing and an exemption without a reason", () => {
    const areas = { one: ["/a", "/gone"], two: ["/a"] };
    expect(sweepProblems(["/a", "/new", "/dev"], areas, { "/dev": " " })).toEqual([
      "/new: neither swept nor exempt (tests/support/a11y-routes.ts)",
      "/gone: listed, but the app has no such page",
      "/a: listed twice",
      "/dev: exempt without a reason",
    ]);
  });
});
