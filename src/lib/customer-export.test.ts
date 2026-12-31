import { describe, expect, it } from "vitest";
import {
  CUSTOMER_EXPORT_HEADER,
  customerExportFileName,
  customerExportHead,
  customerExportLine,
  formatBirthday,
  formatPounds,
} from "./customer-export";

const base = {
  name: "Aisha Khan",
  joinedAt: new Date("2026-03-07T10:00:00Z"),
  visits: 4,
  lastVisitAt: new Date("2026-11-28T23:30:00Z"),
  totalSpendPence: 1250,
  birthdayDay: 7,
  birthdayMonth: 11,
};

describe("[P2-03] customer export CSV", () => {
  it("has the COMPLIANCE §2 columns only, in order, after a BOM", () => {
    expect(CUSTOMER_EXPORT_HEADER).toEqual([
      "Name",
      "Joined",
      "Visits",
      "Last visit",
      "Total spend (£)",
      "Birthday",
    ]);
    const head = customerExportHead();
    expect(head.charCodeAt(0)).toBe(0xfeff);
    expect(head.slice(1)).toBe("Name,Joined,Visits,Last visit,Total spend (£),Birthday\r\n");
  });

  it("writes UK dates in UK time, pounds with two decimals, day-month birthdays, CRLF", () => {
    // 23:30 UTC on 28 Nov is still 28 Nov in London (GMT); a summer date shifts with BST.
    expect(customerExportLine(base)).toBe("Aisha Khan,7 Mar 2026,4,28 Nov 2026,12.50,7 Nov\r\n");
    expect(customerExportLine({ ...base, joinedAt: new Date("2026-06-30T23:30:00Z") })).toContain(
      ",1 Jul 2026,",
    );
  });

  it("[P5-14] dates a shop outside the UK on its own calendar", () => {
    // 21:30 UTC on 28 Nov is 00:30 on 29 Nov in Riyadh, still the 28th in London.
    const at = new Date("2026-11-28T21:30:00Z");
    const row = { ...base, joinedAt: at, lastVisitAt: at };
    expect(customerExportLine(row, "SA")).toContain(",29 Nov 2026,4,29 Nov 2026,");
    expect(customerExportLine(row, "GB")).toContain(",28 Nov 2026,4,28 Nov 2026,");
    expect(customerExportLine(row)).toBe(customerExportLine(row, "GB"));
  });

  it("leaves unknown values empty", () => {
    expect(
      customerExportLine({
        ...base,
        name: null,
        lastVisitAt: null,
        birthdayDay: null,
        birthdayMonth: null,
      }),
    ).toBe(",7 Mar 2026,4,,12.50,\r\n");
  });

  it("neutralises a name that starts like a formula and quotes commas and quotes", () => {
    expect(customerExportLine({ ...base, name: '=HYPERLINK("x")' })).toMatch(
      /^"'=HYPERLINK\(""x""\)",/,
    );
    for (const lead of ["+", "-", "@", "\t", "\r"]) {
      expect(
        customerExportLine({ ...base, name: `${lead}1` }).startsWith(`'${lead}1`) ||
          customerExportLine({ ...base, name: `${lead}1` }).startsWith(`"'${lead}1`),
      ).toBe(true);
    }
    expect(customerExportLine({ ...base, name: "Khan, Aisha" })).toMatch(/^"Khan, Aisha",/);
  });

  it("keeps Unicode and right-to-left names as they are", () => {
    expect(customerExportLine({ ...base, name: "عائشة خان" })).toMatch(/^عائشة خان,/);
    expect(customerExportLine({ ...base, name: "Zoë Ångström" })).toMatch(/^Zoë Ångström,/);
  });

  it("formats pounds and birthdays defensively", () => {
    expect(formatPounds(0)).toBe("0.00");
    expect(formatPounds(5)).toBe("0.05");
    expect(formatPounds(123456)).toBe("1234.56");
    expect(formatPounds(-10)).toBe("0.00");
    expect(formatBirthday(29, 2)).toBe("29 Feb");
    expect(formatBirthday(1, 13)).toBe("");
  });

  it("names the file after the request date in UK time", () => {
    expect(customerExportFileName(new Date("2026-06-30T23:30:00Z"))).toBe(
      "customers-2026-07-01.csv",
    );
    expect(customerExportFileName(new Date("2026-11-29T12:00:00Z"))).toBe(
      "customers-2026-11-29.csv",
    );
  });
});
