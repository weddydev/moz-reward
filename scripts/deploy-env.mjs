// Deploy env bodies (P0-15 step C). Plain Node, no dependencies: the deploy job runs it without `pnpm install`.
//
//   node scripts/deploy-env.mjs <env> <role>   → stdout: KEY=value lines for `moz-deploy write-env <env> <role>`
//
// Non-secret settings come from the committed infra/deploy/<env>.env; secrets come from this process's
// environment, where the workflow maps only this role's GitHub secrets (messages call them `<KEY>_<ENV>`, e.g.
// AUTH_SECRET_STAGING; where they are set: RUNBOOK §58).
// The root helper appends the host-generated DB/Redis URLs and refuses reserved keys. Errors name keys only,
// never values; nothing is printed except the body on stdout (piped straight into ssh).
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Both environments run their own Tunnel, their only way in (P5-12 step F).
export const ROLES = {
  staging: ["cloudflared", "web", "worker", "caddy", "backup"],
  production: ["web", "worker", "caddy", "cloudflared", "umami", "backup"],
};

const APP_CONFIG = [
  "APP_URL",
  "REDIS_KEY_PREFIX",
  "TRUSTED_PROXY",
  "EMAIL_PROVIDER",
  "EMAIL_FALLBACK_PROVIDER",
  "EMAIL_FROM",
  "EMAIL_DAILY_CAP",
  // Shares of the accounts both environments use (T-27; FOLLOWUPS W2).
  "EMAIL_RESEND_DAILY_CAP",
  "EMAIL_MONTHLY_CAP",
  "SENTRY_MONTHLY_QUOTA",
  "LOG_LEVEL",
];

/**
 * Object storage (H-08b, P2-05 key split). Bucket names, region and the CDN origin are settings; the endpoint (it
 * names the account) and each bucket's own key pair are secrets. The web process holds only the private bucket
 * and its key (src/server/boot.ts refuses the uploads and audit keys there); the worker holds all three. A key
 * pair is written only when its bucket is in the settings, and then it is required, so a half-configured bucket
 * fails the deploy here instead of the boot.
 */
const STORAGE = {
  web: { S3_PRIVATE_BUCKET: ["S3_PRIVATE_ACCESS_KEY_ID", "S3_PRIVATE_SECRET_ACCESS_KEY"] },
  worker: {
    S3_BUCKET: ["S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"],
    S3_PRIVATE_BUCKET: ["S3_PRIVATE_ACCESS_KEY_ID", "S3_PRIVATE_SECRET_ACCESS_KEY"],
    // P5-07 (H-103, H review MED 2): the write-once audit bucket; only the worker's hourly export writes it.
    AUDIT_S3_BUCKET: ["AUDIT_S3_ACCESS_KEY_ID", "AUDIT_S3_SECRET_ACCESS_KEY"],
  },
};
const STORAGE_CONFIG = ["S3_REGION", "S3_FORCE_PATH_STYLE", "S3_PUBLIC_BASE_URL"];
const STORAGE_SECRETS = ["S3_ENDPOINT", ...Object.values(STORAGE.worker).flat()];

/** Settings each role takes from infra/deploy/<env>.env (only those present are written). */
const CONFIG_KEYS = {
  // ANDROID_CERT_FINGERPRINTS (P5-04): the web process answers /.well-known/assetlinks.json; public values.
  // DEMO_MODE (DI-04): the demo badge, notice and /demo-terms (web); the demo seed (worker). SHOP_COUNTRIES (IC-1): the
  // countries that are on beside the UK, in both processes. PLAY_STORE_URL (DI-06): the customer install page links the Play listing.
  web: [
    ...APP_CONFIG,
    ...STORAGE_CONFIG,
    ...Object.keys(STORAGE.web),
    "ANDROID_CERT_FINGERPRINTS",
    "DEMO_MODE",
    "SHOP_COUNTRIES",
    "PLAY_STORE_URL",
    // The production web process answers /.well-known/security.txt from these (P5); staging leaves them out.
    "SECURITY_CONTACT",
    "SECURITY_TXT_EXPIRES",
    // SITE_ACCESS and its list (W3): siteAccessLines, production's web role only.
  ],
  // Only the worker runs the health monitor (health.origin_firewall, health.backup).
  // VAPID_SUBJECT (P3-07): only the worker sends Web Push.
  worker: [
    ...APP_CONFIG,
    ...STORAGE_CONFIG,
    ...Object.keys(STORAGE.worker),
    "ORIGIN_FIREWALL_ENABLED",
    "SYNTHETIC_ENABLED",
    "BACKUPS_ENABLED",
    "VAPID_SUBJECT",
    "DEMO_MODE",
    "SHOP_COUNTRIES",
    // Served by the web alone, but production's shared schema (src/server/env.ts) refuses to boot any process without them.
    "SECURITY_CONTACT",
    "SECURITY_TXT_EXPIRES",
  ],
  caddy: ["APP_HOST", "BASIC_AUTH_USER", "UMAMI_HOST", "MAINTENANCE"],
  cloudflared: [],
  umami: [],
  backup: [],
};

const APP_SECRETS = {
  required: [
    "AUTH_SECRET",
    "DATA_ENCRYPTION_KEY",
    "BLIND_INDEX_KEY",
    "MEMBER_QR_SIGNING_KEY",
    "HEALTH_TOKEN",
    "EMAIL_API_KEY",
    "EMAIL_FALLBACK_API_KEY",
    "TURNSTILE_SECRET_KEY",
    "ALERT_EMAILS",
  ],
  // DATA_ENCRYPTION_OLD_KEYS: only during a data-key rotation (RUNBOOK §18), in the web and worker containers.
  optional: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "SENTRY_DSN", "DATA_ENCRYPTION_OLD_KEYS"],
  stagingRequired: [],
};

/** Secrets per role. `stagingRequired` keys are written on staging only and never on production. */
const SECRET_KEYS = {
  // W7 (docs/plans/review-account.md A3): the SHA-256 of the Play reviewers' code; the worker reads only the switch. Unset
  // or malformed = their sign-in is off. A malformed one is sent as it is, so the web's boot log says why; the deploy goes on.
  web: { ...APP_SECRETS, optional: [...APP_SECRETS.optional, "REVIEW_CODE_SHA256"] },
  // The staging release seeds demo accounts in the worker container (C-38). The VAPID pair (P3-07, SECURITY §7):
  // the worker alone signs Web Push; the web process subscribes with the public key built into the client and its
  // boot refuses the private key (src/server/boot.ts `vapidKeyProblem`).
  worker: {
    ...APP_SECRETS,
    required: [...APP_SECRETS.required, "VAPID_PRIVATE_KEY", "VAPID_PUBLIC_KEY"],
    // P5-12 (H-111): read-only usage tokens for the hourly provider-usage check, which only the worker runs.
    optional: [...APP_SECRETS.optional, "CLOUDFLARE_ANALYTICS_TOKEN", "UPTIMEROBOT_READONLY_KEY"],
    stagingRequired: ["DEMO_EMAIL_BASE"],
  },
  // The staging login's bcrypt hash; while staging has no login (T-23) deploy.yml sends one that matches nothing.
  caddy: { required: [], optional: [], stagingRequired: ["BASIC_AUTH_HASH"] },
  cloudflared: { required: ["TUNNEL_TOKEN"], optional: [], stagingRequired: [] },
  umami: { required: ["APP_SECRET"], optional: [], stagingRequired: [] },
  // The nightly dumps and wal-g: buildBackup (R2, H-102; B2 until then, T-1). moz-deploy builds every other
  // backup setting on the host (bucket, region, prefix, key).
  backup: { required: [], optional: [], stagingRequired: [] },
};

/**
 * Backups (H-102): the R2 backup bucket's own token (Object Read & Write on that bucket only), from GitHub secrets
 * R2_BACKUP_ACCESS_KEY_ID_<ENV> / R2_BACKUP_SECRET_ACCESS_KEY_<ENV>; the endpoint is the account's, S3_ENDPOINT_<ENV>.
 * Until both are set, the B2 pair (T-1; secrets B2_BACKUP_KEY_ID_<ENV> / B2_BACKUP_KEY_<ENV>).
 */
const R2_BACKUP_SECRETS = ["R2_BACKUP_ACCESS_KEY_ID", "R2_BACKUP_SECRET_ACCESS_KEY"];
const B2_BACKUP_SECRETS = ["B2_KEY_ID", "B2_APP_KEY"];
/** An R2 S3 endpoint and nothing else (the same shape as R2_ENDPOINT_RE in infra/host/moz-backup). */
export const R2_ENDPOINT = /^https:\/\/[0-9a-f]{32}(\.eu)?\.r2\.cloudflarestorage\.com$/;

/** The list of addresses that may open an account while production is private (W3), from ACCESS_ALLOWLIST_PRODUCTION. */
const ACCESS_LIST = "ACCESS_ALLOWLIST";
/** The app's own email rule (zod's, as site-access.ts applies it), copied because this file has no dependencies. */
export const EMAIL =
  /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;

export const ALL_SECRET_KEYS = [
  ...new Set([
    ...Object.values(SECRET_KEYS).flatMap((r) => [
      ...r.required,
      ...r.optional,
      ...r.stagingRequired,
    ]),
    ...STORAGE_SECRETS,
    ...R2_BACKUP_SECRETS,
    ...B2_BACKUP_SECRETS,
    ACCESS_LIST,
  ]),
];

/**
 * The body for `moz-deploy write-env <env> backup`: R2's endpoint and the backup token when either R2 secret is
 * set (both then required, and S3_ENDPOINT must be an R2 endpoint), else the B2 pair. The root helper checks
 * every value's format again. Errors name secrets only.
 * @param {string} suffix
 * @param {Readonly<Record<string, string | undefined>>} secrets
 * @returns {string}
 */
export function buildBackup(suffix, secrets) {
  /** @param {string} name */
  const get = (name) => {
    const value = secrets[name] ?? "";
    if (value === "") throw new Error(`${name}_${suffix} is not set`);
    refuseUnsafe(`${name}_${suffix}`, value);
    return value;
  };
  if (R2_BACKUP_SECRETS.some((name) => (secrets[name] ?? "") !== "")) {
    const [id, secret] = R2_BACKUP_SECRETS.map(get);
    const endpoint = get("S3_ENDPOINT");
    if (!R2_ENDPOINT.test(endpoint))
      throw new Error(
        `S3_ENDPOINT_${suffix} is not an R2 S3 endpoint (the backup bucket is in its account)`,
      );
    return `R2_ENDPOINT=${endpoint}\nR2_ACCESS_KEY_ID=${String(id)}\nR2_SECRET_ACCESS_KEY=${String(secret)}\n`;
  }
  const [id, key] = B2_BACKUP_SECRETS.map(get);
  return `B2_KEY_ID=${String(id)}\nB2_APP_KEY=${String(key)}\n`;
}

/**
 * KEY=value lines → Map. Comments and blank lines are skipped; the value is everything after the first `=`.
 * @param {string} text
 * @returns {Map<string, string>}
 */
export function parseConfig(text) {
  /** @type {Map<string, string>} */
  const out = new Map();
  text.split(/\r?\n/).forEach((line, i) => {
    if (line.trim() === "" || line.startsWith("#")) return;
    const m = /^([A-Z][A-Z0-9_]{0,63})=(.*)$/.exec(line);
    if (!m) throw new Error(`settings line ${String(i + 1)} is not KEY=value`);
    if (out.has(m[1])) throw new Error(`settings: ${m[1]} appears twice`);
    out.set(m[1], m[2]);
  });
  return out;
}

/**
 * Refuses what would break the host's env file, where each value stands in single quotes: a line break, a quote, or a
 * backslash at the end (Compose reads 'abc\' as an escaped quote, so the value would swallow the next line).
 * @param {string} name
 * @param {string} value
 */
function refuseUnsafe(name, value) {
  if (/[\r\n']/.test(value)) throw new Error(`${name} has a newline or single quote`);
  if (value.endsWith("\\")) throw new Error(`${name} ends in a backslash`);
}

/**
 * IC-1: SHOP_COUNTRIES as the app's boot takes it (src/lib/countries.ts `isCountryList`; this file runs without the app's
 * code), so a typing mistake stops the deploy here, not the new release's boot. Empty = the UK alone.
 * @param {string} list
 */
const countryListOk = (list) => {
  const codes = list.split(",");
  return (
    list === "" ||
    (codes.every((c) => ["SA", "IN", "PK"].includes(c)) && new Set(codes).size === codes.length)
  );
};

/**
 * The lock on production (W3, docs/plans/private-production.md §4), for its web role: SITE_ACCESS and, unless that is
 * "open", the allow list. As at run time (src/server/security/site-access.ts), a missing or unknown setting is private.
 * At run time one bad entry empties the whole list, so a missing or malformed list is refused here; an open site's
 * list is personal data nobody needs, so it isn't sent. Errors name the secret, never an address or how many.
 * @param {string} suffix
 * @param {Map<string, string>} config
 * @param {Readonly<Record<string, string | undefined>>} secrets
 * @returns {string[]}
 */
function siteAccessLines(suffix, config, secrets) {
  const access = config.get("SITE_ACCESS");
  if (access === "open") return ["SITE_ACCESS=open"];
  const name = `${ACCESS_LIST}_${suffix}`;
  const list = secrets[ACCESS_LIST] ?? "";
  const entries = list
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) throw new Error(`${name} is not set (SITE_ACCESS is private)`);
  if (!entries.every((entry) => EMAIL.test(entry)))
    throw new Error(`${name} has an entry that is not an email address (commas between them)`);
  return ["SITE_ACCESS=private", `${ACCESS_LIST}=${list}`];
}

/** Email providers whose keys show whose they are: the name to report and what such a key starts with. */
const KEY_PREFIXES = { resend: ["Resend", "re_"], brevo: ["Brevo", "xkeysib-"] };
/** Mailjet's keys have no prefix: two values of 32 hex digits, kept as one secret, `key:secret` (H-153). */
const MAILJET_PAIR = /^[0-9a-f]{32}:[0-9a-f]{32}$/i;

/**
 * A value pasted wrongly (P5-14): a dashboard's asterisks, a provider's key under another name, a character that
 * breaks the host's env file (`refuseUnsafe`), or an ALERT_EMAILS the app's boot refuses (src/server/env.ts). Every
 * secret of the job is checked whichever role is built, so the first role already stops the deploy, with nothing
 * sent. Errors name the secret, never its value.
 * @param {string} suffix
 * @param {Map<string, string>} config
 * @param {Readonly<Record<string, string | undefined>>} secrets
 */
function refuseWrongPaste(suffix, config, secrets) {
  /** @type {Record<string, string | undefined>} */
  const providerOf = {
    EMAIL_API_KEY: config.get("EMAIL_PROVIDER"),
    EMAIL_FALLBACK_API_KEY: config.get("EMAIL_FALLBACK_PROVIDER"),
  };
  for (const key of ALL_SECRET_KEYS) {
    const value = secrets[key] ?? "";
    if (value === "") continue;
    if (!/[A-Za-z0-9]/.test(value)) throw new Error(`${key}_${suffix} has no letter or digit`);
    if (/[*•]{3}/.test(value))
      throw new Error(`${key}_${suffix} holds a dashboard's mask (*** or •••), not the value`);
    const bare = value.replace(/^[\s"'`“‘]+/, "");
    for (const [provider, [label, prefix]] of Object.entries(KEY_PREFIXES))
      if (bare.startsWith(prefix) && providerOf[key] !== provider)
        throw new Error(`${key}_${suffix} is a ${label} key, which belongs under another name`);
    refuseUnsafe(`${key}_${suffix}`, value);
    if (providerOf[key] === "mailjet" && !MAILJET_PAIR.test(value))
      throw new Error(`${key}_${suffix} is not a Mailjet key and its secret (key:secret)`);
    if (providerOf[key] !== "mailjet" && MAILJET_PAIR.test(bare.replace(/[\s"'`”’]+$/, "")))
      throw new Error(`${key}_${suffix} is a Mailjet key, which belongs under another name`);
  }
  const alerts = (secrets.ALERT_EMAILS ?? "").split(",").map((entry) => entry.trim());
  if (!alerts.filter(Boolean).every((entry) => EMAIL.test(entry)))
    throw new Error(
      `ALERT_EMAILS_${suffix} is not a list of email addresses (commas between them)`,
    );
}

/**
 * The env body for one role: its settings, then its secrets. Throws naming the GitHub secret, never a value.
 * @param {string} env
 * @param {string} role
 * @param {Map<string, string>} config
 * @param {Readonly<Record<string, string | undefined>>} secrets
 * @returns {string}
 */
export function buildEnv(env, role, config, secrets) {
  if (!Object.hasOwn(ROLES, env)) throw new Error(`unknown environment (staging or production)`);
  if (!Object.hasOwn(SECRET_KEYS, role)) throw new Error(`unknown role`);
  if (!ROLES[env].includes(role)) throw new Error(`${role} does not run in ${env}`);
  const suffix = env.toUpperCase();
  refuseWrongPaste(suffix, config, secrets);
  if (role === "backup") return buildBackup(suffix, secrets);
  const lines = [];
  for (const key of CONFIG_KEYS[role]) {
    const value = config.get(key);
    if (value === undefined) continue;
    refuseUnsafe(`settings: ${key}`, value);
    if (key === "SHOP_COUNTRIES" && !countryListOk(value))
      throw new Error("settings: SHOP_COUNTRIES must be a comma list of SA, IN, PK");
    lines.push(`${key}=${value}`);
  }
  if (env === "production" && role === "web")
    lines.push(...siteAccessLines(suffix, config, secrets));
  const spec = SECRET_KEYS[role];
  const required = [...spec.required, ...(env === "staging" ? spec.stagingRequired : [])];
  const buckets = Object.entries(STORAGE[role] ?? {}).filter(([bucket]) => config.has(bucket));
  if (buckets.length > 0) {
    if (!config.get("S3_PUBLIC_BASE_URL"))
      throw new Error(
        "settings: S3_PUBLIC_BASE_URL is required when a bucket is set (the cdn. origin)",
      );
    required.push("S3_ENDPOINT", ...buckets.flatMap(([, pair]) => pair));
  }
  for (const key of [...required, ...spec.optional]) {
    const value = secrets[key] ?? "";
    if (value === "") {
      if (required.includes(key)) throw new Error(`${key}_${suffix} is not set`);
      continue;
    }
    lines.push(`${key}=${value}`);
  }
  return `${lines.join("\n")}\n`;
}

function main() {
  const [env, role] = process.argv.slice(2);
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  if (!env || !Object.hasOwn(ROLES, env))
    throw new Error("usage: deploy-env.mjs <staging|production> <role>");
  const config = parseConfig(
    readFileSync(path.join(root, "infra", "deploy", `${env}.env`), "utf8"),
  );
  process.stdout.write(buildEnv(env, role, config, process.env));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    process.stderr.write(
      `deploy-env: ${err instanceof Error ? err.message : "failed"}\n` +
        "deploy-env: a secret is named as it was before the GitHub environments; where to set it now: RUNBOOK §58\n",
    );
    process.exit(1);
  }
}
