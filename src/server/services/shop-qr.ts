import "server-only";
import QRCode from "qrcode";
import { normaliseShopCode } from "@/lib/codes";
import { env } from "@/server/env";

/**
 * Shop entry links and their QR codes (P1-01, PRODUCT §3): `https://<APP_URL>/s/<code>?src=qr|nfc|code`.
 * QR: error correction M (survives a scuffed sticker without growing the code), quiet zone 4 modules (the
 * ISO 18004 minimum). NFC tags carry the same URL with `src=nfc` as a plain NDEF URL record. The print kits
 * (P2-06, `jobs/kit-pdf.ts`) draw the same code as vector modules; the PNG is for sharing and the decode test.
 */
export type EntrySource = "qr" | "nfc" | "code";

export const QR_ERROR_CORRECTION = "M";
export const QR_QUIET_ZONE = 4;
const QR_OPTIONS = { errorCorrectionLevel: QR_ERROR_CORRECTION, margin: QR_QUIET_ZONE } as const;
const PNG_SCALE = 12;

export function shopEntryUrl(code: string, src: EntrySource, appUrl = env().APP_URL): string {
  const shopCode = normaliseShopCode(code);
  if (!shopCode) throw new RangeError("not a valid shop code");
  const url = new URL(`/s/${shopCode}`, appUrl);
  url.searchParams.set("src", src);
  return url.toString();
}

export function shopQrSvg(code: string, src: EntrySource, appUrl?: string): Promise<string> {
  return QRCode.toString(shopEntryUrl(code, src, appUrl), { ...QR_OPTIONS, type: "svg" });
}

export function shopQrPng(code: string, src: EntrySource, appUrl?: string): Promise<Buffer> {
  return QRCode.toBuffer(shopEntryUrl(code, src, appUrl), {
    ...QR_OPTIONS,
    type: "png",
    scale: PNG_SCALE,
  });
}
