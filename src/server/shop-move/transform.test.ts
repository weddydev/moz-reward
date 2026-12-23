import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { openField, parseKeyring, sealField } from "@/server/security/field-crypto";
import { profilePhoneContext } from "@/server/security/field-keys";
import { phoneBlindIndexWith } from "@/server/services/phone";
import { CARRIED_REFUSAL, MOVE_PLAN, type MovedKey, type TableRule } from "./plan";
import {
  type ExportContext,
  exportRow,
  type ImportContext,
  importRow,
  movedRewardExpiry,
  type Row,
} from "./transform";

/** fu-B-p601tool step A: the pure transforms of the move, on generated rows (no database). */
const key = (byte: number) => Buffer.alloc(32, byte).toString("base64");
const staging = parseKeyring({ key: key(1), old: key(2) });
const stagingOld = parseKeyring({ key: key(2) });
const production = parseKeyring({ key: key(3) });
const index = Buffer.alloc(32, 9);

const USER = "01900000-0000-7000-8000-000000000001";
const OTHER = "01900000-0000-7000-8000-000000000002";
const SHOP = "01900000-0000-7000-8000-0000000000aa";
const PHOTO = "01900000-0000-7000-8000-0000000000bb";
const NOW = "2026-12-23 01:00:00.000001+00";

const out: ExportContext = {
  keyring: staging,
  exportedAt: NOW,
  movedUsers: new Set([USER]),
  movedUploads: new Set([PHOTO]),
};
const into: ImportContext = {
  keyring: production,
  blindIndexKey: index,
  photoUrl: (id) => `https://cdn.example.test/${id}.webp`,
  suspendedAt: new Map([[SHOP, "2026-12-20 10:00:00+00"]]),
  launchAt: "2026-12-27 10:00:00.5+00",
};

/** A source row with every column of the table: `<column>` unless given. */
function row(table: MovedKey, given: Row = {}): Row {
  const rule = MOVE_PLAN[table];
  return {
    ...Object.fromEntries(Object.keys(rule.columns).map((c) => [c, `<${c}>`])),
    ...given,
  };
}
const sealed = (ring: typeof staging, phone: string) => {
  const s = sealField(ring, phone, profilePhoneContext(USER));
  return { phoneEnc: s.ciphertext, phoneKeyId: s.keyId };
};
const profile = (given: Row = {}): Row =>
  row("customerProfiles", {
    userId: USER,
    ...sealed(staging, "+447700900123"),
    phoneHash: "f".repeat(64),
    birthdayDay: "14",
    birthdayMonth: "2",
    erasedAt: null,
    ...given,
  });

describe("[P6-01] export transforms", () => {
  it("[P6-01] copies what is copied, sets what is set and leaves out what is omitted", () => {
    const got = exportRow("shops", row("shops", { logoUploadId: PHOTO }), "moves", out);
    expect(got).toMatchObject({ id: "<id>", name: "<name>", status: "active", closedAt: null });
    expect(got).toMatchObject({ logoUploadId: PHOTO, coverUploadId: null, logoUrl: null });
    expect(got).not.toHaveProperty("weeklyEmailEnabledAt");
  });

  it("[P6-01] a phone is opened with the current or a retired staging key; its key id and hash stay", () => {
    for (const ring of [staging, stagingOld]) {
      const got = exportRow(
        "customerProfiles",
        profile(sealed(ring, "+447700900123")),
        "moves",
        out,
      );
      expect(got).toMatchObject({ phoneEnc: "+447700900123", phoneKeyId: null, phoneHash: null });
    }
    const none = profile({ phoneEnc: null, phoneKeyId: null, phoneHash: null });
    expect(exportRow("customerProfiles", none, "moves", out)?.phoneEnc).toBeNull();
  });

  it("[P6-01] a phone that doesn't open stops the export, and the error doesn't show it", () => {
    const foreign = profile(sealed(production, "+447700900123"));
    expect(() => exportRow("customerProfiles", foreign, "moves", out)).toThrow(/unknown key id/);
    const half = profile({ phoneKeyId: null });
    expect(() => exportRow("customerProfiles", half, "moves", out)).toThrow(/without its key id/);
  });

  it("[P6-01] a birthday never leaves staging", () => {
    expect(exportRow("customerProfiles", profile(), "moves", out)).toMatchObject({
      birthdayDay: null,
      birthdayMonth: null,
    });
  });

  it("[P6-01] marketing: yes becomes not asked, no stays no, not asked stays not asked", () => {
    const answer = (marketingOptIn: string | null) =>
      exportRow("memberships", row("memberships", { marketingOptIn }), "moves", out)
        ?.marketingOptIn;
    expect(answer("true")).toBeNull();
    expect(answer("false")).toBe("false");
    expect(answer(null)).toBeNull();
    expect(() => answer("t")).toThrow(/marketing/);
  });

  it("[P6-01] a link to a user or a photo that stays behind becomes null", () => {
    const by = (invitedBy: string | null) =>
      exportRow("shopStaff", row("shopStaff", { invitedBy }), "moves", out)?.invitedBy;
    expect([by(USER), by(OTHER), by(null)]).toEqual([USER, null, null]);
    const shop = row("shops", { logoUploadId: OTHER, coverUploadId: PHOTO });
    expect(exportRow("shops", shop, "moves", out)).toMatchObject({
      logoUploadId: null,
      coverUploadId: PHOTO,
    });
  });

  it("[P6-01] a missing or an unknown column is refused, by name only", () => {
    const { note: _note, ...short } = row("shopClosures");
    expect(() => exportRow("shopClosures", short, "moves", out)).toThrow("shopClosures.note");
    const extra = row("shopClosures", { surprise: "private words" });
    expect(() => exportRow("shopClosures", extra, "moves", out)).toThrow(
      /^shopClosures\.surprise: not in the move plan$/,
    );
  });
});

describe("[P6-01] export of someone who must not move (review point 9)", () => {
  const user = row("users", {
    id: USER,
    name: "Zoë Private",
    email: "zoe@private.test",
    erasedAt: null,
  });

  it("[P6-01] the account and profile become what customer_erase leaves", () => {
    expect(exportRow("users", user, "excluded", out)).toMatchObject({
      id: USER,
      name: "Former member",
      email: `erased+${USER}@erased.invalid`,
      emailVerified: "false",
      erasedAt: NOW,
    });
    // Their phone isn't even opened: a value from a lost key can't stop their exclusion.
    const p = profile(sealed(production, "+447700900123"));
    const got = exportRow("customerProfiles", p, "excluded", out);
    expect(got).toMatchObject({ fullName: "Former member", phoneEnc: null, erasedAt: NOW });
    expect(got).toMatchObject({ isAdultConfirmed: "false", soundOn: null, birthdayDay: null });
    expect(JSON.stringify([got, exportRow("users", user, "excluded", out)])).not.toMatch(
      /Zo|private|7700900123|<(fullName|name|email)>/,
    );
  });

  it("[P6-01] someone already erased keeps the time of their erasure", () => {
    const before = "2026-11-01 09:00:00+00";
    expect(exportRow("users", { ...user, erasedAt: before }, "excluded", out)?.erasedAt).toBe(
      before,
    );
  });

  it("[P6-01] rows that erasure deletes don't move; the shop's own history does, without a marketing answer", () => {
    for (const t of [
      "ageRefusals",
      "referralCodes",
      "notificationPreferences",
      "shopStaff",
      "applications",
    ] as const) {
      expect(exportRow(t, row(t), "excluded", out), t).toBeNull();
      expect(exportRow(t, row(t), "moves", out), t).not.toBeNull();
    }
    for (const t of ["receipts", "ledgerEntries", "rewards", "pointRequests"] as const)
      expect(exportRow(t, row(t), "excluded", out), t).toEqual(exportRow(t, row(t), "moves", out));
    const member = row("memberships", { marketingOptIn: "false" });
    expect(exportRow("memberships", member, "excluded", out)?.marketingOptIn).toBeNull();
  });

  it("[P6-01] a table without a person has no excluded row", () => {
    expect(() => exportRow("shopHours", row("shopHours"), "excluded", out)).toThrow("shopHours");
  });
});

describe("[P6-01] import transforms", () => {
  it("[P6-01] a phone is sealed with production's key, bound to its row, and found by production's index", () => {
    const archived = exportRow("customerProfiles", profile(), "moves", out);
    if (!archived) throw new Error("no row");
    const { insert, update } = importRow("customerProfiles", archived, into);
    expect(update).toEqual({});
    expect(insert.phoneKeyId).toBe(production.current);
    expect(insert.phoneHash).toBe(phoneBlindIndexWith(index, "+447700900123"));
    const value = { keyId: insert.phoneKeyId ?? "", ciphertext: insert.phoneEnc ?? "" };
    expect(openField(production, value, profilePhoneContext(USER))).toBe("+447700900123");
    expect(() => openField(production, value, profilePhoneContext(OTHER))).toThrow();
    expect(() => openField(staging, value, profilePhoneContext(USER))).toThrow();
    const none = importRow("customerProfiles", { ...archived, phoneEnc: null }, into).insert;
    expect([none.phoneEnc, none.phoneKeyId, none.phoneHash]).toEqual([null, null, null]);
  });

  it("[P6-01] the shop's photos come after its row, with production's address", () => {
    const shop = exportRow("shops", row("shops", { logoUploadId: PHOTO }), "moves", out);
    const { insert, update } = importRow("shops", shop ?? {}, into);
    expect(Object.keys(insert)).not.toContain("logoUploadId");
    expect(update).toEqual({
      logoUrl: `https://cdn.example.test/${PHOTO}.webp`,
      coverUrl: null,
      logoUploadId: PHOTO,
      coverUploadId: null,
    });
  });

  it("[P6-01] a redeem code gets a new random hash of the right shape each time", () => {
    const code = exportRow("redemptionCodes", row("redemptionCodes"), "moves", out) ?? {};
    expect(code.codeHash).toBeNull();
    const [a, b] = [1, 2].map(() => importRow("redemptionCodes", code, into).insert.codeHash);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
  });

  it("[P6-01] the importer refuses a column the plan doesn't let through", () => {
    const entry = exportRow("ledgerEntries", row("ledgerEntries"), "moves", out) ?? {};
    expect(entry).not.toHaveProperty("txId");
    expect(() => importRow("ledgerEntries", { ...entry, txId: "7" }, into)).toThrow(
      "ledgerEntries.txId",
    );
    // A forged archive can't bring its own value for a column that the plan sets.
    const staff = exportRow("shopStaff", row("shopStaff"), "moves", out) ?? {};
    expect(importRow("shopStaff", { ...staff, active: "true" }, into).insert.active).toBe("false");
  });

  it("[P6-01] every moved table goes out and in with exactly the columns the plan writes", () => {
    const plan: Readonly<Record<string, TableRule>> = MOVE_PLAN;
    for (const [name, rule] of Object.entries(plan)) {
      if (rule.how !== "move") continue;
      const t = name as MovedKey;
      const given: Row = {
        ...(t === "customerProfiles" ? profile() : {}),
        ...(t === "memberships" ? { marketingOptIn: null } : {}),
        ...(t === "rewards" ? { shopId: SHOP, expiresAt: NOW, redeemedAt: null } : {}),
      };
      const got = importRow(t, exportRow(t, row(t, given), "moves", out) ?? {}, into);
      const expected = Object.entries(rule.columns)
        .filter(([, c]) => !c.omit && c.sql === undefined)
        .map(([c]) => c);
      expect(Object.keys({ ...got.insert, ...got.update }).sort(), t).toEqual(expected.sort());
    }
  });
});

describe("[P6-01] a reward keeps the time its shop was suspended (review point 14)", () => {
  const S = "2026-12-20 10:00:00+00";
  const L = "2026-12-27 10:00:00.5+00";
  const at = (expiresAt: string, redeemedAt: string | null = null) =>
    movedRewardExpiry({ expiresAt, redeemedAt, suspendedAt: S, launchAt: L });

  it("[P6-01] an open reward gets exactly the suspended time, to the microsecond", () => {
    expect(at("2026-12-31 23:59:59.999999+00")).toBe("2027-01-08 00:00:00.499999+00");
    expect(at("2026-12-20 10:00:00.000001+00")).toBe("2026-12-27 10:00:00.500001+00");
  });

  it("[P6-01] a redeemed reward, and one that had already expired, stay as they were", () => {
    expect(at("2026-12-31 23:59:59+00", "2026-12-01 12:00:00+00")).toBe("2026-12-31 23:59:59+00");
    expect(at(S)).toBe(S);
    expect(at("2026-12-01 00:00:00+00")).toBe("2026-12-01 00:00:00+00");
  });

  it("[P6-01] it is time, not calendar days: the clock change doesn't add or lose an hour", () => {
    expect(
      movedRewardExpiry({
        expiresAt: "2027-04-30 22:59:59.999999+00",
        redeemedAt: null,
        suspendedAt: "2027-03-27 12:00:00+00",
        launchAt: "2027-03-29 12:00:00+00",
      }),
    ).toBe("2027-05-02 22:59:59.999999+00");
  });

  it("[P6-01] a launch before the suspension, or a time that isn't UTC text, is refused", () => {
    const base = { expiresAt: "2026-12-31 00:00:00+00", redeemedAt: null, suspendedAt: L };
    expect(() => movedRewardExpiry({ ...base, launchAt: S })).toThrow(/launch/);
    expect(() => movedRewardExpiry({ ...base, launchAt: "2026-12-27T10:00:00Z" })).toThrow(/UTC/);
    expect(() => movedRewardExpiry({ ...base, launchAt: "2026-12-27 10:00:00+05:30" })).toThrow(
      /UTC/,
    );
    expect(() => movedRewardExpiry({ ...base, launchAt: "2026-13-27 10:00:00+00" })).toThrow(/UTC/);
  });

  it("[P6-01] a shop without its suspension time stops the import", () => {
    const reward = row("rewards", { shopId: OTHER, expiresAt: L, redeemedAt: null });
    expect(() => importRow("rewards", reward, into)).toThrow(/suspended/);
  });
});

describe("[P6-01] the record of a carried refusal", () => {
  it("[P6-01] names its own wording version and the hash of its exact words", () => {
    expect(CARRIED_REFUSAL.hash).toBe(
      createHash("sha256").update(CARRIED_REFUSAL.text, "utf8").digest("hex"),
    );
    expect(CARRIED_REFUSAL.version.length).toBeLessThanOrEqual(32);
    expect(MOVE_PLAN.marketingConsents.columns.wordingHash.set).toBe(CARRIED_REFUSAL.hash);
    expect(MOVE_PLAN.notificationCategoryConsents.columns.wordingVersion.set).toBe(
      CARRIED_REFUSAL.version,
    );
  });
});
