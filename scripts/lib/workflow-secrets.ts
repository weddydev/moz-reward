/**
 * Which GitHub secrets a workflow job may name (404, docs/plans/secrets-split.md): staging's only from the `staging`
 * environment, production's only from `production`, so neither kind of deploy can read the other's. Used by
 * `scripts/workflow-secrets.test.ts` over every workflow in the repo.
 */

export type WorkflowJob = Record<string, unknown> & { environment?: unknown };
export type WorkflowFile = { jobs: Record<string, WorkflowJob> } & Record<string, unknown>;

/** The one expression that may pick the environment: deploy.yml's checked choice (its `resolve` job). */
const CHOSEN = "${{ needs.resolve.outputs.env }}";

/** The one-off copy's jobs that read repository-wide secrets; this map goes with secrets-copy.yml (clean-up). */
const COPY_JOBS: Record<string, string> = {
  "secrets-copy.yml/copy-staging": "staging",
  "secrets-copy.yml/copy-production": "production",
};
const COPY_NAMES = ["ENV_COPY_TOKEN", "DEPLOY_SSH_KEY"];

/** Until the clean-up: the environment's own secret, else the repository-wide one of the same name and environment. */
const FALLBACK =
  /secrets\.([A-Z0-9_]+) \|\| secrets\[format\('([A-Z0-9_]+)_\{0\}', needs\.resolve\.outputs\.suffix\)\]/g;

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value !== null && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

/** One `${{ … }}`, ended as GitHub ends it: a `}}` inside single quotes is text. */
const EXPRESSION = /\$\{\{((?:'[^']*'|[^'])*?)\}\}/g;

/** The expressions in a part of a workflow (a bare `if:` is one too, but GitHub refuses secrets there). */
const expressions = (value: unknown): string[] =>
  strings(value).flatMap((s) => [...s.matchAll(EXPRESSION)].map((m) => m[1] ?? ""));

/** Texts that name a secret where no whole expression was found: read by nobody here, so refused. */
const unread = (value: unknown): string[] =>
  strings(value).filter((s) => {
    const rest = s.replace(EXPRESSION, "");
    return (
      /(?<![\w.-])secrets\s*(?:\.\s*\w|\[)/i.test(rest) || /\$\{\{[\s\S]*\bsecrets\b/i.test(rest)
    );
  });

/** deploy.yml's last two lines of `resolve`: the ending is the environment's name in capitals, both written once. */
const DERIVED =
  /^suffix=\$\(echo "\$env" \| tr '\[:lower:\]' '\[:upper:\]'\)\n\{ echo "env=\$env"; echo "suffix=\$suffix"; (?:echo "(?:sha|action)=\$\w+"; )*\} >> "\$GITHUB_OUTPUT"$/m;

/** The old names' ending (`needs.resolve.outputs.suffix`) must belong to the environment the job runs in. */
function endingProblem(file: string, jobs: Record<string, WorkflowJob>): string[] {
  const { outputs, steps } = (jobs["resolve"] ?? {}) as {
    outputs?: Record<string, unknown>;
    steps?: { id?: unknown; run?: unknown }[];
  };
  const [step, ...others] = (steps ?? []).filter((s) => s.id === "r");
  const run = typeof step?.run === "string" ? step.run.replace(/^[ \t]+/gm, "") : "";
  const derived =
    others.length === 0 &&
    outputs?.["env"] === "${{ steps.r.outputs.env }}" &&
    outputs["suffix"] === "${{ steps.r.outputs.suffix }}" &&
    DERIVED.test(run) &&
    run.split("GITHUB_OUTPUT").length === 2;
  return derived
    ? []
    : [`${file}: the old names' ending doesn't come from the environment that \`resolve\` chose`];
}

/** The environment's name as written; anything that isn't text counts as an unknown one. */
function environmentOf(job: WorkflowJob): string | undefined {
  const e = job.environment;
  const name = e !== null && typeof e === "object" ? (e as { name?: unknown }).name : e;
  if (e === undefined) return undefined;
  return typeof name === "string" ? name : "(not a name)";
}

/** How many secrets still fall back to a repository-wide one. */
export const fallbacks = (workflow: WorkflowFile): number =>
  expressions(workflow).reduce((n, e) => n + [...e.matchAll(FALLBACK)].length, 0);

/** What is wrong with the secrets one workflow names (empty = fine). */
export function secretProblems(file: string, workflow: WorkflowFile): string[] {
  const problems: string[] = [];
  const { jobs, ...top } = workflow;
  if (unread(top).length > 0 || expressions(top).some((e) => /\bsecrets\b/i.test(e)))
    problems.push(`${file}: a secret outside a job reaches every job`);
  if (fallbacks(workflow) > 0) problems.push(...endingProblem(file, jobs));
  for (const [name, job] of Object.entries(jobs)) {
    const at = `${file}/${name}`;
    const environment = environmentOf(job);
    const copies = COPY_JOBS[at];
    if (job["secrets"] === "inherit") problems.push(`${at}: "secrets: inherit" hands over all`);
    if (environment !== undefined && !["staging", "production", CHOSEN].includes(environment))
      problems.push(`${at}: unknown environment ${environment}`);
    if (unread(job).length > 0) problems.push(`${at}: a secret outside an expression`);
    for (const expression of expressions(job)) {
      const rest = expression.replace(FALLBACK, (whole, own: string, wide: string) =>
        environment === CHOSEN && own === wide ? "" : whole,
      );
      for (const m of rest.matchAll(/\bsecrets\b(?:\.([\w-]+))?/gi)) {
        const secret = m[1]?.toUpperCase();
        if (secret === undefined) {
          problems.push(`${at}: a computed name or the whole set of secrets`);
          continue;
        }
        if (secret === "GITHUB_TOKEN") continue;
        const suffix = /_(STAGING|PRODUCTION)$/.exec(secret)?.[1]?.toLowerCase();
        if (suffix !== undefined) {
          if (suffix !== (copies ?? environment))
            problems.push(`${at}: ${secret} outside a ${suffix} job`);
        } else if (environment === undefined && !(copies && COPY_NAMES.includes(secret)))
          problems.push(`${at}: ${secret} in a job without an environment`);
      }
    }
  }
  return problems;
}
