import "server-only";
import { AppError } from "@/server/errors";

/**
 * The request body, refused with PAYLOAD_TOO_LARGE (413) past `maxBytes`: by Content-Length up front, and by
 * counting while reading (a chunked body declares no length), so an oversized body is never buffered whole. A
 * hand-written handler reads its body through this with its own cap: `request.text()`, `.json()` and `.formData()`
 * have none, and a cap in front of the handler isn't relied on (SECURITY §4, C-231). A provider's `Response` can be
 * read the same way (postcodes.io). A refused body is cancelled, so a provider's connection is freed at once; nothing
 * waits for the cancel, and one that fails never replaces the refusal.
 */
export async function readBody(
  request: Pick<Request, "headers" | "body">,
  maxBytes: number,
): Promise<Buffer<ArrayBuffer>> {
  const declared = Number(request.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    request.body?.cancel().catch(() => {});
    throw new AppError("PAYLOAD_TOO_LARGE");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  for (;;) {
    if (!reader) break;
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      reader.cancel().catch(() => {});
      throw new AppError("PAYLOAD_TOO_LARGE");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** An `application/x-www-form-urlencoded` body's fields, read under the same cap. */
export async function readUrlencodedForm(
  request: Request,
  maxBytes: number,
): Promise<URLSearchParams> {
  return new URLSearchParams((await readBody(request, maxBytes)).toString("utf8"));
}
