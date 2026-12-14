import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REQUEST_ID_PATTERN, requestIdOr } from "./request-id";

describe("[P5-07] request ids from a client are kept only when well-formed (SECURITY §5, FOLLOWUPS L314)", () => {
  it("keeps a well-formed id and replaces a missing, malformed or oversized one", () => {
    const fresh = () => "generated-0000";
    expect(requestIdOr("a1b2c3d4-e5f6-4a00-8000-000000000001", fresh)).toBe(
      "a1b2c3d4-e5f6-4a00-8000-000000000001",
    );
    for (const bad of [
      null,
      undefined,
      "",
      "short",
      "has space here",
      "x\nforged=1",
      "a".repeat(65),
      "<script>",
    ])
      expect(requestIdOr(bad, fresh), String(bad)).toBe("generated-0000");
  });

  it("defaults to a random UUID", () => {
    expect(requestIdOr("bad id")).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("is the same pattern the proxy applies (proxy.ts is lock-required, so it keeps its own copy)", () => {
    const proxy = readFileSync("src/proxy.ts", "utf8");
    const m = /const REQUEST_ID = (\/.+\/);/.exec(proxy);
    expect(m?.[1]).toBe(String(REQUEST_ID_PATTERN));
  });
});
