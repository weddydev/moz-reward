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
    [["import", "--launch-at", "tomorrow"]],
    [["import", "--launch-at", "2027-01-05T09:00:00"]],
    [["import", "--launch-at", "2027-01-05T09:00:00Z", "--commit"]],
    [["import", "--launch-at", "2027-01-05T09:00:00Z", "--expect", "a".repeat(64)]],
    [["import", "--launch-at", "2027-01-05T09:00:00Z", "--commit", "--expect", "not a code"]],
    [["import", "--launch-at", "2027-01-05T09:00:00Z", "--shops", "K7Q42M"]],
    [["clean-files"]],
    [["clean-files", "--shops", "K7Q42M"]],
    [["clean-files", "--shops", `${ID},`]],
    [["clean-files", "--shops", ID, "--expect", "a".repeat(64)]],
    [["reconcile", "--commit"]],
    [["close-sign-in"]],
    [["close-sign-in", "--admin", "zoe@example.test"]],
    [["close-sign-in", "--admin", ADMIN, "--commit"]],
    [["close-sign-in", "--admin", ADMIN, "--operator", "zoe"]],
    [["close-sign-in", "--admin", ADMIN, "--commit", "--operator", "zoe smith"]],
    [["close-sign-in", "--admin", ADMIN, "--commit", "--operator", ""]],
    [["close-sign-in", "--admin", ADMIN, "--accept", ADMIN]],
    [["close-sign-in", "--admin", ADMIN, "--commit", "--operator", "zoe", "--accept", "zoe"]],
    [["close-sign-in", "--admin", ADMIN, "--commit", "--operator", "zoe", "--accept", ""]],
    [["reconcile", "--accept", ADMIN]],
    [["reconcile", "--operator", "zoe"]],
  ])("refuses %j without repeating what was typed", (argv) => {
    const args = shopMoveArgs(argv);
    if (!("error" in args)) throw new Error("not refused");
    expect(args.error).not.toMatch(/zoe|not a code|--all/);
  });

  it("import: a dry run unless --commit, which needs the dry run's digest; the launch time needs its zone", () => {
    const launchAt = new Date("2027-01-05T09:00:00Z");
    expect(shopMoveArgs(["import", "--launch-at", "2027-01-05T10:00:00+01:00"])).toEqual({
      command: "import",
      launchAt,
      expect: null,
    });
    const digest = "0a".repeat(32);
    expect(
      shopMoveArgs([
        "import",
        "--launch-at",
        "2027-01-05T09:00:00Z",
        "--commit",
        "--expect",
        digest,
      ]),
    ).toEqual({ command: "import", launchAt, expect: digest });
  });

  it("clean-files: shop ids, a dry run by default", () => {
    expect(shopMoveArgs(["clean-files", "--shops", `${ID},${ADMIN},${ID}`])).toEqual({
      command: "clean-files",
      shops: [ID, ADMIN],
      commit: false,
    });
    expect(shopMoveArgs(["clean-files", "--shops", ID, "--commit"])).toMatchObject({
      commit: true,
    });
  });

  it("reconcile takes only --sign-ins; close-sign-in names the admin and is a dry run by default; for real it names the operator", () => {
    expect(shopMoveArgs(["reconcile"])).toEqual({ command: "reconcile", signIns: false });
    expect(shopMoveArgs(["reconcile", "--sign-ins"])).toEqual({
      command: "reconcile",
      signIns: true,
    });
    expect(shopMoveArgs(["close-sign-in", "--admin", ADMIN])).toEqual({
      command: "close-sign-in",
      admin: ADMIN,
      commit: false,
      operator: null,
      accept: [],
    });
    expect(
      shopMoveArgs(["close-sign-in", "--admin", ADMIN, "--commit", "--operator", "zoe-s"]),
    ).toMatchObject({ commit: true, operator: "zoe-s", accept: [] });
    const real = ["close-sign-in", "--admin", ADMIN, "--commit", "--operator", "zoe-s"];
    expect(shopMoveArgs([...real, "--accept", `${ADMIN.toUpperCase()},${ADMIN}`])).toMatchObject({
      accept: [ADMIN.toLowerCase()],
    });
  });
});

describe("[P6-01] where shop-move runs", () => {
  const at = (command: "export" | "reconcile" | "close-sign-in", appEnv: string | undefined) =>
    shopMoveRefusal({ command, commit: true }, { appEnv, maintenance: "on" });
  const into = (appEnv: string | undefined, commit: boolean, maintenance?: string) =>
    shopMoveRefusal({ command: "import", commit }, { appEnv, maintenance });

  it("what reads or closes the copy left behind: staging, local and test only", () => {
    for (const command of ["export", "reconcile", "close-sign-in"] as const) {
      for (const e of ["staging", "local", "test"]) expect(at(command, e)).toBeNull();
      for (const e of ["production", undefined, "", "Staging"])
        expect(at(command, e)).toMatch(/refused/);
    }
  });

  it("clean-files: production, local and test only", () => {
    const clean = (appEnv: string | undefined) =>
      shopMoveRefusal({ command: "clean-files", commit: true }, { appEnv });
    for (const e of ["production", "local", "test"]) expect(clean(e)).toBeNull();
    for (const e of ["staging", undefined, ""]) expect(clean(e)).toMatch(/refused/);
  });

  it("import: production, local and test only; the real one on production only while maintenance is on", () => {
    for (const e of ["staging", undefined, "", "Production"]) {
      expect(into(e, false, "on")).toMatch(/refused/);
      expect(into(e, true, "on")).toMatch(/refused/);
    }
    for (const e of ["local", "test"]) expect(into(e, true)).toBeNull();
    expect(into("production", false)).toBeNull();
    expect(into("production", true, "on")).toBeNull();
    for (const m of [undefined, "", "off", "ON", "'on'"])
      expect(into("production", true, m)).toMatch(/MAINTENANCE/);
  });
});
