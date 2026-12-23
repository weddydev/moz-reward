import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

/** `spec-repeat.yml`'s input check, run as the workflow runs it (bash, the inputs in env vars). */
const root = path.resolve(import.meta.dirname, "..");
const { jobs } = parse(
  readFileSync(path.join(root, ".github", "workflows", "spec-repeat.yml"), "utf8"),
) as { jobs: { repeat: { steps: { name?: string; run?: string }[] } } };
const check = jobs.repeat.steps.find((s) => s.name === "validate inputs")?.run ?? "exit 99";

function validate(spec: string, project = "webkit") {
  const r = spawnSync("bash", ["-c", check], {
    cwd: root,
    env: { ...process.env, SPEC: spec, PROJECT: project, REPEAT: "5", GREP: "" },
    encoding: "utf8",
  });
  return { ok: r.status === 0, said: r.stdout.trim() };
}

describe("[P5-14] spec-repeat takes a spec in one subfolder of tests/e2e", () => {
  it.each(["tests/e2e/auth.spec.ts", "tests/e2e/a11y/axe-sweep.spec.ts"])("%s", (spec) => {
    expect(existsSync(path.join(root, spec)), "the example still exists").toBe(true);
    expect(validate(spec)).toEqual({ ok: true, said: "" });
  });

  it.each([
    "tests/e2e/a/b/deep.spec.ts",
    "tests/e2e/../../package.spec.ts",
    "tests/e2e/A11y/axe-sweep.spec.ts",
    "tests/e2e//auth.spec.ts",
    "tests/e2e/a11y/",
    "tests/e2e/auth.spec.ts; id",
    "tests/e2e/$(id).spec.ts",
    "tests/integration/auth.spec.ts",
    "x/tests/e2e/auth.spec.ts",
  ])("refuses %s", (spec) => {
    expect(validate(spec)).toEqual({
      ok: false,
      said: "spec must be tests/e2e/<name>.spec.ts or tests/e2e/<folder>/<name>.spec.ts",
    });
  });

  it("a parity project still takes only tests/parity/<name>.spec.ts", () => {
    expect(validate("tests/parity/a/b.spec.ts", "parity-webkit").ok).toBe(false);
    expect(validate("tests/e2e/auth.spec.ts", "parity-webkit").ok).toBe(false);
  });
});
