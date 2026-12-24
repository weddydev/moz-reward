import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createPostcodesIoOutcodeProvider,
  createPostcodesIoProvider,
  fixtureOutcodeProvider,
  lookupPostcode,
  OUTCODE_UNAVAILABLE_FIXTURE,
  lookupPostcodePrivately,
  POSTCODE_BODY_MAX_BYTES,
  POSTCODE_TIMEOUT_MS,
} from "./index";

/** The shared cache, held in memory: what a lookup reads and stores, by key. */
const cache = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/server/cache", () => ({
  cached: async (key: string, _ttlSec: number, loader: () => Promise<unknown>) => {
    if (!cache.has(key)) cache.set(key, await loader());
    return cache.get(key);
  },
}));
afterEach(() => {
  cache.clear();
});

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A valid answer padded far past the cap: its size declared up front, or sent in chunks with no Content-Length. */
function oversized(result: unknown, declared: boolean): { res: Response; sent: () => number } {
  const pad = "x".repeat(4 * POSTCODE_BODY_MAX_BYTES);
  const bytes = new TextEncoder().encode(JSON.stringify({ status: 200, result, pad }));
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= bytes.byteLength) {
        controller.close();
        return;
      }
      const chunk = bytes.slice(sent, sent + 8_192);
      sent += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  const init = declared ? { headers: { "content-length": String(bytes.byteLength) } } : {};
  return { res: new Response(stream, init), sent: () => sent };
}

describe("[P2-05] postcodes.io provider", () => {
  it("returns the postcode's centre and district, asking for the normalised postcode with a 3 s timeout", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      json(200, {
        status: 200,
        result: {
          postcode: "NW1 7JR",
          latitude: 51.5413,
          longitude: -0.1466,
          admin_district: "Camden",
        },
      }),
    );
    const hit = await createPostcodesIoProvider({ fetch }).lookup("NW1 7JR");
    expect(hit).toEqual({ postcode: "NW1 7JR", lat: 51.5413, lng: -0.1466, district: "Camden" });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("https://api.postcodes.io/postcodes/NW1%207JR");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.redirect).toBe("error");
    expect(POSTCODE_TIMEOUT_MS).toBeLessThanOrEqual(3_000);
  });

  it("a 404, or a postcode with no grid reference, is not found (the owner pins it by hand)", async () => {
    const notFound = createPostcodesIoProvider({
      fetch: async () => json(404, { status: 404, error: "Postcode not found" }),
    });
    await expect(notFound.lookup("ZZ9 9ZZ")).resolves.toBeNull();
    const noGrid = createPostcodesIoProvider({
      fetch: async () =>
        json(200, {
          status: 200,
          result: { postcode: "GY1 1AA", latitude: null, longitude: null },
        }),
    });
    await expect(noGrid.lookup("GY1 1AA")).resolves.toBeNull();
  });

  it("throws (unavailable) on a 5xx, a timeout or an unreadable body", async () => {
    await expect(
      createPostcodesIoProvider({ fetch: async () => json(503, {}) }).lookup("NW1 7JR"),
    ).rejects.toThrow(/503/);
    const slow = createPostcodesIoProvider({
      timeoutMs: 20,
      fetch: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted"));
          });
        }),
    });
    await expect(slow.lookup("NW1 7JR")).rejects.toThrow();
    const garbled = createPostcodesIoProvider({
      fetch: async () => new Response("<html>", { status: 200 }),
    });
    await expect(garbled.lookup("NW1 7JR")).rejects.toThrow();
  });

  it.each(["LE1 5WW", "nw17jr", "<b>NW1</b>", "", null, 7])(
    "[P5-14] the postcode is the one asked for, whatever the answer says (%j)",
    async (postcode) => {
      const p = createPostcodesIoProvider({
        fetch: async () =>
          json(200, { result: { postcode, latitude: 51.5, longitude: -0.1, admin_district: "C" } }),
      });
      await expect(p.lookup("NW1 7JR")).resolves.toEqual({
        postcode: "NW1 7JR",
        lat: 51.5,
        lng: -0.1,
        district: "C",
      });
    },
  );

  it("[P5-14] an answer cached before the postcode rule (the provider's text, under the v1 key) isn't read", async () => {
    const centre = { lat: 51.5, lng: -0.1, district: "Camden" };
    cache.set("postcode:v1:NW1 7JR", { postcode: "<b>NW1</b>", ...centre });
    const lookup = vi.fn(async (postcode: string) => ({ postcode, ...centre }));
    for (let i = 0; i < 2; i++)
      await expect(lookupPostcode("nw17jr", { lookup })).resolves.toEqual({
        kind: "found",
        result: { postcode: "NW1 7JR", ...centre },
      });
    expect(lookup).toHaveBeenCalledTimes(1); // the second one came from the new key
  });

  it.each([true, false])(
    "[P5-14] an answer over 64 KB throws and isn't read to the end (Content-Length: %s): the lookup is unavailable",
    async (declared) => {
      const result = { latitude: 51.5, longitude: -0.1, admin_district: "Camden" };
      const big = oversized(result, declared);
      const p = createPostcodesIoProvider({ fetch: async () => big.res });
      await expect(p.lookup("NW1 7JR")).rejects.toThrow();
      expect(big.sent()).toBeLessThan(2 * POSTCODE_BODY_MAX_BYTES);
      const again = createPostcodesIoProvider({
        fetch: async () => oversized(result, declared).res,
      });
      await expect(lookupPostcodePrivately("NW1 7JR", again)).resolves.toEqual({
        kind: "unavailable",
      });
    },
  );

  it("[P5-14] the timeout still covers the body: an answer that stalls half way throws", async () => {
    const p = createPostcodesIoProvider({
      timeoutMs: 20,
      fetch: async (_url, init) =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"result":'));
              init?.signal?.addEventListener("abort", () => {
                controller.error(new Error("aborted"));
              });
            },
          }),
        ),
    });
    await expect(p.lookup("NW1 7JR")).rejects.toThrow("aborted");
  });
});

describe("[P4-01] postcodes.io outcode (postcode district) provider", () => {
  it("returns the district's centre, asking /outcodes/<district> with a 3 s timeout and no redirects", async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      json(200, { status: 200, result: { outcode: "NW1", latitude: 51.5352, longitude: -0.1427 } }),
    );
    await expect(createPostcodesIoOutcodeProvider({ fetch }).lookupOutcode("NW1")).resolves.toEqual(
      { lat: 51.5352, lng: -0.1427 },
    );
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe("https://api.postcodes.io/outcodes/NW1");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.redirect).toBe("error");
  });

  it("a 404 or a district with no grid reference is not found; a 5xx or garbled body throws", async () => {
    const notFound = createPostcodesIoOutcodeProvider({ fetch: async () => json(404, {}) });
    await expect(notFound.lookupOutcode("ZZ9")).resolves.toBeNull();
    const noGrid = createPostcodesIoOutcodeProvider({
      fetch: async () => json(200, { result: { latitude: null, longitude: null } }),
    });
    await expect(noGrid.lookupOutcode("GY1")).resolves.toBeNull();
    await expect(
      createPostcodesIoOutcodeProvider({ fetch: async () => json(502, {}) }).lookupOutcode("NW1"),
    ).rejects.toThrow(/502/);
    await expect(
      createPostcodesIoOutcodeProvider({
        fetch: async () => new Response("<html>", { status: 200 }),
      }).lookupOutcode("NW1"),
    ).rejects.toThrow();
  });

  it.each([true, false])(
    "[P5-14] an answer over 64 KB throws and isn't read to the end (Content-Length: %s)",
    async (declared) => {
      const big = oversized({ latitude: 51.5, longitude: -0.1 }, declared);
      await expect(
        createPostcodesIoOutcodeProvider({ fetch: async () => big.res }).lookupOutcode("NW1"),
      ).rejects.toThrow();
      expect(big.sent()).toBeLessThan(2 * POSTCODE_BODY_MAX_BYTES);
    },
  );

  it("the fixture knows the demo districts, refuses unknown ones and stands ZZ1 in for an outage", async () => {
    await expect(fixtureOutcodeProvider.lookupOutcode("NW1")).resolves.toMatchObject({
      lat: expect.closeTo(51.53, 1) as number,
    });
    await expect(fixtureOutcodeProvider.lookupOutcode("ZZ9")).resolves.toBeNull();
    await expect(
      fixtureOutcodeProvider.lookupOutcode(OUTCODE_UNAVAILABLE_FIXTURE),
    ).rejects.toThrow();
  });
});
