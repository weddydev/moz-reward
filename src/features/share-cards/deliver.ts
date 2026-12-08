import {
  type CardSize,
  cardFileName,
  chooseShareMethod,
  isShareCancel,
  type ShareCardKind,
  type ShareNavigator,
} from "@/lib/share-cards";

/**
 * Getting a share card to the customer (P3-12; DESIGN §11): Web Share with the PNG where the browser can share
 * files, else a download. Client-only, with the browser's parts passed in so the decision is unit-tested.
 */

/** The card's URL (the route: src/server/services/share-card-route.ts). */
export const shareCardUrl = (kind: ShareCardKind, subject: string, size: CardSize): string =>
  `/api/me/share-cards/${kind}/${encodeURIComponent(subject)}?size=${size}`;

/** A card that couldn't be fetched, with the answer's HTTP status (401: the session ended). */
export class ShareCardFetchError extends Error {
  constructor(readonly status: number) {
    super(`share card ${String(status)}`);
    this.name = "ShareCardFetchError";
  }
}

/** Fetches a card as a PNG file named for its kind and size; throws `ShareCardFetchError` on anything but a PNG. */
export async function fetchCardFile(
  kind: ShareCardKind,
  subject: string,
  size: CardSize,
  fetchImpl: typeof fetch = fetch,
): Promise<File> {
  const res = await fetchImpl(shareCardUrl(kind, subject, size), { credentials: "same-origin" });
  if (!res.ok || res.headers.get("content-type") !== "image/png") {
    throw new ShareCardFetchError(res.status);
  }
  const blob = await res.blob();
  return new File([blob], cardFileName(kind, size), { type: "image/png" });
}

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

export type Delivery = "shared" | "cancelled" | "downloaded";

/**
 * Shares the card file, or downloads it: `canShare({ files })` false or missing → download; the customer closing
 * the share sheet → "cancelled" (no message, no download); any other share failure (e.g. the gesture expired while
 * the card loaded, `NotAllowedError`) → download, so the customer still gets their card.
 */
export async function deliverCard(
  file: File,
  nav: ShareNavigator | undefined,
  download: (file: File) => void,
): Promise<Delivery> {
  if (chooseShareMethod(nav, [file]) === "share" && nav?.share) {
    try {
      await nav.share({ files: [file], title: "Moz Rewards" });
      return "shared";
    } catch (err) {
      if (isShareCancel(err)) return "cancelled";
    }
  }
  download(file);
  return "downloaded";
}
