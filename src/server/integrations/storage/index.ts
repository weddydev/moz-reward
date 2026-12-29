import "server-only";
import { Readable } from "node:stream";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  NoSuchKey,
  NotFound,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { env } from "@/server/env";

export type StoredObject = { body: Buffer; contentType: string | undefined };

export interface StorageProvider {
  /**
   * `body` may be chunks (P2-C close M5: the DSAR zip): they are streamed with their total length, never copied
   * into one buffer.
   */
  put(key: string, body: Buffer | readonly Uint8Array[], contentType: string): Promise<void>;
  /** With `maxBytes`, refuses a bigger object (`ObjectTooLarge`) before its body is read. */
  get(key: string, maxBytes?: number): Promise<StoredObject | null>;
  delete(key: string): Promise<void>;
  /** Deletes every object under `prefix` (which must end in `/`); returns how many were deleted. */
  deletePrefix(prefix: string): Promise<number>;
  /** P2-06: whether an object exists (HEAD; no body read). */
  exists(key: string): Promise<boolean>;
  /** P2-06: the keys under `prefix` (which must end in `/`), at most `max`. */
  list(prefix: string, max?: number): Promise<string[]>;
}

const TIMEOUT_MS = 15_000;
/** Relative keys made of safe segments only: no leading slash, no `.`/`..` segments, no backslashes. */
const SAFE_KEY = /^(?!\/)(?!.*(?:^|\/)\.{1,2}(?:\/|$))[A-Za-z0-9._\-/]+$/;

function assertKey(key: string): void {
  if (!SAFE_KEY.test(key) || key.length > 512)
    throw new Error(`invalid storage key: ${JSON.stringify(key)}`);
}

type Bucket = { client: S3Client; bucket: string };
const cached = new Map<"public" | "private", Bucket>();

function settings(which: "public" | "private") {
  const e = env();
  return {
    e,
    bucket: which === "public" ? e.S3_BUCKET : e.S3_PRIVATE_BUCKET,
    keyId: (which === "private" && e.S3_PRIVATE_ACCESS_KEY_ID) || e.S3_ACCESS_KEY_ID,
    secret: (which === "private" && e.S3_PRIVATE_SECRET_ACCESS_KEY) || e.S3_SECRET_ACCESS_KEY,
  };
}

/**
 * Whether this environment has the bucket at all (endpoint, bucket and a key), by the same test the providers
 * refuse on. For callers with a documented no-storage path only (the demo seed's banners on staging before
 * H-08b, KI-235); every read and write still refuses when this is false.
 */
export function storageConfigured(which: "public" | "private"): boolean {
  const { e, bucket, keyId, secret } = settings(which);
  return Boolean(bucket && e.S3_ENDPOINT && keyId && secret);
}

/** One S3-compatible provider: MinIO in local/test (TESTING §9), Cloudflare R2 in staging/production. */
function s3(which: "public" | "private"): Bucket {
  const hit = cached.get(which);
  if (hit) return hit;
  const { e, bucket, keyId, secret } = settings(which);
  if (!bucket || !e.S3_ENDPOINT || !keyId || !secret) {
    throw new Error(
      which === "public"
        ? "Storage is not configured (S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY)"
        : "Private storage is not configured (S3_ENDPOINT, S3_PRIVATE_BUCKET and a key)",
    );
  }
  const made: Bucket = {
    bucket,
    client: new S3Client({
      endpoint: e.S3_ENDPOINT,
      region: e.S3_REGION,
      forcePathStyle: e.S3_FORCE_PATH_STYLE,
      credentials: { accessKeyId: keyId, secretAccessKey: secret },
      // Set explicitly (SECURITY §14): the SDK's default (WHEN_SUPPORTED) adds x-amz-checksum-* to presigned
      // PUTs, which R2 and MinIO refuse from a browser; integrity comes from the signed exact length instead.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    }),
  };
  cached.set(which, made);
  return made;
}

const signal = (): AbortSignal => AbortSignal.timeout(TIMEOUT_MS);

function provider(which: "public" | "private"): StorageProvider {
  return {
    async put(key, body, contentType) {
      assertKey(key);
      const { client, bucket } = s3(which);
      const payload = Buffer.isBuffer(body)
        ? { Body: body }
        : {
            Body: Readable.from(body, { objectMode: false }),
            ContentLength: body.reduce((n, c) => n + c.length, 0),
          };
      await client.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, ...payload, ContentType: contentType }),
        { abortSignal: signal() },
      );
    },
    async get(key, maxBytes) {
      assertKey(key);
      const { client, bucket } = s3(which);
      try {
        const res = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), {
          abortSignal: signal(),
        });
        if (maxBytes !== undefined && !((res.ContentLength ?? Infinity) <= maxBytes)) {
          (res.Body as Readable | undefined)?.destroy();
          throw new ObjectTooLarge();
        }
        const bytes = await res.Body?.transformToByteArray();
        return { body: Buffer.from(bytes ?? []), contentType: res.ContentType };
      } catch (err) {
        if (err instanceof NoSuchKey) return null;
        throw err;
      }
    },
    async delete(key) {
      assertKey(key);
      const { client, bucket } = s3(which);
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), {
        abortSignal: signal(),
      });
    },
    async deletePrefix(prefix) {
      assertKey(prefix);
      if (!prefix.endsWith("/") || prefix.split("/").filter(Boolean).length < 2)
        throw new Error(`deletePrefix needs a folder at least two levels deep: ${prefix}`);
      const { client, bucket } = s3(which);
      let deleted = 0;
      let token: string | undefined;
      do {
        const page = await client.send(
          new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }),
          { abortSignal: signal() },
        );
        // One by one: DeleteObjects needs a checksum header the WHEN_REQUIRED client setting leaves to us.
        for (const o of page.Contents ?? []) {
          if (!o.Key?.startsWith(prefix)) continue;
          await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: o.Key }), {
            abortSignal: signal(),
          });
          deleted += 1;
        }
        token = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (token);
      return deleted;
    },
    async exists(key) {
      assertKey(key);
      const { client, bucket } = s3(which);
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), {
          abortSignal: signal(),
        });
        return true;
      } catch (err) {
        if (err instanceof NotFound || err instanceof NoSuchKey) return false;
        if (err instanceof S3ServiceException && err.$metadata.httpStatusCode === 404) return false;
        throw err;
      }
    },
    async list(prefix, max = 100) {
      assertKey(prefix);
      if (!prefix.endsWith("/")) throw new Error(`list needs a folder: ${prefix}`);
      const { client, bucket } = s3(which);
      const page = await client.send(
        new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, MaxKeys: max }),
        { abortSignal: signal() },
      );
      return (page.Contents ?? []).flatMap((o) => (o.Key?.startsWith(prefix) ? [o.Key] : []));
    },
  };
}

/** The uploads bucket: its `public/` files are served by the CDN origin (ARCHITECTURE §8). */
export const storage: StorageProvider = provider("public");

/**
 * The private bucket (P1-12): files only the app streams after an authorisation check (receipt PDFs). It never
 * gets a public domain; env refuses it being the same bucket as `storage`.
 */
export const privateStorage: StorageProvider = provider("private");

// ---------------------------------------------------------------- moved photos (T-34)

const MOVED_KEY = /^public\/shops\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[\w-]+\.(?:avif|webp)$/;
const MOVED_MARK = { "moz-shop-move": "import" } as const;

/**
 * TEMPORARY (T-34, removed after P6-01): the shop photos `shop-move import` brings. Written once (`If-None-Match: *`)
 * and marked, so a clean-up can tell its own files from every other.
 */
export const movedPhotoStorage = {
  /** False when there is a file under the key already; it is left as it is. */
  async putNew(key: string, body: Buffer, contentType: string): Promise<boolean> {
    assertKey(key);
    if (!MOVED_KEY.test(key)) throw new Error("moved photos go to a shop's folder only");
    const { client, bucket } = s3("public");
    try {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          Metadata: MOVED_MARK,
          IfNoneMatch: "*",
        }),
        { abortSignal: signal() },
      );
      return true;
    } catch (err) {
      if (statusOf(err) === 412) return false;
      throw err;
    }
  },
  /** Whether the file is there and the import wrote it. */
  async isMoved(key: string): Promise<boolean> {
    assertKey(key);
    if (!MOVED_KEY.test(key)) return false;
    const { client, bucket } = s3("public");
    try {
      const head = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), {
        abortSignal: signal(),
      });
      return head.Metadata?.["moz-shop-move"] === MOVED_MARK["moz-shop-move"];
    } catch (err) {
      if (statusOf(err) === 404) return false;
      throw err;
    }
  },
};

// ---------------------------------------------------------------- kit downloads (P2-06)

/** The kit files' keys in the private bucket: `kits/<shopId>/<poster|tent>-<hash>.pdf` (shop-kit.ts). */
export const KIT_KEY = /^kits\/[0-9a-f-]{36}\/(?:poster|tent)-[0-9a-f]{20}\.pdf$/;
/** How long a kit download link works: long enough for the browser to follow the redirect, no more. */
export const KIT_DOWNLOAD_EXPIRES_S = 60;

/** A short-lived presigned GET for one PDF in the private bucket, served as an attachment that nobody caches. */
function presignPdfDownload(key: string, fileName: string, expiresIn: number): Promise<string> {
  const { client, bucket } = s3("private");
  return getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentType: "application/pdf",
      ResponseContentDisposition: `attachment; filename="${fileName}"`,
      ResponseCacheControl: "private, no-store",
    }),
    { expiresIn },
  );
}

/**
 * P2-06: a short-lived presigned GET for one kit PDF in the private bucket. Only kit, invoice and (P2-14) tag
 * sheet keys are ever presigned: receipts and exports are streamed by the app after their own checks. The caller has already
 * authorised the shop the key belongs to.
 */
export async function presignKitDownload(
  key: string,
  fileName: string,
  expiresIn = KIT_DOWNLOAD_EXPIRES_S,
): Promise<string> {
  if (!KIT_KEY.test(key)) throw new Error(`not a kit key: ${key}`);
  if (!/^[a-z0-9-]+\.pdf$/.test(fileName)) throw new Error(`bad kit file name: ${fileName}`);
  return presignPdfDownload(key, fileName, expiresIn);
}

// ---------------------------------------------------------------- invoice downloads (P2-09)

/** An invoice PDF's key in the private bucket: `invoices/<shopId>/<invoiceId>[-<currency>].pdf` (invoicePdfKey). */
export const INVOICE_KEY = /^invoices\/[0-9a-f-]{36}\/[0-9a-f-]{36}(-(SAR|INR|PKR))?\.pdf$/;
/** How long an invoice download link works (P2-09 design "Downloads": 60 s). */
export const INVOICE_DOWNLOAD_EXPIRES_S = 60;

/** P2-09: a presigned GET for one invoice PDF (the caller has authorised the invoice and audited the download). */
export async function presignInvoiceDownload(key: string, fileName: string): Promise<string> {
  if (!INVOICE_KEY.test(key)) throw new Error(`not an invoice key: ${key}`);
  if (!/^invoice-MOZ-[0-9]{6,}\.pdf$/.test(fileName))
    throw new Error(`bad invoice file name: ${fileName}`);
  return presignPdfDownload(key, fileName, INVOICE_DOWNLOAD_EXPIRES_S);
}

// ---------------------------------------------------------------- credit note downloads (P2-12, C-133)

/** A credit note PDF's key in the private bucket: `credit-notes/<shopId>/<creditNoteId>[-<currency>].pdf` (creditNotePdfKey). */
export const CREDIT_NOTE_KEY = /^credit-notes\/[0-9a-f-]{36}\/[0-9a-f-]{36}(-(SAR|INR|PKR))?\.pdf$/;

/** P2-12: a presigned GET for one credit note PDF (the caller has authorised it and audited the download; 60 s). */
export async function presignCreditNoteDownload(key: string, fileName: string): Promise<string> {
  if (!CREDIT_NOTE_KEY.test(key)) throw new Error(`not a credit note key: ${key}`);
  if (!/^credit-note-CN-[0-9]{4}-[0-9]{5,}\.pdf$/.test(fileName))
    throw new Error(`bad credit note file name: ${fileName}`);
  return presignPdfDownload(key, fileName, INVOICE_DOWNLOAD_EXPIRES_S);
}

// ---------------------------------------------------------------- NFC tag batch sheets (P2-14)

/** A tag batch sheet's key in the private bucket: `tag-sheets/<batchId>.pdf` (tag-batch-job.ts). */
export const TAG_SHEET_KEY = /^tag-sheets\/[0-9a-f-]{36}\.pdf$/;
export const tagSheetKey = (batchId: string): string => `tag-sheets/${batchId}.pdf`;

/** P2-14: a 60 s presigned GET for one batch sheet (the caller has authorised an admin owner/support). */
export async function presignTagSheetDownload(key: string, fileName: string): Promise<string> {
  if (!TAG_SHEET_KEY.test(key)) throw new Error(`not a tag sheet key: ${key}`);
  if (!/^nfc-tags-[0-9a-f]{8}\.pdf$/.test(fileName))
    throw new Error(`bad tag sheet file name: ${fileName}`);
  return presignPdfDownload(key, fileName, KIT_DOWNLOAD_EXPIRES_S);
}

// ---------------------------------------------------------------- incoming uploads (P2-05)

export const PRESIGN_EXPIRES_S = 300;
const INCOMING = /^incoming\//;

export class ObjectTooLarge extends Error {
  constructor() {
    super("object larger than allowed");
    this.name = "ObjectTooLarge";
  }
}
export class ObjectChanged extends Error {
  constructor() {
    super("object changed since it was checked");
    this.name = "ObjectChanged";
  }
}

export type PresignedPut = { url: string; headers: Record<string, string>; expiresIn: number };
export type ObjectHead = { size: number; etag: string; contentType: string | undefined };

/**
 * Raw uploads (SECURITY §8, ARCHITECTURE §8): the browser PUTs straight into the **private** bucket's
 * `incoming/` prefix, so no unvalidated byte is ever in a bucket the CDN serves. Only the images job reads them.
 */
export interface IncomingStorage {
  /**
   * A presigned PUT that storage refuses unless Content-Type and Content-Length are exactly the declared ones,
   * and (If-None-Match: *) unless the key doesn't exist yet: one URL creates one object, once.
   */
  presignPut(
    key: string,
    opts: { contentType: string; size: number; expiresIn?: number; now?: Date },
  ): Promise<PresignedPut>;
  head(key: string): Promise<ObjectHead | null>;
  /** Streams the object, aborting past `maxBytes`; with `ifMatch`, refuses an object whose ETag changed. */
  getCapped(key: string, maxBytes: number, ifMatch?: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

function assertIncoming(key: string): void {
  assertKey(key);
  if (!INCOMING.test(key)) throw new Error("presigned uploads go to incoming/ only");
}

const statusOf = (err: unknown): number | undefined =>
  err instanceof S3ServiceException ? err.$metadata.httpStatusCode : undefined;

export const incomingStorage: IncomingStorage = {
  async presignPut(key, { contentType, size, expiresIn = PRESIGN_EXPIRES_S, now }) {
    assertIncoming(key);
    if (!Number.isInteger(size) || size < 1)
      throw new Error("presign: size must be a positive integer");
    const { client, bucket } = s3("private");
    const headers = {
      "Content-Type": contentType,
      "Content-Length": String(size),
      "If-None-Match": "*",
    };
    const url = await getSignedUrl(
      client,
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: size,
        IfNoneMatch: "*",
      }),
      {
        expiresIn,
        signableHeaders: new Set(["content-type", "content-length", "if-none-match"]),
        ...(now ? { signingDate: now } : {}),
      },
    );
    return { url, headers, expiresIn };
  },
  async head(key) {
    assertIncoming(key);
    const { client, bucket } = s3("private");
    try {
      const res = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), {
        abortSignal: signal(),
      });
      return { size: res.ContentLength ?? 0, etag: res.ETag ?? "", contentType: res.ContentType };
    } catch (err) {
      if (err instanceof NotFound || err instanceof NoSuchKey || statusOf(err) === 404) return null;
      throw err;
    }
  },
  async getCapped(key, maxBytes, ifMatch) {
    assertIncoming(key);
    const { client, bucket } = s3("private");
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort();
    }, TIMEOUT_MS);
    try {
      const res = await client
        .send(new GetObjectCommand({ Bucket: bucket, Key: key, IfMatch: ifMatch }), {
          abortSignal: controller.signal,
        })
        .catch((err: unknown) => {
          if (statusOf(err) === 412) throw new ObjectChanged();
          throw err;
        });
      if ((res.ContentLength ?? 0) > maxBytes) throw new ObjectTooLarge();
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of res.Body as AsyncIterable<Uint8Array>) {
        total += chunk.byteLength;
        if (total > maxBytes) throw new ObjectTooLarge();
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks, total);
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  },
  delete: (key) => {
    assertIncoming(key);
    return privateStorage.delete(key);
  },
};
