import { spawnSync } from "node:child_process";
import { createECDH, createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { z } from "zod";
import { assetLinks, parseFingerprints } from "@/lib/android-app";
import { reviewCodeHash, reviewCodeProblem } from "@/server/auth/review-access";
import { parseServerEnv } from "@/server/env";
import { addressAllowed, siteIsPrivate } from "@/server/security/site-access";
import { ALL_SECRET_KEYS, EMAIL, ROLES, buildEnv, parseConfig } from "./deploy-env.mjs";
import { findBash } from "./lib/find-bash";

const root = path.resolve(import.meta.dirname, "..");

/**
 * P0-15 step C: the deploy job builds each role's env body (piped to `moz-deploy write-env <env> <role>`) from
 * the committed non-secret settings (infra/deploy/<env>.env) plus only that role's secrets.
 */
const CONFIG = parseConfig(
  [
    "# comment",
    "APP_URL=https://staging.example.com",
    "APP_HOST=staging.example.com",
    "REDIS_KEY_PREFIX=stg:",
    "EMAIL_FROM=Moz Rewards <hello@mail.example.com>",
    "BASIC_AUTH_USER=moz",
    "",
  ].join("\n"),
);

const R2_ENDPOINT_URL = "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com";
const fullSecrets = (): Record<string, string> => ({
  ...Object.fromEntries(ALL_SECRET_KEYS.map((k) => [k, `value-of-${k}`])),
  // The backup role takes the account from an R2 endpoint (H-102).
  S3_ENDPOINT: R2_ENDPOINT_URL,
  // Production's web role checks every address of the list while the site is private (W3).
  ACCESS_ALLOWLIST: "ana@test.moz.invalid,ben+2@test.moz.invalid",
  ALERT_EMAILS: "ops@alerts.example.com, dev@alerts.example.com",
});

const keysOf = (body: string): string[] =>
  body
    .trim()
    .split("\n")
    .map((l) => l.slice(0, l.indexOf("=")));

describe("[P0-15] deploy env files", () => {
  it("parses KEY=value lines, skipping comments and blanks, and keeps everything after the first =", () => {
    expect(CONFIG.get("EMAIL_FROM")).toBe("Moz Rewards <hello@mail.example.com>");
    expect(parseConfig("A=b=c").get("A")).toBe("b=c");
    expect(() => parseConfig("lower=x")).toThrow(/line 1/);
    expect(() => parseConfig("A=1\nA=2")).toThrow(/twice/);
  });

  it("web gets the app settings and secrets, never the worker-only demo base or another role's secret", () => {
    const body = buildEnv("staging", "web", CONFIG, fullSecrets());
    const keys = keysOf(body);
    expect(keys).toEqual(
      expect.arrayContaining(["APP_URL", "REDIS_KEY_PREFIX", "AUTH_SECRET", "HEALTH_TOKEN"]),
    );
    for (const k of [
      "DEMO_EMAIL_BASE",
      "TUNNEL_TOKEN",
      "BASIC_AUTH_HASH",
      "APP_SECRET",
      "APP_HOST",
      "BASIC_AUTH_USER",
    ])
      expect(keys).not.toContain(k);
  });

  it("the staging worker also gets DEMO_EMAIL_BASE (the release seeds demo data); production never does", () => {
    expect(keysOf(buildEnv("staging", "worker", CONFIG, fullSecrets()))).toContain(
      "DEMO_EMAIL_BASE",
    );
    expect(keysOf(buildEnv("production", "worker", CONFIG, fullSecrets()))).not.toContain(
      "DEMO_EMAIL_BASE",
    );
  });

  it("[P5-12] the read-only usage tokens reach the worker only, and only when set", () => {
    for (const env of ["staging", "production"] as const) {
      const worker = keysOf(buildEnv(env, "worker", CONFIG, fullSecrets()));
      expect(worker).toContain("CLOUDFLARE_ANALYTICS_TOKEN");
      expect(worker).toContain("UPTIMEROBOT_READONLY_KEY");
      const web = keysOf(buildEnv(env, "web", CONFIG, fullSecrets()));
      expect(web).not.toContain("CLOUDFLARE_ANALYTICS_TOKEN");
      expect(web).not.toContain("UPTIMEROBOT_READONLY_KEY");
    }
    const without = Object.fromEntries(
      Object.entries(fullSecrets()).filter(
        ([k]) => k !== "CLOUDFLARE_ANALYTICS_TOKEN" && k !== "UPTIMEROBOT_READONLY_KEY",
      ),
    );
    expect(keysOf(buildEnv("production", "worker", CONFIG, without))).not.toContain(
      "UPTIMEROBOT_READONLY_KEY",
    );
  });

  describe("[P5-13] W7: the Play reviewers' code hash (docs/plans/review-account.md A3)", () => {
    const HASH = createHash("sha256").update("made-up-review-code").digest("hex");
    const sent = (env: string, role: string, value?: string) => {
      const { REVIEW_CODE_SHA256: _drop, ...rest } = fullSecrets();
      const secrets = value === undefined ? rest : { ...rest, REVIEW_CODE_SHA256: value };
      return parseConfig(buildEnv(env, role, CONFIG, secrets));
    };

    it("reaches the web containers only, in both environments", () => {
      for (const env of ["staging", "production"] as const)
        for (const role of ROLES[env])
          expect(sent(env, role, HASH).get("REVIEW_CODE_SHA256"), `${env} ${role}`).toBe(
            role === "web" ? HASH : undefined,
          );
    });

    it.each([undefined, ""])("missing or empty (%j): every role is built without it", (value) => {
      for (const env of ["staging", "production"] as const)
        for (const role of ROLES[env])
          expect(sent(env, role, value).has("REVIEW_CODE_SHA256"), `${env} ${role}`).toBe(false);
      expect(reviewCodeHash({})).toBeNull();
      expect(reviewCodeProblem({})).toBeNull();
    });

    it.each([
      ["the code itself", "Zk3v9QmT7xLr2WbNc8HdYp4SgJf6KaVe"],
      ["too short", HASH.slice(1)],
      ["the hash of nothing", createHash("sha256").update("").digest("hex")],
    ])(
      "malformed (%s): the deploy goes on, the sign-in is off and the boot log says so",
      (_, bad) => {
        const web = Object.fromEntries(sent("production", "web", bad));
        expect(reviewCodeHash(web)).toBeNull();
        const problem = reviewCodeProblem(web);
        expect(problem).toContain("REVIEW_CODE_SHA256");
        expect(problem).not.toContain(bad);
      },
    );
  });

  it("[P3-07] the VAPID pair and subject reach the worker only; the web process never gets the private key", () => {
    const withSubject = new Map([...CONFIG, ["VAPID_SUBJECT", "https://staging.example.com"]]);
    const worker = keysOf(buildEnv("staging", "worker", withSubject, fullSecrets()));
    expect(worker).toEqual(
      expect.arrayContaining(["VAPID_PRIVATE_KEY", "VAPID_PUBLIC_KEY", "VAPID_SUBJECT"]),
    );
    const web = keysOf(buildEnv("staging", "web", withSubject, fullSecrets()));
    for (const k of ["VAPID_PRIVATE_KEY", "VAPID_PUBLIC_KEY", "VAPID_SUBJECT"])
      expect(web).not.toContain(k);
    const { VAPID_PRIVATE_KEY: _drop, ...without } = fullSecrets();
    expect(() => buildEnv("production", "worker", withSubject, without)).toThrow(
      "production's VAPID_PRIVATE_KEY is not set",
    );
  });

  it("[P3-07] the image build gets the environment's VAPID public key from the worker's own secret (review #4)", () => {
    const workflow = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    // One secret per public key: the browser's key can't drift from the pair the worker signs with.
    expect(workflow).toMatch(/^ +NEXT_PUBLIC_VAPID_PUBLIC_KEY=\$\{\{ secrets\.VAPID_PUBLIC_KEY /m);
    expect(workflow).not.toContain("NEXT_PUBLIC_VAPID_PUBLIC_KEY_");
  });

  it("[P5-12] production sends browser error reports, staging doesn't: the image is built per environment (D5)", () => {
    const workflow = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    expect(workflow).toMatch(
      /^ +NEXT_PUBLIC_SENTRY_ENABLED=\$\{\{ needs\.resolve\.outputs\.env == 'production' \}\}$/m,
    );
    // An image name per environment, so production's setting can't reach staging.
    expect(workflow).toMatch(/^ +IMAGE: moz-rewards-\$\{\{ needs\.resolve\.outputs\.env \}\}:/m);
    // Next inlines it: the build stage must have it before `next build`. Any other build leaves it off.
    const dockerfile = readFileSync(path.join(root, "Dockerfile"), "utf8");
    const build = dockerfile.slice(0, dockerfile.indexOf("next build"));
    expect(build).toMatch(/^ARG NEXT_PUBLIC_SENTRY_ENABLED=false$/m);
    expect(build).toMatch(/\bNEXT_PUBLIC_SENTRY_ENABLED=\$NEXT_PUBLIC_SENTRY_ENABLED\b/);
  });

  it("[P5-12] until launch staging has 300 of the shared 400 emails a day, production 100, in web and worker (D4, T-27)", () => {
    const caps = (["production", "staging"] as const).map((env) => {
      const file = path.join(root, "infra", "deploy", `${env}.env`);
      const settings = parseConfig(readFileSync(file, "utf8"));
      const cap = settings.get("EMAIL_DAILY_CAP");
      for (const role of ["web", "worker"])
        expect(buildEnv(env, role, settings, fullSecrets()).split("\n"), role).toContain(
          `EMAIL_DAILY_CAP=${cap ?? "missing"}`,
        );
      return Number(cap);
    });
    // One pair of accounts: Resend's 100 and Brevo's 300 a day. T-27 moves nearly all to production at launch.
    expect(caps).toEqual([100, 300]);
  });

  it("[P5-14] each environment's shares of the free email and Sentry limits reach web and worker; at launch they add up to no more than the limits (T-27)", () => {
    const limits = {
      // Resend's 100 and Mailjet's 200: switched on only once Mailjet has replaced Brevo (T-35).
      EMAIL_DAILY_CAP: 300,
      EMAIL_RESEND_DAILY_CAP: 100,
      EMAIL_MONTHLY_CAP: 3000,
      SENTRY_MONTHLY_QUOTA: 5000,
    };
    const files = (["production", "staging"] as const).map((env) => {
      const text = readFileSync(path.join(root, "infra", "deploy", `${env}.env`), "utf8");
      return { env, text };
    });
    for (const { env, text } of files)
      expect(text, env).toMatch(/^# Only after Mailjet has replaced Brevo \(T-35, C-326\)/m);
    for (const [key, limit] of Object.entries(limits)) {
      const atLaunch = files.map(({ env, text }) => {
        const now = parseConfig(text).get(key);
        for (const role of ["web", "worker"])
          expect(
            buildEnv(env, role, parseConfig(text), fullSecrets()).split("\n"),
            `${env} ${role}`,
          ).toContain(`${key}=${now ?? "missing"}`);
        // Prepared, not switched on: a comment the launch deploy turns into the setting.
        return Number(new RegExp(`^# AT LAUNCH ${key}=(\\d+)$`, "m").exec(text)?.[1]);
      });
      const [production = NaN, staging = NaN] = atLaunch;
      expect(production + staging, key).toBeLessThanOrEqual(limit);
      expect(production, key).toBeGreaterThanOrEqual(limit * 0.9);
      expect(staging, key).toBeGreaterThan(0);
    }
  });

  it("[P5-04] the Android app's certificate fingerprints reach the web process only, and only when set", () => {
    const set = parseConfig("APP_URL=https://staging.example.com\nANDROID_CERT_FINGERPRINTS=AB:CD");
    expect(buildEnv("staging", "web", set, fullSecrets())).toMatch(
      /^ANDROID_CERT_FINGERPRINTS=AB:CD$/m,
    );
    for (const [role, config] of [
      ["worker", set],
      ["caddy", set],
      ["web", CONFIG],
    ] as const)
      expect(keysOf(buildEnv("staging", role, config, fullSecrets()))).not.toContain(
        "ANDROID_CERT_FINGERPRINTS",
      );
  });

  it("[P5-04] staging trusts the app signed with our upload key; production's file names no key until Play's", () => {
    const config = (name: string) =>
      parseConfig(readFileSync(path.join(root, "infra", "deploy", `${name}.env`), "utf8"));
    const web = buildEnv("staging", "web", config("staging"), fullSecrets());
    // The colons survive, and the value is one the app accepts (a bad one fails the boot).
    const value = /^ANDROID_CERT_FINGERPRINTS=(.+)$/m.exec(web)?.[1];
    const prints = parseFingerprints(value);
    expect(prints).toHaveLength(1);
    expect(assetLinks("staging", prints ?? [])).toMatchObject([
      {
        target: {
          package_name: "com.mozrewards.app.staging",
          sha256_cert_fingerprints: [value],
        },
      },
    ]);
    const production = readFileSync(path.join(root, "infra", "deploy", "production.env"), "utf8");
    expect(production).not.toContain(value);
  });

  it("[DI-04] DEMO_MODE reaches the web and worker processes, and only when set; staging sets it", () => {
    const set = parseConfig("APP_URL=https://staging.example.com\nDEMO_MODE=1");
    for (const role of ["web", "worker"])
      expect(buildEnv("staging", role, set, fullSecrets())).toMatch(/^DEMO_MODE=1$/m);
    for (const [role, config] of [
      ["caddy", set],
      ["backup", set],
      ["web", CONFIG],
      ["worker", CONFIG],
    ] as const)
      expect(keysOf(buildEnv("staging", role, config, fullSecrets()))).not.toContain("DEMO_MODE");
    const staging = parseConfig(
      readFileSync(path.join(root, "infra", "deploy", "staging.env"), "utf8"),
    );
    expect(staging.get("DEMO_MODE")).toBe("1");
  });

  it("[IC-1] SHOP_COUNTRIES reaches web and worker only; a bad list stops the deploy; staging and production have all three", () => {
    const set = (v: string) =>
      parseConfig(`APP_URL=https://staging.example.com\nSHOP_COUNTRIES=${v}`);
    for (const role of ["web", "worker"]) {
      expect(buildEnv("staging", role, set("SA,PK"), fullSecrets())).toMatch(
        /^SHOP_COUNTRIES=SA,PK$/m,
      );
      expect(buildEnv("staging", role, set(""), fullSecrets())).toMatch(/^SHOP_COUNTRIES=$/m);
      for (const bad of ["GB", "FR", "sa", "SA,SA", "SA, IN", "SA,"])
        expect(() => buildEnv("staging", role, set(bad), fullSecrets()), bad).toThrow(
          /SHOP_COUNTRIES/,
        );
      expect(keysOf(buildEnv("staging", role, CONFIG, fullSecrets()))).not.toContain(
        "SHOP_COUNTRIES",
      );
    }
    expect(keysOf(buildEnv("staging", "caddy", set("SA"), fullSecrets()))).not.toContain(
      "SHOP_COUNTRIES",
    );
    for (const name of ["staging", "production"]) {
      const file = readFileSync(path.join(root, "infra", "deploy", `${name}.env`), "utf8");
      expect(parseConfig(file).get("SHOP_COUNTRIES"), name).toBe("SA,IN,PK");
    }
  });

  it("[DI-06] PLAY_STORE_URL reaches the web process only (the install page), and only when set", () => {
    const set = parseConfig(
      "APP_URL=https://staging.example.com\nPLAY_STORE_URL=https://play.google.com/store/apps/details?id=x",
    );
    expect(buildEnv("staging", "web", set, fullSecrets())).toMatch(/^PLAY_STORE_URL=https:/m);
    for (const role of ["worker", "caddy", "backup"])
      expect(keysOf(buildEnv("staging", role, set, fullSecrets()))).not.toContain("PLAY_STORE_URL");
  });

  it("[DI-04] every setting in infra/deploy/<env>.env reaches at least one container (none silently dropped)", () => {
    for (const env of ["staging", "production"] as const) {
      const config = parseConfig(
        readFileSync(path.join(root, "infra", "deploy", `${env}.env`), "utf8"),
      );
      const written = new Set(
        ROLES[env].flatMap((role) => keysOf(buildEnv(env, role, config, fullSecrets()))),
      );
      expect(
        [...config.keys()].filter((k) => !written.has(k)),
        env,
      ).toEqual([]);
    }
  });

  // 1 Jan 2027: production's worker restarted for ever, its env lacked two settings the shared schema requires.
  it.each(["staging", "production"].flatMap((env) => ["web", "worker"].map((role) => [env, role])))(
    "[P5-12] %s's %s starts with exactly what the deploy sends it",
    (env, role) => {
      const text = readFileSync(path.join(root, "infra", "deploy", `${env}.env`), "utf8");
      const key = (fill: string) => Buffer.alloc(32, fill).toString("base64");
      const push = createECDH("prime256v1");
      push.generateKeys();
      // Node drops leading zero bytes (one key in 256): padded as bytes, not as characters (KI-501).
      const priv = push.getPrivateKey();
      const secrets = {
        ...fullSecrets(),
        AUTH_SECRET: key("a"),
        DATA_ENCRYPTION_KEY: key("b"),
        BLIND_INDEX_KEY: key("c"),
        MEMBER_QR_SIGNING_KEY: key("d"),
        HEALTH_TOKEN: key("e"),
        TURNSTILE_SECRET_KEY: "0x4AAAAAAA-test-only-secret",
        SENTRY_DSN: "",
        DATA_ENCRYPTION_OLD_KEYS: "",
        // W7: malformed, and still no reason not to start.
        REVIEW_CODE_SHA256: "not-a-hash",
        DEMO_EMAIL_BASE: "demo@test.moz.invalid",
        VAPID_PUBLIC_KEY: push.getPublicKey("base64url"),
        VAPID_PRIVATE_KEY: Buffer.concat([Buffer.alloc(32 - priv.length), priv]).toString(
          "base64url",
        ),
      };
      const sent = parseConfig(buildEnv(env, role, parseConfig(text), secrets));
      // What the image and the host add (Dockerfile, compose.yml, moz-deploy generated_env).
      const host = {
        NODE_ENV: "production",
        APP_ENV: env,
        DATABASE_URL: "postgres://moz_app:p@postgres:5432/moz",
        DATABASE_URL_AUTH: "postgres://moz_auth:p@postgres:5432/moz",
        REDIS_URL: `rediss://${role}:p@redis-queue:6379`,
        REDIS_CACHE_URL: `rediss://${role}:q@redis-cache:6379`,
      };
      expect(() => parseServerEnv({ ...Object.fromEntries(sent), ...host })).not.toThrow();
    },
  );

  it("[P0-15] BACKUPS_ENABLED reaches the worker (it runs the health monitor) and no other role; staging and production set it", () => {
    const withFlag = parseConfig("APP_URL=https://staging.example.com\nBACKUPS_ENABLED=true");
    expect(buildEnv("staging", "worker", withFlag, fullSecrets())).toMatch(
      /^BACKUPS_ENABLED=true$/m,
    );
    for (const role of ["web", "caddy", "backup"])
      expect(keysOf(buildEnv("staging", role, withFlag, fullSecrets()))).not.toContain(
        "BACKUPS_ENABLED",
      );
    const staging = parseConfig(
      readFileSync(path.join(root, "infra", "deploy", "staging.env"), "utf8"),
    );
    expect(staging.get("BACKUPS_ENABLED")).toBe("true");
    // 7.6: production's backups run since 1 Jan 2027; without the flag a failed one tells nobody.
    const production = parseConfig(
      readFileSync(path.join(root, "infra", "deploy", "production.env"), "utf8"),
    );
    expect(production.get("BACKUPS_ENABLED")).toBe("true");
  });

  it("[P5-12] SYNTHETIC_ENABLED reaches the worker only; both files set it", () => {
    const withFlag = parseConfig("APP_URL=https://staging.example.com\nSYNTHETIC_ENABLED=true");
    expect(buildEnv("staging", "worker", withFlag, fullSecrets())).toMatch(
      /^SYNTHETIC_ENABLED=true$/m,
    );
    for (const role of ["web", "caddy", "backup"])
      expect(keysOf(buildEnv("staging", role, withFlag, fullSecrets()))).not.toContain(
        "SYNTHETIC_ENABLED",
      );
    const read = (env: string) =>
      parseConfig(readFileSync(path.join(root, "infra", "deploy", `${env}.env`), "utf8"));
    expect(read("staging").get("SYNTHETIC_ENABLED")).toBe("true");
    // 7.7: without the checks an open production would go unwatched; behind the maintenance page they skip by themselves.
    expect(read("production").get("SYNTHETIC_ENABLED")).toBe("true");
    // Caddy shows the page for exactly "on": any other spelling would open the app.
    expect(read("production").get("MAINTENANCE")).toMatch(/^(on|off)$/);
  });

  describe("[P5-14] W3: the lock on production (docs/plans/private-production.md §4)", () => {
    const LIST = "ana@test.moz.invalid,ben+2@test.moz.invalid";
    const config = (access?: string) =>
      parseConfig(
        `APP_URL=https://app.example.com${access === undefined ? "" : `\nSITE_ACCESS=${access}`}`,
      );
    const web = (access: string | undefined, list: string | undefined) =>
      buildEnv("production", "web", config(access), { ...fullSecrets(), ACCESS_ALLOWLIST: list });
    const error = (run: () => unknown): string => {
      try {
        run();
      } catch (err) {
        return (err as Error).message;
      }
      return "no error";
    };

    it("private: the setting and the list reach production's web role under their run-time names", () => {
      const lines = web("private", LIST).split("\n");
      expect(lines).toContain("SITE_ACCESS=private");
      expect(lines).toContain(`ACCESS_ALLOWLIST=${LIST}`);
    });

    it("neither key reaches the worker, another role or staging, even when both are set", () => {
      for (const env of ["staging", "production"] as const)
        for (const role of ROLES[env].filter((r) => env === "staging" || r !== "web")) {
          const body = buildEnv(env, role, config("private"), fullSecrets());
          expect(body, `${env}/${role}`).not.toMatch(/SITE_ACCESS|ACCESS_ALLOWLIST|@test\.moz/);
        }
    });

    it.each([
      ["missing", undefined],
      ["empty", ""],
      ["blank", "   "],
      ["only commas", " , ,"],
      ["one bad entry", `${LIST},not-an-address`],
      ["separated by semicolons", LIST.replace(",", ";")],
      ["on two lines", LIST.replace(",", "\n")],
      ["in quotes", `'${LIST}'`],
      ["a name with an address", "Ana <ana@test.moz.invalid>"],
    ])(
      "private with a list that is %s: refused, naming the secret and no part of it",
      (_w, list) => {
        const message = error(() => web("private", list));
        expect(message).toMatch(/^production's ACCESS_ALLOWLIST /);
        expect(message).not.toMatch(/@|ana|ben|not-an-address|test\.moz/i);
      },
    );

    it.each([undefined, "", "Open", "opne", "private "])(
      "production with SITE_ACCESS=%s is private, as at run time, so the list is required",
      (access) => {
        expect(error(() => web(access, undefined))).toBe(
          "production's ACCESS_ALLOWLIST is not set (SITE_ACCESS is private)",
        );
        expect(web(access, LIST)).toContain(`ACCESS_ALLOWLIST=${LIST}\n`);
        expect(siteIsPrivate({ APP_ENV: "production", SITE_ACCESS: access })).toBe(true);
      },
    );

    it("open: no list is needed, and one that is still stored stays off the server", () => {
      for (const list of [undefined, LIST, "not-an-address"]) {
        const body = web("open", list);
        expect(body).toMatch(/^SITE_ACCESS=open$/m);
        expect(body).not.toContain("ACCESS_ALLOWLIST");
      }
    });

    it("accepts exactly what the app accepts at run time: spaces, capitals, a trailing comma, its email rule", () => {
      const list = " Ana@Test.Moz.invalid , ben@test.moz.invalid,";
      expect(web("private", list)).toContain(`ACCESS_ALLOWLIST=${list}\n`);
      const source = { APP_ENV: "production", ACCESS_ALLOWLIST: list };
      expect(addressAllowed("ana@test.moz.invalid", source)).toBe(true);
      expect(EMAIL.source).toBe(z.regexes.email.source);
    });

    it("the committed files: production is private, staging has no line", () => {
      const read = (env: string) =>
        parseConfig(readFileSync(path.join(root, "infra", "deploy", `${env}.env`), "utf8"));
      expect(read("production").get("SITE_ACCESS")).toBe("private");
      expect(read("staging").has("SITE_ACCESS")).toBe(false);
    });
  });

  it("[P3-02b] no AI provider key anywhere: not in any container, the workflow or .env.example", () => {
    for (const env of ["staging", "production"] as const) {
      for (const role of ROLES[env])
        expect(
          keysOf(buildEnv(env, role, CONFIG, { ...fullSecrets(), AI_API_KEY: "a-key" })),
          role,
        ).not.toContain("AI_API_KEY");
    }
    for (const file of [
      path.join(".github", "workflows", "deploy.yml"),
      ".env.example",
      path.join("infra", "deploy", "staging.env"),
    ]) {
      expect(readFileSync(path.join(root, file), "utf8"), file).not.toMatch(/AI_API_KEY/);
    }
  });

  describe("[H-08b] object storage (R2 buckets, P2-05 key split)", () => {
    const STORAGE = parseConfig(
      [
        "APP_URL=https://staging.example.com",
        "REDIS_KEY_PREFIX=stg:",
        "S3_REGION=auto",
        "S3_BUCKET=uploads-staging",
        "S3_PRIVATE_BUCKET=private-staging",
        "S3_PUBLIC_BASE_URL=https://cdn-staging.example.com",
      ].join("\n"),
    );
    const UPLOADS_PAIR = ["S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"];
    const PRIVATE_PAIR = ["S3_PRIVATE_ACCESS_KEY_ID", "S3_PRIVATE_SECRET_ACCESS_KEY"];

    it("web gets the private bucket, its own key, the endpoint and the CDN origin, never the uploads bucket or key", () => {
      const keys = keysOf(buildEnv("staging", "web", STORAGE, fullSecrets()));
      expect(keys).toEqual(
        expect.arrayContaining([
          "S3_REGION",
          "S3_PRIVATE_BUCKET",
          "S3_PUBLIC_BASE_URL",
          "S3_ENDPOINT",
          ...PRIVATE_PAIR,
        ]),
      );
      for (const k of ["S3_BUCKET", ...UPLOADS_PAIR]) expect(keys).not.toContain(k);
    });

    it("the worker gets both buckets and both key pairs", () => {
      const keys = keysOf(buildEnv("staging", "worker", STORAGE, fullSecrets()));
      expect(keys).toEqual(
        expect.arrayContaining([
          "S3_BUCKET",
          "S3_PRIVATE_BUCKET",
          "S3_PUBLIC_BASE_URL",
          "S3_ENDPOINT",
          ...UPLOADS_PAIR,
          ...PRIVATE_PAIR,
        ]),
      );
    });

    it("a configured bucket without its key pair or the endpoint fails the deploy, naming the secret", () => {
      for (const missing of ["S3_ENDPOINT", ...PRIVATE_PAIR]) {
        const s = fullSecrets();
        s[missing] = "";
        expect(() => buildEnv("staging", "web", STORAGE, s)).toThrow(
          `staging's ${missing} is not set`,
        );
      }
      for (const missing of UPLOADS_PAIR) {
        const s = fullSecrets();
        s[missing] = "";
        expect(() => buildEnv("staging", "worker", STORAGE, s)).toThrow(
          `staging's ${missing} is not set`,
        );
        // The web process never needs the uploads pair, so its absence is fine there.
        expect(() => buildEnv("staging", "web", STORAGE, s)).not.toThrow();
      }
    });

    it("[P5-07] the audit bucket and its key pair go to the worker only; set, its pair is required (H review MED 2)", () => {
      const AUDIT_PAIR = ["AUDIT_S3_ACCESS_KEY_ID", "AUDIT_S3_SECRET_ACCESS_KEY"];
      const cfg = new Map(STORAGE);
      cfg.set("AUDIT_S3_BUCKET", "audit-staging");
      const worker = keysOf(buildEnv("staging", "worker", cfg, fullSecrets()));
      expect(worker).toEqual(expect.arrayContaining(["AUDIT_S3_BUCKET", ...AUDIT_PAIR]));
      const web = keysOf(buildEnv("staging", "web", cfg, fullSecrets()));
      for (const k of ["AUDIT_S3_BUCKET", ...AUDIT_PAIR]) expect(web).not.toContain(k);
      for (const missing of AUDIT_PAIR) {
        const s = fullSecrets();
        s[missing] = "";
        expect(() => buildEnv("staging", "worker", cfg, s)).toThrow(
          `staging's ${missing} is not set`,
        );
        expect(() => buildEnv("staging", "web", cfg, s)).not.toThrow();
      }
      // Not in the settings (before H-103): no audit key is written, even when the secrets exist.
      expect(
        keysOf(buildEnv("staging", "worker", STORAGE, fullSecrets())).filter((k) =>
          k.startsWith("AUDIT_"),
        ),
      ).toEqual([]);
      expect(ALL_SECRET_KEYS).toEqual(expect.arrayContaining(AUDIT_PAIR));
    });

    it("a bucket without S3_PUBLIC_BASE_URL is refused (the app would refuse to boot, env.ts)", () => {
      const cfg = new Map(STORAGE);
      cfg.delete("S3_PUBLIC_BASE_URL");
      expect(() => buildEnv("staging", "worker", cfg, fullSecrets())).toThrow(/S3_PUBLIC_BASE_URL/);
    });

    it("without buckets in the settings no storage key is written, even when the secrets exist", () => {
      for (const role of ["web", "worker"]) {
        const keys = keysOf(buildEnv("production", role, CONFIG, fullSecrets()));
        expect(keys.filter((k) => k.startsWith("S3_"))).toEqual([]);
      }
    });
  });

  it("[P3-02] the deploy workflow passes every secret this script knows", () => {
    const workflow = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    for (const key of ALL_SECRET_KEYS)
      expect(new RegExp(`^ +${key}(: |=)`, "m").test(workflow), key).toBe(true);
    // [P5-13] Optional, so a wrong name here would only ever look like "off": the exact line.
    expect(workflow).toMatch(/^ {10}REVIEW_CODE_SHA256: \$\{\{ secrets\.REVIEW_CODE_SHA256 /m);
  });

  it("[P5-14] production's committed settings name its own buckets and cdn. address, none of them staging's (H-141)", () => {
    const read = (env: string) =>
      parseConfig(readFileSync(path.join(root, "infra", "deploy", `${env}.env`), "utf8"));
    const production = read("production");
    const staging = read("staging");
    const expected = {
      S3_REGION: "auto",
      S3_BUCKET: "moz-rewards-production",
      S3_PRIVATE_BUCKET: "moz-rewards-private-production",
      S3_PUBLIC_BASE_URL: "https://cdn.mozrewards.com",
      AUDIT_S3_BUCKET: "moz-audit-production",
    };
    for (const [key, value] of Object.entries(expected)) {
      expect(production.get(key), key).toBe(value);
      if (key !== "S3_REGION") expect(staging.get(key), key).not.toBe(value);
    }
    // The web process never holds the uploads or the audit bucket, on production either.
    const web = keysOf(buildEnv("production", "web", production, fullSecrets()));
    expect(web).toEqual(expect.arrayContaining(["S3_PRIVATE_BUCKET", "S3_PUBLIC_BASE_URL"]));
    for (const key of ["S3_BUCKET", "S3_ACCESS_KEY_ID", "AUDIT_S3_BUCKET"])
      expect(web).not.toContain(key);
    const worker = keysOf(buildEnv("production", "worker", production, fullSecrets()));
    expect(worker).toEqual(
      expect.arrayContaining(["S3_BUCKET", "S3_PRIVATE_BUCKET", "AUDIT_S3_BUCKET"]),
    );
  });

  it("[P5-12] the production deploy smokes the public hostname: the maintenance page until launch, then the synthetic checks", () => {
    const workflow = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    const at = workflow.indexOf("- name: smoke via the public hostname (production)");
    expect(at).toBeGreaterThan(workflow.indexOf("- name: release (bootstrap, migrations"));
    const step = workflow.slice(at, workflow.indexOf("\n      - name:", at + 1));
    expect(step).toContain("if: needs.resolve.outputs.env == 'production'");
    expect(step).toContain('[ "$code" = 503 ]');
    expect(step).toContain("^retry-after: 3600$");
    expect(step).toContain("<title>Moz Rewards — coming soon</title>");
    expect(step).toContain('ssh -F "$SSH_CONFIG" vps "synthetic production"');
    const page = readFileSync(
      path.join(root, "infra", "caddy", "maintenance", "index.html"),
      "utf8",
    );
    expect(page).toContain("<title>Moz Rewards — coming soon</title>");
  });

  it("[P5-12] a deploy tries its one SSH connection more than once, and never more loosely (KI-252)", () => {
    const workflow = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    const at = workflow.indexOf("- name: SSH (deploy key, pinned host key, batch mode)");
    const step = workflow.slice(at, workflow.indexOf("\n      - name:", at + 1));
    const lines = step.split("\n").map((l) => l.trim());
    const setting = (name: string) =>
      lines.find((l) => l.startsWith(`${name} `))?.slice(name.length + 1);
    // GitHub's runners sometimes lose the first packets to the host: each attempt is a new connection.
    expect(Number(setting("ConnectionAttempts"))).toBe(6);
    expect(Number(setting("ConnectTimeout"))).toBe(20);
    // Still one shared connection (the host's `ufw limit 22/tcp`), a pinned host key and no prompts.
    expect(setting("ControlMaster")).toBe("auto");
    expect(setting("StrictHostKeyChecking")).toBe("yes");
    expect(setting("BatchMode")).toBe("yes");
  });

  it("[P5-12] staging's Caddy settings are the same on every deploy, so Caddy isn't recreated (KI-293)", () => {
    const workflow = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    // bcrypt salts at random: hashing in the job gave a new caddy.env, so a new container, every time.
    expect(workflow).not.toContain("hash-password");
    const hashes = [...workflow.matchAll(/\bBASIC_AUTH_HASH=(.*)$/gm)].map((m) => m[1]);
    expect(hashes).toEqual([`'$2a$14$${".".repeat(53)}'`]);
    // The fixed value matches no password, so it may only be sent while no route asks for the login (T-23).
    const caddyfile = readFileSync(path.join(root, "infra", "caddy", "Caddyfile.staging"), "utf8");
    expect(caddyfile).not.toMatch(/\{\$BASIC_AUTH_HASH/);
    expect(caddyfile).not.toMatch(/^\s*basic_?auth\b/m);
  });

  it("caddy, cloudflared and umami get only their own keys", () => {
    expect(keysOf(buildEnv("staging", "caddy", CONFIG, fullSecrets())).sort()).toEqual(
      ["APP_HOST", "BASIC_AUTH_HASH", "BASIC_AUTH_USER"].sort(),
    );
    expect(keysOf(buildEnv("production", "cloudflared", CONFIG, fullSecrets()))).toEqual([
      "TUNNEL_TOKEN",
    ]);
    expect(keysOf(buildEnv("production", "umami", CONFIG, fullSecrets()))).toEqual(["APP_SECRET"]);
  });

  it("[P5-12] backup gets R2's endpoint and the backup token, in both environments (H-102)", () => {
    for (const env of ["staging", "production"] as const) {
      expect(ROLES[env]).toContain("backup");
      expect(buildEnv(env, "backup", CONFIG, fullSecrets())).toBe(
        `R2_ENDPOINT=${R2_ENDPOINT_URL}\nR2_ACCESS_KEY_ID=value-of-R2_BACKUP_ACCESS_KEY_ID\nR2_SECRET_ACCESS_KEY=value-of-R2_BACKUP_SECRET_ACCESS_KEY\n`,
      );
    }
    const eu = R2_ENDPOINT_URL.replace(".r2.", ".eu.r2.");
    expect(buildEnv("staging", "backup", CONFIG, { ...fullSecrets(), S3_ENDPOINT: eu })).toContain(
      `R2_ENDPOINT=${eu}\n`,
    );
  });

  it.each([
    [{ R2_BACKUP_SECRET_ACCESS_KEY: "" }, "staging's R2_BACKUP_SECRET_ACCESS_KEY is not set"],
    [{ R2_BACKUP_ACCESS_KEY_ID: "" }, "staging's R2_BACKUP_ACCESS_KEY_ID is not set"],
    [{ S3_ENDPOINT: "" }, "staging's S3_ENDPOINT is not set"],
    [{ S3_ENDPOINT: "http://127.0.0.1:9000" }, "staging's S3_ENDPOINT is not an R2 S3 endpoint"],
    [{ S3_ENDPOINT: `${R2_ENDPOINT_URL}.evil.example` }, "is not an R2 S3 endpoint"],
  ])(
    "[P5-12] backup with R2 refuses %j (a half-set token fails the deploy, not B2)",
    (patch, message) => {
      expect(() => buildEnv("staging", "backup", CONFIG, { ...fullSecrets(), ...patch })).toThrow(
        message,
      );
    },
  );

  it("[P5-12] without the R2 token, backup falls back to the B2 key pair (T-1, until H-102 step 4)", () => {
    const b2Only = {
      ...fullSecrets(),
      R2_BACKUP_ACCESS_KEY_ID: "",
      R2_BACKUP_SECRET_ACCESS_KEY: "",
    };
    expect(keysOf(buildEnv("production", "backup", CONFIG, b2Only))).toEqual([
      "B2_KEY_ID",
      "B2_APP_KEY",
    ]);
    expect(() => buildEnv("staging", "backup", CONFIG, { ...b2Only, B2_APP_KEY: "" })).toThrow(
      "staging's B2_APP_KEY is not set",
    );
  });

  it("[P5-12] the deploy workflow writes backup with the R2 token, else B2 with a warning, else none", () => {
    const workflow = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    for (const secret of ["R2_BACKUP_ACCESS_KEY_ID", "R2_BACKUP_SECRET_ACCESS_KEY"])
      expect(workflow).toContain(`${secret}: \${{ secrets.${secret} `);
    const r2 = workflow.indexOf(
      'if [ -n "$R2_BACKUP_ACCESS_KEY_ID$R2_BACKUP_SECRET_ACCESS_KEY" ]; then',
    );
    const b2 = workflow.indexOf('elif [ -n "$B2_KEY_ID$B2_APP_KEY" ]; then');
    expect(r2).toBeGreaterThan(0);
    expect(b2).toBeGreaterThan(r2);
    expect(workflow.slice(b2, b2 + 400)).toMatch(/::warning::.*Backblaze B2/);
  });

  it("[P5-14] deploy.yml: without the Turnstile site key nothing is built, in either environment (sign-in would fail)", () => {
    const workflow = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    const step =
      /^ {6}- name: the build's Turnstile site key is set\n[\s\S]*?(?=^ {6}- )/m.exec(
        workflow,
      )?.[0] ?? "";
    expect(step).toContain("SITE_KEY: ${{ secrets.NEXT_PUBLIC_TURNSTILE_SITE_KEY }}");
    expect(step, "for both environments").not.toMatch(/^ {8}if:/m);
    expect(workflow.indexOf(step)).toBeLessThan(workflow.indexOf("docker/build-push-action@"));
    const script = /^ {8}run: \|\n([\s\S]*)/m.exec(step)?.[1] ?? "exit 9";
    const run = (ENV: string, SITE_KEY: string) =>
      spawnSync(findBash(), ["-c", script], {
        encoding: "utf8",
        env: { ...process.env, ENV, SITE_KEY },
      });
    for (const env of ["staging", "production"]) {
      for (const blank of ["", " \n"]) {
        const r = run(env, blank);
        expect(r.status).toBe(1);
        expect(r.stdout).toContain(`::error::${env}'s NEXT_PUBLIC_TURNSTILE_SITE_KEY is not set`);
      }
      const set = run(env, "0xSITE");
      expect([set.status, set.stdout]).toEqual([0, ""]);
    }
  });

  it("[P5-12] the origin certificate is retired: no role, no secret, not in the workflow (T-5, R18)", () => {
    expect(ROLES.staging).toEqual(["cloudflared", "web", "worker", "caddy", "backup"]);
    for (const env of ["staging", "production"] as const)
      expect(() => buildEnv(env, "origin-tls", CONFIG, fullSecrets())).toThrow("unknown role");
    expect(ALL_SECRET_KEYS.filter((k) => k.includes("ORIGIN"))).toEqual([]);
    const workflow = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    expect(workflow).not.toMatch(/origin-tls|CLOUDFLARE_ORIGIN/);
  });

  it("a missing or blank required secret fails, naming the key and not any value", () => {
    const s = fullSecrets();
    s.AUTH_SECRET = "";
    expect(() => buildEnv("staging", "web", CONFIG, s)).toThrow(/staging's AUTH_SECRET is not set/);
    delete s.AUTH_SECRET;
    const err = (() => {
      try {
        buildEnv("staging", "web", CONFIG, s);
      } catch (e) {
        return (e as Error).message;
      }
      return "";
    })();
    expect(err).toMatch(/staging's AUTH_SECRET/);
    expect(err).not.toMatch(/value-of/);
  });

  it("a blank optional secret is left out rather than written empty", () => {
    const s = fullSecrets();
    s.SENTRY_DSN = "";
    expect(keysOf(buildEnv("staging", "web", CONFIG, s))).not.toContain("SENTRY_DSN");
  });

  it("refuses values the root helper would refuse (newline, carriage return, single quote)", () => {
    for (const bad of ["a\nb", "a\rb", "it's"]) {
      const s = { ...fullSecrets(), AUTH_SECRET: bad };
      expect(() => buildEnv("staging", "web", CONFIG, s)).toThrow(/staging's AUTH_SECRET/);
    }
  });

  // Compose reads the env file's 'abc\' as an escaped quote: the value would swallow the next line (DATABASE_URL).
  it("[P5-13] refuses a setting that ends in a backslash", () => {
    const config = new Map([...CONFIG, ["LOG_LEVEL", "info\\"]]);
    expect(() => buildEnv("staging", "web", config, fullSecrets())).toThrow(
      "settings: LOG_LEVEL ends in a backslash",
    );
  });

  describe("[P5-14] a wrongly pasted value stops the deploy before its first role is sent", () => {
    const PROVIDERS = parseConfig("EMAIL_PROVIDER=resend\nEMAIL_FALLBACK_PROVIDER=brevo");
    /** What every role of both environments answers: the first one the workflow sends must already refuse. */
    const answers = (secrets: Record<string, string>, config = PROVIDERS): string[] =>
      Object.entries(ROLES).flatMap(([env, roles]) =>
        roles.map((role) => {
          try {
            buildEnv(env, role, config, secrets);
            return "built";
          } catch (e) {
            return (e as Error).message;
          }
        }),
      );

    it.each([
      ["TURNSTILE_SECRET_KEY", "*".repeat(35), "has no letter or digit"],
      ["TUNNEL_TOKEN", " ", "has no letter or digit"],
      ["GOOGLE_CLIENT_SECRET", "•••••", "has no letter or digit"],
      ["GOOGLE_CLIENT_SECRET", "GOCSPX-****wxyz", "holds a dashboard's mask"],
      ["EMAIL_API_KEY", "re_aaaa•••", "holds a dashboard's mask"],
      ["TURNSTILE_SECRET_KEY", "xkeysib-aaaa", "is a Brevo key"],
      ["EMAIL_API_KEY", "xkeysib-aaaa", "is a Brevo key"],
      ["EMAIL_FALLBACK_API_KEY", "re_aaaa", "is a Resend key"],
      ["AUTH_SECRET", " re_aaaa", "is a Resend key"],
      ["AUTH_SECRET", '"re_aaaa"', "is a Resend key"],
      ["TURNSTILE_SECRET_KEY", " 'xkeysib-aaaa'", "is a Brevo key"],
      ["TURNSTILE_SECRET_KEY", "\u201cxkeysib-aaaa\u201d", "is a Brevo key"],
      // [P5-13] Whatever would break the host's env file, in a secret of any role.
      ...ALL_SECRET_KEYS.map((name) => [name, "abc1\\", "ends in a backslash"]),
      ["REVIEW_CODE_SHA256", `${"a".repeat(64)}\\`, "ends in a backslash"],
      ["VAPID_PRIVATE_KEY", "abc1\nX=2", "has a newline or single quote"],
      ["REVIEW_CODE_SHA256", "it's1", "has a newline or single quote"],
      ["ALERT_EMAILS", "0x4AAAAAAA-secret", "is not a list of email addresses"],
      ["ALERT_EMAILS", "ops@test.moz.invalid;dev@test.moz.invalid", "is not a list of email"],
      ["ALERT_EMAILS", "ops@test.moz.invalid dev@test.moz.invalid", "is not a list of email"],
      ["ALERT_EMAILS", "ops@test.moz.invalid,not-an-address", "is not a list of email"],
    ])("%s = %s", (name, value, why) => {
      for (const message of answers({ ...fullSecrets(), [name]: value })) {
        const said = message.replace(/^(?:staging|production)'s (\w+) /, "$1 ");
        expect(said.startsWith(`${name} ${why}`), said).toBe(true);
        if (value.trim() !== "") expect(message).not.toContain(value.trim());
      }
    });

    it("[P5-13] a backslash inside a value passes: only the last character can escape the closing quote", () => {
      expect(new Set(answers({ ...fullSecrets(), AUTH_SECRET: "ab\\cd1" }))).toEqual(
        new Set(["built"]),
      );
    });

    it("the right keys under their own names pass, whichever provider is the first one", () => {
      const s = { ...fullSecrets(), EMAIL_API_KEY: "re_1a", EMAIL_FALLBACK_API_KEY: "xkeysib-1a" };
      expect(new Set(answers(s))).toEqual(new Set(["built"]));
      const swapped = parseConfig("EMAIL_PROVIDER=brevo\nEMAIL_FALLBACK_PROVIDER=resend");
      expect(answers(s, swapped)[0]).toMatch(/^staging's EMAIL_API_KEY is a Resend key/);
      const t = { ...s, EMAIL_API_KEY: "xkeysib-1a", EMAIL_FALLBACK_API_KEY: "re_1a" };
      expect(new Set(answers(t, swapped))).toEqual(new Set(["built"]));
    });

    it("[P5-12] Mailjet's key is two parts under its own name, and is refused under any other", () => {
      const mailjet = parseConfig("EMAIL_PROVIDER=resend\nEMAIL_FALLBACK_PROVIDER=mailjet");
      const pair = `${"0a".repeat(16)}:${"b1".repeat(16)}`;
      const s = { ...fullSecrets(), EMAIL_API_KEY: "re_1a", EMAIL_FALLBACK_API_KEY: pair };
      expect(new Set(answers(s, mailjet))).toEqual(new Set(["built"]));
      for (const half of ["0a".repeat(16), `${"0a".repeat(16)}:`, `"${pair}"`, `${pair}:x`]) {
        const said = answers({ ...s, EMAIL_FALLBACK_API_KEY: half }, mailjet)[0];
        expect(said).toBe(
          "staging's EMAIL_FALLBACK_API_KEY is not a Mailjet key and its secret (key:secret)",
        );
      }
      expect(answers(s)[0]).toMatch(/^staging's EMAIL_FALLBACK_API_KEY is a Mailjet key/);
      expect(answers({ ...s, AUTH_SECRET: ` "${pair}"` }, mailjet)[0]).toMatch(
        /^staging's AUTH_SECRET is a Mailjet key/,
      );
    });

    it("the workflow's fixed staging hash, a last comma and secrets that aren't set pass", () => {
      const s = {
        ...fullSecrets(),
        BASIC_AUTH_HASH: `$2a$14$${".".repeat(53)}`,
        SENTRY_DSN: "",
        // Two in a row can be part of a password; three are a dashboard's mask.
        AUTH_SECRET: `a**b${"c".repeat(40)}*d`,
        ALERT_EMAILS: "ops@test.moz.invalid, dev@test.moz.invalid,",
      };
      expect(new Set(answers(s))).toEqual(new Set(["built"]));
    });
  });

  it("refuses an unknown environment or role and a role the environment doesn't run", () => {
    expect(() => buildEnv("dev", "web", CONFIG, fullSecrets())).toThrow(/environment/);
    expect(() => buildEnv("staging", "postgres", CONFIG, fullSecrets())).toThrow(/role/);
    expect(() => buildEnv("staging", "umami", CONFIG, fullSecrets())).toThrow(
      "umami does not run in staging",
    );
    expect(ROLES.staging).not.toContain("umami");
  });

  it("[P5-12] staging's Tunnel gets its own token and nothing else; without one the role fails (step F, R11)", () => {
    expect(keysOf(buildEnv("staging", "cloudflared", CONFIG, fullSecrets()))).toEqual([
      "TUNNEL_TOKEN",
    ]);
    expect(() =>
      buildEnv("staging", "cloudflared", CONFIG, { ...fullSecrets(), TUNNEL_TOKEN: "" }),
    ).toThrow("staging's TUNNEL_TOKEN is not set");
  });

  /** The workflow's own role choice, run by bash in a checkout whose staging.yml is `compose`. */
  const staging = (compose: string, token: string): { status: number | null; out: string } => {
    const workflow = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    const block = /^ {12}roles="web worker caddy"\n[\s\S]*?^ {12}fi\n/m.exec(workflow)?.[0];
    const dir = mkdtempSync(path.join(tmpdir(), "moz-deploy-roles-"));
    mkdirSync(path.join(dir, "infra", "compose"), { recursive: true });
    writeFileSync(path.join(dir, "infra", "compose", "staging.yml"), compose);
    const r = spawnSync(
      findBash(),
      ["-c", `set -euo pipefail\n${block ?? "exit 9"}\necho "$roles"`],
      {
        cwd: dir,
        encoding: "utf8",
        env: { ...process.env, TUNNEL_TOKEN: token },
      },
    );
    rmSync(dir, { recursive: true, force: true });
    return { status: r.status, out: r.stdout.trim() };
  };

  it("[P5-12] deploy.yml sends the token first, only for a commit with a Tunnel; without it nothing is sent (R11, R12)", () => {
    const now = readFileSync(path.join(root, "infra", "compose", "staging.yml"), "utf8");
    expect(staging(now, "x")).toEqual({ status: 0, out: "cloudflared web worker caddy" });
    const missing = staging(now, "");
    expect(missing.status).toBe(1);
    expect(missing.out).toContain("::error::staging's CLOUDFLARE_TUNNEL_TOKEN is not set");
    // An older commit, deployed by hand: no Tunnel, no token asked for.
    const before = now.replace("\n  cloudflared:\n", "\n  other:\n");
    expect(before).not.toBe(now);
    expect(staging(before, "")).toEqual({ status: 0, out: "web worker caddy" });
  });

  it("[P5-12] deploy.yml: a staging that answers plain http without a redirect fails the smoke (R14, release 2)", () => {
    const workflow = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    const block = /^ {10}redirect=\$\(curl [\s\S]*?^ {10}esac\n/m.exec(workflow)?.[0] ?? "exit 9";
    const smoke = (answer: string): { status: number | null; out: string } => {
      const script = `set -euo pipefail\nhost=s.example\ncurl() { printf '%s' "$ANSWER"; }\n${block}`;
      const env = { ...process.env, ANSWER: answer };
      const r = spawnSync(findBash(), ["-c", script], { encoding: "utf8", env });
      return { status: r.status, out: r.stdout };
    };
    for (const code of ["301", "308"])
      expect(smoke(`${code} https://s.example/`).status, code).toBe(0);
    for (const answer of ["200 ", "302 https://s.example/", "301 https://evil.example/", "000 "]) {
      const r = smoke(answer);
      expect(r.status, answer).toBe(1);
      expect(r.out).toContain("::error::http://s.example/");
    }
  });

  it("[P5-14] deploy.yml: staging is checked without a login, its front page open and noindex (W6 24, 442)", () => {
    const text = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    // Staging has no basic auth (T-23): no password is sent, so no file on the runner holds one.
    expect(text).not.toMatch(/netrc|BASIC_AUTH_PASSWORD/);
    type Step = { name?: string; if?: string; run?: string };
    const { jobs } = parse(text) as { jobs: Record<string, { steps?: Step[] }> };
    const steps = Object.values(jobs).flatMap((job) => job.steps ?? []);
    const step = steps.find((s) => s.name?.startsWith("staging checks without a login"));
    expect(step?.if).toBe("needs.resolve.outputs.env == 'staging'");
    // The whole step, with a curl that answers every address as staging does; only the front page varies.
    const curl = String.raw`curl() {
      case "$*" in
        *two-factor/enable*) printf 'HTTP/2 401 \r\n' ;;
        *api/health/live*) printf 'HTTP/2 200 \r\nx-request-id: made-by-caddy\r\n' ;;
        */u | */u/*) printf 404 ;;
        *"https://staging.mozrewards.com/") printf '%b' "$FRONT" ;;
        *) return 9 ;;
      esac
    }`;
    const check = (front: string[]): { status: number | null; out: string } => {
      const env = { ...process.env, FRONT: front.map((l) => `${l}\\r\\n`).join("") };
      const script = `${curl}\n${step?.run ?? "exit 9"}`;
      const r = spawnSync(findBash(), ["-c", script], { cwd: root, encoding: "utf8", env });
      return { status: r.status, out: r.stdout + r.stderr };
    };
    const open = check(["HTTP/2 200 ", "x-robots-tag: noindex, nofollow"]);
    expect(open.status, open.out).toBe(0);
    for (const front of [
      ["HTTP/2 401 ", "www-authenticate: Basic", "x-robots-tag: noindex, nofollow"],
      ["HTTP/2 503 ", "x-robots-tag: noindex, nofollow"],
      ["HTTP/2 200 "],
      ["HTTP/2 200 ", "x-robots-tag: nofollow"],
    ]) {
      const r = check(front);
      expect(r.status, front.join(" ")).toBe(1);
      expect(r.out).toContain("::error::DR-02: ");
    }
  });

  it("[P5-12] deploy.yml: the redirect check comes after the direct-IP probes and retries a network error (release 2)", () => {
    const text = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    type Step = { name?: string; if?: string; run?: string };
    const { jobs } = parse(text) as { jobs: Record<string, { steps?: Step[] }> };
    const steps = Object.values(jobs).flatMap((job) => job.steps ?? []);
    const probe = steps.findIndex((s) => s.name?.startsWith("direct-IP probes must time out"));
    const checks = steps.flatMap((s, i) => (s.run?.includes("redirect=$(curl ") ? [i] : []));
    expect(probe).toBeGreaterThan(-1);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toBeGreaterThan(probe);
    const step = steps[checks[0] ?? -1];
    expect(step?.if).toBe("needs.resolve.outputs.env == 'staging'");
    expect(step?.run).toMatch(/redirect=\$\(curl [^\n]*--retry 3 --retry-all-errors /);
  });

  it("[P5-14] deploy.yml: a CI re-run of an older commit never puts staging back (W6 39)", () => {
    const text = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    type Step = { id?: string; run?: string };
    const { jobs } = parse(text) as { jobs: Record<string, { if?: string; steps?: Step[] }> };
    const run = jobs["resolve"]?.steps?.find((s) => s.id === "r")?.run ?? "exit 9";
    const dir = mkdtempSync(path.join(tmpdir(), "moz-deploy-older-"));
    try {
      const git = (...args: string[]): string => {
        const who = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
        const r = spawnSync("git", [...who, ...args], { cwd: dir, encoding: "utf8" });
        expect(r.status, r.stderr).toBe(0);
        return r.stdout.trim();
      };
      git("init", "-q");
      const [older, newer] = ["older", "newer"].map((name) => {
        git("commit", "-q", "--allow-empty", "--no-verify", "-m", name);
        return git("rev-parse", "HEAD");
      }) as [string, string];
      git("update-ref", "refs/remotes/origin/main", newer);
      // Built on `older` too, but not on main (a run GitHub lists under main by mistake, a rewritten branch).
      git("checkout", "-q", "--detach", older);
      git("commit", "-q", "--allow-empty", "--no-verify", "-m", "elsewhere");
      const elsewhere = git("rev-parse", "HEAD");
      const asked = path.join(dir, "asked");
      let said = "";
      /** The step for a finished CI run of `sha`, while `green` is what the API lists (null: it doesn't answer). */
      const resolve = (sha: string, green: string[] | null, event = "workflow_run") => {
        const output = path.join(dir, "output");
        writeFileSync(output, "");
        const gh = `gh() { printf '%s\\n' "$*" >> "$ASKED"; case "$*" in *head_sha=*) echo 1 ;; *) ${green ? 'printf "%s\\n" $GREEN' : "return 1"} ;; esac; }`;
        const env = {
          ...process.env,
          ...{ EVENT: event, RUN_SHA: sha, IN_SHA: sha, IN_ENV: "staging", IN_ACTION: "deploy" },
          ...{ REPO: "o/r", GITHUB_OUTPUT: output, GREEN: (green ?? []).join(" ") },
          ASKED: asked,
        };
        const r = spawnSync(findBash(), ["-c", `${gh}\n${run}`], {
          cwd: dir,
          encoding: "utf8",
          env,
        });
        expect(r.status, r.stdout + r.stderr).toBe(0);
        said = r.stdout;
        return /^action=(.*)$/m.exec(readFileSync(output, "utf8"))?.[1];
      };
      expect(resolve(older, [newer, older])).toBe("skip");
      expect(said).toContain(`${newer} is green`);
      expect(said).toContain("if its Deploy failed, re-run that one");
      // KI-138: GitHub's `status=` index leaves finished green runs out for a while; the conclusion is read here.
      const query = readFileSync(asked, "utf8");
      expect(query).toContain("per_page=100");
      expect(query).not.toContain("status=");
      expect(query).toContain('select(.conclusion == "success")');
      // The newest green one, a newer one that isn't green, a commit this checkout doesn't know, no answer.
      expect(resolve(newer, [newer, older])).toBe("deploy");
      expect(resolve(older, [older])).toBe("deploy");
      expect(resolve(older, ["f".repeat(40), older])).toBe("deploy");
      expect(resolve(older, [elsewhere, older])).toBe("deploy");
      expect(resolve(older, null)).toBe("deploy");
      // An older commit on purpose: the dispatch.
      expect(resolve(older, [newer, older], "workflow_dispatch")).toBe("deploy");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // Neither job runs on "skip".
    expect(jobs["deploy"]?.if).toBe("needs.resolve.outputs.action == 'deploy'");
    expect(jobs["rollback"]?.if).toBe("needs.resolve.outputs.action == 'rollback'");
  });

  it('[P5-14] deploy.yml: "Re-run failed jobs" on an old staging deploy doesn\'t put staging back (547)', () => {
    const text = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    type Step = { name?: string; if?: string; run?: string };
    const { jobs } = parse(text) as {
      jobs: Record<string, { permissions?: object; steps?: Step[] }>;
    };
    // `resolve` isn't run again then, so the deploy job itself looks, before anything else.
    const step = jobs["deploy"]?.steps?.[0];
    expect(step?.if).toBe("github.event_name == 'workflow_run' && github.run_attempt > 1");
    expect(jobs["deploy"]?.permissions).toEqual({ contents: "read", actions: "read" });
    const dir = mkdtempSync(path.join(tmpdir(), "moz-deploy-rerun-"));
    try {
      const asked = path.join(dir, "asked");
      const [older, newer, newest] = ["a", "b", "c"].map((c) => c.repeat(40)) as [
        string,
        string,
        string,
      ];
      /** The step for `older`, while the API lists these commits after it on main and these green ones (null: no answer). */
      const again = (after: string[] | null, green: string[] | null) => {
        const say = (list: string[] | null) =>
          list ? `printf '%s\\n' ${list.join(" ") || "''"}` : "return 1";
        const gh = `gh() { printf '%s\\n' "$*" >> "$ASKED"; case "$*" in *compare/*) ${say(after)} ;; *) ${say(green)} ;; esac; }`;
        const r = spawnSync(findBash(), ["-c", `${gh}\n${step?.run ?? "exit 9"}`], {
          cwd: dir,
          encoding: "utf8",
          env: { ...process.env, SHA: older, REPO: "o/r", ASKED: asked },
        });
        return { status: r.status, out: r.stdout + r.stderr };
      };
      const refused = again([newer, newest], [newest, newer, older]);
      expect(refused.status, refused.out).toBe(1);
      expect(refused.out).toContain(`${newest} is green`);
      expect(refused.out).toContain("nothing was changed");
      const query = readFileSync(asked, "utf8");
      expect(query).toContain(`repos/o/r/compare/${older}...main`);
      expect(query).toContain("--paginate");
      expect(query).not.toContain("status=");
      expect(query).toContain('select(.conclusion == "success")');
      // Still the newest; a newer one that isn't green; a green one that isn't after it on main; no answer.
      for (const [after, green] of [
        [[], [older]],
        [[newer], [older]],
        [[newer], ["f".repeat(40), older]],
        [null, [newer, older]],
        [[newer], null],
      ] as const) {
        const r = again(after && [...after], green && [...green]);
        expect(r.status, r.out).toBe(0);
      }
      expect(again(null, [newer]).out).toContain("::warning::");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("[P5-13] deploy.yml: a commit without a green CI run for its push to main is refused, before anything is built", () => {
    const text = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    type Step = { id?: string; run?: string };
    type Job = { if?: string; needs?: string; steps?: Step[] };
    const { jobs } = parse(text) as { jobs: Record<string, Job> };
    const step = jobs["resolve"]?.steps?.find((s) => s.id === "r")?.run ?? "exit 9";
    type Run = { head_sha: string; event: string; head_branch: string; conclusion: string | null };
    const dir = mkdtempSync(path.join(tmpdir(), "moz-deploy-refuse-"));
    try {
      const git = (...args: string[]): string => {
        const who = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
        const r = spawnSync("git", [...who, ...args], { cwd: dir, encoding: "utf8" });
        expect(r.status, r.stderr).toBe(0);
        return r.stdout.trim();
      };
      const commit = (name: string): string => {
        git("commit", "-q", "--allow-empty", "--no-verify", "-m", name);
        return git("rev-parse", "HEAD");
      };
      git("init", "-q");
      const sha = commit("released");
      git("update-ref", "refs/remotes/origin/main", commit("main's head"));
      const elsewhere = commit("not on main");
      // `gh api … --jq <filter>`: counts the runs that pass the filter's own `select(…)`, so a condition dropped from
      // the workflow lets a refused run through here too. `head_sha=` is GitHub's index, the other call the newest 100.
      writeFileSync(
        path.join(dir, "gh.cjs"),
        `const { byHead, newest } = JSON.parse(process.env.RUNS);
const args = process.argv.slice(2);
if (process.env.API_DOWN) process.exit(1);
const filter = args[args.indexOf("--jq") + 1];
const inner = /^\\[\\.workflow_runs\\[\\] \\| select\\((.*)\\)\\] \\| length$/.exec(filter);
if (!inner) throw new Error("unknown filter: " + filter);
const tests = inner[1].split(" and ").map((c) => {
  const m = /^\\.(\\w+) == "([^"]*)"$/.exec(c);
  if (!m) throw new Error("unknown condition: " + c);
  return m;
});
const runs = args.some((a) => a.includes("head_sha=")) ? byHead : newest;
console.log(runs.filter((r) => tests.every(([, key, value]) => r[key] === value)).length);
`,
      );
      type Case = { byHead?: Run[]; newest?: Run[]; env?: Record<string, string> };
      const dispatch = (commitSha: string, { byHead = [], newest = [], env = {} }: Case = {}) => {
        const output = path.join(dir, "output");
        writeFileSync(output, "");
        const r = spawnSync(findBash(), ["-c", `gh() { node gh.cjs "$@"; }\n${step}`], {
          cwd: dir,
          encoding: "utf8",
          env: {
            ...process.env,
            ...{ EVENT: "workflow_dispatch", RUN_SHA: "", IN_SHA: commitSha, IN_ACTION: "deploy" },
            ...{ IN_ENV: "production", REPO: "o/r", GITHUB_OUTPUT: output },
            RUNS: JSON.stringify({ byHead, newest }),
            ...env,
          },
        });
        return {
          status: r.status,
          said: r.stdout + r.stderr,
          output: readFileSync(output, "utf8"),
        };
      };
      const green: Run = {
        head_sha: sha,
        event: "push",
        head_branch: "main",
        conclusion: "success",
      };
      const refused = (commitSha: string, why: string, c?: Case): void => {
        const r = dispatch(commitSha, c);
        expect(r.status, r.said).toBe(1);
        expect(r.said).toContain(why);
        // No output: the jobs after it get no environment, commit or action.
        expect(r.output).toBe("");
      };

      // Accepted: its own green run, by GitHub's index or (KI-138) only in the newest list.
      for (const c of [{ byHead: [green] }, { newest: [green] }]) {
        const r = dispatch(sha, c);
        expect(r.status, r.said).toBe(0);
        expect(r.output).toContain(`env=production\nsha=${sha}\naction=deploy`);
      }

      const noGreen = `${sha} has no successful CI run for its push to main`;
      refused(sha, noGreen);
      for (const run of [
        { ...green, conclusion: null }, // a tag pushed while its CI is still running
        { ...green, conclusion: "failure" },
        { ...green, conclusion: "cancelled" },
        { ...green, head_branch: "wip/task" },
        { ...green, event: "pull_request" },
        { ...green, head_sha: elsewhere },
      ]) {
        refused(sha, noGreen, { byHead: [run], newest: [run] });
      }
      refused(sha, noGreen, {
        byHead: [{ ...green, conclusion: null }],
        env: { IN_ENV: "staging" },
      });
      // GitHub doesn't answer: nothing is proven, so nothing is deployed.
      expect(dispatch(sha, { byHead: [green], env: { API_DOWN: "1" } })).toMatchObject({
        status: 1,
        output: "",
      });
      // Green, but not on main; a tag's name or a short SHA; no commit at all.
      refused(elsewhere, `${elsewhere} is not on main`, {
        byHead: [{ ...green, head_sha: elsewhere }],
      });
      for (const typed of ["v1.2.3", sha.slice(0, 12), sha.toUpperCase().replace(/^\d*/, "A")]) {
        refused(typed, "sha must be 40 lower-case hex characters", { byHead: [green] });
      }
      refused("", "production needs an explicit commit SHA", { byHead: [green] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // The only jobs that reach the server wait for this one; without `always()` and the like a refusal skips them.
    for (const [name, job] of Object.entries(jobs)) {
      if (name === "resolve") continue;
      expect(job.needs, name).toBe("resolve");
      expect(job.if, name).toMatch(/^needs\.resolve\.outputs\.action == '(deploy|rollback)'$/);
    }
  }, 60_000);

  it("[P5-14] deploy.yml: a rollback is checked afterwards (W6 39)", () => {
    const text = readFileSync(path.join(root, ".github", "workflows", "deploy.yml"), "utf8");
    type Step = { name?: string; run?: string; with?: Record<string, string> };
    const { jobs } = parse(text) as {
      jobs: Record<string, { steps?: Step[]; "timeout-minutes"?: number }>;
    };
    const steps = jobs["rollback"]?.steps ?? [];
    expect(steps[0]?.with?.["sparse-checkout"]).toContain("infra/deploy");
    const run = steps.find((s) => s.name?.startsWith("moz-deploy rollback"))?.run ?? "exit 9";
    const dir = mkdtempSync(path.join(tmpdir(), "moz-deploy-rollback-"));
    try {
      mkdirSync(path.join(dir, "infra", "deploy"), { recursive: true });
      const infra = (...p: string[]) => readFileSync(path.join(root, "infra", ...p), "utf8");
      // What the host itself says, and the page itself: a change to either fails here.
      const refusal =
        /die "(synthetic \$env: the maintenance page is on[^"]*)"/.exec(
          infra("host", "moz-deploy"),
        )?.[1] ?? "";
      expect(refusal).not.toBe("");
      const page = infra("caddy", "maintenance", "index.html");
      /** The step, with `ssh` and `curl` answering as given; `calls` is what was asked of the host. */
      const rollback = (
        env: string,
        o: {
          maintenance?: string;
          hostMaintenance?: boolean;
          curl?: string;
          retryAfter?: string;
          page?: string;
          fails?: string;
          code?: number;
        },
      ) => {
        const settings = `APP_HOST=s.example\nMAINTENANCE=${o.maintenance ?? "off"}\n`;
        writeFileSync(path.join(dir, "infra", "deploy", `${env}.env`), settings);
        const fakes = [
          'ssh() { cat >/dev/null; echo "host: ${!#}"; [ "${!#}" != "$FAILS" ] || return "$CODE"',
          '  case "${!#}" in synthetic*) [ "$HOST_MAINTENANCE" != on ] || { echo "$REFUSAL" >&2; return 1; } ;; esac; }',
          'curl() { while [ $# -gt 0 ]; do [ "$1" != -o ] || printf \'%s\' "$PAGE" > "$2"; shift; done',
          '  printf \'HTTP/2 %s\\r\\nretry-after: %s\\r\\n\\r\\n\' "$CURL" "$RETRY_AFTER"; }',
          "sleep() { :; }",
        ].join("\n");
        const vars = {
          ...{ ENV: env, RUNNER_TEMP: dir, GITHUB_WORKSPACE: dir, VPS_HOST: "h.example" },
          ...{ DEPLOY_SSH_KEY: "k", CURL: o.curl ?? "200", FAILS: o.fails ?? "" },
          CODE: String(o.code ?? 1),
          HOST_MAINTENANCE: o.hostMaintenance ? "on" : "off",
          REFUSAL: `moz-deploy: ${refusal.replace("$env", env)}`,
          PAGE: o.page ?? "",
          RETRY_AFTER: o.retryAfter ?? "3600",
        };
        const r = spawnSync(findBash(), ["-c", `${fakes}\n${run}`], {
          cwd: dir,
          encoding: "utf8",
          env: { ...process.env, ...vars },
        });
        const calls = [...r.stdout.matchAll(/^host: (.*)$/gm)].map((m) => m[1]);
        return { status: r.status, out: r.stdout, calls };
      };
      for (const env of ["staging", "production"]) {
        const ok = rollback(env, {});
        expect(ok.status, ok.out).toBe(0);
        expect(ok.calls).toEqual([`rollback ${env}`, `synthetic ${env}`]);
      }
      // Never ready, or a failed page: red, and it says the rollback itself is done.
      for (const bad of [{ curl: "502" }, { fails: "synthetic staging" }]) {
        const r = rollback("staging", bad);
        expect(r.status).toBe(1);
        expect(r.out).toContain("::error::the rollback is done, but");
      }
      // ssh's own 255 says nothing about the release: the host wasn't reached (KI-252), so nothing was checked.
      const unreached = rollback("staging", { fails: "synthetic staging", code: 255 });
      expect(unreached.status).toBe(1);
      expect(unreached.out).toContain("could not reach the host");
      expect(unreached.out).not.toContain("a synthetic check fails");
      expect(run).toContain("-o ConnectionAttempts=6 ");
      expect(jobs["rollback"]?.["timeout-minutes"]).toBe(30);
      // A rollback that failed is not smoked.
      const failed = rollback("staging", { fails: "rollback staging" });
      expect(failed.status).toBe(1);
      expect(failed.calls).toEqual(["rollback staging"]);
      expect(failed.out).not.toContain("the rollback is done");
      // The connection lost during the rollback: it may have worked, so nobody is sent into a second one.
      const lost = rollback("staging", { fails: "rollback staging", code: 255 });
      expect(lost.status).toBe(1);
      expect(lost.calls).toEqual(["rollback staging"]);
      expect(lost.out).toContain("the rollback may have worked");
      expect(lost.out).toContain("moz-deploy status staging");
      expect(run).toContain("-o ServerAliveInterval=30 ");
      // Before launch production shows the maintenance page (503); the host says so and runs no synthetic check.
      const closed = { hostMaintenance: true, curl: "503", page };
      const before = rollback("production", { ...closed, maintenance: "on" });
      expect(before.status, before.out).toBe(0);
      expect(before.calls).toEqual(["rollback production", "synthetic production"]);
      expect(before.out).toContain("both web replicas answered ready on the host");
      // 548: main's production.env may be ahead of the host; the host's answer counts.
      const notYetOpened = rollback("production", { ...closed, maintenance: "off" });
      expect(notYetOpened.status, notYetOpened.out).toBe(0);
      const notYetClosed = rollback("production", { maintenance: "on" });
      expect(notYetClosed.status, notYetClosed.out).toBe(0);
      // 549: another 503 is not the maintenance page; nor do the page and the host contradict each other.
      const neither = "answers 503: not ready, and not the maintenance page";
      for (const [bad, said] of [
        [{ ...closed, page: "<h1>503 Service Unavailable</h1>" }, neither],
        [{ ...closed, retryAfter: "120" }, neither],
        [{ ...closed, curl: "200" }, "the host has the maintenance page on, yet"],
        [
          { ...closed, hostMaintenance: false },
          "shows the maintenance page, yet the host has it off",
        ],
      ] as const) {
        const r = rollback("production", bad);
        expect(r.status, r.out).toBe(1);
        expect(r.out).toMatch(/::error::the rollback is done, but .*/);
        expect(r.out).toContain(said);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);

  it("the committed settings files hold no secret key", async () => {
    const { readFileSync } = await import("node:fs");
    const secretNames = new Set(ALL_SECRET_KEYS);
    for (const env of ["staging", "production"]) {
      const cfg = parseConfig(readFileSync(`infra/deploy/${env}.env`, "utf8"));
      for (const key of cfg.keys()) expect(secretNames.has(key), `${env}: ${key}`).toBe(false);
      expect(() => {
        for (const role of ROLES[env as "staging" | "production"])
          buildEnv(env, role, cfg, fullSecrets());
      }).not.toThrow();
    }
  });
});
