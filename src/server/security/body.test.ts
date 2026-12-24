import { describe, expect, it } from "vitest";
import { readBody, readUrlencodedForm } from "./body";
import { chunkedBody } from "../../../tests/support/chunked-body";

const URL_ = "http://localhost:3000/api/x";
const post = (init: RequestInit & { duplex?: "half" }) =>
  new Request(URL_, { method: "POST", ...init });
const tooLarge = { code: "PAYLOAD_TOO_LARGE", status: 413 };

describe("[P5-14] request bodies are read with a counted cap (C-231, SECURITY §4)", () => {
  it("returns a body up to the cap, byte for byte, and an empty one for no body", async () => {
    expect((await readBody(post({ body: "x".repeat(64) }), 64)).toString()).toBe("x".repeat(64));
    expect([...(await readBody(post({ body: new Uint8Array([0, 255, 128]) }), 64))]).toEqual([
      0, 255, 128,
    ]);
    expect((await readBody(post({}), 64)).byteLength).toBe(0);
  });

  it("over the cap by its declared length: refused before any of it is read", async () => {
    const big = chunkedBody(100_000);
    const req = post({ ...big.init, headers: { "content-length": "100000" } });
    await expect(readBody(req, 4096)).rejects.toMatchObject(tooLarge);
    expect(big.sent()).toBe(0);
  });

  it("a provider's answer over the cap by its declared length is cancelled, so its connection is freed at once", async () => {
    const big = chunkedBody(100_000);
    const res = new Response(big.init.body, { headers: { "content-length": "100000" } });
    await expect(readBody(res, 4096)).rejects.toMatchObject(tooLarge);
    expect(big.sent()).toBe(0);
    expect(big.cancelled()).toBe(true);
  });

  it.each([{ "content-length": "100000" }, {}])(
    "a cancel that fails or never ends doesn't replace the refusal (%j)",
    async (headers) => {
      for (const cancel of [
        () => Promise.reject(new Error("socket gone")),
        () => new Promise<void>(() => {}),
      ]) {
        const body = new ReadableStream<Uint8Array>({
          pull: (controller) => {
            controller.enqueue(new Uint8Array(8192));
          },
          cancel,
        });
        await expect(readBody(new Response(body, { headers }), 4096)).rejects.toMatchObject(
          tooLarge,
        );
      }
    },
  );

  it("over the cap with no declared length, or a wrong one: stops at the cap and cancels the rest", async () => {
    for (const headers of [{}, { "content-length": "10" }, { "content-length": "nonsense" }]) {
      const big = chunkedBody(100_000);
      await expect(readBody(post({ ...big.init, headers }), 4096)).rejects.toMatchObject(tooLarge);
      expect(big.sent()).toBe(5 * 1024);
      expect(big.cancelled()).toBe(true);
    }
  });

  it("counts bytes, not characters", async () => {
    await expect(readBody(post({ body: "é".repeat(40) }), 64)).rejects.toMatchObject(tooLarge);
  });

  it("readUrlencodedForm parses the fields, under the same cap", async () => {
    const form = await readUrlencodedForm(post({ body: "a=1&b=caf%C3%A9+x" }), 64);
    expect([...form]).toEqual([
      ["a", "1"],
      ["b", "café x"],
    ]);
    const big = chunkedBody(100_000, { prefix: "a=" });
    await expect(readUrlencodedForm(post(big.init), 1024)).rejects.toMatchObject(tooLarge);
    expect(big.sent()).toBe(2 * 1024);
  });
});
