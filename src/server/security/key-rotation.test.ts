import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sealMovedList, openMovedList } from "@/server/shop-move/moved-list";
import { isKeyId, keyIdOf } from "./field-crypto";
import { phoneBlindIndex } from "./field-keys";
import { lookupKeyId, lookupKeyIdOf, ROTATION } from "./key-rotation";
import { derivePurposeKey, PURPOSES, setLookupMasterKeyForTests } from "./keys";
import { mintUnsubscribeToken, verifyUnsubscribeToken } from "./unsubscribe-token";

const OLD = Buffer.alloc(32, 7).toString("base64");
const NEW = Buffer.alloc(32, 8).toString("base64");

afterEach(() => {
  setLookupMasterKeyForTests(undefined);
});

describe("[P5-14] what a BLIND_INDEX_KEY rotation does", () => {
  it("says it for every purpose the key derives; only the phone lookup value is re-hashed", () => {
    expect(Object.keys(ROTATION).sort()).toEqual([...PURPOSES].sort());
    for (const p of PURPOSES) expect(ROTATION[p].note.length).toBeGreaterThan(20);
    expect(PURPOSES.filter((p) => ROTATION[p].effect === "re-hashed")).toEqual(["blind-index"]);
  });

  it("the lookup key id is stable for one key, different for another, and shaped like a data-key id", () => {
    const id = lookupKeyIdOf(OLD);
    expect(lookupKeyIdOf(OLD)).toBe(id);
    expect(lookupKeyIdOf(NEW)).not.toBe(id);
    expect(isKeyId(id)).toBe(true);
    // Its own label and its own subkey: never the id the same bytes would have as a data key.
    expect(id).not.toBe(keyIdOf(OLD));
    expect(id).not.toBe(keyIdOf(derivePurposeKey(OLD, "blind-index").toString("base64")));
    for (let i = 0; i < 50; i += 1)
      expect(isKeyId(lookupKeyIdOf(randomBytes(32).toString("base64")))).toBe(true);
  });

  it("lookupKeyId follows the key the process hashes phones with", () => {
    setLookupMasterKeyForTests(OLD);
    const [id, hash] = [lookupKeyId(), phoneBlindIndex("+447400000001")];
    expect(id).toBe(lookupKeyIdOf(OLD));
    setLookupMasterKeyForTests(NEW);
    expect(lookupKeyId()).toBe(lookupKeyIdOf(NEW));
    expect(phoneBlindIndex("+447400000001")).not.toBe(hash);
  });

  it("an unsubscribe token and a moved-people list made with the old key are refused with the new one", () => {
    const now = new Date("2026-12-23T09:00:00Z");
    const shopId = "0190a8f0-0000-7000-8000-00000000000a";
    const userId = "0190a8f0-0000-7000-8000-00000000000b";
    const unsubscribe = (master: string) => derivePurposeKey(master, "weekly-unsubscribe");
    const token = mintUnsubscribeToken({ shopId, userId }, now, unsubscribe(OLD));
    expect(verifyUnsubscribeToken(token, now, unsubscribe(OLD))).not.toBeNull();
    expect(verifyUnsubscribeToken(token, now, unsubscribe(NEW))).toBeNull();

    const list = (master: string) => derivePurposeKey(master, "shop-move-list");
    const sealed = sealMovedList(list(OLD), { shops: [shopId], people: [], excluded: [] });
    expect(openMovedList(list(OLD), sealed).shops).toEqual([shopId]);
    expect(() => openMovedList(list(NEW), sealed)).toThrow(/another environment/);
  });
});

describe("[P5-14] the test-only lookup key", () => {
  afterEach(() => {
    vi.doUnmock("@/server/env");
    vi.resetModules();
  });

  it.each(["staging", "production"])("can't be set on %s", async (APP_ENV) => {
    vi.resetModules();
    vi.doMock("@/server/env", () => ({ env: () => ({ APP_ENV, BLIND_INDEX_KEY: OLD }) }));
    const keys = await import("./keys");
    const own = keys.purposeKey("blind-index");
    expect(() => {
      keys.setLookupMasterKeyForTests(NEW);
    }).toThrow("tests only");
    expect(keys.purposeKey("blind-index")).toEqual(own);
  });
});
