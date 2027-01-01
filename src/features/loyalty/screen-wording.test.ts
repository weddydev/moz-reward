import { globSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** P5-14 S-01 walk, fault D: shop owners read our own "default — client to confirm" on Loyalty programme. */
describe("[P5-14] no note of ours on a screen", () => {
  it("[P5-14] no component says 'client to confirm' or 'TODO' outside a comment", () => {
    const found = globSync("src/**/*.tsx")
      .filter((f) => !f.includes(".test."))
      .filter((f) => {
        const shown = readFileSync(f, "utf8")
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/^\s*\/\/.*$/gm, "");
        return /client\s+to\s+confirm|\bTODO\b/i.test(shown);
      });
    expect(found).toEqual([]);
  });
});
