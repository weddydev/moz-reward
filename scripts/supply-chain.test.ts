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

  it("10.7: every runtime dependency is named in DECISIONS (its one-line justification)", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    const decisions = read("progress/DECISIONS.md");
    const missing = Object.keys(pkg.dependencies).filter((d) => !decisions.includes(`\`${d}\``));
    expect(missing).toEqual([]);
  });
});
