// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { DOWNLOAD_COPY, fetchFileDownload, fileNameFrom } from "./file-download";

/**
 * fix-qa-1212 group 1 (Customer 4, Admin 1): a PDF download is a button that fetches the route and says what
 * happened in the page, never a navigation to the API's JSON. 200 PDF → saved; 200 `{ url }` (a presigned file,
 * asked for with `Accept: application/json`) → opened; NOT_READY → still being prepared; FILE_FAILED → couldn't
 * prepare; anything else → a plain message.
 */
const pdf = (disposition = 'attachment; filename="receipt-1042.pdf"'): Response =>
  new Response(new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])], { type: "application/pdf" }), {
    status: 200,
    headers: { "Content-Type": "application/pdf", "Content-Disposition": disposition },
  });
const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
const deps = (res: Response | Error) => ({
  fetchImpl: vi.fn(async () => {
    if (res instanceof Error) throw res;
    return res;
  }),
  save: vi.fn(),
  open: vi.fn(),
});

describe("[P1-12] file downloads (fix-qa-1212): fetch, then save or say why not", () => {
  it("saves a PDF body under the server's file name, asking for JSON errors", async () => {
    const d = deps(pdf());
    expect(await fetchFileDownload("/api/me/receipts/r1/pdf", d)).toEqual({ kind: "saved" });
    expect(d.fetchImpl).toHaveBeenCalledWith("/api/me/receipts/r1/pdf", {
      credentials: "same-origin",
      headers: { Accept: "application/json, application/pdf" },
    });
    const file = d.save.mock.calls[0]?.[0] as File;
    expect(file.name).toBe("receipt-1042.pdf");
    expect(file.type).toBe("application/pdf");
    expect(d.open).not.toHaveBeenCalled();
  });

  it("opens a presigned file URL the route answers with", async () => {
    const d = deps(json(200, { url: "https://files.example/inv.pdf?sig=1" }));
    expect(await fetchFileDownload("/api/admin/invoices/i1", d)).toEqual({ kind: "saved" });
    expect(d.open).toHaveBeenCalledWith("https://files.example/inv.pdf?sig=1");
    expect(d.save).not.toHaveBeenCalled();
  });

  it.each([
    ["receipt (404)", 404],
    ["invoice (409)", 409],
  ])(
    "NOT_READY from a %s is 'still being prepared', with the server's words",
    async (_n, status) => {
      const d = deps(
        json(status, {
          error: { code: "NOT_READY", message: "Your receipt is still being prepared." },
        }),
      );
      expect(await fetchFileDownload("/x", d)).toEqual({
        kind: "preparing",
        message: "Your receipt is still being prepared.",
      });
    },
  );

  it("FILE_FAILED is 'couldn't prepare the file': one of two fixed sentences, never the server's other text", async () => {
    const d = deps(json(409, { error: { code: "FILE_FAILED", message: "ignored" } }));
    expect(await fetchFileDownload("/x", d)).toEqual({
      kind: "failed",
      message: "Couldn’t prepare the file.",
    });
    const told = deps(
      json(409, { error: { code: "FILE_FAILED", message: DOWNLOAD_COPY.failedTeamTold } }),
    );
    expect(await fetchFileDownload("/x", told)).toEqual({
      kind: "failed",
      message: "Couldn’t prepare the file. Our team has been told.",
    });
  });

  it("a 401 says the session ended", async () => {
    const d = deps(json(401, { error: { code: "UNAUTHENTICATED", message: "x" } }));
    expect(await fetchFileDownload("/x", d)).toEqual({ kind: "signed-out" });
  });

  it.each([
    [
      "a JSON error keeps its message",
      json(429, { error: { code: "RATE_LIMITED", message: "Too many tries. Wait a minute." } }),
      "Too many tries. Wait a minute.",
    ],
    [
      "a non-JSON error is generic",
      new Response("<html>", { status: 502 }),
      "We couldn’t download the file. Please try again.",
    ],
    [
      "a 200 that is neither PDF nor a URL is generic",
      json(200, { nope: true }),
      "We couldn’t download the file. Please try again.",
    ],
    [
      "a URL that isn't https is refused",
      json(200, { url: "javascript:alert(1)" }),
      "We couldn’t download the file. Please try again.",
    ],
  ])("%s", async (_n, res, message) => {
    const d = deps(res);
    expect(await fetchFileDownload("/x", d)).toEqual({ kind: "error", message });
    expect(d.save).not.toHaveBeenCalled();
    expect(d.open).not.toHaveBeenCalled();
  });

  it("a network failure is generic", async () => {
    const d = deps(new TypeError("Failed to fetch"));
    expect(await fetchFileDownload("/x", d)).toEqual({
      kind: "error",
      message: "We couldn’t download the file. Please try again.",
    });
  });

  it.each([
    ['attachment; filename="receipt-7.pdf"', "receipt-7.pdf"],
    ["attachment; filename=invoice-MOZ-0001.pdf", "invoice-MOZ-0001.pdf"],
    ['attachment; filename="../../etc/passwd"', "download.pdf"],
    [null, "download.pdf"],
  ])("file name from %s → %s", (header, name) => {
    expect(fileNameFrom(header)).toBe(name);
  });
});
