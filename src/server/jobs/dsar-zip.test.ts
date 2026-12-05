import { strFromU8, strToU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { type ZipEntry, zipEntries } from "./dsar-zip";

/**
 * P2-C close, code review M5 (P2-13 DSAR export memory): the zip is streamed entry by entry into chunks, with the
 * cap on the streamed bytes, so the worker never holds every raw file plus the zip plus a copy.
 */
const concat = (chunks: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
};

describe("[P2-13] DSAR zip streaming (P2-C close M5)", () => {
  it("streams the entries into chunks that make a valid zip with every file as it was", async () => {
    const pdf = new Uint8Array(4096).map((_, i) => i % 251);
    const entries: ZipEntry[] = [
      { path: "data.json", bytes: strToU8('{"a":1}'), level: 6 },
      { path: "files/receipt.pdf", bytes: pdf, level: 0 },
      { path: "about.txt", bytes: strToU8("About this file"), level: 6 },
    ];
    const zipped = await zipEntries(entries, 1_000_000);
    expect(zipped).not.toBeNull();
    expect(zipped?.chunks.length).toBeGreaterThan(1);
    const whole = concat(zipped?.chunks ?? []);
    expect(whole.length).toBe(zipped?.bytes);
    const files = unzipSync(whole);
    expect(Object.keys(files)).toEqual(["data.json", "files/receipt.pdf", "about.txt"]);
    expect(strFromU8(files["data.json"] ?? new Uint8Array())).toBe('{"a":1}');
    expect(files["files/receipt.pdf"]).toEqual(pdf);
  });

  it("stops at the cap on streamed bytes and pulls no further entry", async () => {
    let pulled = 0;
    async function* entries(): AsyncGenerator<ZipEntry> {
      for (let i = 0; i < 5; i++) {
        pulled += 1;
        yield { path: `files/${String(i)}.pdf`, bytes: new Uint8Array(1000).fill(i), level: 0 };
      }
    }
    expect(await zipEntries(entries(), 2_500)).toBeNull();
    expect(pulled).toBe(3);
  });

  it("an archive exactly within the cap is kept", async () => {
    const entries: ZipEntry[] = [{ path: "a.txt", bytes: strToU8("x"), level: 0 }];
    const probe = await zipEntries(entries, Number.MAX_SAFE_INTEGER);
    const size = probe?.bytes ?? 0;
    expect(await zipEntries(entries, size)).not.toBeNull();
    expect(await zipEntries(entries, size - 1)).toBeNull();
  });
});
