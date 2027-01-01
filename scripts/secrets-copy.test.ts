import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  REQUIRED,
  RETIRED,
  SHARED,
  SOMETIMES,
  assertMainOnly,
  checkNames,
  compareCopies,
  planCopy,
} from "./secrets-copy.mjs";

/** The one-off copy of 404 (docs/plans/secrets-split.md); this file goes with it in the clean-up. */
const root = path.resolve(import.meta.dirname, "..");
type Job = {
  if?: string;
  needs?: string;
  environment?: unknown;
  steps: { uses?: string; run?: string; env?: Record<string, string> }[];
};
const file = (name: string) => readFileSync(path.join(root, ".github", "workflows", name), "utf8");
const copyFlow = parse(file("secrets-copy.yml")) as {
  on: Record<string, unknown>;
  permissions: object;
  jobs: Record<string, Job>;
};
const ENVS = ["staging", "production"] as const;
const keys = (env: (typeof ENVS)[number]) => [...REQUIRED[env], ...SOMETIMES];
const originals = (env: (typeof ENVS)[number]): Record<string, string> => ({
  ...Object.fromEntries(
    REQUIRED[env].map((k) => [`${k}_${env.toUpperCase()}`, `value-of-${k}-${env}`]),
  ),
  [SHARED]: "-----BEGIN KEY-----\nvalue-of-ssh\n-----END KEY-----\n",
});

describe("[P5-14] the one-off copy of the deploy secrets (404, H-149)", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "moz-secrets-copy-"));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts by hand only, from main only, with no rights but reading", () => {
    expect(Object.keys(copyFlow.on)).toEqual(["workflow_dispatch"]);
    expect(copyFlow.permissions).toEqual({});
    expect(Object.keys(copyFlow.jobs)).toHaveLength(4);
    for (const job of Object.values(copyFlow.jobs))
      expect(job.if).toBe("github.ref == 'refs/heads/main'");
  });

  it("every job maps exactly the list's names, each from its own environment", () => {
    for (const env of ENVS) {
      const U = env.toUpperCase();
      const copy = copyFlow.jobs[`copy-${env}`]?.steps.at(-1);
      expect(copy?.run).toBe(`node scripts/secrets-copy.mjs copy ${env}`);
      expect(copy?.env).toEqual({
        ENV_COPY_TOKEN: "${{ secrets.ENV_COPY_TOKEN }}",
        READ_TOKEN: "${{ github.token }}",
        ...Object.fromEntries(
          [...keys(env).map((k) => `${k}_${U}`), SHARED].map((n) => [n, `\${{ secrets.${n} }}`]),
        ),
      });
      const compare = copyFlow.jobs[`compare-${env}`];
      expect(compare?.needs).toBe(`copy-${env}`);
      expect(compare?.environment).toEqual({ name: env, deployment: false });
      expect(compare?.steps.at(-1)?.env).toEqual({
        [`NEW_${SHARED}`]: `\${{ secrets.${SHARED} }}`,
        ...Object.fromEntries(
          keys(env).flatMap((k) => [
            [`OLD_${k}`, `\${{ secrets.${k}_${U} }}`],
            [`NEW_${k}`, `\${{ secrets.${k} }}`],
          ]),
        ),
      });
    }
  });

  it("copies every secret that deploy.yml and the weekly ZAP read", () => {
    const text = file("deploy.yml") + file("scheduled.yml");
    const read = new Set([...text.matchAll(/\bsecrets\.([A-Z0-9_]+)/g)].map((m) => m[1] ?? ""));
    const plain = [...read].filter(
      (n) => !/_(STAGING|PRODUCTION)$/.test(n) && n !== "GITHUB_TOKEN",
    );
    const copied = new Set([...keys("staging"), ...keys("production"), SHARED]);
    expect(plain.filter((n) => !copied.has(n))).toEqual([]);
    expect([...copied].filter((n) => !plain.includes(n))).toEqual([]);
  });

  it("writes nothing when one is missing or empty, and names it without any value", () => {
    for (const gone of [undefined, "", " \n"]) {
      const values = { ...originals("staging"), AUTH_SECRET_STAGING: gone };
      expect(() => planCopy("staging", values)).toThrow(
        /^missing or empty.*: AUTH_SECRET_STAGING$/,
      );
    }
    const { copies, skipped } = planCopy("production", originals("production"));
    expect(copies).toHaveLength(REQUIRED.production.length + 1);
    expect(copies.at(-1)?.to, "last: deploy-secrets.mjs takes it as 'all copied'").toBe(SHARED);
    expect(skipped).toEqual(SOMETIMES.map((k) => `${k}_PRODUCTION`));
    expect(() => planCopy("dev", {})).toThrow("unknown environment");
  });

  it("compare finds a copy that differs or isn't there", () => {
    const values: Record<string, string> = { [`NEW_${SHARED}`]: "k" };
    for (const k of REQUIRED.staging) values[`OLD_${k}`] = values[`NEW_${k}`] = `v-${k}`;
    expect(compareCopies("staging", values)).toEqual([]);
    // `gh secret set` drops the line break at the end.
    expect(compareCopies("staging", { ...values, OLD_AUTH_SECRET: "v-AUTH_SECRET\n" })).toEqual([]);
    const bad = {
      ...values,
      NEW_AUTH_SECRET: "other",
      NEW_SENTRY_DSN: "",
      OLD_REVIEW_CODE_SHA256: "x",
    };
    expect(compareCopies("staging", { ...bad, [`NEW_${SHARED}`]: "" }).sort()).toEqual(
      ["AUTH_SECRET", SHARED, "REVIEW_CODE_SHA256", "SENTRY_DSN"].sort(),
    );
  });

  it("refuses an environment that any other branch may use", () => {
    const limited = { deployment_branch_policy: { custom_branch_policies: true } };
    const main = { branch_policies: [{ name: "main", type: "branch" }] };
    expect(() => {
      assertMainOnly("staging", limited, main);
    }).not.toThrow();
    const open: [object, object][] = [
      [{ deployment_branch_policy: null }, main],
      [{ deployment_branch_policy: { custom_branch_policies: false } }, main],
      [limited, { branch_policies: [] }],
      [limited, { branch_policies: [{ name: "*", type: "branch" }] }],
      [limited, { branch_policies: [{ name: "main", type: "tag" }] }],
      [limited, { branch_policies: [...main.branch_policies, { name: "wip/*" }] }],
    ];
    for (const [e, p] of open)
      expect(() => {
        assertMainOnly("staging", e, p);
      }).toThrow(/not limited/);
  });

  it("check: a secret the list doesn't know, or one that is gone, is named", () => {
    const names = [
      ...ENVS.flatMap((env) => Object.keys(originals(env))),
      ...RETIRED,
      "REVIEW_CODE_SHA256_PRODUCTION",
    ];
    expect(checkNames(names)).toEqual({ missing: [], unknown: [] });
    const other = [...names.filter((n) => n !== "AUTH_SECRET_STAGING"), "NEW_KEY_PRODUCTION"];
    expect(checkNames(other)).toEqual({
      missing: ["AUTH_SECRET_STAGING"],
      unknown: ["NEW_KEY_PRODUCTION"],
    });
  });

  /** The script as the workflow runs it, with a stand-in `gh` that records what it was given. */
  const run = (env: Record<string, string>, fails = "") => {
    const log = path.join(dir, "gh.log");
    writeFileSync(log, "");
    writeFileSync(
      path.join(dir, "gh"),
      `#!/bin/sh
{ echo "ARGS $*"; env | sed 's/^/ENV /'; } >> "${log}"
case "$*" in
  *deployment-branch-policies) echo '{"branch_policies":[{"name":"main","type":"branch"}]}' ;;
  api*) echo '{"deployment_branch_policy":{"custom_branch_policies":true}}' ;;
  *"${fails || "never"}"*) v=$(cat); echo "gh: $v refused (HTTP 403)" >&2; exit 1 ;;
  *) echo "STDIN $(cat)" >> "${log}" ;;
esac
`,
    );
    chmodSync(path.join(dir, "gh"), 0o755);
    const script = path.join(root, "scripts", "secrets-copy.mjs");
    const r = spawnSync(process.execPath, [script, "copy", "staging"], {
      encoding: "utf8",
      env: {
        NODE_ENV: "test",
        PATH: `${dir}:${process.env["PATH"] ?? ""}`,
        HOME: dir,
        GITHUB_REPOSITORY: "o/r",
        ...env,
      },
    });
    return { status: r.status, out: r.stdout + r.stderr, log: readFileSync(log, "utf8") };
  };
  const ready = { ...originals("staging"), ENV_COPY_TOKEN: "one-day-token", READ_TOKEN: "read" };

  it("sends each value on stdin only: none in the output, in gh's arguments or in its environment", () => {
    const r = run(ready);
    expect(r.status, r.out).toBe(0);
    expect(r.out).toContain(`staging: ${String(REQUIRED.staging.length + 1)} copied`);
    expect(r.out).not.toMatch(/value-of|one-day-token/);
    expect(r.log).toContain("ARGS secret set AUTH_SECRET --env staging --repo o/r");
    expect(r.log).toContain("STDIN value-of-AUTH_SECRET-staging");
    const seen = r.log.split("\n").filter((l) => /^(ARGS|ENV) /.test(l));
    expect(seen.filter((l) => l.includes("value-of"))).toEqual([]);
  });

  it("a refused write stops it with the HTTP status alone; without the token nothing is asked of GitHub", () => {
    const r = run(ready, "set AUTH_SECRET ");
    expect(r.status).toBe(1);
    expect(r.out).toContain("gh secret set AUTH_SECRET failed (HTTP 403)");
    expect(r.out).not.toContain("value-of");
    const none = run({ ...ready, ENV_COPY_TOKEN: "" });
    expect(none.status).toBe(1);
    expect(none.out).toContain("ENV_COPY_TOKEN is not set");
    expect(none.log).toBe("");
  });
});
