import { describe, expect, it, vi } from "vitest";
import { createPostcodesIoProvider, POSTCODE_TIMEOUT_MS } from "./index";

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
