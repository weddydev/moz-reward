import { afterEach, describe, expect, it, vi } from "vitest";
import { stubDeployedEnv } from "../../../tests/support/deployed-env";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("[P0-17] fake push sink", () => {
  const target = { endpoint: "https://push.example/abc", p256dh: "k", auth: "a" };
  const options = { ttl: 60, urgency: "normal" as const, topic: "t" };

  it("records every payload and clears on reset", async () => {
    const { fakePushTransport, fakePushSink } = await import("./push");
    fakePushSink.reset();
    const body = { id: "n1", title: "Points credited", body: "+20 gold", path: "/wallet" };
    expect(await fakePushTransport.send(target, JSON.stringify(body), options)).toEqual({
      kind: "ok",
      status: 201,
    });
    expect(fakePushSink.list()).toEqual([
      { subscription: { endpoint: target.endpoint }, payload: body, options },
    ]);
    fakePushSink.reset();
    expect(fakePushSink.list()).toEqual([]);
  });

  it("answers what a test scripted (P3-07 status handling)", async () => {
    const { fakePushTransport, fakePushSink } = await import("./push");
    fakePushSink.reset();
    fakePushSink.respondWith(() => ({ kind: "status", status: 410, retryAfter: null }));
    expect(await fakePushTransport.send(target, "{}", options)).toMatchObject({ status: 410 });
    fakePushSink.reset();
    expect(await fakePushTransport.send(target, "{}", options)).toMatchObject({ status: 201 });
  });

  it("keeps one sink across module reloads (route handlers and actions share it)", async () => {
    const first = await import("./push");
    first.fakePushSink.reset();
    await first.fakePushTransport.send(target, "{}", options);
    vi.resetModules();
    const second = await import("./push");
    expect(second.fakePushSink.list()).toHaveLength(1);
  });
});

describe("[P0-17] fixture postcodes provider", () => {
  it("normalises spacing and case before lookup", async () => {
    const { fixtureProvider, normalisePostcode } = await import("./postcodes");
    const postcode = normalisePostcode(" nw17jr ");
    expect(postcode).toBe("NW1 7JR");
    const hit = await fixtureProvider.lookup(postcode ?? "");
    expect(hit).toMatchObject({ postcode: "NW1 7JR", district: "Camden" });
    expect(hit?.lat).toBeCloseTo(51.54, 1);
  });

  it("returns null for unknown postcodes; malformed ones never normalise", async () => {
    const { fixtureProvider, normalisePostcode } = await import("./postcodes");
    await expect(fixtureProvider.lookup("ZZ9 9ZZ")).resolves.toBeNull();
    expect(normalisePostcode("not a postcode")).toBeNull();
  });
});

describe("[P0-17] fixture Places provider", () => {
  it("finds fixture places by case-insensitive name match", async () => {
    const { searchPlaces } = await import("./places");
    const results = await searchPlaces("brew & bloom");
    expect(results.map((p) => p.name)).toEqual(["Brew & Bloom Café"]);
    await expect(searchPlaces("nothing like this")).resolves.toEqual([]);
  });
});

describe("[P0-17] fakes fail closed outside local/test", () => {
  it("places refuses to use a fake in staging", async () => {
    stubDeployedEnv("staging");
    await expect((await import("./places")).searchPlaces("brew")).rejects.toThrow(/not configured/);
  });

  it("push never uses the fake in staging (P3-07: the real Web Push transport)", async () => {
    stubDeployedEnv("staging");
    const { pushTransport, fakePushTransport } = await import("./push");
    expect(pushTransport()).not.toBe(fakePushTransport);
  });
});
