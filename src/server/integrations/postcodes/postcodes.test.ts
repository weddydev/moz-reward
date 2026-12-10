import { describe, expect, it, vi } from "vitest";
import {
  createPostcodesIoOutcodeProvider,
  createPostcodesIoProvider,
  fixtureOutcodeProvider,
  OUTCODE_UNAVAILABLE_FIXTURE,
  POSTCODE_TIMEOUT_MS,
} from "./index";

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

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
