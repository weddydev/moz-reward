/**
 * Live smoke against REAL providers (TESTING §9). Not part of normal CI: run on staging at phase end
 * with `pnpm test:live`. Each provider is skipped (with the reason) until its credentials exist.
 * Uses test data only; never real personal data.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

const has = (...keys: string[]): boolean => keys.every((k) => Boolean(process.env[k]));

describe("[P0-17] live provider smoke", () => {
  it.skipIf(!has("S3_ENDPOINT", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"))(
    "object storage round-trip",
    async () => {
      const { storage } = await import("@/server/integrations/storage");
      const key = `live-smoke/${randomUUID()}.txt`;
      await storage.put(key, Buffer.from("live smoke"), "text/plain");
      expect((await storage.get(key))?.body.toString()).toBe("live smoke");
      await storage.delete(key);
    },
  );

  // Each provider on its own, so a failover can't hide a broken primary (or an untested secondary).
  it.skipIf(!has("EMAIL_API_KEY", "LIVE_TEST_EMAIL_TO"))(
    "primary email provider accepts a message",
    async () => {
      const { configuredProvider } = await import("@/server/integrations/email");
      await expect(
        configuredProvider("primary")?.provider.send({
          to: process.env.LIVE_TEST_EMAIL_TO!,
          subject: "Moz Rewards live smoke (primary)",
          text: `Live smoke ${new Date().toISOString()}`,
          kind: "live-smoke",
        }),
      ).resolves.toBeUndefined();
    },
  );

  it.skipIf(!has("EMAIL_FALLBACK_PROVIDER", "EMAIL_FALLBACK_API_KEY", "LIVE_TEST_EMAIL_TO"))(
    "fallback email provider accepts a message",
    async () => {
      const { configuredProvider } = await import("@/server/integrations/email");
      const fallback = configuredProvider("fallback");
      if (!fallback) throw new Error("no fallback provider is configured");
      // H-153: whoever reads the mail compares this link's real target with the text, and looks for a provider's logo.
      // The headers are the weekly owner email's: a provider that refuses them fails here.
      const origin = new URL(process.env.APP_URL ?? "http://localhost:3000").origin;
      // An https address of ours, as in real mails (LIVE_LINK_ORIGIN); APP_ENV=test allows only localhost as APP_URL.
      const link = `${process.env.LIVE_LINK_ORIGIN ?? origin}/market?check=${randomUUID()}`;
      await expect(
        fallback.provider.send({
          to: process.env.LIVE_TEST_EMAIL_TO!,
          subject: `Moz Rewards live smoke (fallback: ${fallback.name})`,
          text: `Live smoke ${new Date().toISOString()}\n${link}`,
          html: `<p>Live smoke. This link must open exactly the address it shows:</p><p><a href="${link}">${link}</a></p>`,
          headers: {
            "List-Unsubscribe": `<${origin}/api/email/weekly-unsubscribe?token=live-smoke>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          },
          kind: "live-smoke",
        }),
      ).resolves.toBeUndefined();
    },
  );

  // Push (VAPID), postcodes and Places get a live check here when their real providers land.
});
