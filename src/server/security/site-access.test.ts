import { beforeEach, describe, expect, it, vi } from "vitest";
import { addressAllowed, noteSiteAccessRefusal, siteIsPrivate } from "./site-access";

const logged = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn() }));
vi.mock("@/server/log", () => ({ log: () => logged }));

beforeEach(() => {
  logged.error.mockClear();
  logged.info.mockClear();
});

describe("[P5-14] W3: siteIsPrivate: who the site is open to", () => {
  it.each([
    ["production", undefined, true],
    ["production", "", true],
    ["production", "Open", true],
    ["production", "yes", true],
    ["production", "private", true],
    ["production", "open", false],
    ["staging", undefined, false],
    ["staging", "", false],
    ["staging", "yes", false],
    ["staging", "private", true],
    ["local", undefined, false],
    ["test", undefined, false],
    ["test", "nonsense", false],
    ["test", "private", true],
  ])("APP_ENV=%s with SITE_ACCESS=%s → private %s", (APP_ENV, SITE_ACCESS, want) => {
    expect(siteIsPrivate({ APP_ENV, SITE_ACCESS })).toBe(want);
  });
});

describe("[P5-14] W3: addressAllowed: the allow list", () => {
  const allowed = (email: string, ACCESS_ALLOWLIST: string | undefined): boolean =>
    addressAllowed(email, { APP_ENV: "production", ACCESS_ALLOWLIST });

  it("compares the whole address after trim and lower case", () => {
    const list = " Ana@Test.Moz.invalid , ben@test.moz.invalid,";
    expect(allowed("ana@test.moz.invalid", list)).toBe(true);
    expect(allowed("  BEN@test.moz.invalid ", list)).toBe(true);
    expect(allowed("cat@test.moz.invalid", list)).toBe(false);
    expect(allowed("na@test.moz.invalid", list)).toBe(false);
    expect(allowed("", list)).toBe(false);
    expect(logged.error).not.toHaveBeenCalled();
  });

  it("does not fold plus or dot forms", () => {
    expect(allowed("ana+2@test.moz.invalid", "ana@test.moz.invalid")).toBe(false);
    expect(allowed("a.na@test.moz.invalid", "ana@test.moz.invalid")).toBe(false);
    expect(allowed("ana+2@test.moz.invalid", "ana+2@test.moz.invalid")).toBe(true);
  });

  it.each([
    ["missing", undefined],
    ["blank", "  "],
    ["only commas", " , ,"],
    ["one bad entry", "dan@test.moz.invalid,not-an-address"],
  ])("a list that is %s counts as empty, with one error that names no address", (_what, list) => {
    expect(allowed("dan@test.moz.invalid", list)).toBe(false);
    expect(allowed("dan@test.moz.invalid", list)).toBe(false);
    expect(logged.error).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(logged.error.mock.calls)).not.toMatch(/@|not-an-address/);
  });

  it("the site is open: everyone, and the list is never read", () => {
    expect(addressAllowed("x@test.moz.invalid", { APP_ENV: "staging" })).toBe(true);
    expect(
      addressAllowed("x@test.moz.invalid", {
        APP_ENV: "production",
        SITE_ACCESS: "open",
        ACCESS_ALLOWLIST: "bad",
      }),
    ).toBe(true);
    expect(logged.error).not.toHaveBeenCalled();
  });
});

describe("[P5-14] W3: a refusal in the log", () => {
  it("carries the reason and a running count, nothing else", () => {
    noteSiteAccessRefusal("account");
    noteSiteAccessRefusal("link");
    noteSiteAccessRefusal("link");
    expect(logged.info.mock.calls.map((c) => c[0] as unknown)).toEqual([
      { reason: "account", count: 1 },
      { reason: "link", count: 1 },
      { reason: "link", count: 2 },
    ]);
  });
});
