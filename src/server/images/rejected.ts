import "server-only";

/**
 * Why an image was refused. Its own module (no sharp import), so the worker's main thread and the image-thread
 * client can name it without loading libvips: only src/server/images/thread-entry.ts runs sharp.
 */
export type RejectReason =
  | "empty"
  | "too_large"
  | "type_mismatch"
  | "animated"
  | "too_many_pixels"
  | "too_small"
  | "undecodable";

export class ImageRejected extends Error {
  constructor(readonly reason: RejectReason) {
    super(`image rejected: ${reason}`);
    this.name = "ImageRejected";
  }
}
