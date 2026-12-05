import "server-only";
import { Zip, ZipDeflate, ZipPassThrough } from "fflate";

/** One file of a DSAR zip: level 0 stores it as it is (PDFs, WebP/AVIF), 6 deflates it (JSON, CSV, text). */
export type ZipEntry = { path: string; bytes: Uint8Array; level: 0 | 6 };

/**
 * Streams entries into a zip (P2-C close, code review M5). Each entry is compressed as it arrives and the caller's
 * reference can go; the archive is kept as the chunks fflate emits, never copied into one buffer, so the peak is
 * the zip itself plus one entry (was: every raw entry + the zip + a copy, about three times the cap). The cap is on
 * the streamed bytes: once the output passes `maxBytes` no further entry is pulled and the result is null.
 */
export async function zipEntries(
  entries: AsyncIterable<ZipEntry> | Iterable<ZipEntry>,
  maxBytes: number,
): Promise<{ chunks: Uint8Array[]; bytes: number } | null> {
  const state: { chunks: Uint8Array[]; bytes: number; over: boolean; failure: Error | null } = {
    chunks: [],
    bytes: 0,
    over: false,
    failure: null,
  };
  const zip = new Zip((err, chunk) => {
    if (err) {
      state.failure = err;
      return;
    }
    if (state.over) return;
    state.bytes += chunk.length;
    if (state.bytes > maxBytes) {
      state.over = true;
      state.chunks = [];
      return;
    }
    state.chunks.push(chunk);
  });
  for await (const entry of entries) {
    const file =
      entry.level === 0
        ? new ZipPassThrough(entry.path)
        : new ZipDeflate(entry.path, { level: entry.level });
    zip.add(file);
    file.push(entry.bytes, true);
    if (state.failure) throw state.failure;
    if (state.over) {
      zip.terminate();
      return null;
    }
  }
  zip.end();
  if (state.failure) throw state.failure;
  return state.over ? null : { chunks: state.chunks, bytes: state.bytes };
}
