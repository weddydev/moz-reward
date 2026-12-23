import { describe, expect, it } from "vitest";
import { statementLog } from "./statement-log";

/** [P5-14] `recordStatements`' labelling (KI-358): a wrong label would EXPLAIN a statement behind the wrong walls. */
const SET =
  "SELECT set_config('app.scope', $1, true), set_config('app.user_id', $2, true), set_config('app.shop_id', $3, true), set_config('app.view_session_id', $4, true)";
const A = ["shop", "user-a", "shop-a", ""];
const B = ["customer", "user-b", "", ""];

describe("[P5-14] statementLog", () => {
  it("[P5-14] each moz_app statement carries its own transaction's settings; other pools carry none", () => {
    const log = statementLog();
    log.observe(SET, A, "app");
    log.observe("select 1 from memberships", [], "app");
    log.observe("WITH x AS (SELECT 1) SELECT * FROM x", [7], "system");
    log.observe(SET, B, "app");
    log.observe("insert into offer_claims values ($1)", ["c"], "app");
    expect(log.finish()).toEqual([
      { query: "select 1 from memberships", params: [], role: "app", settings: A },
      {
        query: "WITH x AS (SELECT 1) SELECT * FROM x",
        params: [7],
        role: "system",
        settings: null,
      },
      { query: "insert into offer_claims values ($1)", params: ["c"], role: "app", settings: B },
    ]);
  });

  it("[P5-14] two different settings before one moz_app statement fail (a Promise.all of two scopes)", () => {
    const log = statementLog();
    log.observe(SET, A, "app");
    log.observe(SET, B, "app");
    log.observe("select 1 from memberships", [], "app");
    expect(() => log.finish()).toThrow(/two different app\.scope settings \(shop then customer\)/);
  });

  it("[P5-14] a different user or shop under the same scope name fails too, whatever other pools send between", () => {
    for (const other of [
      ["shop", "user-a", "shop-b", ""],
      ["shop", "user-b", "shop-a", ""],
    ]) {
      const log = statementLog();
      log.observe(SET, A, "app");
      log.observe("select 1 from outbox", [], "system");
      log.observe(SET, other, "app");
      expect(() => log.finish()).toThrow(/two different/);
    }
  });

  it("[P5-14] the same settings twice are fine, and so is a statement that isn't recorded between two scopes", () => {
    const same = statementLog();
    same.observe(SET, A, "app");
    same.observe(SET, A, "app");
    same.observe("select 1 from memberships", [], "app");
    expect(same.finish()).toHaveLength(1);

    const locked = statementLog();
    locked.observe(SET, A, "app");
    locked.observe("LOCK TABLE memberships IN SHARE MODE", [], "app");
    locked.observe(SET, B, "app");
    locked.observe("select 1 from memberships", [], "app");
    expect(locked.finish()).toMatchObject([{ settings: B }]);
  });
});
