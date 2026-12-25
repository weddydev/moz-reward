import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export type CaddyEnv = "staging" | "production";

/**
 * KI-293: Caddy's files are baked into `moz-caddy:<env>-<hash>`, and Compose recreates Caddy only when that name (or its
 * env and settings) changes. The hash covers every file in infra/caddy except the other environment's Caddyfile, so an
 * image name always stands for one content. The name is written in infra/compose/<env>.yml; scripts/infra-compose.test.ts
 * fails, with the right name, when it is out of date.
 */
export function caddyImage(caddyDir: string, env: CaddyEnv): string {
  const other = `Caddyfile.${env === "staging" ? "production" : "staging"}`;
  const files = readdirSync(caddyDir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(caddyDir, path.join(e.parentPath, e.name)).split(path.sep).join("/"))
    .filter((f) => f !== other)
    .sort();
  const hash = createHash("sha256");
  for (const f of files) {
    const body = readFileSync(path.join(caddyDir, f));
    hash.update(`${f}\0${String(body.length)}\0`).update(body);
  }
  return `moz-caddy:${env}-${hash.digest("hex").slice(0, 16)}`;
}
