import { readFileSync, writeFileSync } from "node:fs";
import { buildBannerTables, GLYPHS_PATH, METRICS_PATH, serialise } from "./lib/banner-fonts";
import { isDirectRun } from "../src/lib/is-direct-run";

/**
 * `tsx scripts/banner-metrics.ts` (P3-04 step C): regenerates the banner font tables from `assets/fonts` after a
 * font or charset change; `--check` exits 1 when a committed file is stale (the unit test
 * `scripts/banner-metrics.test.ts` does the same on every `pnpm check`).
 */
async function main(): Promise<void> {
  const check = process.argv.includes("--check");
  const { metrics, glyphs } = buildBannerTables();
  let stale = false;
  for (const [path, data] of [
    [METRICS_PATH, metrics],
    [GLYPHS_PATH, glyphs],
  ] as const) {
    const text = await serialise(data, path);
    let current = "";
    try {
      current = readFileSync(path, "utf8");
    } catch {
      current = "";
    }
    if (current === text) continue;
    stale = true;
    if (check)
      console.error(`[banner-metrics] ${path} is stale: run tsx scripts/banner-metrics.ts`);
    else {
      writeFileSync(path, text);
      process.stdout.write(`[banner-metrics] wrote ${path}\n`);
    }
  }
  if (check && stale) process.exit(1);
  if (!stale) process.stdout.write("[banner-metrics] up to date\n");
}

if (isDirectRun(import.meta.url)) void main();
