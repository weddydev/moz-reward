import { normaliseShopCode } from "@/lib/code-format";
import { readScanText, shopPathOf } from "./scan-text";

/**
 * The customer's scanner (fix-qa-1212 Customer 7, PRODUCT §3): what a scanned QR or a typed shop code opens. A
 * shop's entry QR opens that shop's page on this site (`?src=qr`); a typed code opens it with `?src=code`. A
 * member card or any other text never navigates: it gets a message saying what to point at instead.
 */

export const CUSTOMER_SCAN_COPY = {
  asking:
    "Tap \u201cAllow\u201d when you\u2019re asked for the camera. The picture stays on this device: only the code is read.",
  explainer:
    "Point the camera at the shop's QR code at the counter. The picture stays on this device: only the code is read.",
  denied:
    "The camera wasn\u2019t allowed. Tap \u201cTry the camera again\u201d to give it another go, or enter the shop code below.",
  blocked: "Your camera is blocked. The steps to allow it are below.",
  noCamera: "This device has no camera we can use. Enter the shop code from the counter instead.",
  memberQr: "That's a member card. Point the camera at the shop's QR code at the counter.",
  otherQr:
    "That isn't a Moz Rewards shop QR. Look for the QR at the counter, or enter the shop code.",
  codeHint: "6 letters and numbers, printed under the shop's QR, like BREW42.",
  codeInvalid: "Shop codes are 6 letters and numbers, like BREW42.",
} as const;

export type CustomerScan = { kind: "open"; path: string } | { kind: "message"; text: string };

export function customerScanResult(raw: string): CustomerScan {
  const path = shopPathOf(raw);
  if (path) return { kind: "open", path };
  return {
    kind: "message",
    text:
      readScanText(raw).kind === "member"
        ? CUSTOMER_SCAN_COPY.memberQr
        : CUSTOMER_SCAN_COPY.otherQr,
  };
}

/** The shop page for a typed code (dash, spaces and case forgiven), or null when it can't be a shop code. */
export function typedShopPath(text: string): string | null {
  const code = normaliseShopCode(text);
  return code ? `/s/${code}?src=code` : null;
}

/** Text-input shape while typing a shop code: letters, digits and spaces, at most 8 characters. */
export const SHOP_CODE_TYPING = /^[A-Za-z0-9 -]{0,8}$/;
