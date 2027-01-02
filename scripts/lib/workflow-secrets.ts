/**
 * Which GitHub secrets a workflow job may name (404, docs/plans/secrets-split.md): staging's only from the `staging`
 * environment, production's only from `production`, so neither kind of deploy can read the other's. A name that ends in
 * an environment is one of the old repository-wide secrets, which no job reads any more. Used by
 * `scripts/workflow-secrets.test.ts` over every workflow in the repo.
 */

export type WorkflowJob = Record<string, unknown> & { environment?: unknown };
export type WorkflowFile = { jobs: Record<string, WorkflowJob> } & Record<string, unknown>;

/** The one expression that may pick the environment: deploy.yml's checked choice (its `resolve` job). */
const CHOSEN = "${{ needs.resolve.outputs.env }}";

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

/** The environment's name as written; anything that isn't text counts as an unknown one. */
function environmentOf(job: WorkflowJob): string | undefined {
  const e = job.environment;
  const name = e !== null && typeof e === "object" ? (e as { name?: unknown }).name : e;
  if (e === undefined) return undefined;
  return typeof name === "string" ? name : "(not a name)";
}

/** What is wrong with the secrets one workflow names (empty = fine). */
export function secretProblems(file: string, workflow: WorkflowFile): string[] {
  const problems: string[] = [];
  const { jobs, ...top } = workflow;
  if (unread(top).length > 0 || expressions(top).some((e) => /\bsecrets\b/i.test(e)))
    problems.push(`${file}: a secret outside a job reaches every job`);
  for (const [name, job] of Object.entries(jobs)) {
    const at = `${file}/${name}`;
    const environment = environmentOf(job);
    if (job["secrets"] === "inherit") problems.push(`${at}: "secrets: inherit" hands over all`);
    if (environment !== undefined && !["staging", "production", CHOSEN].includes(environment))
      problems.push(`${at}: unknown environment ${environment}`);
    if (unread(job).length > 0) problems.push(`${at}: a secret outside an expression`);
    for (const expression of expressions(job)) {
      for (const m of expression.matchAll(/\bsecrets\b(?:\.([\w-]+))?/gi)) {
        const secret = m[1]?.toUpperCase();
        if (secret === undefined) {
          problems.push(`${at}: a computed name or the whole set of secrets`);
          continue;
        }
        if (secret === "GITHUB_TOKEN") continue;
        if (/_(STAGING|PRODUCTION)$/.test(secret))
          problems.push(
            `${at}: ${secret} is an old repository-wide name; the environment has its own`,
          );
        else if (environment === undefined)
          problems.push(`${at}: ${secret} in a job without an environment`);
      }
    }
  }
  return problems;
}
