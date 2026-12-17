import { describe, expect, it, vi } from "vitest";
import { bootOrExit, redisPairProblem, vapidKeyProblem, webStorageKeyProblem } from "./boot";

describe("[P0-19] boot fails closed (QA-6: invalid env exits instead of serving 500s)", () => {
  it("logs the reason and exits 1 when a check fails", async () => {
    const exit = vi.fn();
    const error = vi.fn();
    await bootOrExit(
      () => {
        throw new Error(
          "Invalid server environment. Fix these variables:\n  - DATABASE_URL: missing",
        );
      },
      { exit, error },
    );
    expect(exit).toHaveBeenCalledWith(1);
    expect(error).toHaveBeenCalledWith(
      expect.stringMatching(/refusing to start[\s\S]*DATABASE_URL: missing/),
    );
  });

  it("does not exit when every check passes (async checks are awaited)", async () => {
    const exit = vi.fn();
    const check = vi.fn(async () => {});
    await bootOrExit(check, { exit, error: vi.fn() });
    expect(check).toHaveBeenCalledOnce();
    expect(exit).not.toHaveBeenCalled();
  });
});

describe("[P0-18][P0-20] connection budget fits 80% of max_connections (infra/RESOURCES.md)", () => {
  it("production (max 100) and staging (max 80) fit with the per-role pools; staging at the old 60 does not", async () => {
    const { CONNECTION_BUDGET, connectionBudgetProblem } = await import("./boot");
    // (2 web + 1 overlap) × 14 (app 10 + auth 4) + 1 worker × 12 (app 4 + system 8) + 1 synthetic run × 2
    // (auth 1 + system 1, P5-12 KI-272) + reserved.
    expect(connectionBudgetProblem(100, CONNECTION_BUDGET.production)).toBeNull();
    expect(connectionBudgetProblem(80, CONNECTION_BUDGET.staging)).toBeNull();
    expect(connectionBudgetProblem(60, CONNECTION_BUDGET.staging)).toMatch(
      /needs 61 connections but 80% of max_connections \(60\) is 48/,
    );
    expect(CONNECTION_BUDGET.production.synthetic).toBe(1);
    expect(CONNECTION_BUDGET.staging.synthetic).toBe(1);
  });
});

describe("[P0-18] redis-queue / redis-cache pair check (AC3)", () => {
  const queue = { runId: "a1", policy: "noeviction" };
  const cache = { runId: "b2", policy: "allkeys-lru" };
  it("accepts two servers with the right policies", () => {
    expect(redisPairProblem(queue, cache)).toBeNull();
  });
  it.each([
    [{ ...cache, runId: "a1" }, queue, /same Redis server/],
    [cache, { ...queue, policy: "allkeys-lru" }, /queue server evicts/],
    [{ ...cache, policy: "noeviction" }, queue, /cache server never evicts/],
    [{ ...cache, runId: "" }, queue, /identity/],
  ])("refuses %o with queue %o", (c, q, problem) => {
    expect(redisPairProblem(q, c)).toMatch(problem);
  });
});

describe("[P5-07] only the worker holds the audit bucket's key pair (H review MED 2)", () => {
  it("the web process refuses either half of the audit key pair; the worker may hold it", () => {
    expect(webStorageKeyProblem("web", { AUDIT_S3_ACCESS_KEY_ID: "a" })).toMatch(
      /audit bucket's key/,
    );
    expect(webStorageKeyProblem("web", { AUDIT_S3_SECRET_ACCESS_KEY: "s" })).toMatch(
      /AUDIT_S3_ACCESS_KEY_ID \/ AUDIT_S3_SECRET_ACCESS_KEY/,
    );
    expect(
      webStorageKeyProblem("worker", {
        AUDIT_S3_ACCESS_KEY_ID: "a",
        AUDIT_S3_SECRET_ACCESS_KEY: "s",
      }),
    ).toBeNull();
  });
});

describe("[P2-05] only the worker holds the public bucket's write key", () => {
  it("the web process refuses the public key and needs the private bucket's own key", () => {
    expect(webStorageKeyProblem("web", { S3_ACCESS_KEY_ID: "k" })).toMatch(
      /public bucket's write key/,
    );
    expect(webStorageKeyProblem("web", { S3_SECRET_ACCESS_KEY: "s" })).toMatch(/public bucket/);
    expect(webStorageKeyProblem("web", { S3_PRIVATE_BUCKET: "p" })).toMatch(
      /S3_PRIVATE_ACCESS_KEY_ID/,
    );
    expect(
      webStorageKeyProblem("web", { S3_PRIVATE_BUCKET: "p", S3_PRIVATE_ACCESS_KEY_ID: "pk" }),
    ).toBeNull();
    expect(webStorageKeyProblem("web", {})).toBeNull();
  });

  it("the worker may hold both", () => {
    expect(
      webStorageKeyProblem("worker", { S3_ACCESS_KEY_ID: "k", S3_PRIVATE_BUCKET: "p" }),
    ).toBeNull();
  });
});

describe("[P3-07] only the worker holds the VAPID signing key", () => {
  const pair = { VAPID_PRIVATE_KEY: "k", VAPID_PUBLIC_KEY: "p", VAPID_SUBJECT: "https://x.test" };
  it("the web process refuses the private key; the public key alone is fine", () => {
    expect(vapidKeyProblem("web", pair)).toMatch(/web process must not hold/);
    expect(vapidKeyProblem("web", { VAPID_PUBLIC_KEY: "p" })).toBeNull();
    expect(vapidKeyProblem("web", {})).toBeNull();
  });

  it("the worker needs the pair and the subject, naming what is missing (names only)", () => {
    expect(vapidKeyProblem("worker", pair)).toBeNull();
    const problem = vapidKeyProblem("worker", { VAPID_PUBLIC_KEY: "p" });
    expect(problem).toMatch(/^VAPID_PRIVATE_KEY, VAPID_SUBJECT not set/);
    expect(problem).not.toContain("p,");
  });
});
