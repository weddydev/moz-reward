// The one-off copy of the deploy secrets into the GitHub environments `staging` and `production` (404, H-149;
// docs/plans/secrets-split.md). Plain Node, no dependencies. Removed with its workflow once the copy is proven.
//
//   node scripts/secrets-copy.mjs check              on the laptop: names only, is the list below still right?
//   node scripts/secrets-copy.mjs copy <env>         in secrets-copy.yml: repository-wide secrets → environment
//   node scripts/secrets-copy.mjs compare <env>      in secrets-copy.yml: is every copy equal to its original?
//
// A value is never printed, whole or in part: names only, and of a failed `gh` call only its HTTP status. Values go to
// `gh secret set` on stdin, never in its arguments or environment. GitHub masks them in the log on top of that.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const COMMON = [
  ...["ALERT_EMAILS", "AUDIT_S3_ACCESS_KEY_ID", "AUDIT_S3_SECRET_ACCESS_KEY", "AUTH_SECRET"],
  ...["B2_BACKUP_KEY", "B2_BACKUP_KEY_ID", "BLIND_INDEX_KEY", "CLOUDFLARE_TUNNEL_TOKEN"],
  ...["DATA_ENCRYPTION_KEY", "DB_OWNER_PASSWORD", "EMAIL_API_KEY", "EMAIL_FALLBACK_API_KEY"],
  ...["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "HEALTH_TOKEN", "MEMBER_QR_SIGNING_KEY"],
  ...["NEXT_PUBLIC_TURNSTILE_SITE_KEY", "R2_BACKUP_ACCESS_KEY_ID", "R2_BACKUP_SECRET_ACCESS_KEY"],
  ...[
    "S3_ACCESS_KEY_ID",
    "S3_ENDPOINT",
    "S3_PRIVATE_ACCESS_KEY_ID",
    "S3_PRIVATE_SECRET_ACCESS_KEY",
  ],
  ...["S3_SECRET_ACCESS_KEY", "SENTRY_DSN", "TURNSTILE_SECRET_KEY", "VAPID_PRIVATE_KEY"],
  "VAPID_PUBLIC_KEY",
];

/** Each environment's secrets, without the ending: a missing one stops the copy before anything is written. */
export const REQUIRED = {
  staging: [...COMMON, "BASIC_AUTH_PASSWORD", "DEMO_EMAIL_BASE"],
  production: [
    ...COMMON,
    ...["ACCESS_ALLOWLIST", "CLOUDFLARE_ANALYTICS_TOKEN", "UMAMI_APP_SECRET"],
    "UPTIMEROBOT_READONLY_KEY",
  ],
};
/** Set only at times (a data-key rotation, the Play reviewers' code): copied when there, named in the log when not. */
export const SOMETIMES = ["DATA_ENCRYPTION_OLD_KEYS", "REVIEW_CODE_SHA256"];
/** One key for both environments, its name the same in all three places. */
export const SHARED = "DEPLOY_SSH_KEY";
/** Used by nothing since the Tunnel (RUNBOOK §54 step 10): not copied, deleted with the old ones. */
export const RETIRED = ["CLOUDFLARE_ORIGIN_CERT_STAGING", "CLOUDFLARE_ORIGIN_KEY_STAGING"];

/** @typedef {Readonly<Record<string, string | undefined>>} Values */

/** @param {string} env @returns {"staging" | "production"} */
function known(env) {
  if (env !== "staging" && env !== "production")
    throw new Error("unknown environment (staging or production)");
  return env;
}

/** As `gh secret set` stores what it reads on stdin: without the line breaks at the end. @param {string} value */
const stored = (value) => value.replace(/[\r\n]+$/, "");

/**
 * What to write into one environment: every value is there, or nothing is written.
 * @param {string} env
 * @param {Values} values by repository-wide name
 * @returns {{ copies: { from: string, to: string, value: string }[], skipped: string[] }}
 */
export function planCopy(env, values) {
  const suffix = known(env).toUpperCase();
  const all = [
    ...[...REQUIRED[known(env)], ...SOMETIMES].map((to) => ({ from: `${to}_${suffix}`, to })),
    { from: SHARED, to: SHARED },
  ].map((c) => ({ ...c, value: stored(values[c.from] ?? "") }));
  const empty = all.filter((c) => c.value.trim() === "");
  const missing = empty.filter((c) => !SOMETIMES.includes(c.to)).map((c) => c.from);
  if (missing.length > 0)
    throw new Error(`missing or empty, nothing was copied: ${missing.join(", ")}`);
  return { copies: all.filter((c) => !empty.includes(c)), skipped: empty.map((c) => c.from) };
}

/**
 * Names whose copy isn't what the repository-wide secret holds. `OLD_<KEY>` and `NEW_<KEY>` come from a job inside the
 * environment; there the shared key's original is hidden behind its copy, so that one is only checked to be there.
 * @param {string} env
 * @param {Values} values
 * @returns {string[]}
 */
export function compareCopies(env, values) {
  const get = (/** @type {string} */ name) => stored(values[name] ?? "");
  const wrong = REQUIRED[known(env)].filter(
    (key) => get(`NEW_${key}`).trim() === "" || get(`NEW_${key}`) !== get(`OLD_${key}`),
  );
  wrong.push(...SOMETIMES.filter((key) => get(`NEW_${key}`) !== get(`OLD_${key}`)));
  if (get(`NEW_${SHARED}`).trim() === "") wrong.push(SHARED);
  return wrong;
}

/**
 * Secrets go only into an environment that main alone may use.
 * @param {string} env
 * @param {{ deployment_branch_policy?: { custom_branch_policies?: boolean } | null }} environment
 * @param {{ branch_policies?: { name?: string, type?: string }[] }} policies
 */
export function assertMainOnly(env, environment, policies) {
  const rules = policies.branch_policies ?? [];
  const [rule] = rules;
  const ok =
    environment.deployment_branch_policy?.custom_branch_policies === true &&
    rules.length === 1 &&
    rule?.name === "main" &&
    (rule.type ?? "branch") === "branch";
  if (!ok) throw new Error(`the ${env} environment is not limited to main: nothing was copied`);
}

/**
 * Repository-wide names against the lists above, before the copy.
 * @param {readonly string[]} names
 * @returns {{ missing: string[], unknown: string[] }}
 */
export function checkNames(names) {
  const named = (/** @type {readonly string[]} */ keys, /** @type {string} */ env) =>
    keys.map((key) => `${key}_${env.toUpperCase()}`);
  const required = [...Object.entries(REQUIRED).flatMap(([env, keys]) => named(keys, env)), SHARED];
  const fine = [
    ...required,
    ...Object.keys(REQUIRED).flatMap((env) => named(SOMETIMES, env)),
    ...[...RETIRED, "ENV_COPY_TOKEN"],
  ];
  return {
    missing: required.filter((n) => !names.includes(n)),
    unknown: names.filter((n) => !fine.includes(n)),
  };
}

/**
 * @param {string[]} args
 * @param {string | undefined} token empty = the laptop's own sign-in
 * @param {string} [input]
 */
function gh(args, token, input) {
  // Only what gh needs: the secrets in this process's environment stay out of its own.
  const env = token
    ? { PATH: process.env.PATH, HOME: process.env.HOME, GH_TOKEN: token, GH_PROMPT_DISABLED: "1" }
    : process.env;
  const r = spawnSync("gh", args, {
    env,
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (r.status === 0) return r.stdout;
  const status = /HTTP \d{3}/.exec(r.stderr ?? "")?.[0] ?? "no HTTP status";
  throw new Error(`gh ${args.slice(0, 3).join(" ")} failed (${status})`);
}

/** @param {string} env */
function copy(env) {
  const repo = process.env.GITHUB_REPOSITORY ?? "";
  const token = process.env.ENV_COPY_TOKEN ?? "";
  if (token === "") throw new Error("ENV_COPY_TOKEN is not set (H-149)");
  const { copies, skipped } = planCopy(env, process.env);
  const read = (/** @type {string} */ p) =>
    JSON.parse(
      gh(["api", `repos/${repo}/environments/${env}${p}`], process.env.READ_TOKEN || token),
    );
  assertMainOnly(env, read(""), read("/deployment-branch-policies"));
  for (const c of copies) {
    gh(["secret", "set", c.to, "--env", env, "--repo", repo], token, c.value);
    console.warn(`${env}: ${c.to} copied`);
  }
  for (const name of skipped) console.warn(`${env}: ${name} is not set, nothing to copy`);
  console.warn(`${env}: ${String(copies.length)} copied`);
}

/** @param {string} env */
function compare(env) {
  const wrong = compareCopies(env, process.env);
  if (wrong.length > 0) throw new Error(`${env}: missing or different: ${wrong.join(", ")}`);
  console.warn(`${env}: every copy equals its original (${SHARED}: is there)`);
}

function check() {
  const list = JSON.parse(gh(["secret", "list", "--json", "name"], undefined));
  const { missing, unknown } = checkNames(list.map((/** @type {{ name: string }} */ s) => s.name));
  if (missing.length + unknown.length > 0)
    throw new Error(
      `missing: ${missing.join(", ") || "none"}; not in the list: ${unknown.join(", ") || "none"}`,
    );
  console.warn("every repository-wide secret is in the list, none is missing");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, env = ""] = process.argv.slice(2);
  try {
    if (mode === "check") check();
    else if (mode === "copy") copy(known(env));
    else if (mode === "compare") compare(known(env));
    else throw new Error("usage: secrets-copy.mjs check | copy <env> | compare <env>");
  } catch (err) {
    console.error(`::error::secrets-copy: ${err instanceof Error ? err.message : "failed"}`);
    process.exit(1);
  }
}
