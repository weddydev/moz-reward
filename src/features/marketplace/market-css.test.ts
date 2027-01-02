import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const DIR = path.join(process.cwd(), "src/features/marketplace");
const read = (file: string): string => readFileSync(path.join(DIR, file), "utf8");

/** Classes only market.css knows: a component that draws with one has to bring the file itself. */
const OWN = [
  ...new Set(
    [
      ...read("market.css")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .matchAll(/\.(m-(?:mine|sell|listing|market)[\w-]*)/g),
    ].map((m) => m[1] ?? ""),
  ),
];

describe("[P5-14] the Market's stylesheet comes with every component that needs it", () => {
  // "My listings" got it through another file's import. Split off, a photo took the card's whole width on a phone and
  // the text beside it ran down letter by letter (CI 53263506390).
  it("no Market component relies on another one to load market.css", () => {
    expect(OWN.length).toBeGreaterThan(5);
    const without = readdirSync(DIR)
      .filter((f) => f.endsWith(".tsx") && !f.includes(".test."))
      .filter((f) =>
        read(f)
          .split(/["'`\s]/)
          .some((word) => OWN.includes(word)),
      )
      .filter((f) => !read(f).includes('import "./market.css"'));
    expect(without).toEqual([]);
  });
});
