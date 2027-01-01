import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  fallbacks,
  secretProblems,
  type WorkflowFile,
  type WorkflowJob,
} from "./lib/workflow-secrets";

/** 404 (docs/plans/secrets-split.md): a staging deploy can't read a production secret, nor the reverse. */
const dir = path.resolve(import.meta.dirname, "..", ".github", "workflows");
const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
const workflow = (file: string) =>
  parse(readFileSync(path.join(dir, file), "utf8")) as WorkflowFile;
/** deploy.yml's `resolve`, as short as it can be: the last two lines tie the ending to the environment. */
const derived = [
  "env=$IN_ENV",
  `suffix=$(echo "$env" | tr '[:lower:]' '[:upper:]')`,
  '{ echo "env=$env"; echo "suffix=$suffix"; } >> "$GITHUB_OUTPUT"',
].join("\n");
const resolve = (run = derived, outputs: object = {}): WorkflowJob => ({
  outputs: {
    env: "${{ steps.r.outputs.env }}",
    suffix: "${{ steps.r.outputs.suffix }}",
    ...outputs,
  },
  steps: [{ id: "r", run }],
});
const job = (environment: unknown, value: string, more: object = {}): WorkflowFile => ({
  jobs: {
    resolve: resolve(),
    j: {
      ...(environment === undefined ? {} : { environment }),
      steps: [{ env: { X: value } }],
      ...more,
    },
  },
});
const CHOSEN = "${{ needs.resolve.outputs.env }}";
const wide = (own: string, name: string) =>
  `\${{ secrets.${own} || secrets[format('${name}_{0}', needs.resolve.outputs.suffix)] }}`;

describe("[P5-14] each environment's secrets stay in its own jobs (404)", () => {
  it.each(files)("%s names no secret it shouldn't", (file) => {
    expect(secretProblems(file, workflow(file))).toEqual([]);
  });

  it("deploy and rollback run inside the environment that `resolve` checked", () => {
    const { jobs } = workflow("deploy.yml");
    for (const name of ["deploy", "rollback"]) expect(jobs[name]?.environment, name).toBe(CHOSEN);
    expect(jobs["resolve"]?.environment).toBeUndefined();
  });

  it("the fallback and the copy workflow go together, and after them no name carries an environment", () => {
    const left = fallbacks(workflow("deploy.yml"));
    expect(left > 0, "fallback in deploy.yml ⇔ secrets-copy.yml").toBe(
      files.includes("secrets-copy.yml"),
    );
    if (left === 0)
      for (const file of files)
        expect(readFileSync(path.join(dir, file), "utf8"), file).not.toMatch(
          /\bsecrets\.\w+_(STAGING|PRODUCTION)\b|secrets\[/,
        );
  });

  it("finds a secret of the other environment, a computed name, the whole set, and a job without an environment", () => {
    const bad: [string, WorkflowFile][] = [
      ["production's in staging", job("staging", "${{ secrets.AUTH_SECRET_PRODUCTION }}")],
      [
        "staging's in production",
        job({ name: "production" }, "${{ secrets.AUTH_SECRET_STAGING }}"),
      ],
      ["lower case", job("staging", "${{ Secrets.auth_secret_production }}")],
      ["either's in the chosen one", job(CHOSEN, "${{ secrets.AUTH_SECRET_PRODUCTION }}")],
      ["no environment", job(undefined, "${{ secrets.AUTH_SECRET }}")],
      ["no environment, with its ending", job(undefined, "${{ secrets.AUTH_SECRET_STAGING }}")],
      ["computed", job(CHOSEN, "${{ secrets[format('A_{0}', 'PRODUCTION')] }}")],
      ["index", job("staging", "${{ secrets['AUTH_SECRET_PRODUCTION'] }}")],
      ["fallback to another name", job(CHOSEN, wide("AUTH_SECRET", "DB_OWNER_PASSWORD"))],
      ["fallback in a fixed environment", job("staging", wide("AUTH_SECRET", "AUTH_SECRET"))],
      ["the whole set", job("staging", "${{ toJSON(secrets) }}")],
      ["inherited", job("staging", "", { secrets: "inherit" })],
      ["another environment", job("prod", "")],
      // GitHub reads past a `}}` inside quotes; so must the guard.
      [
        "behind a quoted }}",
        job("staging", "${{ format('}}{0}', secrets.AUTH_SECRET_PRODUCTION) }}"),
      ],
      [
        "behind a quoted }} and a doubled quote",
        job("staging", "${{ format('it''s }}{0}', secrets.AUTH_SECRET_PRODUCTION) }}"),
      ],
      ["in an expression nobody can read", job("staging", "${{ 'x }} secrets.AUTH_SECRET")],
      ["outside an expression", job("staging", "echo secrets.AUTH_SECRET_PRODUCTION")],
      [
        "for every job, behind a quoted }}",
        { env: { X: "${{ format('}}', secrets.A) }}" }, jobs: {} },
      ],
      ["for every job", { env: { X: "${{ secrets.AUTH_SECRET }}" }, jobs: {} }],
    ];
    for (const [what, wf] of bad) expect(secretProblems("x.yml", wf), what).toHaveLength(1);
    const good = [
      job(CHOSEN, wide("AUTH_SECRET", "AUTH_SECRET")),
      job("staging", "${{ secrets.AUTH_SECRET || secrets.AUTH_SECRET_STAGING }}"),
      job(undefined, "${{ secrets.GITHUB_TOKEN }}"),
      job("staging", "${{ format('}}{0}', secrets.AUTH_SECRET) }}"),
      job(undefined, "node scripts/secrets-copy.mjs # test-only secrets, never real ones"),
      job("staging", "# nosemgrep: generic.secrets.security.some-rule"),
    ];
    for (const wf of good) expect(secretProblems("x.yml", wf)).toEqual([]);
  });

  it("the old names' ending must come from the environment that `resolve` chose", () => {
    const fallback = job(CHOSEN, wide("AUTH_SECRET", "AUTH_SECRET"));
    const withResolve = (r: WorkflowJob | undefined): WorkflowFile => ({
      jobs: { j: fallback.jobs["j"] ?? {}, ...(r === undefined ? {} : { resolve: r }) },
    });
    expect(secretProblems("x.yml", withResolve(resolve()))).toEqual([]);
    const bad: [string, WorkflowJob | undefined][] = [
      ["no resolve job", undefined],
      ["a fixed ending", resolve(derived.replace(/suffix=\$\(.*\)/, "suffix=PRODUCTION"))],
      ["a fixed ending as output", resolve(derived, { suffix: "PRODUCTION" })],
      ["another step's environment", resolve(derived, { env: "${{ steps.x.outputs.env }}" })],
      ["changed in between", resolve(derived.replace("\n{", "\nsuffix=PRODUCTION\n{"))],
      ["environment changed after", resolve(derived.replace("\n{", "\nenv=staging\n{"))],
      ["written again", resolve(`${derived}\necho "suffix=PRODUCTION" >> "$GITHUB_OUTPUT"`)],
      ["environment written again", resolve(`${derived}\necho env=staging >> "$GITHUB_OUTPUT"`)],
      ["commented out", resolve(derived.replace("suffix=$(", "# suffix=$("))],
    ];
    for (const [what, r] of bad)
      expect(secretProblems("x.yml", withResolve(r)), what).toEqual([
        "x.yml: the old names' ending doesn't come from the environment that `resolve` chose",
      ]);
  });
});
