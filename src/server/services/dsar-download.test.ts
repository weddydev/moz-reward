import { beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { env } from "@/server/env";
import { ObjectTooLarge, privateStorage } from "@/server/integrations/storage";
import { DSAR_MAX_BYTES, dsarFileKey } from "@/server/jobs/dsar-export-job";
import { takeDsarDownload } from "@/server/repos/data-requests";
import { audit } from "@/server/services/audit";
import { downloadDsarByLinkRoute } from "./dsar-download";

/** How many reads of one export run at once; the rules of the link itself are in tests/integration/dsar-export.test.ts. */

const counters = vi.hoisted(() => ({ values: new Map<string, number>(), ttls: new Set<number>() }));

vi.mock("@/server/security/rate-limit", async (original) => ({
  ...(await original<object>()),
  limitOrThrow: () => Promise.resolve(),
  // The two scripts of counted-places.ts: take (with a ttl) and give back.
  limiterRedis: () => ({
    eval: (_script: string, _keys: number, key: string, ttl?: number) => {
      const next = Math.max(0, (counters.values.get(key) ?? 0) + (ttl === undefined ? -1 : 1));
      if (ttl !== undefined) counters.ttls.add(ttl);
      counters.values.set(key, next);
      return Promise.resolve(next);
    },
  }),
}));
vi.mock("@/server/repos/_base", async (original) => ({
  ...(await original<object>()),
  transaction: (_scope: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({}),
}));
vi.mock("@/server/repos/data-requests", () => ({ takeDsarDownload: vi.fn() }));
vi.mock("@/server/services/audit", () => ({ audit: vi.fn(() => Promise.resolve()) }));

const userId = newId();
const ask = async (requestId: string): Promise<string> => {
  const origin = new URL(env().APP_URL).origin;
  const res = await downloadDsarByLinkRoute(
    new Request(`${origin}/api/data-export`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin },
      body: new URLSearchParams({ requestId, token: "A".repeat(43) }).toString(),
    }),
  );
  return res.status === 200
    ? "file"
    : (new URL(res.headers.get("location") ?? "").searchParams.get("data") ?? "?");
};
const FILE = { body: Buffer.from("zip"), contentType: "application/zip" };

beforeEach(() => {
  vi.restoreAllMocks();
  counters.values.clear();
  counters.ttls.clear();
  vi.mocked(audit).mockClear();
  vi.mocked(takeDsarDownload).mockImplementation((_scope, id) =>
    Promise.resolve({ userId, fileKey: dsarFileKey({ userId, id }), downloads: 1 }),
  );
});

describe("[P5-14] reads of one data export at once", () => {
  it("[P5-14] two at most; the rest are asked to wait before the store is read, and another export isn't held up", async () => {
    let open = (): void => undefined;
    const held = new Promise<void>((resolve) => {
      open = resolve;
    });
    const get = vi.spyOn(privateStorage, "get").mockImplementation(async () => {
      await held;
      return FILE;
    });
    const [id, other] = [newId(), newId()];
    const all = Array.from({ length: 12 }, () => ask(id));
    await vi.waitFor(() => {
      expect(get.mock.calls.length).toBeGreaterThanOrEqual(2);
    });
    const elsewhere = ask(other);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const reads = get.mock.calls.filter(([key]) => key.includes(id)).length;
    open();
    const answers = await Promise.all(all);
    expect(reads).toBe(2);
    expect(answers.filter((a) => a === "file")).toHaveLength(2);
    expect(answers.filter((a) => a === "limited")).toHaveLength(10);
    expect(await elsewhere).toBe("file");
    expect(audit).toHaveBeenCalledTimes(3);
  });

  it("[P5-14] one after another is never refused, also after reads that failed or found nothing", async () => {
    const id = newId();
    const get = vi.spyOn(privateStorage, "get");
    for (let i = 0; i < 3; i += 1) {
      get.mockRejectedValueOnce(new Error("storage timeout"));
      await expect(ask(id)).rejects.toThrow("storage timeout");
      get.mockResolvedValueOnce(null);
      expect(await ask(id)).toBe("expired");
    }
    get.mockResolvedValue(FILE);
    for (let i = 0; i < 5; i += 1) expect(await ask(id)).toBe("file");
    // A place whose request died with the server frees itself within a minute.
    expect([...counters.ttls]).toEqual([60]);
  });

  it("[P5-14] a refused link takes no place", async () => {
    const id = newId();
    vi.spyOn(privateStorage, "get").mockResolvedValue(FILE);
    vi.mocked(takeDsarDownload).mockResolvedValue(null);
    expect(await ask(id)).toBe("expired");
    expect(counters.values.size).toBe(0);
  });

  it("[P5-14] never reads more than the largest export the job writes; such a file isn't counted", async () => {
    const get = vi.spyOn(privateStorage, "get").mockRejectedValue(new ObjectTooLarge());
    expect(await ask(newId())).toBe("denied");
    expect(get.mock.calls[0]?.[1]).toBe(DSAR_MAX_BYTES);
    expect(audit).not.toHaveBeenCalled();
  });
});
