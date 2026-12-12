import { describe, expect, it, vi } from "vitest";
import { MAX_UPLOAD_BYTES } from "@/lib/uploads";
import {
  contentTypeOf,
  POLL_LIMIT_MS,
  precheck,
  REJECT_MESSAGES,
  UPLOAD_MESSAGES,
  uploadImage,
  uploadListingPhoto,
  waitForUpload,
} from "./upload-client";

const SHOP = "0b6f1c2e-3d4a-4b5c-8d9e-0f1a2b3c4d5e";
const UPLOAD = "1c7a2d3e-4f5a-4b6c-9d0e-1f2a3b4c5d6e";

const ok = (data: unknown, status = 200): Response =>
  new Response(JSON.stringify({ data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const refused = (message: string, status = 400): Response =>
  new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION", message } }), { status });

const issued = {
  uploadId: UPLOAD,
  url: "https://storage.test/incoming/x?sig=1",
  headers: { "Content-Type": "image/jpeg", "Content-Length": "4321", "If-None-Match": "*" },
  expiresAt: "2026-12-01T10:05:00.000Z",
};
const state = (status: string, extra: object = {}) => ({
  uploadId: UPLOAD,
  status,
  reason: null,
  previewUrl: null,
  ...extra,
});

function photo(size = 1000, type = "image/jpeg", name = "shop.jpg"): Blob & { name: string } {
  const b = new Blob([new Uint8Array(size)], { type });
  return Object.assign(b, { name });
}

/** A scripted fetch: each call takes the next answer; records what was asked. */
function scripted(...answers: (Response | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init: init ?? {} });
    const next = answers.shift();
    if (!next) throw new Error(`unexpected fetch ${url}`);
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, calls };
}

const fast = { sleep: () => Promise.resolve() };

describe("[P2-05] upload client: prechecks", () => {
  it("takes the type from the file, and from a .heic/.heif name only when the browser gives none", () => {
    expect(contentTypeOf({ type: "image/png" })).toBe("image/png");
    expect(contentTypeOf({ type: "", name: "IMG_0001.HEIC" })).toBe("image/heic");
    expect(contentTypeOf({ type: "", name: "x.heif" })).toBe("image/heif");
    expect(contentTypeOf({ type: "", name: "logo.svg" })).toBeNull();
    expect(contentTypeOf({ type: "image/svg+xml", name: "logo.svg" })).toBeNull();
    expect(contentTypeOf({ type: "image/gif", name: "a.gif" })).toBeNull();
  });

  it("refuses wrong types, empty files and files over 8 MB before asking the server", async () => {
    expect(precheck({ type: "image/svg+xml", size: 10 })).toBe(UPLOAD_MESSAGES.type);
    expect(precheck({ type: "image/jpeg", size: 0 })).toBe(UPLOAD_MESSAGES.empty);
    expect(precheck({ type: "image/jpeg", size: MAX_UPLOAD_BYTES + 1 })).toBe(
      UPLOAD_MESSAGES.tooBig,
    );
    expect(precheck({ type: "image/jpeg", size: MAX_UPLOAD_BYTES })).toBeNull();
    const { fetch, calls } = scripted();
    const out = await uploadImage(
      { shopId: SHOP, purpose: "logo", file: photo(0) },
      { fetch, ...fast },
    );
    expect(out).toEqual({ ok: false, message: UPLOAD_MESSAGES.empty });
    expect(calls).toHaveLength(0);
  });
});

describe("[P2-05] upload client: the presign → PUT → submit → poll flow", () => {
  it("issues for the exact type and size, PUTs with only the signed headers and no cookies, then polls to ready", async () => {
    const { fetch, calls } = scripted(
      ok(issued, 201),
      new Response(null, { status: 200 }),
      ok(state("submitted")),
      ok(state("submitted")),
      ok(state("ready", { previewUrl: "https://cdn.test/public/shops/a/b/1280.webp" })),
    );
    const phases: string[] = [];
    const file = photo(4321);
    const out = await uploadImage(
      { shopId: SHOP, purpose: "cover", file, onPhase: (p) => phases.push(p) },
      { fetch, ...fast },
    );
    expect(out).toEqual({
      ok: true,
      uploadId: UPLOAD,
      previewUrl: "https://cdn.test/public/shops/a/b/1280.webp",
    });
    expect(phases).toEqual(["preparing", "uploading", "processing"]);
    expect(calls[0]?.url).toBe("/api/uploads");
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      shopId: SHOP,
      purpose: "cover",
      contentType: "image/jpeg",
      size: 4321,
    });
    expect(calls[1]?.url).toBe(issued.url);
    expect(calls[1]?.init).toMatchObject({
      method: "PUT",
      headers: { "Content-Type": "image/jpeg", "If-None-Match": "*" },
      credentials: "omit",
    });
    expect(calls[1]?.init.headers).not.toHaveProperty("Content-Length");
    expect(calls[1]?.init.body).toBe(file);
    expect(calls[2]?.url).toBe("/api/uploads/submit");
    expect(calls[3]?.url).toBe(`/api/uploads/state?shopId=${SHOP}&uploadId=${UPLOAD}`);
  });

  it("shows the server's words when it refuses to issue (gallery full, owner only)", async () => {
    const { fetch } = scripted(
      refused("The gallery holds 6 photos. Remove one to add another.", 409),
    );
    const out = await uploadImage(
      { shopId: SHOP, purpose: "gallery", file: photo() },
      { fetch, ...fast },
    );
    expect(out).toEqual({
      ok: false,
      message: "The gallery holds 6 photos. Remove one to add another.",
    });
  });

  it("a refused PUT (expired link, wrong size or type at storage) is a network message and never submitted", async () => {
    const { fetch, calls } = scripted(ok(issued, 201), new Response("<Error/>", { status: 403 }));
    const out = await uploadImage(
      { shopId: SHOP, purpose: "logo", file: photo() },
      { fetch, ...fast },
    );
    expect(out).toEqual({ ok: false, message: UPLOAD_MESSAGES.network, uploadId: UPLOAD });
    expect(calls).toHaveLength(2);
  });

  it("a dropped connection during the PUT says so", async () => {
    const { fetch } = scripted(ok(issued, 201), new TypeError("Failed to fetch"));
    const out = await uploadImage(
      { shopId: SHOP, purpose: "logo", file: photo() },
      { fetch, ...fast },
    );
    expect(out).toEqual({ ok: false, message: UPLOAD_MESSAGES.network, uploadId: UPLOAD });
  });

  it.each(Object.entries(REJECT_MESSAGES))(
    "turns the job's refusal %s into words",
    async (reason, words) => {
      const { fetch } = scripted(
        ok(issued, 201),
        new Response(null, { status: 200 }),
        ok(state("rejected", { reason })),
      );
      const out = await uploadImage(
        { shopId: SHOP, purpose: "gallery", file: photo() },
        { fetch, ...fast },
      );
      expect(out).toEqual({ ok: false, message: words, uploadId: UPLOAD });
    },
  );

  it("says it's slow (not failed) once the job has run past the polling limit", async () => {
    let t = 0;
    const { fetch } = scripted(
      ok(issued, 201),
      new Response(null, { status: 200 }),
      ok(state("submitted")),
      ok(state("submitted")),
    );
    const out = await uploadImage(
      { shopId: SHOP, purpose: "logo", file: photo() },
      {
        fetch,
        sleep: () => Promise.resolve(),
        now: () => {
          t += POLL_LIMIT_MS / 1.5;
          return t;
        },
      },
    );
    expect(out).toEqual({ ok: false, message: UPLOAD_MESSAGES.slow, uploadId: UPLOAD });
  });

  it("stops after the submit when asked (receipt photos), returning the upload id", async () => {
    const { fetch, calls } = scripted(
      ok(issued, 201),
      new Response(null, { status: 200 }),
      ok(state("submitted")),
    );
    const out = await uploadImage(
      { shopId: SHOP, purpose: "receipt", file: photo(), waitForReady: false },
      { fetch, ...fast },
    );
    expect(out).toEqual({ ok: true, uploadId: UPLOAD, previewUrl: null });
    expect(calls).toHaveLength(3);
  });

  it("an abort rejects instead of reporting a failure", async () => {
    const ctrl = new AbortController();
    const fetch = vi.fn(() => {
      ctrl.abort();
      return Promise.reject(new DOMException("Aborted", "AbortError"));
    }) as unknown as typeof globalThis.fetch;
    await expect(
      uploadImage(
        { shopId: SHOP, purpose: "logo", file: photo(), signal: ctrl.signal },
        { fetch, ...fast },
      ),
    ).rejects.toThrow("Aborted");
  });
});

describe("[P3-04] waiting for a rendered banner", () => {
  it("[P3-04] polls the state until ready and returns its picture", async () => {
    const { fetch, calls } = scripted(
      ok(state("submitted")),
      ok(state("ready", { previewUrl: "https://cdn.test/b.webp" })),
    );
    const out = await waitForUpload({ shopId: SHOP, uploadId: UPLOAD }, { fetch, ...fast });
    expect(out).toEqual({ ok: true, uploadId: UPLOAD, previewUrl: "https://cdn.test/b.webp" });
    expect(calls.map((c) => c.url)).toEqual([
      `/api/uploads/state?shopId=${SHOP}&uploadId=${UPLOAD}`,
      `/api/uploads/state?shopId=${SHOP}&uploadId=${UPLOAD}`,
    ]);
  });

  it("[P3-04] a failed render and a refused poll come back as words, with the upload id", async () => {
    const failed = scripted(ok(state("failed")));
    expect(
      await waitForUpload({ shopId: SHOP, uploadId: UPLOAD }, { fetch: failed.fetch, ...fast }),
    ).toEqual({ ok: false, message: UPLOAD_MESSAGES.failed, uploadId: UPLOAD });
    const gone = scripted(refused("Not found."));
    expect(
      await waitForUpload({ shopId: SHOP, uploadId: UPLOAD }, { fetch: gone.fetch, ...fast }),
    ).toEqual({ ok: false, message: "Not found.", uploadId: UPLOAD });
  });

  it("[P3-04] gives up with the slow message after the poll limit", async () => {
    let t = 0;
    const { fetch } = scripted(...Array.from({ length: 5 }, () => ok(state("submitted"))));
    const out = await waitForUpload(
      { shopId: SHOP, uploadId: UPLOAD },
      {
        fetch,
        sleep: () => Promise.resolve(),
        now: () => (t += POLL_LIMIT_MS / 2),
      },
    );
    expect(out).toEqual({ ok: false, message: UPLOAD_MESSAGES.slow, uploadId: UPLOAD });
  });

  it("[P3-04] the caller's words replace the photo words for a failed and a slow render (fix-qa-1212 Owner 3)", async () => {
    const words = { failed: "Banner failed.", slow: "Banner slow." };
    const failed = scripted(ok(state("failed")));
    expect(
      await waitForUpload(
        { shopId: SHOP, uploadId: UPLOAD, words },
        { fetch: failed.fetch, ...fast },
      ),
    ).toEqual({ ok: false, message: "Banner failed.", uploadId: UPLOAD });
    // A refusal with no words of its own (a bad spec, a scope mismatch) gets the caller's words too.
    const rejected = scripted(ok(state("rejected", { reason: "bad_spec" })));
    expect(
      await waitForUpload(
        { shopId: SHOP, uploadId: UPLOAD, words },
        { fetch: rejected.fetch, ...fast },
      ),
    ).toEqual({ ok: false, message: "Banner failed.", uploadId: UPLOAD });
    let t = 0;
    const slow = scripted(...Array.from({ length: 5 }, () => ok(state("submitted"))));
    expect(
      await waitForUpload(
        { shopId: SHOP, uploadId: UPLOAD, words },
        { fetch: slow.fetch, sleep: () => Promise.resolve(), now: () => (t += POLL_LIMIT_MS / 2) },
      ),
    ).toEqual({ ok: false, message: "Banner slow.", uploadId: UPLOAD });
  });
});

describe("[P4-01] upload client: a listing photo (the customer's own, no shop)", () => {
  it("issues, PUTs, submits and polls under /api/market/uploads with no shop id, and hands back the owner preview", async () => {
    const preview = `/api/market/uploads/preview?uploadId=${UPLOAD}`;
    const { fetch, calls } = scripted(
      ok(issued, 201),
      new Response(null, { status: 200 }),
      ok(state("submitted")),
      ok(state("ready", { previewUrl: preview })),
    );
    const out = await uploadListingPhoto({ file: photo(4321) }, { fetch, ...fast });
    expect(out).toEqual({ ok: true, uploadId: UPLOAD, previewUrl: preview });
    expect(calls.map((c) => c.url)).toEqual([
      "/api/market/uploads",
      issued.url,
      "/api/market/uploads/submit",
      `/api/market/uploads/state?uploadId=${UPLOAD}`,
    ]);
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      contentType: "image/jpeg",
      size: 4321,
    });
    expect(JSON.parse(calls[2]?.init.body as string)).toEqual({ uploadId: UPLOAD });
  });

  it("a rejected listing photo comes back with the job's reason in words", async () => {
    const { fetch } = scripted(
      ok(issued, 201),
      new Response(null, { status: 200 }),
      ok(state("rejected", { reason: "animated" })),
    );
    const out = await uploadListingPhoto({ file: photo(4321) }, { fetch, ...fast });
    expect(out).toEqual({ ok: false, message: REJECT_MESSAGES.animated, uploadId: UPLOAD });
  });
});
