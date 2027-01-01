import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { systemScope } from "@/server/authz/scope";
import { testOwnerDb } from "@/server/db/client";
import { env } from "@/server/env";
import { collectHealth } from "@/server/jobs/health-monitor";
import { evaluateHealth } from "@/server/ops/health-rules";
import { checkProviderUsage, PROVIDER_HEARTBEATS } from "@/server/ops/provider-usage";
import { countEmailSent } from "@/server/ops/usage";
import { heartbeats } from "@/server/repos/ops";

vi.mock("@/server/env", { spy: true });

const SCOPE = systemScope("provider usage integration test");
const ACCOUNT = "0123456789abcdef0123456789abcdef";
const NOW = new Date();

const cleanUp = async (): Promise<void> => {
  await testOwnerDb().execute(sql`DELETE FROM job_heartbeats WHERE name LIKE 'provider:%'`);
};

/** Cloudflare and UptimeRobot answers by URL: storage, operations and monitor count as given. */
function fakeProviders(opts: {
  storageBytes?: number;
  classA?: number;
  classB?: number;
  monitors?: number;
  cloudflareStatus?: number;
}): typeof fetch {
  return vi.fn(async (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : input.toString();
    if (url.startsWith("https://api.cloudflare.com/")) {
      if (opts.cloudflareStatus) return new Response("down", { status: opts.cloudflareStatus });
      return Response.json({
        data: {
          viewer: {
            accounts: [
              {
                storage: [
                  {
                    max: { payloadSize: opts.storageBytes ?? 0, metadataSize: 0 },
                    dimensions: { bucketName: "b" },
                  },
                ],
                operations: [
                  { sum: { requests: opts.classA ?? 0 }, dimensions: { actionType: "PutObject" } },
                  { sum: { requests: opts.classB ?? 0 }, dimensions: { actionType: "GetObject" } },
                ],
              },
            ],
          },
        },
      });
    }
    if (url.startsWith("https://api.uptimerobot.com/")) {
      return Response.json({ stat: "ok", pagination: { total: opts.monitors ?? 0 } });
    }
    throw new Error(`unexpected fetch ${url}`);
  });
}

const withTokens = (over: Partial<ReturnType<typeof env>> = {}): void => {
  vi.mocked(env).mockReturnValue({
    ...real,
    CLOUDFLARE_ANALYTICS_TOKEN: "cf-test-token",
    CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
    UPTIMEROBOT_READONLY_KEY: "ur-test-key",
    ...over,
  });
};

let real: ReturnType<typeof env>;

describe("[P5-12] provider-usage sweep → heartbeats → health alerts (criterion 5)", () => {
  beforeAll(async () => {
    real = env();
    await cleanUp();
  });
  afterEach(async () => {
    vi.mocked(env).mockReset();
    await cleanUp();
  });
  afterAll(cleanUp);

  it("without tokens nothing is asked or recorded: both providers are 'not checked'", async () => {
    vi.mocked(env).mockReturnValue({
      ...real,
      CLOUDFLARE_ANALYTICS_TOKEN: undefined,
      UPTIMEROBOT_READONLY_KEY: undefined,
    });
    const fetchSpy = fakeProviders({});
    const run = await checkProviderUsage(SCOPE, { fetch: fetchSpy, now: NOW });
    expect(run).toEqual({ r2Checked: 0, uptimeChecked: 0, notConfigured: 2 });
    expect(fetchSpy).not.toHaveBeenCalled();
    const beats = await heartbeats(SCOPE);
    expect(beats.has(PROVIDER_HEARTBEATS.r2Storage)).toBe(false);
    expect(beats.has(PROVIDER_HEARTBEATS.uptimeMonitors)).toBe(false);
  });

  it("records the readings, and the health monitor alerts on each at exactly 70%", async () => {
    withTokens();
    const run = await checkProviderUsage(SCOPE, {
      now: NOW,
      fetch: fakeProviders({
        storageBytes: 7_000_000_000,
        classA: 700_000,
        classB: 1,
        monitors: 35,
      }),
    });
    expect(run).toEqual({ r2Checked: 1, uptimeChecked: 1, notConfigured: 0 });
    const beats = await heartbeats(SCOPE);
    expect(beats.get(PROVIDER_HEARTBEATS.r2Storage)?.value).toBe(7_000_000_000);
    expect(beats.get(PROVIDER_HEARTBEATS.r2ClassA)?.value).toBe(700_000);
    expect(beats.get(PROVIDER_HEARTBEATS.r2ClassB)?.value).toBe(1);
    expect(beats.get(PROVIDER_HEARTBEATS.uptimeMonitors)?.value).toBe(35);

    const snapshot = await collectHealth({ now: () => new Date() });
    expect(snapshot.providers.r2).toMatchObject({ storageBytes: 7_000_000_000, classA: 700_000 });
    expect(snapshot.providers.uptime.monitors).toBe(35);
    const kinds = evaluateHealth(snapshot, new Date(snapshot.takenAt)).map((a) => a.kind);
    expect(kinds).toEqual(
      expect.arrayContaining(["quota.r2_storage", "quota.r2_ops", "quota.uptime_monitors"]),
    );
  });

  it("[P5-14] Resend's own day, as this server counted it, is in the snapshot with this server's share", async () => {
    const before = (await collectHealth()).emailResend;
    countEmailSent("resend");
    countEmailSent("brevo");
    await vi.waitFor(async () => {
      const { emailResend } = await collectHealth();
      expect(emailResend).toEqual({
        sent: (before.sent ?? 0) + 1,
        cap: env().EMAIL_RESEND_DAILY_CAP,
      });
    });
  });

  it("one below 70% everywhere raises none of the provider alerts", async () => {
    withTokens();
    await checkProviderUsage(SCOPE, {
      now: NOW,
      fetch: fakeProviders({
        storageBytes: 6_999_999_999,
        classA: 699_999,
        classB: 6_999_999,
        monitors: 34,
      }),
    });
    const snapshot = await collectHealth({ now: () => new Date() });
    const kinds = evaluateHealth(snapshot, new Date(snapshot.takenAt)).map((a) => a.kind);
    expect(kinds.filter((k) => k.startsWith("quota.r2") || k === "quota.uptime_monitors")).toEqual(
      [],
    );
  });

  it("a failing provider fails the run (the job retries, then dead-letters) after the other is recorded", async () => {
    withTokens();
    await expect(
      checkProviderUsage(SCOPE, {
        now: NOW,
        fetch: fakeProviders({ monitors: 3, cloudflareStatus: 503 }),
      }),
    ).rejects.toThrow("provider usage not read: r2");
    const beats = await heartbeats(SCOPE);
    expect(beats.get(PROVIDER_HEARTBEATS.uptimeMonitors)?.value).toBe(3);
    expect(beats.has(PROVIDER_HEARTBEATS.r2Storage)).toBe(false);
  });

  it("the account id falls back to the one inside an R2 S3 endpoint; MinIO's endpoint leaves R2 unchecked", async () => {
    withTokens({
      CLOUDFLARE_ACCOUNT_ID: undefined,
      S3_ENDPOINT: `https://${ACCOUNT}.r2.cloudflarestorage.com`,
    });
    const viaEndpoint = await checkProviderUsage(SCOPE, { now: NOW, fetch: fakeProviders({}) });
    expect(viaEndpoint.r2Checked).toBe(1);

    withTokens({ CLOUDFLARE_ACCOUNT_ID: undefined, S3_ENDPOINT: "http://localhost:9000" });
    const minio = await checkProviderUsage(SCOPE, { now: NOW, fetch: fakeProviders({}) });
    expect(minio).toEqual({ r2Checked: 0, uptimeChecked: 1, notConfigured: 1 });
  });
});
