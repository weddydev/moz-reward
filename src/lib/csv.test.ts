import { describe, expect, it } from "vitest";
import { csvCell, csvRow, CSV_BOM, neutraliseCell } from "./csv";

describe("[P2-03] CSV formula-injection guard (SECURITY §4)", () => {
  it.each(["=SUM(A1)", "+44 7700", "-1", "@cmd", "\tx", "\rx"])(
    "[P2-03] prefixes a cell starting with a formula trigger: %j",
    (value) => {
      expect(neutraliseCell(value)).toBe(`'${value}`);
    },
  );

  it.each(["Aisha Khan", "K7Q42M", "", "12 Jan 2025", " =leading space", "a=b", "عائشة"])(
    "[P2-03] leaves a safe cell as it is: %j",
    (value) => {
      expect(neutraliseCell(value)).toBe(value);
    },
  );
});

describe("[P2-03] CSV quoting (RFC 4180)", () => {
  it("[P2-03] quotes cells holding a comma, a quote or a line break, doubling quotes", () => {
    expect(csvCell("plain")).toBe("plain");
    expect(csvCell("Khan, Aisha")).toBe('"Khan, Aisha"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell("two\nlines")).toBe('"two\nlines"');
  });

  it("[P2-03] neutralises before quoting, so a quoted formula still starts with an apostrophe", () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell("=1,2")).toBe(`"'=1,2"`);
  });

  it("[P2-03] a row ends with CRLF and null/undefined become empty cells", () => {
    expect(csvRow(["a", null, undefined, "=b"])).toBe("a,,,'=b\r\n");
  });

  it("[P2-03] the file starts with a UTF-8 BOM so spreadsheets read names in any script", () => {
    expect(CSV_BOM.codePointAt(0)).toBe(0xfeff);
    expect(CSV_BOM).toHaveLength(1);
  });
});
