import {
  MAX_UPLOAD_BYTES,
  UPLOAD_CONTENT_TYPES,
  type UploadContentType,
  type UploadPurpose,
  type UploadStatus,
} from "@/lib/uploads";

/**
 * The browser side of the upload pipeline (P2-05, SECURITY §8, ARCHITECTURE §8): ask `/api/uploads` for a presigned
 * PUT signed for this exact type and size, PUT the bytes straight to storage, tell `/api/uploads/submit` it arrived,
 * then poll `/api/uploads/state` until the image job settles. Settings photos use it now; the reward image (C-61)
 * and the approve form's receipt photo (C-96) reuse it. The server decides everything; this only reports words.
 */

export type UploadPhase = "preparing" | "uploading" | "processing";

export type UploadOutcome =
  | { ok: true; uploadId: string; previewUrl: string | null }
  /** `uploadId` is set once one was issued (a receipt photo can still be refused after it). */
  | { ok: false; message: string; uploadId?: string };

type Issued = { uploadId: string; url: string; headers: Record<string, string> };
type State = {
  uploadId: string;
  status: UploadStatus;
  reason: string | null;
  previewUrl: string | null;
};

export const UPLOAD_MESSAGES = {
  type: "Choose a JPEG, PNG, WebP or HEIC photo.",
  empty: "That file is empty. Choose another photo.",
  tooBig: "That photo is over 8 MB. Choose a smaller one.",
  network: "The photo didn't upload. Check your connection and try again.",
  slow: "Your photo is taking longer than usual. Reload the page in a minute to see it.",
  failed: "We couldn't process that photo. Please try again.",
  expired: "This upload has expired. Please choose the photo again.",
  discarded: "That photo was removed before it finished.",
} as const;

/** The image job's refusal reasons (src/server/images/rejected.ts) in words. */
export const REJECT_MESSAGES: Readonly<Record<string, string>> = {
  empty: UPLOAD_MESSAGES.empty,
  too_large: UPLOAD_MESSAGES.tooBig,
  type_mismatch:
    "That file isn't the kind of image its name says. Choose a JPEG, PNG, WebP or HEIC photo.",
  animated: "Animated images can't be used. Choose a still photo.",
  too_many_pixels: "That image is too large (over 50 megapixels or 8192 pixels on a side).",
  too_small: "That image is too small. Choose one at least 32 pixels on each side.",
  undecodable: "We couldn't read that image. It may be damaged; try another.",
};

const SETTLED: readonly UploadStatus[] = ["ready", "rejected", "failed", "expired", "discarded"];

/** Some browsers give HEIC files no type: take it from the name, and only for the HEIC family. */
export function contentTypeOf(file: { type: string; name?: string }): UploadContentType | null {
  const t = file.type.toLowerCase();
  if ((UPLOAD_CONTENT_TYPES as readonly string[]).includes(t)) return t as UploadContentType;
  if (t === "" && file.name) {
    const ext = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
    if (ext === "heic") return "image/heic";
    if (ext === "heif") return "image/heif";
  }
  return null;
}

/** The quick checks the server repeats: type, empty, over the size limit. Null when it may go. */
export function precheck(file: { type: string; size: number; name?: string }): string | null {
  if (!contentTypeOf(file)) return UPLOAD_MESSAGES.type;
  if (file.size <= 0) return UPLOAD_MESSAGES.empty;
  if (file.size > MAX_UPLOAD_BYTES) return UPLOAD_MESSAGES.tooBig;
  return null;
}

/** A message for a settled state that isn't `ready`. */
export function stateMessage(s: Pick<State, "status" | "reason">): string {
  if (s.status === "rejected") return REJECT_MESSAGES[s.reason ?? ""] ?? UPLOAD_MESSAGES.failed;
  if (s.status === "expired") return UPLOAD_MESSAGES.expired;
  if (s.status === "discarded") return UPLOAD_MESSAGES.discarded;
  return UPLOAD_MESSAGES.failed;
}

type Deps = {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};

const DEFAULT_DEPS: Deps = {
  fetch: (...a) => fetch(...a),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};

/** How long the page waits for the image job before saying it's slow (the job retries on its own). */
export const POLL_LIMIT_MS = 60_000;
const POLL_STEPS_MS = [400, 600, 900, 1_200, 1_500, 2_000];

class Refused extends Error {}

async function api<T>(d: Deps, url: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await d.fetch(url, { ...init, signal: signal ?? null, credentials: "same-origin" });
  } catch (err) {
    if (signal?.aborted) throw err;
    throw new Refused(UPLOAD_MESSAGES.network);
  }
  const body = (await res.json().catch(() => null)) as {
    data?: T;
    error?: { message?: string };
  } | null;
  if (!res.ok || !body || body.data === undefined)
    throw new Refused(body?.error?.message ?? UPLOAD_MESSAGES.failed);
  return body.data;
}

/**
 * The signed headers a browser may set. `Content-Length` and `Host` are signed too but are the browser's own
 * (forbidden request headers): it sends the Blob's size, which is the size that was signed.
 */
export const putHeaders = (signed: Record<string, string>): Record<string, string> =>
  Object.fromEntries(
    Object.entries(signed).filter(([k]) => !["content-length", "host"].includes(k.toLowerCase())),
  );

const json = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** Polls the upload's state until the image job settles it (or the page gives up waiting). */
/**
 * Where an upload's requests go: a shop's (`/api/uploads`, with its `shopId` on every request) or, P4-01 step G2, a
 * customer's listing photo (`/api/market/uploads`, the caller's own account decides everything).
 */
type Endpoint = { base: string; extra: Record<string, string> };
const shopEndpoint = (shopId: string): Endpoint => ({ base: "/api/uploads", extra: { shopId } });
const MARKET_ENDPOINT: Endpoint = { base: "/api/market/uploads", extra: {} };

/** Words a caller may put in place of the photo words: for a failed (or unexplained) and a slow result. */
export type SettleWords = { failed: string; slow: string };

async function settle(
  d: Deps,
  endpoint: Endpoint,
  first: State,
  signal?: AbortSignal,
  words?: SettleWords,
): Promise<UploadOutcome> {
  const { uploadId } = first;
  let state = first;
  const started = d.now();
  let step = 0;
  while (!SETTLED.includes(state.status)) {
    if (d.now() - started > POLL_LIMIT_MS)
      return { ok: false, message: words?.slow ?? UPLOAD_MESSAGES.slow, uploadId };
    await d.sleep(POLL_STEPS_MS[Math.min(step++, POLL_STEPS_MS.length - 1)] ?? 2_000);
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const q = new URLSearchParams({ ...endpoint.extra, uploadId });
    state = await api<State>(
      d,
      `${endpoint.base}/state?${q.toString()}`,
      { method: "GET" },
      signal,
    );
  }
  if (state.status !== "ready") {
    const message = stateMessage(state);
    return {
      ok: false,
      message: words && message === UPLOAD_MESSAGES.failed ? words.failed : message,
      uploadId,
    };
  }
  return { ok: true, uploadId, previewUrl: state.previewUrl };
}

/**
 * P3-04: waits for an upload the server made itself (a rendered offer banner: `renderBannerAction` issued it and
 * queued the job) until it is ready. Same polling as a photo; `words` replaces the photo words for a failed (a job
 * that failed for good reads as `failed`, fix-qa-1212 Owner 3) or slow render. Never throws but for an abort.
 */
export async function waitForUpload(
  args: { shopId: string; uploadId: string; signal?: AbortSignal; words?: SettleWords },
  deps: Partial<Deps> = {},
): Promise<UploadOutcome> {
  const d = { ...DEFAULT_DEPS, ...deps };
  const { shopId, uploadId, signal, words } = args;
  try {
    return await settle(
      d,
      shopEndpoint(shopId),
      { uploadId, status: "issued", reason: null, previewUrl: null },
      signal,
      words,
    );
  } catch (err) {
    if (err instanceof Refused) return { ok: false, message: err.message, uploadId };
    throw err;
  }
}

/**
 * Uploads one image for `purpose` and waits until the server has processed it. Never throws for a refusal or a
 * network failure (the outcome carries the words); an abort rejects with the AbortError.
 */
export async function uploadImage(
  args: {
    shopId: string;
    purpose: UploadPurpose;
    file: Blob & { name?: string };
    signal?: AbortSignal;
    onPhase?: (p: UploadPhase) => void;
    /** Stop after the submit (a receipt photo is checked by the approval itself). */
    waitForReady?: boolean;
  },
  deps: Partial<Deps> = {},
): Promise<UploadOutcome> {
  const { shopId, purpose, file, signal, onPhase, waitForReady = true } = args;
  return uploadTo(shopEndpoint(shopId), { purpose }, { file, signal, onPhase, waitForReady }, deps);
}

/**
 * P4-01 step G2: one listing photo for the sell form (`/api/market/uploads`, the customer's own account; no shop).
 * Same checks, phases and words as a shop's photo; the ready photo's preview is the owner's streamed one.
 */
export async function uploadListingPhoto(
  args: {
    file: Blob & { name?: string };
    signal?: AbortSignal;
    onPhase?: (p: UploadPhase) => void;
  },
  deps: Partial<Deps> = {},
): Promise<UploadOutcome> {
  return uploadTo(MARKET_ENDPOINT, {}, { ...args, waitForReady: true }, deps);
}

async function uploadTo(
  endpoint: Endpoint,
  issueExtra: Record<string, string>,
  args: {
    file: Blob & { name?: string };
    signal?: AbortSignal | undefined;
    onPhase?: ((p: UploadPhase) => void) | undefined;
    waitForReady: boolean;
  },
  deps: Partial<Deps>,
): Promise<UploadOutcome> {
  const d = { ...DEFAULT_DEPS, ...deps };
  const { file, signal, onPhase, waitForReady } = args;
  const early = precheck(file);
  const contentType = contentTypeOf(file);
  if (early || !contentType) return { ok: false, message: early ?? UPLOAD_MESSAGES.type };
  let uploadId: string | undefined;
  try {
    onPhase?.("preparing");
    const issued = await api<Issued>(
      d,
      endpoint.base,
      json({ ...endpoint.extra, ...issueExtra, contentType, size: file.size }),
      signal,
    );
    uploadId = issued.uploadId;
    onPhase?.("uploading");
    let put: Response;
    try {
      // Exactly the signed headers (content-type, content-length is the browser's, if-none-match); no credentials.
      put = await d.fetch(issued.url, {
        method: "PUT",
        headers: putHeaders(issued.headers),
        body: file,
        signal: signal ?? null,
        credentials: "omit",
      });
    } catch (err) {
      if (signal?.aborted) throw err;
      return { ok: false, message: UPLOAD_MESSAGES.network, uploadId };
    }
    if (!put.ok) return { ok: false, message: UPLOAD_MESSAGES.network, uploadId };
    onPhase?.("processing");
    const state = await api<State>(
      d,
      `${endpoint.base}/submit`,
      json({ ...endpoint.extra, uploadId }),
      signal,
    );
    if (!waitForReady) return { ok: true, uploadId, previewUrl: state.previewUrl };
    return await settle(d, endpoint, state, signal);
  } catch (err) {
    if (err instanceof Refused)
      return uploadId
        ? { ok: false, message: err.message, uploadId }
        : { ok: false, message: err.message };
    throw err;
  }
}
