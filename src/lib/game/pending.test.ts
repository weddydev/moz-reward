import { describe, expect, it } from "vitest";
import {
  dropPending,
  KEPT_MAX_AGE_MS,
  keepPending,
  type PendingSubmit,
  pendingKey,
  readPending,
  startAfterPending,
  tooOldToCount,
  wireBody,
} from "./pending";
import { PLAY } from "./plausibility";

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => {
      m.clear();
    },
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  };
}

const NOW = Date.UTC(2026, 11, 10, 12, 0, 0);
const BODY: PendingSubmit = {
  sessionId: "s-1",
  seed: 7,
  score: 3,
  drops: [400.25, 512.5, 800],
  startedAt: NOW - 60_000,
};
const KEY = pendingKey("u-1");

describe("[P4-07] a kept score is sent before the next start (design check SHOULD 7)", () => {
  it("[P4-07] keeps one body per account, exact drop times, and reads nothing malformed", () => {
    const s = memoryStorage();
    keepPending(s, KEY, BODY);
    expect(readPending(s, KEY)).toEqual(BODY);
    expect(readPending(s, pendingKey("u-2"))).toBeNull();
    s.setItem(KEY, JSON.stringify({ ...BODY, drops: ["x"] }));
    expect(readPending(s, KEY)).toBeNull();
    s.setItem(KEY, "{not json");
    expect(readPending(s, KEY)).toBeNull();
    const { startedAt: _, ...noStart } = BODY;
    s.setItem(KEY, JSON.stringify(noStart)); // kept before the age limit: unreadable, never sent
    expect(readPending(s, KEY)).toBeNull();
    dropPending(s, KEY, BODY.sessionId);
    expect(readPending(null, KEY)).toBeNull();
  });

  it("[P4-07] sends the kept score first, then starts; an answered send or a started game drops it", async () => {
    const s = memoryStorage();
    keepPending(s, KEY, BODY);
    const calls: string[] = [];
    const started = await startAfterPending({
      storage: s,
      key: KEY,
      now: () => NOW,
      send: async (b) => {
        calls.push(`send ${String(b.score)}`);
        return true;
      },
      start: async () => {
        calls.push("start");
        return { sessionId: "s-2" };
      },
    });
    expect(calls).toEqual(["send 3", "start"]);
    expect(started).toEqual({ sessionId: "s-2" });
    expect(readPending(s, KEY)).toBeNull();
  });

  it("[P4-07] offline: a send that never arrived and a failed start keep the score; a later start drops it", async () => {
    const s = memoryStorage();
    keepPending(s, KEY, BODY);
    const offline = await startAfterPending({
      storage: s,
      key: KEY,
      now: () => NOW,
      send: () => Promise.reject(new Error("offline")),
      start: async () => null,
    });
    expect(offline).toBeNull();
    expect(readPending(s, KEY)).toEqual(BODY);
    await startAfterPending({
      storage: s,
      key: KEY,
      now: () => NOW,
      send: async () => false,
      start: async () => 1,
    });
    expect(readPending(s, KEY)).toBeNull();
  });

  it("[P4-07] a late answer for game 1 never drops game 2's kept score (compare-and-delete, P4-B close C2)", () => {
    const s = memoryStorage();
    keepPending(s, KEY, BODY);
    const second = { ...BODY, sessionId: "s-2", score: 9 };
    keepPending(s, KEY, second); // game 2 over while game 1's send was still out
    dropPending(s, KEY, BODY.sessionId); // game 1's late answer
    expect(readPending(s, KEY)).toEqual(second);
    dropPending(s, KEY, second.sessionId);
    expect(readPending(s, KEY)).toBeNull();
  });

  it("[P4-07] a start drops only the score it read, not one kept meanwhile", async () => {
    const s = memoryStorage();
    keepPending(s, KEY, BODY);
    const second = { ...BODY, sessionId: "s-2" };
    await startAfterPending({
      storage: s,
      key: KEY,
      now: () => NOW,
      send: async () => {
        keepPending(s, KEY, second);
        return false;
      },
      start: async () => 1,
    });
    expect(readPending(s, KEY)).toEqual(second);
  });

  it("[P4-07] a kept score too old to count is dropped, never sent (server age limit less a minute's slack; P4-B close C1)", async () => {
    expect(KEPT_MAX_AGE_MS).toBe(PLAY.maxAgeMs - 60_000);
    const edge = { ...BODY, startedAt: NOW - KEPT_MAX_AGE_MS };
    expect(tooOldToCount(edge, NOW)).toBe(false);
    expect(tooOldToCount(edge, NOW + 1)).toBe(true);
    const s = memoryStorage();
    keepPending(s, KEY, { ...BODY, startedAt: NOW - KEPT_MAX_AGE_MS - 1 });
    const sent: PendingSubmit[] = [];
    const started = await startAfterPending({
      storage: s,
      key: KEY,
      now: () => NOW,
      send: async (b) => {
        sent.push(b);
        return true;
      },
      start: async () => null,
    });
    expect(started).toBeNull();
    expect(sent).toEqual([]);
    expect(readPending(s, KEY)).toBeNull(); // dropped even though the start failed
  });

  it("[P4-07] the sent body is the action's exact shape (the device's start time stays on the device)", () => {
    expect(wireBody(BODY)).toEqual({
      sessionId: "s-1",
      seed: 7,
      score: 3,
      drops: [400.25, 512.5, 800],
    });
  });
});
