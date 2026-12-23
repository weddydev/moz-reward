import "server-only";
import { MAX_UPLOAD_BYTES } from "@/lib/uploads";
import type { SystemScope } from "@/server/authz/scope";
import { movedPhotoStorage, ObjectTooLarge, storage } from "@/server/integrations/storage";
import { whileNoImport } from "@/server/repos/shop-move-import";
import { checkPhotoFiles, type MovedPhoto } from "./photos";
import { ImportRefused, type RefusalKind, refuseOn } from "./refusals";

/**
 * TEMPORARY (T-34, removed after P6-01). The photos' files in the two buckets (fu-B-p601tool step E; plan §6, §7):
 * read and checked on staging, written once on production, and taken away again when an import didn't happen.
 */

/** One photo's files from staging's bucket, or why it can't move. */
export async function readPhotoFiles(
  photo: MovedPhoto,
): Promise<ReadonlyMap<string, Buffer> | RefusalKind> {
  const files = new Map<string, Buffer>();
  for (const { key } of photo.variants) {
    try {
      const file = await storage.get(key, MAX_UPLOAD_BYTES);
      if (!file) return "shop-picture-missing";
      files.set(key, file.body);
    } catch (e) {
      if (e instanceof ObjectTooLarge) return "shop-picture-file";
      throw e;
    }
  }
  return (await checkPhotoFiles(photo, files)) === null ? files : "shop-picture-file";
}

export type PhotoWriter = {
  readonly place: (key: string, bytes: Buffer, contentType: string) => Promise<void>;
  /** Takes away what this run wrote; returns how many files it couldn't. Only while nothing can have committed. */
  readonly undo: () => Promise<number>;
};

/**
 * Production's bucket during one import. A file goes only where there is none, marked as the import's. One that is
 * there already is a killed run's when its bytes are the same, and stays; a different one stops the run. A dry run
 * (`write` false) looks, and writes nothing.
 */
export function photoWriter(write: boolean): PhotoWriter {
  /** "unknown": the answer never came, so the file may be there. */
  const made = new Map<string, "made" | "unknown">();
  return {
    async place(key, bytes, contentType) {
      if (write) {
        made.set(key, "unknown");
        const isNew = await movedPhotoStorage.putNew(key, bytes, contentType);
        if (isNew) made.set(key, "made");
        else made.delete(key);
        if (isNew) return;
      } else if (!(await storage.exists(key))) return;
      const there = await storage.get(key, MAX_UPLOAD_BYTES);
      if (!there?.body.equals(bytes) || there.contentType !== contentType)
        throw new ImportRefused("a different file is already there under a photo's name");
    },
    async undo() {
      let left = 0;
      for (const [key, state] of made)
        try {
          if (state === "made" || (await movedPhotoStorage.isMoved(key))) await storage.delete(key);
          made.delete(key);
        } catch {
          left += 1;
        }
      return left;
    },
  };
}

export type Cleaned = {
  /** Files an import wrote for these shops: removed, or in a dry run to be removed. */
  readonly files: number;
  /** Files under these shops' folders that no import wrote: left alone. */
  readonly others: number;
};
/** More than a shop can have in use, many times over; `more` files make the command be run again. */
const MAX_LISTED = 1000;

/**
 * `clean-files`: takes away what a killed or undone import left in production's bucket. It touches a file only when the
 * import marked it, its shop has no row here, no upload names anything in the shop's folder, and no import is running.
 */
export function cleanFiles(
  scope: SystemScope,
  shopIds: readonly string[],
  commit: boolean,
): Promise<Cleaned> {
  return whileNoImport(scope, async (here) => {
    refuseOn((await here.inUse(shopIds)).map((id) => ({ kind: "shop-in-use", id })));
    let files = 0;
    let others = 0;
    for (const shopId of shopIds)
      for (const key of await storage.list(`public/shops/${shopId}/`, MAX_LISTED)) {
        // Keeps the transaction, and with it the lock against an import, from timing out.
        await here.keepAlive();
        if (!(await movedPhotoStorage.isMoved(key))) {
          others += 1;
          continue;
        }
        files += 1;
        if (commit) await storage.delete(key);
      }
    return { files, others };
  });
}
