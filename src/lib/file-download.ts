/**
 * A file download that stays in the page (fix-qa-1212 group 1: Customer 4, Admin 1). The button fetches the file
 * route instead of navigating to it, so a file that isn't ready (or whose job failed for good) is a message beside
 * the button, never the API's JSON in a tab. The route answers one of:
 * - 200 `application/pdf` (receipts: the body itself) → saved through `<a download>`;
 * - 200 `{ url }` (invoices, credit notes: asked with `Accept: application/json`, a 60 s presigned https GET) → opened;
 * - an error `{ error: { code, message } }`: `NOT_READY` (being prepared), `FILE_FAILED` (the job dead-lettered).
 */

export type DownloadResult =
  | { kind: "saved" }
  | { kind: "preparing"; message: string }
  | { kind: "failed"; message: string }
  | { kind: "signed-out" }
  | { kind: "error"; message: string };

export const DOWNLOAD_COPY = {
  generic: "We couldn’t download the file. Please try again.",
  preparing: "Still being prepared. Please try again in a minute.",
  failed: "Couldn’t prepare the file.",
  /** For a caller who can't ask again (a shop owner's invoice): the job is on the admins' System page. */
  failedTeamTold: "Couldn’t prepare the file. Our team has been told.",
  signedOut: "Your session has ended. Sign in again to download it.",
} as const;

/** Saves a file through a temporary object URL and `<a download>` (works without a user gesture). */
export function downloadFile(file: File, doc: Document = document): void {
  const url = URL.createObjectURL(file);
  const a = doc.createElement("a");
  a.href = url;
  a.download = file.name;
  a.rel = "noopener";
  a.hidden = true;
  doc.body.append(a);
  a.click();
  a.remove();
  // Give the browser time to start the download before the URL goes.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 30_000);
}

const SAFE_NAME = /^[A-Za-z0-9._-]{1,80}$/;

/** The file name from `Content-Disposition`, when it is a plain name (no paths); else `download.pdf`. */
export function fileNameFrom(disposition: string | null): string {
  const match = /filename="?([^";]+)"?/i.exec(disposition ?? "");
  const name = match?.[1]?.trim() ?? "";
  return SAFE_NAME.test(name) && !name.startsWith(".") ? name : "download.pdf";
}

type ErrorBody = { error?: { code?: unknown; message?: unknown } };

const readJson = async (res: Response): Promise<unknown> => {
  try {
    return await res.json();
  } catch {
    return null;
  }
};

const isRecord = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null && !Array.isArray(x);

export type DownloadDeps = {
  fetchImpl?: typeof fetch;
  save?: (file: File) => void;
  /** Opens a presigned file URL (the browser downloads it: the store sends `attachment`). */
  open?: (url: string) => void;
};

export async function fetchFileDownload(
  href: string,
  {
    fetchImpl = fetch,
    save = (f) => {
      downloadFile(f);
    },
    open = (u) => {
      window.location.assign(u);
    },
  }: DownloadDeps = {},
): Promise<DownloadResult> {
  let res: Response;
  try {
    res = await fetchImpl(href, {
      credentials: "same-origin",
      headers: { Accept: "application/json, application/pdf" },
    });
  } catch {
    return { kind: "error", message: DOWNLOAD_COPY.generic };
  }
  const type = res.headers.get("content-type") ?? "";
  if (res.ok && type.startsWith("application/pdf")) {
    const blob = await res.blob();
    save(
      new File([blob], fileNameFrom(res.headers.get("content-disposition")), {
        type: "application/pdf",
      }),
    );
    return { kind: "saved" };
  }
  if (res.status === 401) return { kind: "signed-out" };
  const body = type.includes("json") ? await readJson(res) : null;
  if (res.ok) {
    const url = isRecord(body) ? body.url : undefined;
    if (typeof url === "string" && url.startsWith("https://")) {
      open(url);
      return { kind: "saved" };
    }
    return { kind: "error", message: DOWNLOAD_COPY.generic };
  }
  const error = isRecord(body) ? (body as ErrorBody).error : undefined;
  const code = isRecord(error) ? error.code : undefined;
  const message = isRecord(error) && typeof error.message === "string" ? error.message : null;
  // S5: one of two fixed sentences, never text the server made up from the job's error.
  if (code === "FILE_FAILED")
    return {
      kind: "failed",
      message:
        message === DOWNLOAD_COPY.failedTeamTold
          ? DOWNLOAD_COPY.failedTeamTold
          : DOWNLOAD_COPY.failed,
    };
  if (code === "NOT_READY")
    return { kind: "preparing", message: message ?? DOWNLOAD_COPY.preparing };
  return { kind: "error", message: message ?? DOWNLOAD_COPY.generic };
}
