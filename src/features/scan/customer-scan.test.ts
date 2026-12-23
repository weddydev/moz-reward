import { describe, expect, it } from "vitest";
import type { MemberId } from "@/lib/brand";
import { deriveMemberQrKeys, signMemberQr } from "@/server/security/member-qr";
import {
  CUSTOMER_SCAN_COPY,
  customerScanResult,
  SHOP_CODE_TYPING,
  typedShopPath,
} from "./customer-scan";

const keys = deriveMemberQrKeys(Buffer.alloc(32, 7).toString("base64"));

describe("[P1-02] the customer's scanner (fix-qa-1212 Customer 7)", () => {
  it("[fix-qa-1212] a shop's entry QR opens that shop's page here, marked src=qr, whatever host it names", () => {
    expect(customerScanResult("https://app.mozrewards.com/s/BREW42?src=qr")).toEqual({
      kind: "open",
      path: "/s/BREW42?src=qr",
    });
    expect(customerScanResult("  https://elsewhere.example/s/brew42  ")).toEqual({
      kind: "open",
      path: "/s/BREW42?src=qr",
    });
  });

  it("[fix-qa-1212] a member card or any other text never navigates: it says what to point at", () => {
    const { token } = signMemberQr("K7Q42M" as MemberId, Date.now(), keys);
    expect(customerScanResult(token)).toEqual({
      kind: "message",
      text: CUSTOMER_SCAN_COPY.memberQr,
    });
    for (const other of [
      "",
      "hello",
      "https://example.com/",
      "https://x.example/s/BRE0O1",
      "BREW42",
    ])
      expect(customerScanResult(other)).toEqual({
        kind: "message",
        text: CUSTOMER_SCAN_COPY.otherQr,
      });
  });

  it("[fix-qa-1212] a typed code opens its shop page with src=code; case, spaces and a dash are forgiven", () => {
    expect(typedShopPath("brew42")).toBe("/s/BREW42?src=code");
    expect(typedShopPath(" BRE-W42 ")).toBe("/s/BREW42?src=code");
    for (const bad of ["", "BREW4", "BREW422", "BRE0O1", "BREW4!"])
      expect(typedShopPath(bad)).toBeNull();
  });

  it("[fix-qa-1212] the code box takes letters, digits, spaces and a dash, at most 8 characters", () => {
    for (const ok of ["", "B", "BREW42", "BRE W42", "BRE-W42"])
      expect(SHOP_CODE_TYPING.test(ok)).toBe(true);
    for (const bad of ["BREW42!", "BREW 42 X1", "<script>"])
      expect(SHOP_CODE_TYPING.test(bad)).toBe(false);
  });
});
