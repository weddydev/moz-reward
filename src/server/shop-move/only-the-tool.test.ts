import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** TEMPORARY (T-34). The shop move's code runs from its CLI only: no page, action or component may reach it (C-323). */
describe("[P6-01] the shop-move tool stays out of the app", () => {
  const src = path.resolve(import.meta.dirname, "..", "..");
  const importing = (folder: string): { read: number; found: string[] } => {
    const files = readdirSync(path.join(src, folder), { recursive: true, encoding: "utf8" }).filter(
      (f) => /\.(ts|tsx)$/.test(f),
    );
    const found = files.filter((f) =>
      /(from|import\()\s*["'][^"']*shop-move/.test(readFileSync(path.join(src, folder, f), "utf8")),
    );
    return { read: files.length, found };
  };

  it.each(["app", "features"])("nothing in src/%s imports it", (folder) => {
    const { read, found } = importing(folder);
    expect(read).toBeGreaterThan(20);
    expect(found).toEqual([]);
  });

  it("the search does find an import: the tool's own repo has one", () => {
    expect(importing("server/repos").found).toContain("shop-move.ts");
  });
});
