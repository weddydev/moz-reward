import { describe, expect, it } from "vitest";
import {
  COMPLAINT,
  COMPLAINT_ABOUT,
  complaintAckDueAt,
  complaintAlertFrom,
  complaintInput,
  complaintReference,
  complaintTextLength,
  cleanComplaintText,
} from "./complaints";

describe("[P5-01] data complaint rules (C-314)", () => {
  it("cleans the text: NFC, line endings, tabs, control and bidi characters out, trimmed", () => {
    expect(cleanComplaintText("  a\r\nb\tc\u202Ed\u0007e​f  ")).toBe("a\nb cdef");
    expect(cleanComplaintText("Café")).toBe("Café");
    // The zero-width joiner stays so emoji hold together.
    expect(cleanComplaintText("👩‍💻")).toBe("👩‍💻");
  });

  it("counts code points, not UTF-16 units, as the database CHECK does", () => {
    expect(complaintTextLength("😀😀")).toBe(2);
    const max = "😀".repeat(COMPLAINT.maxChars);
    expect(complaintInput.safeParse({ about: "export", details: max }).success).toBe(true);
    expect(complaintInput.safeParse({ about: "export", details: `${max}a` }).success).toBe(false);
  });

  it("refuses text that is too short once cleaned, an unknown subject, and extra keys", () => {
    const short = `\u202E${"a".repeat(COMPLAINT.minChars - 1)}\u202C   `;
    expect(complaintInput.safeParse({ about: "export", details: short }).success).toBe(false);
    expect(complaintInput.safeParse({ about: "pets", details: "a".repeat(20) }).success).toBe(
      false,
    );
    expect(
      complaintInput.safeParse({ about: "other", details: "a".repeat(20), userId: "x" }).success,
    ).toBe(false);
    const ok = complaintInput.parse({ about: "marketing", details: "  Too many emails.\r\n  " });
    expect(ok).toEqual({ about: "marketing", details: "Too many emails." });
  });

  it("every subject has a label", () => {
    for (const about of COMPLAINT.abouts) expect(COMPLAINT_ABOUT[about].length).toBeGreaterThan(3);
  });

  it("acknowledgement is due 30 days after receipt; the alert starts 7 days before", () => {
    const at = new Date("2026-12-14T10:00:00Z");
    expect(complaintAckDueAt(at).toISOString()).toBe("2027-01-13T10:00:00.000Z");
    expect(complaintAlertFrom(complaintAckDueAt(at)).toISOString()).toBe(
      "2027-01-06T10:00:00.000Z",
    );
  });

  it("the reference is the id's last 8 hex digits (its random part), upper case", () => {
    expect(complaintReference("019b1c2d-3e4f-7a5b-8c6d-7e8f9a0b1c2d")).toBe("9A0B1C2D");
    // Two UUIDv7 ids from the same minute share their time prefix, never their reference.
    const a = "019b1c2d-3e4f-7a5b-8c6d-11aa22bb33cc";
    const b = "019b1c2d-3e50-7f01-9d2e-44dd55ee66ff";
    expect(complaintReference(a)).not.toBe(complaintReference(b));
  });
});
