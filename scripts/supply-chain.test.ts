import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * P5-07 step H3: SECURITY §10 items that live in repo configuration, proven here so `docs/SECURITY_REPORT.md` can
 * cite them: the lockfile is committed and every CI install is frozen (10.1), gitleaks runs before every commit and
 * on every push (10.4), and every runtime dependency is justified in DECISIONS (10.7).
 */

const root = path.resolve(import.meta.dirname, "..");
const read = (rel: string): string => readFileSync(path.join(root, rel), "utf8");
const workflows = readdirSync(path.join(root, ".github", "workflows")).filter((f) =>
  f.endsWith(".yml"),
);

const LABEL = "security-relevant";
type RenovateRule = { labels?: string[]; matchPackageNames?: string[] };

/** The installed packages Renovate labels security-relevant (`@scope/**` = every package of the scope). */
export function securityRelevant(rules: readonly RenovateRule[], installed: string[]): string[] {
  const names = rules
    .filter((r) => r.labels?.includes(LABEL))
    .flatMap((r) => r.matchPackageNames ?? []);
  return installed.filter((d) =>
    names.some((n) => (n.endsWith("/**") ? d.startsWith(n.slice(0, -2)) : d === n)),
  );
}

/**
 * What is wrong with each package's §14 inventory: a "- Inventory `<package>`" line in DECISIONS. A line that only
 * points to an older entry (`DECISIONS "<heading>"` first) must name a real inventory heading.
 */
export function inventoryProblems(packages: readonly string[], decisions: string): string[] {
  const lines = decisions.split("\n");
  return packages.flatMap((p) => {
    const line = lines.find((l) => l.startsWith(`- Inventory \`${p}\``));
    if (!line) return [`${p}: no inventory in DECISIONS`];
    const heading = /^- Inventory `[^`]+`: DECISIONS "([^"]+)"/.exec(line)?.[1];
    if (heading === undefined) return [];
    const found = lines.some(
      (l) => l.startsWith("## ") && l.includes(heading) && /inventory/i.test(l),
    );
    return found ? [] : [`${p}: no inventory heading "${heading}"`];
  });
}

/** Every `pnpm install` / `pnpm i` command line in a text (workflow runs, Dockerfile). */
const installs = (text: string): string[] =>
  text.split("\n").filter((l) => /\bpnpm\s+(install|i)(\s|$)/.test(l) && !l.trim().startsWith("#"));

describe("[P5-07] supply chain configuration (SECURITY §10)", () => {
  it("10.1: pnpm-lock.yaml is tracked, and every install in CI and the image is --frozen-lockfile", () => {
    const tracked = execFileSync("git", ["ls-files", "pnpm-lock.yaml"], {
      cwd: root,
      encoding: "utf8",
    });
    expect(tracked.trim()).toBe("pnpm-lock.yaml");
    const lines = [
      ...workflows.map((f) => read(`.github/workflows/${f}`)),
      read("Dockerfile"),
    ].flatMap(installs);
    expect(lines.length).toBeGreaterThan(5); // the scan really found the installs
    for (const l of lines) expect(l, l.trim()).toMatch(/--frozen-lockfile/);
  });

  it("10.1 guard: an install without the flag is caught", () => {
    expect(installs("      - run: pnpm install\n      - run: pnpm i --frozen-lockfile")).toEqual([
      "      - run: pnpm install",
      "      - run: pnpm i --frozen-lockfile",
    ]);
  });

  it("10.4: gitleaks scans staged changes before every commit and the full history on every push", () => {
    const hooks = parse(read("lefthook.yml")) as {
      "pre-commit": { commands: Record<string, { run: string }> };
    };
    expect(hooks["pre-commit"].commands.secrets?.run).toBe(
      "pnpm exec tsx scripts/gitleaks-staged.ts",
    );
    const staged = read("scripts/gitleaks-staged.ts");
    expect(staged).toContain('"--pre-commit", "--staged"');
    const ci = parse(read(".github/workflows/ci.yml")) as {
      on: Record<string, unknown>;
      jobs: Record<string, { steps?: { run?: string }[]; with?: unknown }>;
    };
    expect(Object.keys(ci.on)).toContain("push");
    const scan = Object.values(ci.jobs)
      .flatMap((j) => j.steps ?? [])
      .map((s) => s.run ?? "")
      .find((r) => r.includes("./gitleaks git"));
    expect(scan).toMatch(/\.\/gitleaks git \. .*--exit-code 1/);
  });

  it("[P5-14] 10.8/14.1: every package Renovate labels security-relevant has its option inventory (C-231)", () => {
    const pkg = JSON.parse(read("package.json")) as Record<string, Record<string, string>>;
    const { packageRules } = JSON.parse(read("renovate.json")) as { packageRules: RenovateRule[] };
    const packages = securityRelevant(
      packageRules,
      Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }),
    );
    // The five of C-231 are in the list, so the guard can't pass by matching nothing.
    expect(packages).toEqual(
      expect.arrayContaining([
        "@better-auth/passkey",
        "@node-rs/argon2",
        "drizzle-orm",
        "ioredis",
        "postgres",
      ]),
    );
    expect(inventoryProblems(packages, read("progress/DECISIONS.md"))).toEqual([]);
  });

  it("[P5-14] 10.8 guard: a missing inventory, or a pointer to no such heading, is caught", () => {
    const rules = [
      { matchPackageNames: ["*"] },
      { labels: [LABEL], matchPackageNames: ["@auth/**", "redis", "absent"] },
    ];
    expect(securityRelevant(rules, ["@auth/core", "@author/x", "redis", "zod"])).toEqual([
      "@auth/core",
      "redis",
    ]);
    const decisions = [
      "## 1 Jan — Auth options inventory",
      "## 2 Jan — Queue choice",
      "- Inventory `a` 1.0.0: `x` set.",
      '- Inventory `b`: DECISIONS "Auth options"',
      '- Inventory `c`: DECISIONS "Queue choice"',
      '- Inventory `d`: DECISIONS "Gone"',
    ].join("\n");
    expect(inventoryProblems(["a", "b", "c", "d", "e"], decisions)).toEqual([
      'c: no inventory heading "Queue choice"',
      'd: no inventory heading "Gone"',
      "e: no inventory in DECISIONS",
    ]);
  });

  it("10.7: every runtime dependency is named in DECISIONS (its one-line justification)", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    const decisions = read("progress/DECISIONS.md");
    const missing = Object.keys(pkg.dependencies).filter((d) => !decisions.includes(`\`${d}\``));
    expect(missing).toEqual([]);
  });
});
