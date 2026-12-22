import { describe, expect, it } from "vitest";
import { shopMoveArgs, shopMoveRefusal } from "./lib/shop-move-cli";

/** fu-B-p601tool step C: the CLI's arguments and where it may run. */
const ID = "01900000-0000-7000-8000-000000000001";
const ADMIN = "01900000-0000-7000-8000-000000000002";

describe("[P6-01] shop-move arguments", () => {
  it("export: a dry run unless --commit, which needs --list", () => {
    expect(shopMoveArgs(["export", "--shops", "k7q-42m,ABC234"])).toEqual({
      command: "export",
      shops: ["K7Q42M", "ABC234"],
      exclude: [],
      commit: false,
      list: null,
    });
    expect(
      shopMoveArgs([
        "export",
        "--shops",
        "K7Q42M",
        "--exclude-user",
        ID,
        "--exclude-user",
        ADMIN,
        "--commit",
        "--list",
        "/run/x",
      ]),
    ).toMatchObject({ exclude: [ID, ADMIN], commit: true, list: "/run/x" });
    expect(shopMoveArgs(["export", "--shops", "K7Q42M", "--commit"])).toHaveProperty("error");
    expect(shopMoveArgs(["export", "--shops", "K7Q42M", "--list", "/run/x"])).toHaveProperty(
      "error",
    );
  });

  it.each([
    [[]],
    [["export"]],
    [["export", "--shops", ""]],
    [["export", "--shops", "K7Q42M,"]],
    [["export", "--shops", "K7Q42M,k7q42m"]],
    [["export", "--shops", "not a code"]],
    [["export", "--shops", "K7Q42M", "--exclude-user", "zoe@example.test"]],
    [["export", "--shops", "K7Q42M", "--all"]],
    [["export", "extra", "--shops", "K7Q42M"]],
    [["import"]],
    [["reconcile", "--commit"]],
    [["close-sign-in"]],
    [["close-sign-in", "--admin", "zoe@example.test"]],
  ])("refuses %j without repeating what was typed", (argv) => {
    const args = shopMoveArgs(argv);
    if (!("error" in args)) throw new Error("not refused");
    expect(args.error).not.toMatch(/zoe|not a code|--all/);
  });

  it("reconcile takes nothing; close-sign-in names the admin and is a dry run by default", () => {
    expect(shopMoveArgs(["reconcile"])).toEqual({ command: "reconcile" });
    expect(shopMoveArgs(["close-sign-in", "--admin", ADMIN])).toEqual({
      command: "close-sign-in",
      admin: ADMIN,
      commit: false,
    });
    expect(shopMoveArgs(["close-sign-in", "--admin", ADMIN, "--commit"])).toMatchObject({
      commit: true,
    });
  });
});

describe("[P6-01] where shop-move runs", () => {
  it("staging, local and test only: production, unset and a typo are refused", () => {
    for (const e of ["staging", "local", "test"]) expect(shopMoveRefusal(e)).toBeNull();
    for (const e of ["production", undefined, "", "Staging"])
      expect(shopMoveRefusal(e)).toMatch(/refused/);
  });
});
