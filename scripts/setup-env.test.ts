import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fillSecrets, GENERATED_SECRETS, randomSecret, VAPID_LINES } from "./setup-env";
import { generateVapidKeys, vapidPublicKeyOf } from "../src/lib/vapid-keys";

describe("[P0-02] setup:env", () => {
  it("fills every generated secret in .env.example and keeps the comments", () => {
    const example = readFileSync(".env.example", "utf8");
    const { text, filled } = fillSecrets(example, () => "GENERATED", {
      publicKey: "GENERATED",
      privateKey: "GENERATED",
    });
    expect(filled.sort()).toEqual([...GENERATED_SECRETS, ...VAPID_LINES].sort());
    expect(text).toMatch(/^AUTH_SECRET=GENERATED +# 32\+ random bytes/m);
    // Nothing else changes.
    expect(text.split("\n").length).toBe(example.split("\n").length);
    expect(text.replace(/=GENERATED/g, "=")).toBe(example);
  });

  it("leaves a line that already has a value alone", () => {
    expect(fillSecrets("AUTH_SECRET=keep-me\n").filled).toEqual([]);
  });

  it("generates distinct 32-byte base64 secrets that satisfy the 32-character minimum", () => {
    const a = randomSecret();
    expect(Buffer.from(a, "base64")).toHaveLength(32);
    expect(a.length).toBeGreaterThanOrEqual(32);
    expect(randomSecret()).not.toBe(a);
  });

  it("[P3-07] writes one matching VAPID pair: the public half in both the server and the browser variable", () => {
    const pair = generateVapidKeys();
    const { text } = fillSecrets(readFileSync(".env.example", "utf8"), randomSecret, pair);
    const value = (name: string): string | undefined =>
      text
        .split("\n")
        .find((line) => line.startsWith(`${name}=`))
        ?.slice(name.length + 1)
        .split(/\s/)[0];
    expect(value("VAPID_PRIVATE_KEY")).toBe(pair.privateKey);
    expect(value("VAPID_PUBLIC_KEY")).toBe(pair.publicKey);
    expect(value("NEXT_PUBLIC_VAPID_PUBLIC_KEY")).toBe(pair.publicKey);
    expect(vapidPublicKeyOf(pair.privateKey)).toBe(pair.publicKey);
  });
});
