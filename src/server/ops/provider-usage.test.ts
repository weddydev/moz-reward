import { describe, expect, it, vi } from "vitest";
import {
  fetchR2Usage,
  fetchUptimeMonitors,
  parseR2Usage,
  parseUptimeMonitors,
  r2AccountId,
  r2ActionClass,
  utcMonthStart,
} from "./provider-usage";

const ACCOUNT = "0123456789abcdef0123456789abcdef";
/** The request body the code sent (always a string here: JSON or a form). */
const bodyOf = (init: RequestInit): string => (typeof init.body === "string" ? init.body : "");
const NOW = new Date("2026-12-16T11:17:00Z");

const r2Reply = (over: Record<string, unknown> = {}): unknown => ({
  data: {
    viewer: {
      accounts: [
        {
          storage: [
            // Two samples of one bucket in the last day: the larger counts, once.
            {
              max: { payloadSize: 1_000, metadataSize: 10 },
              dimensions: { bucketName: "uploads" },
            },
            {
              max: { payloadSize: 1_500, metadataSize: 20 },
              dimensions: { bucketName: "uploads" },
            },
            { max: { payloadSize: 3_000, metadataSize: 0 }, dimensions: { bucketName: "backups" } },
          ],
          operations: [
            { sum: { requests: 100 }, dimensions: { actionType: "PutObject" } },
            { sum: { requests: 5 }, dimensions: { actionType: "ListObjects" } },
            { sum: { requests: 900 }, dimensions: { actionType: "GetObject" } },
            { sum: { requests: 40 }, dimensions: { actionType: "HeadObject" } },
            { sum: { requests: 70 }, dimensions: { actionType: "DeleteObject" } },
            { sum: { requests: 2 }, dimensions: { actionType: "SomeNewAction" } },
          ],
        },
      ],
    },
  },
  errors: null,
  ...over,
});

describe("[P5-12] provider usage: R2 (Cloudflare GraphQL) and UptimeRobot", () => {
  it("R2 actions fall into Cloudflare's classes; deletes are free; an unknown action counts as Class A", () => {
    expect(r2ActionClass("PutObject")).toBe("A");
    expect(r2ActionClass("ListObjects")).toBe("A");
    expect(r2ActionClass("CompleteMultipartUpload")).toBe("A");
    expect(r2ActionClass("GetObject")).toBe("B");
    expect(r2ActionClass("HeadObject")).toBe("B");
    expect(r2ActionClass("DeleteObject")).toBe("free");
    expect(r2ActionClass("AbortMultipartUpload")).toBe("free");
    expect(r2ActionClass("SomeNewAction")).toBe("A");
  });

  it("sums the account's buckets (each at its largest sample) and this month's operations per class", () => {
    expect(parseR2Usage(r2Reply())).toEqual({
      storageBytes: 1_520 + 3_000,
      classA: 100 + 5 + 2,
      classB: 900 + 40,
    });
  });

  it("an empty account reads as zero; a GraphQL error or a reply without the account throws", () => {
    expect(
      parseR2Usage({ data: { viewer: { accounts: [{ storage: [], operations: [] }] } } }),
    ).toEqual({ storageBytes: 0, classA: 0, classB: 0 });
    expect(() => parseR2Usage(r2Reply({ errors: [{ message: "not authorized" }] }))).toThrow(
      "Cloudflare GraphQL: not authorized",
    );
    expect(() => parseR2Usage({ data: { viewer: { accounts: [] } } })).toThrow("no account");
    expect(() => parseR2Usage("<html>")).toThrow("no account");
  });

  it("negative or non-numeric values in the reply count as 0, never as a negative total", () => {
    const reply = {
      data: {
        viewer: {
          accounts: [
            {
              storage: [
                { max: { payloadSize: -5, metadataSize: "x" }, dimensions: { bucketName: "a" } },
              ],
              operations: [
                { sum: { requests: Number.NaN }, dimensions: { actionType: "PutObject" } },
              ],
            },
          ],
        },
      },
    };
    expect(parseR2Usage(reply)).toEqual({ storageBytes: 0, classA: 0, classB: 0 });
  });

  it("the account id comes out of an R2 S3 endpoint (EU too); MinIO or anything else gives none", () => {
    expect(r2AccountId(`https://${ACCOUNT}.r2.cloudflarestorage.com`)).toBe(ACCOUNT);
    expect(r2AccountId(`https://${ACCOUNT}.eu.r2.cloudflarestorage.com/`)).toBe(ACCOUNT);
    expect(r2AccountId("http://localhost:9000")).toBeNull();
    expect(r2AccountId(`https://${ACCOUNT}.r2.cloudflarestorage.com.evil.example`)).toBeNull();
    expect(r2AccountId(undefined)).toBeNull();
  });

  it("operations are counted from 00:00 UTC on the 1st", () => {
    expect(utcMonthStart(NOW).toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(utcMonthStart(new Date("2027-01-01T00:00:00Z")).toISOString()).toBe(
      "2027-01-01T00:00:00.000Z",
    );
  });

  it("asks Cloudflare with the token in the header only, for this account, month and last day", async () => {
    const fake = vi.fn(async () => Response.json(r2Reply()));
    const usage = await fetchR2Usage({
      accountId: ACCOUNT,
      token: "cf-secret",
      now: NOW,
      fetch: fake,
    });
    expect(usage.classB).toBe(940);
    const [url, init] = fake.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.cloudflare.com/client/v4/graphql");
    expect(url).not.toContain("cf-secret");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer cf-secret");
    const body = JSON.parse(bodyOf(init)) as { variables: Record<string, string> };
    expect(body.variables).toEqual({
      accountTag: ACCOUNT,
      monthStart: "2026-12-01T00:00:00.000Z",
      dayStart: "2026-12-15T11:17:00.000Z",
      now: "2026-12-16T11:17:00.000Z",
    });
    expect(bodyOf(init)).not.toContain("cf-secret");
  });

  it("a non-2xx answer from Cloudflare throws with the status", async () => {
    const fake = vi.fn(async () => new Response("no", { status: 403 }));
    await expect(
      fetchR2Usage({ accountId: ACCOUNT, token: "t", now: NOW, fetch: fake }),
    ).rejects.toThrow("Cloudflare GraphQL responded 403");
  });

  it("UptimeRobot: the monitor total from the reply; a failed or malformed reply throws", () => {
    expect(parseUptimeMonitors({ stat: "ok", pagination: { offset: 0, limit: 1, total: 7 } })).toBe(
      7,
    );
    expect(() =>
      parseUptimeMonitors({
        stat: "fail",
        error: { type: "invalid_parameter", message: "api_key is invalid." },
      }),
    ).toThrow("UptimeRobot: api_key is invalid.");
    expect(() => parseUptimeMonitors({ stat: "ok" })).toThrow("no monitor total");
    expect(() => parseUptimeMonitors({ stat: "ok", pagination: { total: -1 } })).toThrow();
  });

  it("asks UptimeRobot with the key in the form body, never the URL", async () => {
    const fake = vi.fn(async () => Response.json({ stat: "ok", pagination: { total: 4 } }));
    expect(await fetchUptimeMonitors({ apiKey: "ur-secret", fetch: fake })).toBe(4);
    const [url, init] = fake.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.uptimerobot.com/v2/getMonitors");
    expect(url).not.toContain("ur-secret");
    expect(init.method).toBe("POST");
    expect(init.redirect).toBe("error");
    expect(new URLSearchParams(bodyOf(init)).get("api_key")).toBe("ur-secret");
    expect(new URLSearchParams(bodyOf(init)).get("limit")).toBe("1");
  });
});
