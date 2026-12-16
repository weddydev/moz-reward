import { readdirSync } from "node:fs";
import { join } from "node:path";

/**
 * P5-12 (C-305): every URL pattern the app serves, read from the `src/app` folder the way Next reads it:
 * route groups `(x)` and parallel slots `@x` add no segment, `_private` folders are not routes, a folder with
 * `page.*` or `route.*` is a route, and the root metadata files (`robots.ts`, `sitemap.ts`, `manifest.ts`) serve
 * their fixed names. Dynamic segments keep Next's syntax (`[id]`, `[...all]`, `[[...slug]]`).
 * The list is generated into `src/lib/route-patterns.generated.ts` (the worker has no `src/app` at runtime);
 * a unit test fails when it is stale.
 */
const ROUTE_FILE = /^(page|route)\.(tsx?|jsx?)$/;
const ROOT_METADATA: Record<string, string> = {
  robots: "/robots.txt",
  sitemap: "/sitemap.xml",
  manifest: "/manifest.webmanifest",
};

export function collectRoutePatterns(appDir: string): string[] {
  const found = new Set<string>();
  const walk = (dir: string, segments: string[]): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const name = entry.name;
        if (name.startsWith("_")) continue;
        const skip = (name.startsWith("(") && name.endsWith(")")) || name.startsWith("@");
        walk(join(dir, name), skip ? segments : [...segments, name]);
      } else if (ROUTE_FILE.test(entry.name)) {
        found.add(`/${segments.join("/")}`);
      } else if (segments.length === 0) {
        const base = entry.name.replace(/\.(tsx?|jsx?)$/, "");
        const fixed = ROOT_METADATA[base];
        if (fixed && base !== entry.name) found.add(fixed);
      }
    }
  };
  walk(appDir, []);
  return [...found].sort();
}
