import { afterEach, describe, expect, it, vi } from "vitest";
import { stubDeployedEnv } from "../../../tests/support/deployed-env";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("[P0-17] fake push sink", () => {
  it("records every payload and clears on reset", async () => {
    const { sendPush, fakePushSink } = await import("./push");
    fakePushSink.reset();
    await sendPush(
      { endpoint: "https://push.example/abc" },
      { title: "Points credited", body: "+20 gold", url: "/wallet" },
    );
    expect(fakePushSink.list()).toEqual([
      {
        subscription: { endpoint: "https://push.example/abc" },
        payload: { title: "Points credited", body: "+20 gold", url: "/wallet" },
      },
    ]);
    fakePushSink.reset();
    expect(fakePushSink.list()).toEqual([]);
  });

  it("keeps one sink across module reloads (route handlers and actions share it)", async () => {
    const first = await import("./push");
    first.fakePushSink.reset();
    await first.sendPush({ endpoint: "e1" }, { title: "a", body: "b" });
    vi.resetModules();
    const second = await import("./push");
    expect(second.fakePushSink.list()).toHaveLength(1);
  });
});

describe("[P0-17] [P3-02] fake AI provider", () => {
  const draft = { stars: 1, chips: ["Long wait"], note: "the coffee was cold" };

  it("answers with the customer's own words, whatever the rating", async () => {
    const { draftReview, fakeAi } = await import("./ai");
    fakeAi.reset();
    for (const stars of [1, 5])
      expect((await draftReview({ ...draft, stars })).text).toBe("Long wait. the coffee was cold");
  });

  it("returns the scripted text and supports error, timeout and empty failure modes", async () => {
    const { draftReview, fakeAi, AiUnavailableError } = await import("./ai");
    fakeAi.script({ mode: "ok", text: "Lovely flat white." });
    expect((await draftReview(draft)).text).toBe("Lovely flat white.");
    fakeAi.script({ mode: "error" });
    await expect(draftReview(draft)).rejects.toBeInstanceOf(AiUnavailableError);
    fakeAi.script({ mode: "timeout" });
    await expect(draftReview(draft)).rejects.toThrow("timeout");
    fakeAi.script({ mode: "empty" });
    expect((await draftReview(draft)).text).toBe("");
    fakeAi.reset();
  });

  it("is used in tests even when a real key is set", async () => {
    vi.resetModules();
    vi.stubEnv("APP_ENV", "test");
    vi.stubEnv("AI_API_KEY", "a-key");
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const { draftReview } = await import("./ai");
    expect((await draftReview(draft)).text).toContain("Long wait");
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRestore();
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
  it.each(["push", "ai", "places"] as const)(
    "%s refuses to use a fake in staging",
    async (name) => {
      stubDeployedEnv("staging");
      const calls = {
        push: async () =>
          (await import("./push")).sendPush({ endpoint: "e" }, { title: "t", body: "b" }),
        ai: async () => (await import("./ai")).draftReview({ stars: 1, chips: [], note: "x" }),
        places: async () => (await import("./places")).searchPlaces("brew"),
      };
      await expect(calls[name]()).rejects.toThrow(/not configured/);
    },
  );
});
