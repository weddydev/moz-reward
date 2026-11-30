import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { ensureBucket } from "../support/storage";

/**
 * P2-05 (security design check HIGH 2): the presigned PUT is the only size limit storage enforces, so its signed
 * headers are proven here against MinIO (and against R2 by `pnpm test:live`): exact Content-Type, exact
 * Content-Length, If-None-Match: * (create once), no SDK checksum parameters.
 */
describe("[P2-05] presigned upload PUT (MinIO)", () => {
  beforeAll(async () => {
    await ensureBucket();
  });

  async function presign(size: number, contentType = "image/jpeg") {
    const { incomingStorage } = await import("@/server/integrations/storage");
    const key = `incoming/${randomUUID()}/${randomUUID()}`;
    const signed = await incomingStorage.presignPut(key, { contentType, size });
    return { key, ...signed };
  }

  const put = (url: string, headers: Record<string, string>, body: Buffer): Promise<Response> =>
    fetch(url, { method: "PUT", headers, body: new Uint8Array(body) });

  it("signs exactly content-length, content-type, host and if-none-match, with no checksum parameters", async () => {
    const { url, headers, expiresIn } = await presign(10);
    const q = new URL(url).searchParams;
    expect(q.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host;if-none-match");
    expect(q.get("X-Amz-Expires")).toBe("300");
    expect(expiresIn).toBe(300);
    expect([...q.keys()].filter((k) => /checksum/i.test(k))).toEqual([]);
    expect(headers).toEqual({
      "Content-Type": "image/jpeg",
      "Content-Length": "10",
      "If-None-Match": "*",
    });
  });

  it("accepts the exact upload once; the object can then be HEADed with its size and ETag", async () => {
    const { incomingStorage } = await import("@/server/integrations/storage");
    const body = Buffer.from("0123456789");
    const { key, url, headers } = await presign(body.length);
    const res = await put(url, headers, body);
    expect(res.status).toBe(200);
    const head = await incomingStorage.head(key);
    expect(head).toMatchObject({ size: 10, contentType: "image/jpeg" });
    expect(head?.etag).toMatch(/^"?[0-9a-f-]+"?$/);
    await incomingStorage.delete(key);
  });

  it("refuses a second PUT with the same URL (412), so one URL creates one object", async () => {
    const { incomingStorage } = await import("@/server/integrations/storage");
    const { key, url, headers } = await presign(4);
    expect((await put(url, headers, Buffer.from("aaaa"))).status).toBe(200);
    expect((await put(url, headers, Buffer.from("bbbb"))).status).toBe(412);
    const got = await incomingStorage.getCapped(key, 4);
    expect(got.toString()).toBe("aaaa");
    await incomingStorage.delete(key);
  });

  it("refuses a different Content-Type or a body larger than the signed length (403)", async () => {
    const { url, headers } = await presign(4);
    const wrongType = await put(
      url,
      { ...headers, "Content-Type": "text/html" },
      Buffer.from("aaaa"),
    );
    expect(wrongType.status).toBe(403);
    const { url: url2, headers: h2 } = await presign(4);
    const bigger = await put(url2, { ...h2, "Content-Length": "8" }, Buffer.from("aaaaaaaa"));
    expect(bigger.status).toBe(403);
  });

  it("refuses the URL after it expired", async () => {
    const { incomingStorage } = await import("@/server/integrations/storage");
    const key = `incoming/${randomUUID()}/${randomUUID()}`;
    const { url, headers } = await incomingStorage.presignPut(key, {
      contentType: "image/png",
      size: 2,
      expiresIn: 1,
      now: new Date(Date.now() - 10_000),
    });
    expect((await put(url, headers, Buffer.from("ab"))).status).toBe(403);
  });

  it("a capped read stops at the limit, and an ETag that no longer matches refuses the read", async () => {
    const { incomingStorage, ObjectChanged, ObjectTooLarge } =
      await import("@/server/integrations/storage");
    const body = Buffer.alloc(64, 7);
    const { key, url, headers } = await presign(body.length, "image/png");
    await put(url, headers, body);
    await expect(incomingStorage.getCapped(key, 32)).rejects.toBeInstanceOf(ObjectTooLarge);
    await expect(incomingStorage.getCapped(key, 64, '"not-the-etag"')).rejects.toBeInstanceOf(
      ObjectChanged,
    );
    const head = await incomingStorage.head(key);
    expect((await incomingStorage.getCapped(key, 64, head?.etag)).length).toBe(64);
    await incomingStorage.delete(key);
  });

  it("presigns only keys under incoming/", async () => {
    const { incomingStorage } = await import("@/server/integrations/storage");
    await expect(
      incomingStorage.presignPut(`public/${randomUUID()}`, { contentType: "image/png", size: 1 }),
    ).rejects.toThrow(/incoming/);
  });
});
