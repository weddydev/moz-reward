import "server-only";
import { z } from "zod";
import { parseFingerprints } from "@/lib/android-app";
import { isCountryList } from "@/lib/countries";
import { formatEnvError } from "@/lib/env";
import { asBase64, isVapidPrivateKey, isVapidPublicKey, vapidPublicKeyOf } from "@/lib/vapid-keys";
import { parseAdminAllowlist } from "@/server/security/admin-allowlist";
import { FieldCryptoError, parseKeyring } from "@/server/security/field-crypto";
import {
  LOAD_TEST_MAX_AHEAD_MS,
  isPublicIpv4,
  parseLoadTestUntil,
} from "@/server/security/load-test-ip";

/**
 * Server-only environment (P0-02), validated at startup (`src/instrumentation.ts`, worker entry) and cached.
 * Fails closed: APP_ENV and APP_URL are required, test/dev conveniences are only possible on localhost, and
 * staging/production must run a production build. Error messages list variable NAMES only, never values.
 * Browser-safe `NEXT_PUBLIC_*` variables live in `@/lib/env` (clientEnv) and are never declared here.
 */
const optional = z
  .string()
  .optional()
  .transform((v) => (v === "" ? undefined : v));

const POSTGRES = ["postgres:", "postgresql:"] as const;
const REDIS = ["redis:", "rediss:"] as const;
const hasProtocol = (value: string, protocols: readonly string[]): boolean =>
  URL.canParse(value) && protocols.includes(new URL(value).protocol);
const protocolMessage = (protocols: readonly string[]): string =>
  `must be a ${protocols.map((p) => `${p}//`).join(" or ")} URL`;

/** Connection URL checked at startup, so a typo fails the boot instead of the first query. Never echoed. */
const connectionUrl = (protocols: readonly string[]) =>
  z
    .string()
    .min(1)
    .refine((v) => hasProtocol(v, protocols), protocolMessage(protocols));
const optionalConnectionUrl = (protocols: readonly string[]) =>
  optional.refine((v) => v === undefined || hasProtocol(v, protocols), protocolMessage(protocols));

/**
 * Sentry DSN (`https://<public key>@<host>/<project id>`). The SDK only logs "Invalid Sentry Dsn" and turns itself
 * off on a bad value, so staging ran without error reporting for days (H-48); a set value must parse. Never echoed.
 */
const isSentryDsn = (value: string): boolean => {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.username !== "" &&
    /^\/(?:[^/]+\/)*\d+$/.test(url.pathname)
  );
};
const optionalSentryDsn = optional.refine(
  (v) => v === undefined || isSentryDsn(v),
  "must be a Sentry DSN (https://<key>@<host>/<project id>)",
);

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** A 256-bit key as base64 (`pnpm setup:env` and `openssl rand -base64 32` produce this). Never echoed. */
const key32 = z
  .string()
  .refine(
    (v) => BASE64.test(v) && Buffer.from(v, "base64").length === 32,
    "must be base64 of exactly 32 bytes",
  );

export const serverEnvSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    APP_ENV: z.enum(["local", "test", "staging", "production"]),
    APP_URL: z.url(),
    CDN_URL: z.url().optional(),

    /** Web/tenant role `moz_app` (no BYPASSRLS, P0-20): every request query runs under RLS. */
    DATABASE_URL: connectionUrl(POSTGRES),
    /**
     * Identity role `moz_auth` (P0-20): Better Auth and role lookups, before any scope exists. Optional here because the
     * worker container doesn't get it (fu-A-p512host D); the web and synthetic processes refuse to boot without it
     * (`bootPools`, src/server/boot.ts).
     */
    DATABASE_URL_AUTH: optionalConnectionUrl(POSTGRES),
    /** System role `moz_worker` (BYPASSRLS): worker and CLI only; the web never holds it (boot check). */
    DATABASE_URL_WORKER: optionalConnectionUrl(POSTGRES),
    DATABASE_URL_MIGRATIONS: optionalConnectionUrl(POSTGRES),
    DATABASE_URL_TEST: optionalConnectionUrl(POSTGRES),
    REDIS_URL: connectionUrl(REDIS),
    REDIS_URL_TEST: optionalConnectionUrl(REDIS),
    /** redis-cache (P0-18): data cache + pub/sub, `allkeys-lru`. Locally defaults to the dev instance on 6380. */
    REDIS_CACHE_URL: optionalConnectionUrl(REDIS),
    /** Key prefix: per worker in tests; empty locally; required in staging/production (e.g. `prod:`). */
    REDIS_KEY_PREFIX: z.string().default(""),

    AUTH_SECRET: z.string().min(32, "must be at least 32 characters"),
    GOOGLE_CLIENT_ID: optional,
    GOOGLE_CLIENT_SECRET: optional,
    /**
     * Admin IP allowlist (P0-12, C-24): comma-separated addresses and CIDR ranges. Unset = no restriction;
     * a value that doesn't parse completely fails the boot, and so does a blank one on staging/production
     * (`parseServerEnv`). Parsed here, so `env().ADMIN_IP_ALLOWLIST` is the
     * matcher (or null), never the raw text.
     */
    ADMIN_IP_ALLOWLIST: optional.transform((raw, ctx) => {
      const parsed = parseAdminAllowlist(raw);
      if (parsed.ok) return parsed.list;
      ctx.addIssue({ code: "custom", message: parsed.error });
      return z.NEVER;
    }),
    /**
     * P5-04: SHA-256 certificate fingerprints of the Android app, comma-separated (our upload key and Play's
     * app-signing key), published in `/.well-known/assetlinks.json`. Not secret. Unset = no app is trusted; a value
     * that isn't a fingerprint fails the boot (the app would silently open with an address bar).
     */
    ANDROID_CERT_FINGERPRINTS: z
      .string()
      .optional()
      .transform((raw, ctx) => {
        const list = parseFingerprints(raw);
        if (list) return list;
        ctx.addIssue({
          code: "custom",
          message:
            "every entry must be a SHA-256 certificate fingerprint (32 hex pairs with colons)",
        });
        return z.NEVER;
      }),
    /** Which proxy sets the client IP header (SECURITY §6): none (local/test), caddy, cloudflare. */
    TRUSTED_PROXY: z.enum(["none", "caddy", "cloudflare"]).default("none"),
    /**
     * P4-08 (C-102, design check M3, human decision H1 11 Dec 2026): `on` adds a passive header fingerprint (an HMAC
     * of User-Agent, Accept-Language and two client hints) to the fraud rules' device signals. Off (the default, and
     * what staging and production run): browser family + hashed IP only, DPIA §7 option b. Turning it on needs the
     * solicitor's PECR view first (H-23) and the DPIA §7 text updated.
     */
    FRAUD_DEVICE_FINGERPRINT: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.enum(["off", "on"]).default("off"),
    ),

    DATA_ENCRYPTION_KEY: key32,
    /**
     * Decrypt-only keys kept during a rotation (P1-04, RUNBOOK §18): base64 keys, comma-separated. Key ids are
     * derived from the keys (field-crypto `keyIdOf`). Removed once `pnpm keys:reencrypt` reports PASS.
     */
    DATA_ENCRYPTION_OLD_KEYS: optional,
    BLIND_INDEX_KEY: key32,
    MEMBER_QR_SIGNING_KEY: key32,

    EMAIL_PROVIDER: z.enum(["smtp", "resend", "brevo", "mailjet"]),
    EMAIL_API_KEY: optional,
    /** Secondary provider (P0-19): takes over when the primary fails. Required outside local/test. */
    EMAIL_FALLBACK_PROVIDER: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.enum(["smtp", "resend", "brevo", "mailjet"]).optional(),
    ),
    EMAIL_FALLBACK_API_KEY: optional,
    EMAIL_FROM: z.string().min(3),
    SMTP_HOST: optional,
    SMTP_PORT: z.coerce.number().int().positive().optional(),
    MAILPIT_API_URL: optional,

    S3_ENDPOINT: optionalConnectionUrl(["https:", "http:"]),
    S3_REGION: z.string().default("auto"),
    S3_ACCESS_KEY_ID: optional,
    S3_SECRET_ACCESS_KEY: optional,
    S3_BUCKET: optional,
    S3_FORCE_PATH_STYLE: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    /** The uploads' public origin (`cdn.<domain>`, SECURITY §8); `/dev-cdn` on the app locally. Never the app's origin. */
    S3_PUBLIC_BASE_URL: optionalConnectionUrl(["https:", "http:"]),
    /**
     * P1-12: the private bucket (receipt PDFs; later every file that must never be public). Its own bucket, never
     * given a public domain: an R2 custom domain serves a whole bucket, so a prefix can't keep files private
     * (DECISIONS 26 Nov "receipt PDFs"). Same endpoint; its own bucket-scoped key where set, else the S3_ key.
     */
    S3_PRIVATE_BUCKET: optional,
    S3_PRIVATE_ACCESS_KEY_ID: optional,
    S3_PRIVATE_SECRET_ACCESS_KEY: optional,
    /**
     * P5-07 step C (SECURITY §12): the write-once audit bucket (R2 bucket lock; MinIO object lock locally), one per
     * environment, its own bucket-scoped token, worker only. Unset locally → `moz-audit` with the S3_ pair (MinIO).
     */
    AUDIT_S3_BUCKET: optional,
    AUDIT_S3_ACCESS_KEY_ID: optional,
    AUDIT_S3_SECRET_ACCESS_KEY: optional,

    TURNSTILE_SECRET_KEY: optional,
    /**
     * Web Push (P3-07, security design MUST 1; SECURITY §7). The private key signs pushes and lives in the worker's
     * env only (the web process subscribes with the public key built into the client; its boot refuses the private
     * key, `vapidKeyProblem` in src/server/boot.ts, which also requires all three on a staging/production worker).
     * base64url: the private key is 32 bytes, the public key the 65-byte point that must be the private key's.
     */
    VAPID_PRIVATE_KEY: optional.refine(
      (v) => v === undefined || isVapidPrivateKey(v),
      "must be base64url of exactly 32 bytes",
    ),
    VAPID_PUBLIC_KEY: optional.refine(
      (v) => v === undefined || isVapidPublicKey(v),
      "must be base64url of a 65-byte uncompressed P-256 point",
    ),
    /**
     * P5-07 (criterion 12): the `Contact` of `/.well-known/security.txt` (RFC 9116), `mailto:` or `https:`. Committed in
     * `infra/deploy/*.env`; required in production, the one environment that serves the file.
     */
    SECURITY_CONTACT: optional.refine(
      (v) =>
        v === undefined || (URL.canParse(v) && ["mailto:", "https:"].includes(new URL(v).protocol)),
      "must be a mailto: or https: URL",
    ),
    /**
     * P5-07 (LOW-11): security.txt's fixed `Expires`, a UTC time like 2027-12-01T00:00:00Z, at most a year ahead.
     * Committed in `infra/deploy/production.env`; a unit test fails 60 days before it lapses (renew: RUNBOOK §49).
     */
    SECURITY_TXT_EXPIRES: optional.transform((v, ctx) => {
      if (v === undefined) return undefined;
      const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(v) ? new Date(v) : null;
      if (!at || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 19) + "Z" !== v) {
        ctx.addIssue({ code: "custom", message: "must be a UTC time like 2027-12-01T00:00:00Z" });
        return z.NEVER;
      }
      return at;
    }),
    /** The push services' contact for us (VAPID `sub`): `mailto:` or `https:`, never example.co.uk outside local/test. */
    VAPID_SUBJECT: optional.refine(
      (v) =>
        v === undefined || (URL.canParse(v) && ["mailto:", "https:"].includes(new URL(v).protocol)),
      "must be a mailto: or https: URL",
    ),
    SENTRY_DSN: optionalSentryDsn,
    LOG_LEVEL: z.enum(["trace", "debug", "info", "warn", "error"]).default("info"),
    /**
     * P0-16: the one real inbox the demo accounts plus-address (`team+moz-owner@…`). Needed only by
     * `pnpm db:seed` / `pnpm demo:credentials` outside local/test; never used in production.
     */
    DEMO_EMAIL_BASE: optional,
    /**
     * P2-16 (F1 H): lets `load-seed` write the load-test shops, members and session tokens. Never in an env file:
     * the operator passes it to the one CLI process (`docker exec -e`, scripts/lib/staging-load-seed.sh) inside a
     * staging freeze; a production boot with it set fails.
     */
    LOAD_SEED_ALLOWED: z.literal("1").optional(),
    /**
     * DI-01, DI-04 (phase DI, the international demo): "1" shows the demo badge, the notice and /demo-terms. Staging
     * only: a production boot with it set fails (below). It opens no country; that is SHOP_COUNTRIES.
     */
    DEMO_MODE: z.literal("1").optional(),
    /**
     * IC-1: the countries that are on beside the UK, which always is and isn't written: "SA,IN,PK". Unset or empty = the
     * UK alone. Read at call time by `shopCountries()` (src/server/demo-mode.ts).
     */
    SHOP_COUNTRIES: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z
        .string()
        .refine(isCountryList, "must be a comma list of SA, IN, PK (no spaces, no repeat, no GB)")
        .optional(),
    ),
    /**
     * W3: production closed to strangers (server/security/site-access.ts, which reads both at call time and says what
     * an absent or bad value means). Never a boot failure: this schema is shared with the worker and the CLIs, which
     * get neither. The list is personal data: never logged or echoed.
     */
    SITE_ACCESS: optional,
    ACCESS_ALLOWLIST: optional,
    /**
     * DI-06: the Android app's Google Play listing, once it is live (H-125). Set → the customer install page shows
     * "Get it on Google Play"; unset (staging today) → no Play link. Only a Play Store details URL is accepted.
     */
    PLAY_STORE_URL: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z
        .url()
        .refine(
          (v) => v.startsWith("https://play.google.com/store/apps/details?id="),
          "must be a Google Play listing (https://play.google.com/store/apps/details?id=…)",
        )
        .optional(),
    ),
    /**
     * P2-16 step N (F1, H-83): staging only. While now < LOAD_TEST_UNTIL, refused per-IP hits from exactly this
     * public IPv4 on the public-read scopes are let through and counted (security/load-test-ip.ts). Set and removed
     * only by `moz-deploy load-test-ip` (a root-only env file of web-1/web-2); refused here outside staging, malformed,
     * non-public, alone, or more than 24 h ahead. An empty value is malformed, never "unset".
     */
    LOAD_TEST_IP: z
      .string()
      .optional()
      .refine(
        (v) => v === undefined || isPublicIpv4(v),
        "must be exactly one public IPv4 address (dotted quad; not private, shared, loopback, link-local, documentation, multicast or reserved)",
      ),
    /** P2-16 step N: when the exemption ends (ISO-8601 with a zone, ≤ 24 h ahead at boot); epoch ms after parsing. */
    LOAD_TEST_UNTIL: z
      .string()
      .optional()
      .transform((v, ctx) => {
        if (v === undefined) return undefined;
        const ms = parseLoadTestUntil(v);
        if (ms === null) {
          ctx.addIssue({
            code: "custom",
            message: "must be an ISO-8601 time with a zone (e.g. 2026-12-07T18:00:00Z)",
          });
          return z.NEVER;
        }
        return ms;
      }),
    /**
     * P0-13 (C-22): both developers' addresses for security/ops alerts and health mail, comma-separated.
     * Required outside local/test; locally the default lands in Mailpit.
     */
    ALERT_EMAILS: z
      .string()
      .optional()
      .transform((v, ctx) => {
        const list = (v ?? "")
          .split(",")
          .map((a) => a.trim())
          .filter(Boolean);
        for (const address of list) {
          if (!z.email().safeParse(address).success) {
            ctx.addIssue({ code: "custom", message: "every entry must be an email address" });
            return z.NEVER;
          }
        }
        return list;
      }),
    /** Combined daily send cap of the email providers (ARCHITECTURE §10: Resend 100 + Brevo 300). */
    EMAIL_DAILY_CAP: z.coerce.number().int().positive().default(400),
    /**
     * P5-14: this environment's share of Resend's free 100 a day (T-27). Password links go through Resend only, so near
     * it other mail goes through the other provider first (emails/budget.ts `resendLast`); alert at 70%.
     */
    EMAIL_RESEND_DAILY_CAP: z.coerce.number().int().positive().default(100),
    /** P5-12: its share of Resend's free 3,000 a month; the health job alerts at 70% (Brevo takes over past Resend's cap). */
    EMAIL_MONTHLY_CAP: z.coerce.number().int().positive().default(3000),
    /**
     * P0-13: `/api/health/ready` returns its per-check detail only with `Authorization: Bearer <this value>`
     * (deploy scripts, the System page); everyone else gets the status alone. Unset = never any detail.
     */
    HEALTH_TOKEN: z.preprocess(
      (v) => (v === "" ? undefined : v),
      z.string().min(32, "must be at least 32 characters").optional(),
    ),
    /** Filesystem the health monitor watches for the 80% disk alert (the data volume on the VPS). */
    DISK_PATH: z.string().default("/"),
    /** P0-15 turns this on once the backup jobs write their heartbeats (dump, WAL, restore drill). */
    BACKUPS_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    /**
     * P0-15 C1b: the host runs moz-origin-firewall (staging, until C-44), whose daily refresh writes the
     * host:origin-firewall heartbeats; health.origin_firewall alerts on them only when this is on.
     */
    ORIGIN_FIREWALL_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    /**
     * P5-12 step D: the host runs the synthetic checks every 10 min (moz-synthetic@<env>.timer); health.synthetic
     * alerts on their heartbeats only when this is on (production: from launch, once MAINTENANCE is off).
     */
    SYNTHETIC_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((v) => v === "true"),
    /**
     * W7 (C-327): SHA-256 (hex) of the Google Play reviewers' code. Unset or malformed = their sign-in is off; a bad
     * value is only logged at boot (`reviewCodeProblem`), never a reason not to start.
     */
    REVIEW_CODE_SHA256: optional,
    /** Release tag (git SHA, set by the deploy in P0-15): on every Sentry event. Not SENTRY_*: the browser SDK contains that name. */
    APP_RELEASE: z.preprocess((v) => (v === "" ? undefined : v), z.string().max(64).optional()),
    /** Share of error events sent (0–1). Errors stay under ~4,000/month with this and the per-process cap. */
    SENTRY_ERROR_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(1),
    /** Browser errors forwarded by the /api/monitoring tunnel per UK day (security review HIGH-1). */
    SENTRY_BROWSER_DAILY_CAP: z.coerce.number().int().min(0).default(60),
    /** Sentry free plan: errors per month (ARCHITECTURE §10); the 70% alert uses our own sent counter. */
    SENTRY_MONTHLY_QUOTA: z.coerce.number().int().positive().default(5000),
    /**
     * P5-12 (H-111): read-only usage tokens for the hourly provider-usage check (ops/provider-usage.ts). Unset = that
     * provider is "not checked". The account id defaults to the one inside an R2 `S3_ENDPOINT`.
     */
    CLOUDFLARE_ANALYTICS_TOKEN: optional,
    CLOUDFLARE_ACCOUNT_ID: optional.refine(
      (v) => v === undefined || /^[0-9a-f]{32}$/.test(v),
      "CLOUDFLARE_ACCOUNT_ID: 32 lowercase hex characters",
    ),
    UPTIMEROBOT_READONLY_KEY: optional,
  })
  .superRefine((e, ctx) => {
    // Zod 4 still runs object refinements after a field failed; `z.url()` has already reported a bad
    // APP_URL, so skip the URL-based checks rather than letting `new URL()` throw a bare TypeError.
    const appUrl = URL.canParse(e.APP_URL) ? new URL(e.APP_URL) : undefined;
    const isLocalEnv = e.APP_ENV === "local" || e.APP_ENV === "test";
    // SECURITY §7: every secret is its own value — two equal secrets fail the boot (names only, never values).
    const oldKeys = (e.DATA_ENCRYPTION_OLD_KEYS ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .map((key, i) => [`DATA_ENCRYPTION_OLD_KEYS (key ${String(i + 1)})`, key] as const);
    const secrets = [
      ["AUTH_SECRET", e.AUTH_SECRET],
      ["DATA_ENCRYPTION_KEY", e.DATA_ENCRYPTION_KEY],
      ...oldKeys,
      ["BLIND_INDEX_KEY", e.BLIND_INDEX_KEY],
      ["MEMBER_QR_SIGNING_KEY", e.MEMBER_QR_SIGNING_KEY],
      ["HEALTH_TOKEN", e.HEALTH_TOKEN ?? ""],
      // Compared as bytes: the VAPID key is base64url, the others standard base64.
      ["VAPID_PRIVATE_KEY", e.VAPID_PRIVATE_KEY ? asBase64(e.VAPID_PRIVATE_KEY) : ""],
      // P5-07: provider secrets too, outside local/test (one token per bucket, SECURITY §7 inventory). Locally the
      // MinIO pair may share the container's root password, so they are left out there.
      ...(isLocalEnv
        ? []
        : ([
            ["GOOGLE_CLIENT_SECRET", e.GOOGLE_CLIENT_SECRET ?? ""],
            ["EMAIL_API_KEY", e.EMAIL_API_KEY ?? ""],
            ["EMAIL_FALLBACK_API_KEY", e.EMAIL_FALLBACK_API_KEY ?? ""],
            ["S3_SECRET_ACCESS_KEY", e.S3_SECRET_ACCESS_KEY ?? ""],
            ["S3_PRIVATE_SECRET_ACCESS_KEY", e.S3_PRIVATE_SECRET_ACCESS_KEY ?? ""],
            ["AUDIT_S3_SECRET_ACCESS_KEY", e.AUDIT_S3_SECRET_ACCESS_KEY ?? ""],
            ["TURNSTILE_SECRET_KEY", e.TURNSTILE_SECRET_KEY ?? ""],
            ["CLOUDFLARE_ANALYTICS_TOKEN", e.CLOUDFLARE_ANALYTICS_TOKEN ?? ""],
            ["UPTIMEROBOT_READONLY_KEY", e.UPTIMEROBOT_READONLY_KEY ?? ""],
          ] as const)),
    ] as const;
    for (let i = 0; i < secrets.length; i++) {
      for (let j = i + 1; j < secrets.length; j++) {
        const [a, av] = secrets[i] ?? ["", ""];
        const [b, bv] = secrets[j] ?? ["", ""];
        if (av && av === bv) {
          ctx.addIssue({ code: "custom", path: [b], message: `must differ from ${a}` });
        }
      }
    }
    // P3-07 (MUST 1): a set private key comes with its own public key and a subject; the pair must match.
    if (e.VAPID_PRIVATE_KEY && isVapidPrivateKey(e.VAPID_PRIVATE_KEY)) {
      const derived = vapidPublicKeyOf(e.VAPID_PRIVATE_KEY);
      if (derived === null) {
        ctx.addIssue({
          code: "custom",
          path: ["VAPID_PRIVATE_KEY"],
          message: "is not a valid P-256 private key",
        });
      } else if (!e.VAPID_PUBLIC_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["VAPID_PUBLIC_KEY"],
          message: "required when VAPID_PRIVATE_KEY is set",
        });
      } else if (isVapidPublicKey(e.VAPID_PUBLIC_KEY) && derived !== e.VAPID_PUBLIC_KEY) {
        ctx.addIssue({
          code: "custom",
          path: ["VAPID_PUBLIC_KEY"],
          message: "does not belong to VAPID_PRIVATE_KEY",
        });
      }
      if (!e.VAPID_SUBJECT) {
        ctx.addIssue({
          code: "custom",
          path: ["VAPID_SUBJECT"],
          message: "required when VAPID_PRIVATE_KEY is set",
        });
      }
    }
    if (!isLocalEnv && e.VAPID_SUBJECT && /example\.co\.uk/i.test(e.VAPID_SUBJECT)) {
      ctx.addIssue({
        code: "custom",
        path: ["VAPID_SUBJECT"],
        message: "must be our own contact outside local/test (not the example address)",
      });
    }
    // P5-07: the audit bucket is its own (its lock rule covers every object) with its own token outside local/test.
    if (e.AUDIT_S3_BUCKET && [e.S3_BUCKET, e.S3_PRIVATE_BUCKET].includes(e.AUDIT_S3_BUCKET)) {
      ctx.addIssue({
        code: "custom",
        path: ["AUDIT_S3_BUCKET"],
        message:
          "must differ from S3_BUCKET and S3_PRIVATE_BUCKET (the write-once audit bucket is its own)",
      });
    }
    if (
      !isLocalEnv &&
      e.AUDIT_S3_BUCKET &&
      (!e.AUDIT_S3_ACCESS_KEY_ID || !e.AUDIT_S3_SECRET_ACCESS_KEY)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["AUDIT_S3_ACCESS_KEY_ID"],
        message: "AUDIT_S3_BUCKET needs its own bucket-scoped key pair outside local/test",
      });
    }
    if (e.S3_PRIVATE_BUCKET && e.S3_PRIVATE_BUCKET === e.S3_BUCKET) {
      ctx.addIssue({
        code: "custom",
        path: ["S3_PRIVATE_BUCKET"],
        message: "must differ from S3_BUCKET (the public bucket's files can be served by the CDN)",
      });
    }
    // C-128 (SECURITY §8): storage is reached over TLS, and public uploads are served from their own origin, so a
    // stored file can never run as the app. No uploads bucket (staging before H-08b) means nothing to serve.
    for (const [name, value] of [
      ["S3_ENDPOINT", e.S3_ENDPOINT],
      ["S3_PUBLIC_BASE_URL", e.S3_PUBLIC_BASE_URL],
    ] as const) {
      if (!isLocalEnv && value && URL.canParse(value) && new URL(value).protocol !== "https:") {
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: "must use https outside local/test",
        });
      }
    }
    // The web process may hold only the private bucket (no S3_BUCKET) yet still renders public image URLs
    // (publicImageUrl, Settings and Loyalty), so either bucket needs the CDN origin (P2-A close review M2).
    if (!isLocalEnv && (e.S3_BUCKET || e.S3_PRIVATE_BUCKET) && !e.S3_PUBLIC_BASE_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["S3_PUBLIC_BASE_URL"],
        message:
          "required outside local/test when S3_BUCKET or S3_PRIVATE_BUCKET is set (the cdn. origin)",
      });
    }
    if (
      !isLocalEnv &&
      appUrl &&
      e.S3_PUBLIC_BASE_URL &&
      URL.canParse(e.S3_PUBLIC_BASE_URL) &&
      new URL(e.S3_PUBLIC_BASE_URL).origin === appUrl.origin
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["S3_PUBLIC_BASE_URL"],
        message: "must be its own origin (cdn.), never APP_URL's",
      });
    }
    try {
      parseKeyring({ key: e.DATA_ENCRYPTION_KEY, old: e.DATA_ENCRYPTION_OLD_KEYS });
    } catch (err) {
      // FieldCryptoError messages name ids and rules only, never key material.
      if (err instanceof FieldCryptoError)
        ctx.addIssue({
          code: "custom",
          // A bad current key is already reported by its own field check; this names the old-key list.
          path: [
            err.message.startsWith("DATA_ENCRYPTION_KEY")
              ? "DATA_ENCRYPTION_KEY"
              : "DATA_ENCRYPTION_OLD_KEYS",
          ],
          message: err.message,
        });
      else throw err;
    }
    if (!isLocalEnv && e.ALERT_EMAILS.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["ALERT_EMAILS"],
        message: "required outside local/test (alerts and health mail to both developers)",
      });
    }
    if (!isLocalEnv && !e.TURNSTILE_SECRET_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["TURNSTILE_SECRET_KEY"],
        message: "required outside local/test (bot checks on sign-in)",
      });
    }
    // Sign-in links must not travel over SMTP without enforced TLS: deployed environments use the HTTPS APIs.
    for (const [name, value] of [
      ["EMAIL_PROVIDER", e.EMAIL_PROVIDER],
      ["EMAIL_FALLBACK_PROVIDER", e.EMAIL_FALLBACK_PROVIDER],
    ] as const) {
      if (!isLocalEnv && value === "smtp") {
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: "smtp is for local/test only (use resend, brevo or mailjet)",
        });
      }
    }
    if (appUrl && isLocalEnv && !LOCAL_HOSTS.has(appUrl.hostname)) {
      ctx.addIssue({
        code: "custom",
        path: ["APP_ENV"],
        message: "local/test are only allowed when APP_URL is localhost",
      });
    }
    if (!isLocalEnv && e.NODE_ENV !== "production") {
      ctx.addIssue({
        code: "custom",
        path: ["NODE_ENV"],
        message: "must be production when APP_ENV is staging/production",
      });
    }
    if (appUrl && !isLocalEnv && appUrl.protocol !== "https:") {
      ctx.addIssue({
        code: "custom",
        path: ["APP_URL"],
        message: "must use https outside local/test",
      });
    }
    // P5-07: production serves security.txt (RFC 9116); its contact and fixed expiry come from the committed env file.
    if (e.APP_ENV === "production") {
      for (const name of ["SECURITY_CONTACT", "SECURITY_TXT_EXPIRES"] as const) {
        if (e[name] === undefined)
          ctx.addIssue({
            code: "custom",
            path: [name],
            message: "required in production (security.txt)",
          });
      }
    }
    if (e.APP_ENV === "production" && e.DEMO_MODE !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["DEMO_MODE"],
        message: "must not be set in production (the international demo is staging-only)",
      });
    }
    if (e.APP_ENV === "production" && e.LOAD_SEED_ALLOWED !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["LOAD_SEED_ALLOWED"],
        message: "must not be set in production (load-test seeding is staging-only)",
      });
    }
    // P2-16 step N: the load-test exemption is staging-only, comes as a pair and ends within 24 h. An UNTIL already
    // in the past is not refused (a restart after expiry must not crash-loop staging; security design check 7 Dec):
    // the limiter's per-call check keeps it inert and boot logs a warning.
    const loadTestSet = [
      ["LOAD_TEST_IP", e.LOAD_TEST_IP],
      ["LOAD_TEST_UNTIL", e.LOAD_TEST_UNTIL],
    ] as const;
    for (const [name, value] of loadTestSet) {
      if (value === undefined) continue;
      if (e.APP_ENV !== "staging") {
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: "must not be set outside staging (the load-test exemption is staging-only)",
        });
      } else if (loadTestSet.some(([, other]) => other === undefined)) {
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: "LOAD_TEST_IP and LOAD_TEST_UNTIL must be set together",
        });
      }
    }
    if (
      e.LOAD_TEST_UNTIL !== undefined &&
      e.LOAD_TEST_UNTIL - Date.now() > LOAD_TEST_MAX_AHEAD_MS
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["LOAD_TEST_UNTIL"],
        message: "must be at most 24 h ahead",
      });
    }
    if (!isLocalEnv && e.TRUSTED_PROXY === "none") {
      ctx.addIssue({
        code: "custom",
        path: ["TRUSTED_PROXY"],
        message: "must be caddy or cloudflare outside local/test (client IPs for rate limits)",
      });
    }
    // SEC-M3: outside local/test, both Redis instances are reached over TLS with a password, and keys carry an
    // env prefix. The cache instance is its own server (P0-18): never the queue one.
    if (!isLocalEnv && !e.REDIS_CACHE_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["REDIS_CACHE_URL"],
        message: "required outside local/test",
      });
    }
    if (e.REDIS_CACHE_URL && e.REDIS_CACHE_URL === e.REDIS_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["REDIS_CACHE_URL"],
        message:
          "must be a different Redis instance from REDIS_URL (cache evicts; the queue must not)",
      });
    }
    for (const name of ["REDIS_URL", "REDIS_CACHE_URL"] as const) {
      const value = e[name];
      const url = value && URL.canParse(value) ? new URL(value) : undefined;
      if (url && !isLocalEnv && url.protocol !== "rediss:") {
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: "must use rediss:// (TLS) outside local/test",
        });
      }
      if (url && !isLocalEnv && url.password === "") {
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: "must include a password outside local/test",
        });
      }
    }
    if (!isLocalEnv && e.REDIS_KEY_PREFIX === "") {
      ctx.addIssue({
        code: "custom",
        path: ["REDIS_KEY_PREFIX"],
        message: "required outside local/test",
      });
    }
    if (e.EMAIL_PROVIDER === "smtp" && !e.SMTP_HOST) {
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_HOST"],
        message: "required when EMAIL_PROVIDER=smtp",
      });
    }
    if (e.EMAIL_PROVIDER !== "smtp" && !e.EMAIL_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["EMAIL_API_KEY"],
        message: `required when EMAIL_PROVIDER=${e.EMAIL_PROVIDER}`,
      });
    }
    // Mailjet signs in with two values; half of them would fail every mail, seen only when the other provider is down.
    for (const [name, provider, key] of [
      ["EMAIL_API_KEY", e.EMAIL_PROVIDER, e.EMAIL_API_KEY],
      ["EMAIL_FALLBACK_API_KEY", e.EMAIL_FALLBACK_PROVIDER, e.EMAIL_FALLBACK_API_KEY],
    ] as const) {
      if (provider === "mailjet" && key && !/^[^\s:]+:[^\s:]+$/.test(key)) {
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: "Mailjet's is its API key and secret key together, as key:secret",
        });
      }
    }
    // Auth/security mail fails over to a second provider (ARCHITECTURE §2, §10).
    const fallback = e.EMAIL_FALLBACK_PROVIDER;
    if (!fallback && !isLocalEnv) {
      ctx.addIssue({
        code: "custom",
        path: ["EMAIL_FALLBACK_PROVIDER"],
        message: "required outside local/test (sign-in mail must survive a provider outage)",
      });
    }
    if (fallback && fallback === e.EMAIL_PROVIDER) {
      ctx.addIssue({
        code: "custom",
        path: ["EMAIL_FALLBACK_PROVIDER"],
        message: "must differ from EMAIL_PROVIDER",
      });
    }
    if (fallback && fallback !== "smtp" && !e.EMAIL_FALLBACK_API_KEY) {
      ctx.addIssue({
        code: "custom",
        path: ["EMAIL_FALLBACK_API_KEY"],
        message: `required when EMAIL_FALLBACK_PROVIDER=${fallback}`,
      });
    }
    if (fallback === "smtp" && !e.SMTP_HOST) {
      ctx.addIssue({
        code: "custom",
        path: ["SMTP_HOST"],
        message: "required when EMAIL_FALLBACK_PROVIDER=smtp",
      });
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

/** Pure parse for tests and startup checks. Throws with variable names only. */
export function parseServerEnv(source: Record<string, string | undefined>): ServerEnv {
  const parsed = serverEnvSchema.safeParse(source);
  if (!parsed.success) throw formatEnvError("server", parsed.error, source);
  // C-24: on staging and production a set-but-blank allowlist is a mistake (an unfilled deploy template), not
  // "no restriction": refuse to boot. Local and test keep `ADMIN_IP_ALLOWLIST=` from .env.example as unset.
  if (
    source.ADMIN_IP_ALLOWLIST === "" &&
    (parsed.data.APP_ENV === "staging" || parsed.data.APP_ENV === "production")
  ) {
    throw formatEnvError(
      "server",
      new z.ZodError([
        {
          code: "custom",
          path: ["ADMIN_IP_ALLOWLIST"],
          message: "set but empty: remove the variable for no restriction, or list the addresses",
          input: "",
        },
      ]),
      source,
    );
  }
  // P3-07 (MUST 1): the browser's key (inlined at build) must be the server's public key, where both are set here.
  // NEXT_PUBLIC_* stays undeclared in this schema (clientEnv owns it); only its agreement is checked.
  const browserKey = source.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  if (browserKey && parsed.data.VAPID_PUBLIC_KEY && browserKey !== parsed.data.VAPID_PUBLIC_KEY) {
    throw formatEnvError(
      "server",
      new z.ZodError([
        {
          code: "custom",
          path: ["NEXT_PUBLIC_VAPID_PUBLIC_KEY"],
          message: "must equal VAPID_PUBLIC_KEY (browsers would subscribe with another key)",
          input: "",
        },
      ]),
      source,
    );
  }
  return parsed.data;
}

let cached: ServerEnv | undefined;

export function env(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}
