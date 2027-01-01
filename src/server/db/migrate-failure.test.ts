import { describe, expect, it } from "vitest";
import { migrationFailure, MissingExtensionError } from "./migrate";

/** P5-14: what a failed migration prints goes into a public Actions log. */
describe("[P5-14] a failed migration's log line", () => {
  it("names the error, its code and the index, never the row's values", () => {
    const err = Object.assign(
      new Error('could not create unique index "passkeys_credential_id_uq"'),
      {
        name: "PostgresError",
        code: "23505",
        detail: "Key (credential_id)=(AbCdEf-secret-credential) is duplicated.",
        query: "CREATE UNIQUE INDEX …",
        parameters: ["AbCdEf-secret-credential"],
      },
    );
    for (const e of [err, new Error("Failed query: x\nparams: AbCdEf-secret", { cause: err })]) {
      const line = migrationFailure(e);
      expect(line).toContain("PostgresError 23505");
      expect(line).toContain("passkeys_credential_id_uq");
      expect(line).not.toContain("AbCdEf");
    }
  });

  it("keeps the instructions for a missing extension whole", () => {
    const err = new MissingExtensionError(["postgis"]);
    expect(migrationFailure(err)).toBe(err.message);
  });
});
