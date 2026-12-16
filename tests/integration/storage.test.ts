import { randomUUID } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ensureBucket } from "../support/storage";

describe("[P0-17] object storage (S3 provider against MinIO)", () => {
  beforeAll(async () => {
    await ensureBucket();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("stores, reads back and deletes an object", async () => {
    const { storage } = await import("@/server/integrations/storage");
    const key = `test/${randomUUID()}.txt`;
    await storage.put(key, Buffer.from("hello moz"), "text/plain");
    const got = await storage.get(key);
    expect(got?.contentType).toBe("text/plain");
    expect(got?.body.toString()).toBe("hello moz");

    await storage.delete(key);
    await expect(storage.get(key)).resolves.toBeNull();
  });

  it("returns null for a key that does not exist", async () => {
    const { storage } = await import("@/server/integrations/storage");
    await expect(storage.get(`test/${randomUUID()}-missing`)).resolves.toBeNull();
  });

  it("rejects keys that try to escape their prefix", async () => {
    const { storage } = await import("@/server/integrations/storage");
    await expect(storage.put("../etc/passwd", Buffer.from("x"), "text/plain")).rejects.toThrow(
      /invalid storage key/,
    );
    await expect(storage.put("/abs/key", Buffer.from("x"), "text/plain")).rejects.toThrow(
      /invalid storage key/,
    );
  });

  it("fails closed with a clear error when S3 is not configured", async () => {
    vi.stubEnv("S3_BUCKET", "");
    const { storage } = await import("@/server/integrations/storage");
    await expect(storage.get("anything")).rejects.toThrow(/Storage is not configured/);
  });
});

describe("[P2-05] C-127 private bucket lifecycle (MinIO twin of R2, infra/storage)", () => {
  it("[P5-12] expires raw incoming/ originals and exports/ CSVs (C-117) within 2 days and nothing else; MinIO carries the committed file", async () => {
    const { readFileSync } = await import("node:fs");
    const { GetBucketLifecycleConfigurationCommand, S3Client } = await import("@aws-sdk/client-s3");
    type Rule = {
      ID?: string;
      Status?: string;
      Filter?: { Prefix?: string };
      Expiration?: { Days?: number };
    };
    const committed = JSON.parse(
      readFileSync("infra/storage/private-bucket-lifecycle.json", "utf8"),
    ) as { Rules: Rule[] };
    // The file: two enabled rules, scoped to incoming/ (P2-05, C-127) and exports/ (P5-12, C-117: a backstop to the
    // 24 h export sweep). Receipts, invoices, processed variants and DSAR zips must never expire by lifecycle.
    expect(committed.Rules.map((r) => r.Filter?.Prefix)).toEqual(["incoming/", "exports/"]);
    for (const rule of committed.Rules) {
      expect(rule.Status).toBe("Enabled");
      expect(rule.Expiration?.Days).toBeGreaterThan(0);
      expect(rule.Expiration?.Days).toBeLessThanOrEqual(2);
    }

    // The running MinIO (applied by its healthcheck on `services:up`, locally and on CI) has exactly that rule.
    const endpoint = process.env.S3_ENDPOINT;
    if (!endpoint) throw new Error("S3_ENDPOINT is not set: run `pnpm services:up` (MinIO)");
    const client = new S3Client({
      endpoint,
      region: process.env.S3_REGION ?? "auto",
      forcePathStyle: process.env.S3_FORCE_PATH_STYLE === "true",
      credentials: {
        accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "",
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "",
      },
    });
    try {
      const live = await client.send(
        new GetBucketLifecycleConfigurationCommand({
          Bucket: process.env.S3_PRIVATE_BUCKET_INFRA ?? process.env.S3_PRIVATE_BUCKET,
        }),
      );
      expect(
        (live.Rules ?? []).map((r) => ({
          ID: r.ID,
          Status: r.Status,
          Prefix: r.Filter?.Prefix,
          Days: r.Expiration?.Days,
        })),
      ).toEqual(
        committed.Rules.map((r) => ({
          ID: r.ID,
          Status: "Enabled",
          Prefix: r.Filter?.Prefix,
          Days: r.Expiration?.Days,
        })),
      );
    } finally {
      client.destroy();
    }
  });
});
