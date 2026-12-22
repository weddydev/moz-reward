/**
 * A request body sent in chunks with no declared length. `sent()` says how many bytes the reader took, so a test
 * can prove a handler stopped at its cap instead of buffering the whole body.
 */
export function chunkedBody(
  totalBytes: number,
  { prefix = "", chunkBytes = 1024 }: { prefix?: string; chunkBytes?: number } = {},
): {
  init: { body: ReadableStream<Uint8Array>; duplex: "half" };
  sent: () => number;
  cancelled: () => boolean;
} {
  const encoder = new TextEncoder();
  let sent = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (sent >= totalBytes) {
          controller.close();
          return;
        }
        const chunk = encoder.encode((sent === 0 ? prefix : "").padEnd(chunkBytes, "x"));
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { init: { body, duplex: "half" }, sent: () => sent, cancelled: () => cancelled };
}
