import { describe, expect, it } from "vitest";
import {
  dropPending,
  keepPending,
  type PendingSubmit,
  pendingKey,
  readPending,
  startAfterPending,
} from "./pending";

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

const BODY: PendingSubmit = { sessionId: "s-1", seed: 7, score: 3, drops: [400.25, 512.5, 800] };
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
    dropPending(s, KEY);
    expect(readPending(null, KEY)).toBeNull();
  });

  it("[P4-07] sends the kept score first, then starts; an answered send or a started game drops it", async () => {
    const s = memoryStorage();
    keepPending(s, KEY, BODY);
    const calls: string[] = [];
    const started = await startAfterPending({
      storage: s,
      key: KEY,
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
      send: () => Promise.reject(new Error("offline")),
      start: async () => null,
    });
    expect(offline).toBeNull();
    expect(readPending(s, KEY)).toEqual(BODY);
    await startAfterPending({
      storage: s,
      key: KEY,
      send: async () => false,
      start: async () => 1,
    });
    expect(readPending(s, KEY)).toBeNull();
  });
});
