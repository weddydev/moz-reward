import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * P4-10 D1 security design check (HIGH 1, LOW 8), read from the source so the test never loads the seed: the market
 * seed exports its runner, its listing data and the result type only (never a scope or the human-check stub), and the
 * Turnstile stub exists in that one module, inside its guarded run, never the bypass token.
 */
const DB = join(process.cwd(), "src/server/db");
const source = (file: string): string => readFileSync(join(DB, file), "utf8");

describe("[P4-10] demo market seed guards (step D1, design check HIGH 1, LOW 8)", () => {
  it("exports only seedDemoMarket, DEMO_LISTINGS and its result type", () => {
    const exported = [
      ...source("demo-market.ts").matchAll(
        /^export\s+(?:async\s+)?(?:function|const|type)\s+(\w+)/gm,
      ),
    ]
      .map((m) => m[1])
      .sort();
    expect(exported).toEqual(["DEMO_LISTINGS", "DemoMarketResult", "seedDemoMarket"]);
    expect(source("demo-market.ts")).not.toMatch(/^export\s*\{/m);
    expect(source("demo-market.ts")).not.toMatch(/^export\s+\*/m);
  });

  it("keeps the report's human-check stub inside seedDemoMarket, with a plain token, in this module only", () => {
    const market = source("demo-market.ts");
    const run = market.slice(market.indexOf("export async function seedDemoMarket"));
    const body = run.slice(0, run.indexOf("\n}\n"));
    expect(body).toMatch(/const humanChecked = async \(\) => \(\{ ok: true \}\) as const;/);
    expect(market.match(/=> \(\{ ok: true \}\)/g)).toHaveLength(1);
    expect(market).not.toMatch(/TURNSTILE_BYPASS/);
    expect(market).toMatch(/turnstileToken: "demo-seed"/);
    const files = readdirSync(DB).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    expect(files.filter((f) => /\bverify:/.test(source(f)))).toEqual(["demo-market.ts"]);
  });
});
