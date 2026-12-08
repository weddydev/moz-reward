import { describe, expect, it } from "vitest";
import { CSV_BOM } from "./csv";
import { bannedColumn, dsarCellText, dsarCsv, dsarFileName, redactFraudDetails } from "./dsar";

describe("[P2-13] bannedColumn", () => {
  it.each([
    "token",
    "secret",
    "password",
    "phone_hash",
    "code_hash",
    "phone_enc",
    "phone_key_id",
    "pdf_key",
    "file_key",
    "idempotency_key",
    "public_key",
    "access_token",
    "refresh_token",
    "id_token",
    "backup_codes",
  ])("bans %s", (name) => {
    expect(bannedColumn(name)).toBe(true);
  });

  it.each(["phone", "email", "member_id", "created_at", "reject_note", "keyword", "hashtag"])(
    "allows %s",
    (name) => {
      expect(bannedColumn(name)).toBe(false);
    },
  );
});

describe("[P2-13] redactFraudDetails", () => {
  it("keeps only the rule's own numbers and words, never another person's or record's id", () => {
    expect(
      redactFraudDetails({
        shopId: "0190f0b0-0000-7000-8000-000000000001",
        requestId: "0190f0b0-0000-7000-8000-000000000002",
        membershipId: "0190f0b0-0000-7000-8000-000000000003",
        staffUserId: "0190f0b0-0000-7000-8000-000000000004",
        signal: "ip+ua",
        party: "staff+owner",
        matches: 3,
      }),
    ).toEqual({ signal: "ip+ua", party: "staff+owner", matches: 3 });
  });

  it("drops a uuid-looking value under any key, and anything that isn't a short word or a number", () => {
    expect(
      redactFraudDetails({
        other: "0190F0B0-0000-7000-8000-000000000004",
        note: "a".repeat(41),
        nested: { a: 1 } as unknown as number,
        ratio: 0.5,
        ip: "203.0.113.9",
      }),
    ).toEqual({ ratio: 0.5 });
  });

  it("returns an empty object for nothing", () => {
    expect(redactFraudDetails(null)).toEqual({});
    expect(redactFraudDetails("x")).toEqual({});
  });

  it("[P2-16] drops a number under an id-named key, but keeps keys that only contain 'id' or 'ids'", () => {
    expect(
      redactFraudDetails({ matched_user_id: 7, shopIds: 2, paid_ids: 1, width: 3, bidsPlaced: 4 }),
    ).toEqual({ width: 3, bidsPlaced: 4 });
  });

  it("[P2-16] drops values that are neither a finite number nor a short word (booleans, NaN, bigint)", () => {
    expect(redactFraudDetails({ flag: true, score: Number.NaN, big: 5n, matches: 2 })).toEqual({
      matches: 2,
    });
  });
});

describe("[P2-13] dsarCellText", () => {
  it("writes dates as ISO, objects as JSON, null as empty", () => {
    expect(dsarCellText(new Date("2026-12-03T10:00:00Z"))).toBe("2026-12-03T10:00:00.000Z");
    expect(dsarCellText({ a: 1 })).toBe('{"a":1}');
    expect(dsarCellText(null)).toBe("");
    expect(dsarCellText(undefined)).toBe("");
    expect(dsarCellText(true)).toBe("true");
    expect(dsarCellText(12)).toBe("12");
  });

  it("[P2-16] writes a bigint as its digits and anything else (a symbol, a function) as empty", () => {
    expect(dsarCellText(10n)).toBe("10");
    expect(dsarCellText(Symbol("s"))).toBe("");
    expect(dsarCellText(() => 1)).toBe("");
  });
});

describe("[P2-13] dsarCsv", () => {
  it("writes the given columns in order with a BOM, CRLF rows and formula-guarded cells", () => {
    const csv = dsarCsv(
      ["name", "note"],
      [
        { name: "Sam", note: "=HYPERLINK(1)" },
        { name: 'A "quoted", name', note: null },
      ],
    );
    expect(csv).toBe(`${CSV_BOM}name,note\r\nSam,'=HYPERLINK(1)\r\n"A ""quoted"", name",\r\n`);
  });

  it("writes only the header for no rows", () => {
    expect(dsarCsv(["a"], [])).toBe(`${CSV_BOM}a\r\n`);
  });
});

describe("[P2-13] dsarFileName", () => {
  it("names the zip by the UK date it was made", () => {
    expect(dsarFileName(new Date("2026-12-31T23:30:00Z"))).toBe(
      "moz-rewards-my-data-2026-12-31.zip",
    );
    expect(dsarFileName(new Date("2026-07-01T23:30:00Z"))).toBe(
      "moz-rewards-my-data-2026-07-02.zip",
    );
  });
});
