import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/**
 * P5-07 criteria 10 and 12 (C-211, MED-5, LOW-12): the scheduled ZAP signs in past staging's basic auth without
 * leaking it, k6 has its own switch, CodeQL runs with least privilege, and every release gets an SBOM. The repo is
 * public: nothing a scan finds is uploaded where anyone can read it.
 */

type Step = {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  if?: string;
};
type Job = {
  if?: string;
  permissions?: Record<string, string>;
  steps?: Step[];
  env?: Record<string, string>;
};
type Workflow = {
  on?: Record<string, unknown>;
  permissions?: Record<string, string>;
  jobs: Record<string, Job>;
};

const root = path.resolve(import.meta.dirname, "..");
const raw = (name: string): string =>
  readFileSync(path.join(root, ".github", "workflows", name), "utf8");
const workflow = (name: string): Workflow => parse(raw(name)) as Workflow;
const runs = (job: Job): string => (job.steps ?? []).map((s) => s.run ?? "").join("\n");
const SHA_PIN = /@[0-9a-f]{40}(\s|$)/;

describe("[P5-07] weekly ZAP with staging basic auth (C-211, MED-5)", () => {
  const zap = workflow("scheduled.yml").jobs.zap;

  it("[P5-07] the Authorization header is built from the existing staging secret, masked before use and scoped to the staging host", () => {
    expect(zap).toBeDefined();
    const all = JSON.stringify(zap);
    expect(all).toContain("secrets.BASIC_AUTH_PASSWORD_STAGING");
    const script = runs(zap as Job);
    const mask = script.indexOf("::add-mask::");
    expect(mask, "the header is masked").toBeGreaterThanOrEqual(0);
    expect(mask, "masked before ZAP starts").toBeLessThan(script.indexOf("zap-baseline.py"));
    expect(script).toContain("ZAP_AUTH_HEADER=Authorization");
    expect(script).toContain("ZAP_AUTH_HEADER_SITE=");
    expect(script).toContain("ZAP_AUTH_HEADER_VALUE");
  });

  it("[P5-14] ZAP runs from a pinned digest of a release ZAP itself doesn't call out of date (10116, W6 398)", () => {
    const image = /ghcr\.io\/zaproxy\/zaproxy:(\d+)\.(\d+)\.\d+@sha256:[0-9a-f]{64} /.exec(
      runs(zap as Job),
    );
    expect(image, "a version and its digest").not.toBeNull();
    expect(Number(image?.[1]) * 100 + Number(image?.[2])).toBeGreaterThanOrEqual(217);
  });

  it("[P5-07] no report or alert detail leaves the job: no artifact upload, no set -x; counts only in the job summary", () => {
    const steps = (zap as Job).steps ?? [];
    expect(steps.some((s) => s.uses?.startsWith("actions/upload-artifact"))).toBe(false);
    expect(runs(zap as Job)).not.toMatch(/set -[a-z]*x/);
    expect(runs(zap as Job)).toContain("GITHUB_STEP_SUMMARY");
  });

  it("[P5-07] G1: ZAP's console output (alert names and URLs) goes to a file the job deletes, never to the public log", () => {
    const script = runs(zap as Job);
    // The command is a `docker run … zap-baseline.py …` spread over continued lines: join them to read it whole.
    const command = script.replace(/\\\n\s*/g, " ");
    const scan = command.split("\n").find((l) => l.includes("zap-baseline.py")) ?? "";
    expect(scan, "zap-baseline.py's stdout and stderr are redirected into zap/").toMatch(
      />\s*"?zap\/[\w.-]+"?\s+2>&1/,
    );
    expect(
      script.indexOf("rm -rf zap"),
      "the folder (and the console file) is deleted",
    ).toBeGreaterThan(script.indexOf("zap-baseline.py"));
    expect(script, "the console file is never printed").not.toMatch(
      /\b(cat|tail|head|less)\b[^\n]*zap\//,
    );
  });

  it("[P5-07] k6 has its own switch (vars.SCHEDULED_K6 == 'on'); ZAP stays on its Monday cron", () => {
    const jobs = workflow("scheduled.yml").jobs;
    expect(jobs.k6?.if).toContain("vars.SCHEDULED_K6 == 'on'");
    expect(zap?.if).toContain("41 4 * * 1");
  });
});

describe("[P5-07] CodeQL and workflow hygiene (criterion 12, LOW-12)", () => {
  it("[P5-12] Actions usage at 70% (warn) or 80% (pause) fails budget-alert, which the issue-opening report job waits on", () => {
    const wf = workflow("scheduled.yml");
    const alert = wf.jobs["budget-alert"];
    expect(alert?.if).toBe(
      "needs.budget.outputs.state == 'warn' || needs.budget.outputs.state == 'pause'",
    );
    expect(alert?.permissions).toEqual({});
    expect(runs(alert ?? {})).toContain("exit 1");
    // The state reaches the shell through env, never spliced into the script.
    expect(runs(alert ?? {})).not.toContain("${{");
    const report = wf.jobs.report as Job & { needs?: string[] };
    expect(report.needs).toContain("budget-alert");
    expect(report.if).toContain("contains(needs.*.result, 'failure')");
  });

  it("[P5-07] CodeQL runs weekly and on pushes to main, with read-only defaults and security-events: write only on the analysing job", () => {
    const codeql = workflow("codeql.yml");
    expect(Object.keys(codeql.on ?? {}).sort()).toEqual(["push", "schedule", "workflow_dispatch"]);
    expect(JSON.stringify(codeql.on?.push)).toContain("main");
    expect(codeql.permissions).toEqual({ contents: "read" });
    const jobs = Object.values(codeql.jobs);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.permissions).toEqual({ contents: "read", "security-events": "write" });
    expect(JSON.stringify(jobs[0])).toContain("javascript-typescript");
  });

  it("[P5-07] every action in every workflow is pinned by a full commit SHA, and none runs on pull_request_target", () => {
    const names = readdirSync(path.join(root, ".github", "workflows")).filter((f) =>
      /\.ya?ml$/.test(f),
    );
    expect(names).toEqual(
      expect.arrayContaining(["ci.yml", "codeql.yml", "deploy.yml", "scheduled.yml"]),
    );
    for (const name of names) {
      const text = raw(name);
      // The trigger, not the word: comments explain why it is never used.
      expect(Object.keys(workflow(name).on ?? {}), name).not.toContain("pull_request_target");
      for (const m of text.matchAll(/^\s*-?\s*uses:\s*(\S+.*)$/gm)) {
        const ref = m[1] ?? "";
        if (ref.startsWith("./")) continue;
        expect(ref, `${name}: ${ref}`).toMatch(SHA_PIN);
      }
    }
  });

  it("[P5-07] each production release generates a CycloneDX SBOM of the image it ships (pnpm sbom:image, pinned Trivy)", () => {
    const deploy = workflow("deploy.yml").jobs.deploy as Job;
    const step = (deploy.steps ?? []).find((s) => s.run?.includes("scripts/sbom.sh"));
    expect(step, "an SBOM step in the deploy job").toBeDefined();
    expect(step?.if).toContain("production");
    const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    // pnpm 12 has its own `pnpm sbom` (lockfile only), which shadows a script of that name.
    expect(pkg.scripts["sbom:image"]).toContain("scripts/sbom.sh");
    const sbom = readFileSync(path.join(root, "scripts", "sbom.sh"), "utf8");
    expect(sbom).toMatch(/sha256sum -c/);
    expect(sbom).toContain("--format cyclonedx");
  });
});

describe("[P5-14] CI's push runs stay inside their time limit and the runner pool (KI-54)", () => {
  type Ci = {
    on: { push: { branches: string[] }; pull_request: { branches: string[] } };
    jobs: { webkit: { strategy: { matrix: { shard: string[] } } } };
  };
  const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8")) as Ci;

  it("[P5-14] WebKit is split into 10 shards that together are every test: 1/10 to 10/10, none missing or doubled", () => {
    expect(ci.jobs.webkit.strategy.matrix.shard).toEqual(
      Array.from({ length: 10 }, (_, i) => `${String(i + 1)}/10`),
    );
  });

  it("[P5-14] a Renovate branch runs CI once, through its pull request to main; every lane branch still runs on push", () => {
    expect(ci.on.push.branches).toEqual(["**", "!wip/dbg-**", "!renovate/**"]);
    expect(ci.on.pull_request.branches).toEqual(["main"]);
  });
});

describe("[P5-14] the scheduled runs keep every HTML report (P2-16 T code review)", () => {
  const jobs = workflow("scheduled.yml").jobs;
  const PLAYWRIGHT = /pnpm (e2e(?! --build-only)|test:parity)/;
  const playwrightSteps = (job: Job): Step[] =>
    (job.steps ?? []).filter((s) => PLAYWRIGHT.test(s.run ?? ""));

  it("[P5-14] in a job with several Playwright steps each writes its report to its own uploaded folder", () => {
    const several = Object.values(jobs).filter((job) => playwrightSteps(job).length > 1);
    expect(several, "e2e-extra: @perf + @fps, then parity").toHaveLength(1);
    for (const job of several) {
      const dirs = playwrightSteps(job).map((s) => s.env?.PLAYWRIGHT_HTML_OUTPUT_DIR ?? "");
      expect(new Set(dirs).size).toBe(dirs.length);
      // Inside `playwright-report/`, which the job uploads; never the folder itself, which a report empties first.
      for (const dir of dirs) expect(dir).toMatch(/^playwright-report\/[a-z-]+$/);
      expect(JSON.stringify(job.steps)).toContain("playwright-report/\\n");
    }
  });

  it("[P5-14] the twice-weekly run splits Chromium and WebKit apart, and together its shards are every test of all five projects (KI-342)", () => {
    const e2e = jobs.e2e as Job & {
      "timeout-minutes": number;
      strategy: { matrix: { include: { projects: string; shard: string }[] } };
    };
    const byProjects = new Map<string, string[]>();
    for (const { projects, shard } of e2e.strategy.matrix.include)
      byProjects.set(projects, [...(byProjects.get(projects) ?? []), shard]);
    const all = (n: number): string[] =>
      Array.from({ length: n }, (_, i) => `${String(i + 1)}/${String(n)}`);
    expect(Object.fromEntries(byProjects)).toEqual({
      "chromium pixel7 desktop1440": all(5),
      "webkit iphone14": all(7),
    });
    const step = (e2e.steps ?? []).find((s) => s.run?.includes("--shard"));
    expect(step?.env?.PROJECTS).toBe("${{ matrix.projects }}");
    expect(step?.run).toContain("--fail-on-flaky-tests");
    expect(step?.run).toContain("--project");
  });

  it("[P5-14] every E2E shard uploads its report under its own name", () => {
    const upload = (jobs.e2e?.steps ?? []).find((s) =>
      s.uses?.startsWith("actions/upload-artifact"),
    ) as (Step & { with?: Record<string, string> }) | undefined;
    expect(upload?.with?.name).toContain("strategy.job-index");
  });
});
