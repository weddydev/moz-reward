import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { generateVapidKeys } from "@/lib/vapid-keys";
import { parseServerEnv, serverEnvSchema } from "./env";

const base = {
  APP_ENV: "local",
  APP_URL: "http://localhost:3000",
  DATABASE_URL: "postgres://u:p@localhost:5432/db",
  DATABASE_URL_AUTH: "postgres://a:p@localhost:5432/db",
  REDIS_URL: "redis://:p@localhost:6379",
  AUTH_SECRET: "x".repeat(32),
  EMAIL_PROVIDER: "smtp",
  EMAIL_FROM: "Moz Rewards <hello@example.co.uk>",
  SMTP_HOST: "localhost",
  DATA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString("base64"),
  BLIND_INDEX_KEY: Buffer.alloc(32, 2).toString("base64"),
  MEMBER_QR_SIGNING_KEY: Buffer.alloc(32, 3).toString("base64"),
};

describe("[P0-02] server env", () => {
  it("accepts a valid local environment", () => {
    expect(parseServerEnv(base).APP_ENV).toBe("local");
  });

  it("names missing variables without printing any values", () => {
    const { AUTH_SECRET: _secret, APP_ENV: _env, ...rest } = base;
    const run = () => parseServerEnv(rest);
    expect(run).toThrow(/- AUTH_SECRET: missing \(required\)/);
    expect(run).toThrow(/- APP_ENV: missing \(required\)/);
    // Present but wrong is reported as invalid, not missing.
    expect(() => parseServerEnv({ ...base, AUTH_SECRET: "short" })).toThrow(
      /- AUTH_SECRET: must be at least 32 characters/,
    );
    try {
      run();
    } catch (e) {
      expect(String(e)).not.toContain("postgres://u:p@");
    }
  });

  it("rejects a malformed URL", () => {
    expect(() => parseServerEnv({ ...base, APP_URL: "not a url" })).toThrow(/APP_URL/);
  });

  it("rejects a malformed or wrong-protocol database/Redis URL at startup, without echoing it", () => {
    const bad = [
      ["DATABASE_URL", "not-a-url"],
      ["DATABASE_URL", "mysql://u:secretpw@localhost/db"],
      ["DATABASE_URL_MIGRATIONS", "http://u:secretpw@localhost/db"],
      ["DATABASE_URL_TEST", "nonsense"],
      ["DATABASE_URL_AUTH", "mysql://u:secretpw@localhost/db"],
      ["DATABASE_URL_WORKER", "nonsense"],
      ["REDIS_URL", "localhost:6379"],
      ["REDIS_URL", "http://:secretpw@localhost:6379"],
      ["REDIS_URL_TEST", "nonsense"],
    ] as const;
    for (const [name, value] of bad) {
      const run = () => parseServerEnv({ ...base, [name]: value });
      expect(run, `${name}=${value}`).toThrow(new RegExp(`- ${name}: `));
      expect(run).not.toThrow(/secretpw/);
    }
  });

  it("accepts postgres:, postgresql:, redis: and rediss: URLs", () => {
    expect(() =>
      parseServerEnv({
        ...base,
        DATABASE_URL: "postgresql://u:p@db.example:5432/db?sslmode=require",
        REDIS_URL: "rediss://default:p@cache.example:6380",
      }),
    ).not.toThrow();
  });

  it("refuses local/test settings on a non-localhost URL (fails closed on a misconfigured deploy)", () => {
    expect(() => parseServerEnv({ ...base, APP_URL: "https://mozrewards.co.uk" })).toThrow(
      /APP_ENV/,
    );
    expect(() =>
      parseServerEnv({ ...base, APP_ENV: "test", APP_URL: "https://staging.mozrewards.co.uk" }),
    ).toThrow(/APP_ENV/);
  });

  const prod = {
    ...base,
    NODE_ENV: "production",
    APP_ENV: "production",
    APP_URL: "https://mozrewards.co.uk",
    EMAIL_PROVIDER: "resend",
    EMAIL_API_KEY: "k",
    EMAIL_FALLBACK_PROVIDER: "brevo",
    EMAIL_FALLBACK_API_KEY: "k2",
    TURNSTILE_SECRET_KEY: "0x4AAAAAAA-test-only-secret",
    TRUSTED_PROXY: "cloudflare",
    REDIS_URL: "rediss://:strong-password@redis.internal:6380",
    REDIS_CACHE_URL: "rediss://:other-password@redis-cache.internal:6380",
    REDIS_KEY_PREFIX: "prod:",
    ALERT_EMAILS: "dev-a@mozrewards.co.uk, dev-b@mozrewards.co.uk",
    SECURITY_CONTACT: "mailto:security@mozrewards.co.uk",
    SECURITY_TXT_EXPIRES: "2027-12-01T00:00:00Z",
  };

  it("[P5-07] SECURITY_CONTACT + SECURITY_TXT_EXPIRES: required in production, checked everywhere (security.txt, LOW-11)", () => {
    const parsed = parseServerEnv(prod);
    expect(parsed.SECURITY_CONTACT).toBe("mailto:security@mozrewards.co.uk");
    expect(parsed.SECURITY_TXT_EXPIRES?.toISOString()).toBe("2027-12-01T00:00:00.000Z");
    const { SECURITY_CONTACT: _c, SECURITY_TXT_EXPIRES: _e, ...without } = prod;
    expect(() => parseServerEnv(without)).toThrow(/SECURITY_CONTACT: required in production/);
    expect(() => parseServerEnv(without)).toThrow(/SECURITY_TXT_EXPIRES: required in production/);
    // Staging and local don't serve security.txt: unset is fine there.
    expect(
      parseServerEnv({
        ...without,
        APP_ENV: "staging",
        APP_URL: "https://staging.mozrewards.co.uk",
      }).SECURITY_CONTACT,
    ).toBeUndefined();
    expect(parseServerEnv(base).SECURITY_TXT_EXPIRES).toBeUndefined();
    for (const bad of [
      "security@mozrewards.co.uk",
      "http://mozrewards.co.uk/security",
      "javascript:alert(1)",
    ]) {
      expect(() => parseServerEnv({ ...prod, SECURITY_CONTACT: bad }), bad).toThrow(
        /SECURITY_CONTACT: must be a mailto: or https: URL/,
      );
    }
    for (const bad of [
      "2027-12-01",
      "1 Dec 2027",
      "2027-12-01T00:00:00+01:00",
      "2027-13-01T00:00:00Z",
    ]) {
      expect(() => parseServerEnv({ ...prod, SECURITY_TXT_EXPIRES: bad }), bad).toThrow(
        /SECURITY_TXT_EXPIRES: must be a UTC time like 2027-12-01T00:00:00Z/,
      );
    }
  });

  it("[P0-13] ALERT_EMAILS: a list of addresses, required on staging/production", () => {
    expect(parseServerEnv(prod).ALERT_EMAILS).toEqual([
      "dev-a@mozrewards.co.uk",
      "dev-b@mozrewards.co.uk",
    ]);
    const { ALERT_EMAILS: _a, ...noAlerts } = prod;
    expect(() => parseServerEnv(noAlerts)).toThrow(/ALERT_EMAILS: required outside local\/test/);
    expect(() => parseServerEnv({ ...prod, ALERT_EMAILS: "dev-a@x.co.uk, not-an-email" })).toThrow(
      /ALERT_EMAILS: every entry must be an email address/,
    );
    expect(parseServerEnv(base).ALERT_EMAILS).toEqual([]);
  });

  it("[P5-12] DATABASE_URL_AUTH may be missing or blank (the worker container has none; boot checks who needs it)", () => {
    const { DATABASE_URL_AUTH: _auth, ...without } = base;
    expect(parseServerEnv(without).DATABASE_URL_AUTH).toBeUndefined();
    expect(parseServerEnv({ ...base, DATABASE_URL_AUTH: "" }).DATABASE_URL_AUTH).toBeUndefined();
  });

  it("[P5-12] staging parses without any setting moz-deploy leaves out of synthetic.env", () => {
    const drops = /^readonly SYNTHETIC_DROPS='(.+)'$/m.exec(
      readFileSync("infra/host/moz-deploy", "utf8"),
    )?.[1];
    const dropped = new RegExp(String(drops));
    const { SECURITY_CONTACT: _c, SECURITY_TXT_EXPIRES: _e, ...rest } = prod;
    const staging = Object.fromEntries(
      Object.entries({
        ...rest,
        APP_ENV: "staging",
        APP_URL: "https://staging.mozrewards.co.uk",
      }).filter(([name]) => !dropped.test(`${name}=`)),
    );
    expect(Object.keys(staging).some((name) => /^(S3_|VAPID_|GOOGLE_)/.test(name))).toBe(false);
    expect(parseServerEnv(staging).APP_ENV).toBe("staging");
  });

  it("[P0-12] C-24 ADMIN_IP_ALLOWLIST: unset = no list; a bad entry fails the boot without echoing it", () => {
    expect(parseServerEnv(base).ADMIN_IP_ALLOWLIST).toBeNull();
    expect(parseServerEnv({ ...base, ADMIN_IP_ALLOWLIST: "" }).ADMIN_IP_ALLOWLIST).toBeNull();
    const list = parseServerEnv({
      ...base,
      ADMIN_IP_ALLOWLIST: "203.0.113.7, 2001:db8::/32",
    }).ADMIN_IP_ALLOWLIST;
    expect(list?.check({ address: "203.0.113.7", family: "ipv4" })).toBe(true);
    expect(list?.check({ address: "203.0.113.8", family: "ipv4" })).toBe(false);
    for (const bad of [" ", ",", "203.0.113.7,office-vpn", "0.0.0.0/0", "::/0"]) {
      const run = () => parseServerEnv({ ...base, ADMIN_IP_ALLOWLIST: bad });
      expect(run, bad).toThrow(/- ADMIN_IP_ALLOWLIST: entry \d+ /);
      try {
        run();
      } catch (e) {
        expect(String(e)).not.toContain("office-vpn");
      }
    }
  });

  it("[P0-12] C-24: a set-but-blank ADMIN_IP_ALLOWLIST fails the boot on staging/production, not locally", () => {
    for (const APP_ENV of ["production", "staging"]) {
      expect(() =>
        parseServerEnv({ ...prod, APP_ENV, TRUSTED_PROXY: "caddy", ADMIN_IP_ALLOWLIST: "" }),
      ).toThrow(/- ADMIN_IP_ALLOWLIST: set but empty/);
      expect(
        parseServerEnv({ ...prod, APP_ENV, TRUSTED_PROXY: "caddy" }).ADMIN_IP_ALLOWLIST,
      ).toBeNull();
    }
    expect(parseServerEnv({ ...base, ADMIN_IP_ALLOWLIST: "" }).ADMIN_IP_ALLOWLIST).toBeNull();
  });

  it('[P2-16] LOAD_SEED_ALLOWED: only "1", and a production boot with it set fails (F1 H)', () => {
    expect(parseServerEnv(base).LOAD_SEED_ALLOWED).toBeUndefined();
    expect(
      parseServerEnv({ ...prod, APP_ENV: "staging", LOAD_SEED_ALLOWED: "1" }).LOAD_SEED_ALLOWED,
    ).toBe("1");
    expect(() => parseServerEnv({ ...prod, LOAD_SEED_ALLOWED: "1" })).toThrow(/LOAD_SEED_ALLOWED/);
    expect(() => parseServerEnv({ ...base, LOAD_SEED_ALLOWED: "yes" })).toThrow(
      /LOAD_SEED_ALLOWED/,
    );
  });

  it('[DI-01] DEMO_MODE: only "1", staging may set it, a production boot with it set fails', () => {
    expect(parseServerEnv(base).DEMO_MODE).toBeUndefined();
    expect(parseServerEnv({ ...prod, APP_ENV: "staging", DEMO_MODE: "1" }).DEMO_MODE).toBe("1");
    expect(() => parseServerEnv({ ...prod, DEMO_MODE: "1" })).toThrow(/DEMO_MODE/);
    for (const bad of ["true", "0", "yes", ""]) {
      expect(() => parseServerEnv({ ...base, DEMO_MODE: bad }), bad).toThrow(/DEMO_MODE/);
    }
  });

  it("[IC-1] SHOP_COUNTRIES: SA, IN, PK in any environment; empty = the UK only; anything else stops the boot by name", () => {
    expect(parseServerEnv(base).SHOP_COUNTRIES).toBeUndefined();
    expect(parseServerEnv({ ...base, SHOP_COUNTRIES: "" }).SHOP_COUNTRIES).toBeUndefined();
    for (const good of ["SA", "SA,PK", "SA,IN,PK", "PK,IN"]) {
      expect(parseServerEnv({ ...base, SHOP_COUNTRIES: good }).SHOP_COUNTRIES).toBe(good);
    }
    for (const APP_ENV of ["staging", "production"]) {
      const e = parseServerEnv({ ...prod, APP_ENV, SHOP_COUNTRIES: "SA,IN,PK" });
      expect(e.SHOP_COUNTRIES).toBe("SA,IN,PK");
    }
    for (const bad of ["GB", "GB,SA", "FR", "sa", "SA,SA", "SA, IN", "SA,", ",", "1"]) {
      expect(() => parseServerEnv({ ...base, SHOP_COUNTRIES: bad }), bad).toThrow(/SHOP_COUNTRIES/);
    }
  });

  it("[DI-06] PLAY_STORE_URL: unset or blank = no Play link; only a Google Play listing is accepted", () => {
    expect(parseServerEnv(base).PLAY_STORE_URL).toBeUndefined();
    expect(parseServerEnv({ ...base, PLAY_STORE_URL: "" }).PLAY_STORE_URL).toBeUndefined();
    const url = "https://play.google.com/store/apps/details?id=uk.mozrewards.app";
    expect(parseServerEnv({ ...prod, PLAY_STORE_URL: url }).PLAY_STORE_URL).toBe(url);
    for (const bad of [
      "http://play.google.com/store/apps/details?id=x",
      "https://evil.example/",
      "play",
    ]) {
      expect(() => parseServerEnv({ ...base, PLAY_STORE_URL: bad }), bad).toThrow(/PLAY_STORE_URL/);
    }
  });

  it("[P4-08] FRAUD_DEVICE_FINGERPRINT: off unless set to on (H1: option b), anything else refused", () => {
    expect(parseServerEnv(base).FRAUD_DEVICE_FINGERPRINT).toBe("off");
    expect(parseServerEnv(prod).FRAUD_DEVICE_FINGERPRINT).toBe("off");
    expect(parseServerEnv({ ...base, FRAUD_DEVICE_FINGERPRINT: "" }).FRAUD_DEVICE_FINGERPRINT).toBe(
      "off",
    );
    expect(
      parseServerEnv({ ...base, FRAUD_DEVICE_FINGERPRINT: "on" }).FRAUD_DEVICE_FINGERPRINT,
    ).toBe("on");
    expect(() => parseServerEnv({ ...base, FRAUD_DEVICE_FINGERPRINT: "yes" })).toThrow(
      /FRAUD_DEVICE_FINGERPRINT/,
    );
  });

  describe("[P2-16] LOAD_TEST_IP / LOAD_TEST_UNTIL (step N, F1 + design check 7 Dec)", () => {
    const IP = "81.2.69.160";
    const staging = { ...prod, APP_ENV: "staging" };
    const inHours = (h: number): string => new Date(Date.now() + h * 3_600_000).toISOString();
    const expectRefused = (source: Record<string, string>, name: RegExp, value?: string) => {
      let message = "";
      try {
        parseServerEnv(source);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message).toMatch(name);
      // Names and rules only, never the value (SECURITY §12).
      if (value) expect(message).not.toContain(value);
    };

    it("[P2-16] a public IPv4 with an UNTIL ≤ 24 h ahead parses on staging; unset by default", () => {
      expect(parseServerEnv(staging).LOAD_TEST_IP).toBeUndefined();
      const until = inHours(6);
      const e = parseServerEnv({ ...staging, LOAD_TEST_IP: IP, LOAD_TEST_UNTIL: until });
      expect(e.LOAD_TEST_IP).toBe(IP);
      expect(e.LOAD_TEST_UNTIL).toBe(Date.parse(until));
    });

    it("[P2-16] production refuses to boot with either; so do local and test (staging-only)", () => {
      for (const APP_ENV of ["production", "local", "test"]) {
        const src = APP_ENV === "production" ? prod : { ...base, APP_ENV };
        expectRefused(
          { ...src, LOAD_TEST_IP: IP, LOAD_TEST_UNTIL: inHours(1) },
          /LOAD_TEST_IP/,
          IP,
        );
        expectRefused(
          { ...src, LOAD_TEST_IP: IP },
          /LOAD_TEST_IP: must not be set outside staging/,
        );
        expectRefused(
          { ...src, LOAD_TEST_UNTIL: inHours(1) },
          /LOAD_TEST_UNTIL: must not be set outside staging/,
        );
      }
    });

    it("[P2-16] one without the other is refused", () => {
      expectRefused({ ...staging, LOAD_TEST_IP: IP }, /LOAD_TEST_IP: .*set together/, IP);
      expectRefused({ ...staging, LOAD_TEST_UNTIL: inHours(1) }, /LOAD_TEST_UNTIL: .*set together/);
    });

    it("[P2-16] malformed and non-public addresses are refused without echoing them (empty is malformed, not unset)", () => {
      for (const bad of [
        "",
        "081.2.69.160",
        `${IP},8.8.8.8`,
        `${IP}/32`,
        `::ffff:${IP}`,
        "2001:4860:4860::8888",
        "10.1.2.3",
        "100.64.0.9",
        "127.0.0.1",
        "172.20.0.4",
        "192.168.1.20",
        "203.0.113.9",
        "255.255.255.255",
      ])
        expectRefused(
          { ...staging, LOAD_TEST_IP: bad, LOAD_TEST_UNTIL: inHours(1) },
          /LOAD_TEST_IP: must be exactly one public IPv4/,
          bad || undefined,
        );
    });

    it("[P2-16] UNTIL without a zone, malformed, or more than 24 h ahead is refused; an expired one is ignored, not refused", () => {
      for (const bad of ["", "2026-12-07T18:00:00", "2026-02-30T10:00:00Z", "soon"])
        expectRefused(
          { ...staging, LOAD_TEST_IP: IP, LOAD_TEST_UNTIL: bad },
          /LOAD_TEST_UNTIL: must be an ISO-8601 time with a zone/,
        );
      expectRefused(
        { ...staging, LOAD_TEST_IP: IP, LOAD_TEST_UNTIL: inHours(25) },
        /LOAD_TEST_UNTIL: must be at most 24 h ahead/,
      );
      const past = inHours(-1);
      expect(
        parseServerEnv({ ...staging, LOAD_TEST_IP: IP, LOAD_TEST_UNTIL: past }).LOAD_TEST_UNTIL,
      ).toBe(Date.parse(past));
    });
  });

  it("[P0-05] refuses TRUSTED_PROXY=none on staging/production (client IPs would all share one bucket)", () => {
    expect(() => parseServerEnv({ ...prod, TRUSTED_PROXY: "none" })).toThrow(/TRUSTED_PROXY/);
    expect(() => parseServerEnv({ ...prod, APP_ENV: "staging", TRUSTED_PROXY: "none" })).toThrow(
      /TRUSTED_PROXY/,
    );
    expect(parseServerEnv({ ...prod, TRUSTED_PROXY: "caddy" }).TRUSTED_PROXY).toBe("caddy");
    expect(parseServerEnv(base).TRUSTED_PROXY).toBe("none");
  });

  it("requires https on staging and production", () => {
    expect(() => parseServerEnv({ ...prod, APP_URL: "http://mozrewards.co.uk" })).toThrow(
      /APP_URL/,
    );
    expect(parseServerEnv(prod).APP_ENV).toBe("production");
  });

  it("refuses staging/production on a development build (NODE_ENV cross-check)", () => {
    expect(() => parseServerEnv({ ...prod, NODE_ENV: "development" })).toThrow(/NODE_ENV/);
    expect(() => parseServerEnv({ ...prod, NODE_ENV: undefined })).toThrow(/NODE_ENV/);
    expect(() =>
      parseServerEnv({
        ...prod,
        APP_ENV: "staging",
        APP_URL: "https://staging.mozrewards.co.uk",
        NODE_ENV: "development",
      }),
    ).toThrow(/NODE_ENV/);
    // A local production build (e.g. E2E against `next start`) stays allowed.
    expect(parseServerEnv({ ...base, NODE_ENV: "production", APP_ENV: "test" }).APP_ENV).toBe(
      "test",
    );
  });

  it("[P0-18] staging/production need a separate redis-cache instance over TLS with a password", () => {
    const { REDIS_CACHE_URL: _c, ...noCache } = prod;
    expect(() => parseServerEnv(noCache)).toThrow(/REDIS_CACHE_URL: required/);
    expect(() => parseServerEnv({ ...prod, REDIS_CACHE_URL: prod.REDIS_URL })).toThrow(
      /REDIS_CACHE_URL: must be a different Redis instance/,
    );
    expect(() =>
      parseServerEnv({ ...prod, REDIS_CACHE_URL: "redis://:p@redis-cache.internal:6379" }),
    ).toThrow(/REDIS_CACHE_URL: must use rediss/);
    expect(parseServerEnv(base).REDIS_CACHE_URL).toBeUndefined(); // local: dev instance on 6380
  });

  it("[P0-19] boot fails when two secrets are equal, naming the variables but not the value", () => {
    const shared = Buffer.alloc(32, 9).toString("base64");
    const run = () =>
      parseServerEnv({ ...base, BLIND_INDEX_KEY: shared, MEMBER_QR_SIGNING_KEY: shared });
    expect(run).toThrow(/MEMBER_QR_SIGNING_KEY: must differ from BLIND_INDEX_KEY/);
    expect(run).not.toThrow(new RegExp(shared.replace(/[+/=]/g, "\\$&")));
    expect(() => parseServerEnv({ ...base, DATA_ENCRYPTION_KEY: base.AUTH_SECRET })).toThrow();
  });

  it("[P5-07] staging/production: provider secrets differ from each other and from every generated secret, by name", () => {
    const provider = {
      ...prod,
      GOOGLE_CLIENT_SECRET: "google-client-secret-value",
      S3_SECRET_ACCESS_KEY: "uploads-bucket-secret-value",
      S3_PRIVATE_SECRET_ACCESS_KEY: "private-bucket-secret-value",
    };
    expect(() => parseServerEnv(provider)).not.toThrow();
    const pairs = [
      ["S3_PRIVATE_SECRET_ACCESS_KEY", "S3_SECRET_ACCESS_KEY", provider.S3_SECRET_ACCESS_KEY],
      ["EMAIL_FALLBACK_API_KEY", "EMAIL_API_KEY", provider.EMAIL_API_KEY],
      ["TURNSTILE_SECRET_KEY", "AUTH_SECRET", provider.AUTH_SECRET],
      ["S3_SECRET_ACCESS_KEY", "GOOGLE_CLIENT_SECRET", provider.GOOGLE_CLIENT_SECRET],
      ["EMAIL_API_KEY", "BLIND_INDEX_KEY", provider.BLIND_INDEX_KEY],
    ] as const;
    for (const [name, other, value] of pairs) {
      const run = () => parseServerEnv({ ...provider, [name]: value });
      expect(run, `${name} = ${other}`).toThrow(
        new RegExp(`(${name}: must differ from ${other})|(${other}: must differ from ${name})`),
      );
      try {
        run();
      } catch (e) {
        expect(String(e), name).not.toContain(value);
      }
    }
    // Locally the MinIO pair may share the root password (developers' own containers): not refused.
    expect(() =>
      parseServerEnv({
        ...base,
        S3_SECRET_ACCESS_KEY: "moz-minio-local",
        S3_PRIVATE_SECRET_ACCESS_KEY: "moz-minio-local",
      }),
    ).not.toThrow();
  });

  it("[P1-04] data key: old keys (base64 list) parse, differ from every secret and never echo", () => {
    const old = Buffer.alloc(32, 5).toString("base64");
    const old2 = Buffer.alloc(32, 6).toString("base64");
    const ok = { ...prod, DATA_ENCRYPTION_OLD_KEYS: `${old}, ${old2}` };
    expect(parseServerEnv(ok).DATA_ENCRYPTION_OLD_KEYS).toBe(`${old}, ${old2}`);
    expect(parseServerEnv(prod).DATA_ENCRYPTION_OLD_KEYS).toBeUndefined();
    const reused = { ...prod, DATA_ENCRYPTION_OLD_KEYS: base.BLIND_INDEX_KEY };
    expect(() => parseServerEnv(reused)).toThrow(
      /must differ from DATA_ENCRYPTION_OLD_KEYS|BLIND_INDEX_KEY: must differ/,
    );
    const bad = [`k1:${old}`, "k1", prod.DATA_ENCRYPTION_KEY, `${old},${old}`, "c2hvcnQ="];
    for (const value of bad) {
      const run = () => parseServerEnv({ ...prod, DATA_ENCRYPTION_OLD_KEYS: value });
      expect(run, value).toThrow(/DATA_ENCRYPTION_OLD_KEYS/);
      try {
        run();
      } catch (e) {
        expect(String(e)).not.toContain(old);
        expect(String(e)).not.toContain(prod.DATA_ENCRYPTION_KEY);
      }
    }
  });

  it("[P0-19] staging/production require a Turnstile secret and refuse SMTP for sign-in mail", () => {
    const { TURNSTILE_SECRET_KEY: _t, ...noTurnstile } = prod;
    expect(() => parseServerEnv(noTurnstile)).toThrow(/TURNSTILE_SECRET_KEY: required/);
    expect(() =>
      parseServerEnv({ ...prod, EMAIL_FALLBACK_PROVIDER: "smtp", SMTP_HOST: "smtp.example" }),
    ).toThrow(/EMAIL_FALLBACK_PROVIDER: smtp is for local\/test only/);
    expect(() =>
      parseServerEnv({ ...prod, EMAIL_PROVIDER: "smtp", SMTP_HOST: "smtp.example" }),
    ).toThrow(/EMAIL_PROVIDER: smtp is for local\/test only/);
    // Local keeps Mailpit over plain SMTP, without Turnstile.
    expect(parseServerEnv(base).EMAIL_PROVIDER).toBe("smtp");
  });

  it("[P0-19] requires a different, configured fallback email provider on staging/production", () => {
    const { EMAIL_FALLBACK_PROVIDER: _p, EMAIL_FALLBACK_API_KEY: _k, ...noFallback } = prod;
    expect(() => parseServerEnv(noFallback)).toThrow(/EMAIL_FALLBACK_PROVIDER: required/);
    expect(() => parseServerEnv({ ...prod, EMAIL_FALLBACK_PROVIDER: "resend" })).toThrow(
      /EMAIL_FALLBACK_PROVIDER: must differ/,
    );
    expect(() => parseServerEnv({ ...prod, EMAIL_FALLBACK_API_KEY: "" })).toThrow(
      /EMAIL_FALLBACK_API_KEY/,
    );
    expect(parseServerEnv(prod).EMAIL_FALLBACK_PROVIDER).toBe("brevo");
    // Local/test may run without one (Mailpit only).
    expect(parseServerEnv(base).EMAIL_FALLBACK_PROVIDER).toBeUndefined();
  });

  it("[P5-12] Mailjet as the fallback needs its key and secret together (H-153)", () => {
    const mailjet = { ...prod, EMAIL_FALLBACK_PROVIDER: "mailjet" };
    const withKey = (key: string) => () =>
      parseServerEnv({ ...mailjet, EMAIL_FALLBACK_API_KEY: key });
    expect(withKey("key:secret")().EMAIL_FALLBACK_PROVIDER).toBe("mailjet");
    expect(withKey("")).toThrow(/EMAIL_FALLBACK_API_KEY: required/);
    for (const half of ["onlykey", "onlykey:", "a:b:c", "a: b"])
      expect(withKey(half), half).toThrow(/EMAIL_FALLBACK_API_KEY: Mailjet's is/);
  });

  it("requires provider credentials for the chosen email provider", () => {
    expect(() => parseServerEnv({ ...base, SMTP_HOST: undefined })).toThrow(/SMTP_HOST/);
    expect(() => parseServerEnv({ ...base, EMAIL_PROVIDER: "resend" })).toThrow(/EMAIL_API_KEY/);
  });

  it("names an invalid enum value and a too-short secret without echoing either value", () => {
    const run = (): unknown =>
      parseServerEnv({
        ...base,
        APP_ENV: "prodution-typo-value",
        AUTH_SECRET: "short-secret-value",
      });
    expect(run).toThrow(/APP_ENV/);
    expect(run).toThrow(/AUTH_SECRET/);
    expect(run).not.toThrow(/prodution-typo-value|short-secret-value/);
  });

  it("[P0-13] a set SENTRY_DSN must be a DSN, or the boot fails without echoing it (H-48: staging held a command)", () => {
    const dsn = "https://abc123def456@o4500000.ingest.de.sentry.io/4500001";
    expect(parseServerEnv({ ...base, SENTRY_DSN: dsn }).SENTRY_DSN).toBe(dsn);
    expect(parseServerEnv({ ...base, SENTRY_DSN: "" }).SENTRY_DSN).toBeUndefined();
    for (const bad of [
      "gh secret list",
      "https://o4500000.ingest.de.sentry.io/4500001", // no public key
      "https://abc@o4500000.ingest.de.sentry.io/", // no project id
      "https://abc@o4500000.ingest.de.sentry.io/notanid",
      "ftp://abc@o4500000.ingest.de.sentry.io/1",
    ]) {
      let message = "";
      try {
        parseServerEnv({ ...base, SENTRY_DSN: bad });
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/SENTRY_DSN: must be a Sentry DSN/);
      expect(message).not.toContain(bad);
    }
  });

  it("[P3-02b] there is no AI provider key: review help needs none", () => {
    expect(parseServerEnv({ ...base, AI_API_KEY: "a-key" })).not.toHaveProperty("AI_API_KEY");
  });

  it("treats a blank optional variable as unset (copied .env.example lines are empty)", () => {
    expect(parseServerEnv({ ...base, GOOGLE_CLIENT_ID: "" }).GOOGLE_CLIENT_ID).toBeUndefined();
  });

  it("never declares browser variables: NEXT_PUBLIC_* belong to clientEnv in @/lib/env", () => {
    for (const name of Object.keys(serverEnvSchema.shape))
      expect(name).not.toMatch(/^NEXT_PUBLIC_/);
  });

  it("[P0-19] requires each crypto key as base64 of exactly 32 bytes (SEC-L3), never echoing it", () => {
    for (const name of [
      "DATA_ENCRYPTION_KEY",
      "BLIND_INDEX_KEY",
      "MEMBER_QR_SIGNING_KEY",
    ] as const) {
      const { [name]: _key, ...rest } = base;
      expect(() => parseServerEnv(rest)).toThrow(new RegExp(`- ${name}: missing \\(required\\)`));
      const short = Buffer.alloc(16, 9).toString("base64");
      expect(() => parseServerEnv({ ...base, [name]: short })).toThrow(
        new RegExp(`- ${name}: must be base64 of exactly 32 bytes`),
      );
      expect(() => parseServerEnv({ ...base, [name]: "not base64 at all!!" })).toThrow(
        new RegExp(name),
      );
      try {
        parseServerEnv({ ...base, [name]: short });
      } catch (e) {
        expect(String(e)).not.toContain(short);
      }
    }
  });

  it("[P0-19] staging/production need Redis over TLS with a password and a key prefix (SEC-M3)", () => {
    expect(parseServerEnv(prod).REDIS_KEY_PREFIX).toBe("prod:");
    expect(() => parseServerEnv({ ...prod, REDIS_URL: "redis://:pw@redis.internal:6379" })).toThrow(
      /- REDIS_URL: must use rediss:\/\/ \(TLS\) outside local\/test/,
    );
    expect(() => parseServerEnv({ ...prod, REDIS_URL: "rediss://redis.internal:6380" })).toThrow(
      /- REDIS_URL: must include a password outside local\/test/,
    );
    expect(() => parseServerEnv({ ...prod, REDIS_KEY_PREFIX: "" })).toThrow(
      /- REDIS_KEY_PREFIX: required outside local\/test/,
    );
    // Local keeps the plain dev Redis.
    expect(parseServerEnv(base).REDIS_URL).toBe("redis://:p@localhost:6379");
  });
  it("[P2-05] C-128: storage URLs must parse; staging/production need https and a public CDN origin apart from the app", () => {
    for (const [name, value] of [
      ["S3_ENDPOINT", "not a url"],
      ["S3_ENDPOINT", "ftp://u:secretpw@storage.example"],
      ["S3_PUBLIC_BASE_URL", "cdn.mozrewards.co.uk"],
      ["S3_PUBLIC_BASE_URL", "javascript://secretpw"],
    ] as const) {
      const run = () => parseServerEnv({ ...base, [name]: value });
      expect(run, `${name}=${value}`).toThrow(new RegExp(`- ${name}: `));
      expect(run).not.toThrow(/secretpw/);
    }
    // Local MinIO over http stays allowed.
    expect(
      parseServerEnv({
        ...base,
        S3_ENDPOINT: "http://localhost:9000",
        S3_BUCKET: "moz-rewards",
        S3_PUBLIC_BASE_URL: "http://localhost:3000/dev-cdn",
      }).S3_PUBLIC_BASE_URL,
    ).toBe("http://localhost:3000/dev-cdn");

    const storage = {
      S3_ENDPOINT: "https://acct.r2.cloudflarestorage.com",
      S3_BUCKET: "moz-rewards",
      S3_PUBLIC_BASE_URL: "https://cdn.mozrewards.co.uk",
    };
    for (const APP_ENV of ["production", "staging"]) {
      const env = { ...prod, APP_ENV, ...storage };
      expect(parseServerEnv(env).S3_PUBLIC_BASE_URL).toBe("https://cdn.mozrewards.co.uk");
      expect(() => parseServerEnv({ ...env, S3_ENDPOINT: "http://acct.r2.example" })).toThrow(
        /- S3_ENDPOINT: must use https outside local\/test/,
      );
      expect(() =>
        parseServerEnv({ ...env, S3_PUBLIC_BASE_URL: "http://cdn.mozrewards.co.uk" }),
      ).toThrow(/- S3_PUBLIC_BASE_URL: must use https outside local\/test/);
      // SECURITY §8: uploads are served from their own origin, never the app's (a stored file can't act as the app).
      expect(() =>
        parseServerEnv({ ...env, S3_PUBLIC_BASE_URL: "https://mozrewards.co.uk/cdn" }),
      ).toThrow(/- S3_PUBLIC_BASE_URL: must be its own origin/);
      const { S3_PUBLIC_BASE_URL: _cdn, ...noCdn } = env;
      expect(() => parseServerEnv(noCdn)).toThrow(
        /- S3_PUBLIC_BASE_URL: required outside local\/test when S3_BUCKET or S3_PRIVATE_BUCKET is set/,
      );
      // The web process's shape: only the private bucket, but it still renders public image URLs.
      const { S3_BUCKET: _pub, ...webOnly } = noCdn;
      expect(() =>
        parseServerEnv({ ...webOnly, S3_PRIVATE_BUCKET: "moz-rewards-private" }),
      ).toThrow(
        /- S3_PUBLIC_BASE_URL: required outside local\/test when S3_BUCKET or S3_PRIVATE_BUCKET is set/,
      );
      expect(
        parseServerEnv({
          ...webOnly,
          S3_PRIVATE_BUCKET: "moz-rewards-private",
          S3_PUBLIC_BASE_URL: "https://cdn.mozrewards.co.uk",
        }).S3_PUBLIC_BASE_URL,
      ).toBe("https://cdn.mozrewards.co.uk");
    }
    // No uploads bucket yet (staging before H-08b): nothing to serve, so no CDN origin is needed.
    expect(parseServerEnv(prod).S3_PUBLIC_BASE_URL).toBeUndefined();
  });
});

describe("[P3-07] VAPID keys (security design MUST 1)", () => {
  const pair = generateVapidKeys();
  const other = generateVapidKeys();
  const vapid = {
    VAPID_PRIVATE_KEY: pair.privateKey,
    VAPID_PUBLIC_KEY: pair.publicKey,
    VAPID_SUBJECT: "mailto:hello@example.co.uk",
  };
  const deployed = {
    ...base,
    NODE_ENV: "production",
    APP_ENV: "staging",
    APP_URL: "https://staging.mozrewards.com",
    EMAIL_PROVIDER: "resend",
    EMAIL_API_KEY: "k",
    EMAIL_FALLBACK_PROVIDER: "brevo",
    EMAIL_FALLBACK_API_KEY: "k2",
    TURNSTILE_SECRET_KEY: "0x4AAAAAAA-test-only-secret",
    TRUSTED_PROXY: "cloudflare",
    REDIS_URL: "rediss://:strong-password@redis.internal:6380",
    REDIS_CACHE_URL: "rediss://:other-password@redis-cache.internal:6380",
    REDIS_KEY_PREFIX: "stg:",
    ALERT_EMAILS: "dev-a@mozrewards.com",
  };
  const noValues = (run: () => unknown) => {
    try {
      run();
    } catch (e) {
      expect(String(e)).not.toContain(pair.privateKey);
      expect(String(e)).not.toContain(pair.privateKey.slice(0, 12));
    }
  };

  it("accepts a matching pair with a subject, and no keys at all (local without push)", () => {
    expect(parseServerEnv({ ...base, ...vapid }).VAPID_PUBLIC_KEY).toBe(pair.publicKey);
    expect(parseServerEnv(base).VAPID_PRIVATE_KEY).toBeUndefined();
    expect(
      parseServerEnv({ ...deployed, ...vapid, VAPID_SUBJECT: "https://staging.mozrewards.com" })
        .VAPID_SUBJECT,
    ).toBe("https://staging.mozrewards.com");
  });

  it("refuses a malformed key, naming the variable only", () => {
    for (const [name, value] of [
      ["VAPID_PRIVATE_KEY", Buffer.alloc(32, 7).toString("base64")], // base64 with padding, not base64url
      ["VAPID_PRIVATE_KEY", Buffer.alloc(31, 7).toString("base64url")],
      ["VAPID_PRIVATE_KEY", `${pair.privateKey}!`],
      ["VAPID_PUBLIC_KEY", Buffer.alloc(65, 5).toString("base64url")], // no 0x04 prefix
      ["VAPID_PUBLIC_KEY", pair.publicKey.slice(0, 40)],
    ] as const) {
      const run = () => parseServerEnv({ ...base, ...vapid, [name]: value });
      expect(run, name).toThrow(new RegExp(`- ${name}: must be`));
      noValues(run);
    }
    // All-zero scalar: right length, not a P-256 key.
    expect(() =>
      parseServerEnv({
        ...base,
        ...vapid,
        VAPID_PRIVATE_KEY: Buffer.alloc(32).toString("base64url"),
      }),
    ).toThrow(/VAPID_PRIVATE_KEY: is not a valid P-256 private key/);
  });

  it("refuses a mismatched pair, a missing half or subject, and a browser key that differs", () => {
    const mismatched = () =>
      parseServerEnv({ ...base, ...vapid, VAPID_PUBLIC_KEY: other.publicKey });
    expect(mismatched).toThrow(/VAPID_PUBLIC_KEY: does not belong to VAPID_PRIVATE_KEY/);
    noValues(mismatched);
    const { VAPID_PUBLIC_KEY: _p, ...noPublic } = vapid;
    expect(() => parseServerEnv({ ...base, ...noPublic })).toThrow(
      /VAPID_PUBLIC_KEY: required when VAPID_PRIVATE_KEY is set/,
    );
    const { VAPID_SUBJECT: _s, ...noSubject } = vapid;
    expect(() => parseServerEnv({ ...base, ...noSubject })).toThrow(
      /VAPID_SUBJECT: required when VAPID_PRIVATE_KEY is set/,
    );
    expect(() =>
      parseServerEnv({ ...base, ...vapid, NEXT_PUBLIC_VAPID_PUBLIC_KEY: other.publicKey }),
    ).toThrow(/NEXT_PUBLIC_VAPID_PUBLIC_KEY: must equal VAPID_PUBLIC_KEY/);
    expect(
      parseServerEnv({ ...base, ...vapid, NEXT_PUBLIC_VAPID_PUBLIC_KEY: pair.publicKey }).APP_ENV,
    ).toBe("local");
  });

  it("refuses a private key equal to another secret (compared as bytes)", () => {
    const same = Buffer.from(pair.privateKey, "base64url").toString("base64");
    const run = () => parseServerEnv({ ...base, ...vapid, MEMBER_QR_SIGNING_KEY: same });
    expect(run).toThrow(/VAPID_PRIVATE_KEY: must differ from MEMBER_QR_SIGNING_KEY/);
    noValues(run);
  });

  it("subject: mailto: or https: only, and never the example address outside local/test", () => {
    for (const subject of ["http://mozrewards.com", "hello@mozrewards.com", "ftp://x"])
      expect(() => parseServerEnv({ ...base, ...vapid, VAPID_SUBJECT: subject }), subject).toThrow(
        /VAPID_SUBJECT: must be a mailto: or https: URL/,
      );
    expect(() => parseServerEnv({ ...deployed, ...vapid })).toThrow(
      /VAPID_SUBJECT: must be our own contact outside local\/test/,
    );
  });
});

describe("[P5-04] ANDROID_CERT_FINGERPRINTS", () => {
  const print = Array.from({ length: 32 }, () => "AB").join(":");
  it("[P5-04] unset or blank = no app; fingerprints in any letter case; anything else fails the boot", () => {
    expect(parseServerEnv(base).ANDROID_CERT_FINGERPRINTS).toEqual([]);
    expect(
      parseServerEnv({ ...base, ANDROID_CERT_FINGERPRINTS: "" }).ANDROID_CERT_FINGERPRINTS,
    ).toEqual([]);
    expect(
      parseServerEnv({ ...base, ANDROID_CERT_FINGERPRINTS: print.toLowerCase() })
        .ANDROID_CERT_FINGERPRINTS,
    ).toEqual([print]);
    expect(() => parseServerEnv({ ...base, ANDROID_CERT_FINGERPRINTS: `${print},AB:CD` })).toThrow(
      /ANDROID_CERT_FINGERPRINTS: every entry must be a SHA-256 certificate fingerprint/,
    );
  });
});
