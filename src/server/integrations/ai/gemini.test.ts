import { inspect } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MemberId } from "@/lib/brand";
import { log } from "@/server/log";
import { redactNote } from "@/server/review-help/redact";
import { gemini, worstCaseMicros } from "./gemini";

const DRAFT = { stars: 1, chips: ["Long wait"], note: "the coffee was cold" };
const KEY = "test-key-not-real";

const answer = (over: object = {}): object => ({
  candidates: [{ content: { parts: [{ text: "I waited a long time." }] }, finishReason: "STOP" }],
  usageMetadata: { promptTokenCount: 300, totalTokenCount: 340 },
  ...over,
});

const respond = (body: BodyInit | object, init?: ResponseInit) => {
  const fetchMock = vi.fn<typeof fetch>(async () =>
    body instanceof ReadableStream || typeof body === "string"
      ? new Response(body, init)
      : Response.json(body, init),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("[P3-02] Gemini client", () => {
  it("sends only the prompt, to one fixed host, with the key in a header", async () => {
    const fetchMock = respond(answer());
    await gemini(KEY).draft(DRAFT);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent",
    );
    expect(init).toMatchObject({ method: "POST", redirect: "error" });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.headers).toEqual({ "content-type": "application/json", "x-goog-api-key": KEY });
    const body = JSON.parse(init?.body as string) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      "contents",
      "generationConfig",
      "safetySettings",
      "systemInstruction",
    ]);
    expect(body.contents).toEqual([
      {
        role: "user",
        parts: [{ text: '{"stars":1,"phrases":["Long wait"],"note":"the coffee was cold"}' }],
      },
    ]);
    expect(body.generationConfig).toEqual({
      maxOutputTokens: 512,
      thinkingConfig: { thinkingLevel: "minimal" },
    });
    expect(init?.body).not.toContain(KEY);
  });

  it("sends nothing personal from a note", async () => {
    const fetchMock = respond(answer());
    const note = redactNote(
      "I'm priya shah, K7Q-42M, NW1 7JR, p.shah@mail.co.uk, 07700 900 123. The barista Tom was slow",
      { fullName: "Priya Shah", memberId: "K7Q42M" as MemberId },
    );
    await gemini(KEY).draft({ ...DRAFT, note });
    const body = fetchMock.mock.calls[0]?.[1]?.body as string;
    expect(body).not.toMatch(/priya|shah|k7q|42m|nw1|7jr|mail\.co|07700|900|tom\b/i);
    expect(body).toContain("was slow");
  });

  it("sends the same request for ratings 1 to 5, except the star value", async () => {
    const fetchMock = respond(answer());
    for (const stars of [1, 2, 3, 4, 5]) await gemini(KEY).draft({ ...DRAFT, stars });
    const bodies = fetchMock.mock.calls.map(([, init], i) =>
      (init?.body as string).replace(`\\"stars\\":${String(i + 1)}`, "STARS"),
    );
    expect(bodies[0]).toContain("STARS");
    expect(new Set(bodies).size).toBe(1);
  });

  it("returns the text without thoughts, and the cost in whole micro-pounds", async () => {
    const parts = [{ text: "hmm", thought: true }, { text: "I waited " }, { text: "a long time." }];
    respond(answer({ candidates: [{ content: { parts }, finishReason: "STOP" }] }));
    // 300 × 0.30 + 40 × 2.50
    await expect(gemini(KEY).draft(DRAFT)).resolves.toEqual({
      text: "I waited a long time.",
      costMicros: 190,
    });
  });

  it.each([
    ["blocked prompt", { candidates: undefined, promptFeedback: { blockReason: "SAFETY" } }],
    ["blocked answer", { candidates: [{ finishReason: "SAFETY" }] }],
    [
      "unfinished answer",
      { candidates: [{ content: { parts: [{ text: "I wai" }] }, finishReason: "MAX_TOKENS" }] },
    ],
  ])("%s: no text, and the cost still counts", async (_, over) => {
    respond(answer(over));
    await expect(gemini(KEY).draft(DRAFT)).resolves.toEqual({ text: "", costMicros: 190 });
  });

  it("an answer without usage has an unknown cost", async () => {
    respond(answer({ usageMetadata: undefined }));
    expect((await gemini(KEY).draft(DRAFT)).costMicros).toBeUndefined();
  });

  it("a full call never costs more than its reservation", () => {
    const worst = worstCaseMicros(DRAFT);
    expect(Number.isSafeInteger(worst)).toBe(true);
    expect(worst).toBeGreaterThan(512 * 2.5);
    expect(worst).toBeLessThan(3_000);
    expect(worstCaseMicros({ ...DRAFT, note: "é".repeat(500) })).toBeGreaterThan(worst);
  });

  it.each([400, 429, 500, 503])(
    "HTTP %i that echoes the note: sent once, only the status is kept",
    async (status) => {
      const logs = (["info", "warn", "error"] as const).map((level) => vi.spyOn(log(), level));
      const fetchMock = respond({ error: { message: `bad: ${DRAFT.note} ${KEY}` } }, { status });
      const err = await gemini(KEY)
        .draft(DRAFT)
        .catch((e: unknown) => e);
      expect(err).toMatchObject({ name: "AiUnavailableError", message: `http-${String(status)}` });
      expect(inspect(err, { depth: 9 })).not.toMatch(/coffee|test-key/);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      for (const spy of logs) expect(spy).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["timeout", new DOMException("slow", "TimeoutError"), "timeout"],
    ["redirect or network", new TypeError(`fetch failed ${DRAFT.note}`), "network"],
  ])("%s", async (_, cause, message) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Promise.reject(cause)),
    );
    const err = await gemini(KEY)
      .draft(DRAFT)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ name: "AiUnavailableError", message });
    expect(inspect(err)).not.toContain("coffee");
  });

  it("stops reading an oversized answer", async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(c) {
        sent++;
        c.enqueue(new Uint8Array(16 * 1024));
      },
    });
    respond(endless);
    await expect(gemini(KEY).draft(DRAFT)).rejects.toThrow("too-large");
    expect(sent).toBeLessThan(10);
  });

  it.each(["not json the coffee was cold", '{"candidates":"x"}'])(
    "an unreadable answer gives a short error: %s",
    async (body) => {
      respond(body);
      const err = await gemini(KEY)
        .draft(DRAFT)
        .catch((e: unknown) => e);
      expect(err).toMatchObject({ name: "AiUnavailableError", message: "bad-answer" });
      expect(inspect(err)).not.toContain("coffee");
    },
  );
});
