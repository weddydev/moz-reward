import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { secretProblems, type WorkflowFile } from "./lib/workflow-secrets";

/** 404 (docs/plans/secrets-split.md): a staging deploy can't read a production secret, nor the reverse. */
const dir = path.resolve(import.meta.dirname, "..", ".github", "workflows");
const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f));
const workflow = (file: string) =>
  parse(readFileSync(path.join(dir, file), "utf8")) as WorkflowFile;
const job = (environment: unknown, value: string, more: object = {}): WorkflowFile => ({
  jobs: {
    j: {
      ...(environment === undefined ? {} : { environment }),
      steps: [{ env: { X: value } }],
      ...more,
    },
  },
});
const CHOSEN = "${{ needs.resolve.outputs.env }}";
/** The fallback to an old repository-wide secret that deploy.yml had while the secrets were copied. */
const OLD_FALLBACK =
  "${{ secrets.AUTH_SECRET || secrets[format('AUTH_SECRET_{0}', needs.resolve.outputs.suffix)] }}";

describe("[P5-14] each environment's secrets stay in its own jobs (404)", () => {
  it.each(files)("%s names no secret it shouldn't", (file) => {
    expect(secretProblems(file, workflow(file))).toEqual([]);
  });

  it("deploy and rollback run inside the environment that `resolve` checked", () => {
    const { jobs } = workflow("deploy.yml");
    for (const name of ["deploy", "rollback"]) expect(jobs[name]?.environment, name).toBe(CHOSEN);
    expect(jobs["resolve"]?.environment).toBeUndefined();
  });

  it("finds an old repository-wide name, a fallback to one, a computed name, the whole set, and a job without an environment", () => {
    const bad: [string, WorkflowFile][] = [
      ["an old name in its own environment", job("staging", "${{ secrets.AUTH_SECRET_STAGING }}")],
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
      ["deploy.yml's old fallback", job(CHOSEN, OLD_FALLBACK)],
      [
        "the weekly ZAP's old fallback",
        job("staging", "${{ secrets.AUTH_SECRET || secrets.AUTH_SECRET_STAGING }}"),
      ],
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
      job(CHOSEN, "${{ secrets.AUTH_SECRET }}"),
      job(undefined, "${{ secrets.GITHUB_TOKEN }}"),
      job("staging", "${{ format('}}{0}', secrets.AUTH_SECRET) }}"),
      job(undefined, "node scripts/deploy-secrets.mjs # test-only secrets, never real ones"),
      job("staging", "# nosemgrep: generic.secrets.security.some-rule"),
    ];
    for (const wf of good) expect(secretProblems("x.yml", wf)).toEqual([]);
  });
});
