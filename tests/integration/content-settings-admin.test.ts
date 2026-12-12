import { type ChildProcess, spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONTENT_SETTING_DEFAULTS,
  CONTENT_SETTING_KEYS,
  CONTENT_SETTING_MESSAGES,
  type ContentSettingKey,
  MARKETPLACE_CATEGORIES_DEFAULT,
} from "@/lib/content-settings";
import { activeChips, CHIPS_TOTAL_MAX, FEEDBACK_CHIPS } from "@/lib/feedback";
import { GAME_PLATFORM_DEFAULTS } from "@/lib/game/rewards";
import { newId } from "@/lib/id";
import { listingEditInput, listingInput } from "@/lib/marketplace/listing";
import { listingText, matcherFor } from "@/lib/moderation/matcher";
import {
  type AdminScope,
  mintAdminScope,
  mintCustomerScope,
  mintShopScope,
} from "@/server/authz/scope";
import { cacheKey, cacheRedis } from "@/server/cache";
import { testOwnerDb as db } from "@/server/db/client";
import {
  auditLogs,
  contentSettings,
  featureFlags,
  gamePlatformSettings,
  gameRewardSettings,
  listings,
} from "@/server/db/schema";
import { type AppError, isAppError } from "@/server/errors";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import { updateGamePlatformSettings } from "@/server/repos/game";
import { readSetting } from "@/server/services/content-settings";
import {
  listFingerprint,
  readContentSettingsEditor,
  saveContentSetting,
} from "@/server/services/content-settings-admin";
import {
  loadGameStart,
  readGamePlatformSettingsCard,
  saveGamePlatformSettings,
  saveGameRewardSettings,
} from "@/server/services/game";
import { createListing, editListing } from "@/server/services/listings";
import {
  makeAdmin,
  makeCustomerProfile,
  makeMembership,
  makeProgramme,
  makeShop,
  makeStaff,
  makeUser,
} from "@/server/testing/factories";

/**
 * [P4-09] step E (plan docs/plans/p4-09.md §4, §6): the Content settings editor's saves against the real database
 * (moz_app under the admin's scope: RLS, the row lock, the category definer) and the real redis-cache, plus a second
 * process reading through the shared cache. The game platform settings card (owner only) on its single row.
 */

const IP = "203.0.113.9";

async function admin(role: AdminScope["role"] = "owner"): Promise<AdminScope> {
  const u = await makeUser();
  await makeAdmin(u.id, role);
  return mintAdminScope({ userId: u.id, role });
}

async function versionOf(scope: AdminScope, key: ContentSettingKey): Promise<string | null> {
  return (await readContentSettingsEditor(scope)).settings[key].version;
}

const save = (scope: AdminScope, key: ContentSettingKey, value: unknown, base: string | null) =>
  saveContentSetting(scope, { key, value, baseUpdatedAt: base, ip: IP });

async function refusal(run: () => Promise<unknown>): Promise<AppError> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

const auditsBy = (
  actorId: string,
  action: "content.setting_update" | "game.platform_settings_update",
) =>
  db()
    .select({ entityId: auditLogs.entityId, meta: auditLogs.meta })
    .from(auditLogs)
    .where(and(eq(auditLogs.actorId, actorId), eq(auditLogs.action, action)))
    .orderBy(asc(auditLogs.at));

const storedRow = async (key: string) =>
  (await db().select().from(contentSettings).where(eq(contentSettings.key, key)))[0];

/** A random suffix of letters (a digit run would be scrubbed from audit meta, KI-308). */
const rand = () =>
  Array.from({ length: 8 }, () => "abcdefghjkmnpqrstvwxyz"[randomInt(22)]).join("");
const CODE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";
const sellerCode = () =>
  Array.from({ length: 12 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");

afterEach(async () => {
  vi.restoreAllMocks();
  await db()
    .delete(contentSettings)
    .where(inArray(contentSettings.key, [...CONTENT_SETTING_KEYS]));
  await cacheRedis().del(CONTENT_SETTING_KEYS.map((k) => cacheKey(`cs:${k}`)));
  await db()
    .update(gamePlatformSettings)
    .set({ ...GAME_PLATFORM_DEFAULTS })
    .where(eq(gamePlatformSettings.id, true));
});

describe("[P4-09] content settings editor: saves", () => {
  it("[P4-09] saves from the version read: stored, one audit row with full from/to and both versions, the next read sees it; a stale base is refused", async () => {
    const owner = await admin();
    expect(await versionOf(owner, "marketplace_categories")).toBeNull();
    const to = [...MARKETPLACE_CATEGORIES_DEFAULT, { slug: `bikes_${rand()}`, label: "Bikes" }];
    const saved = await save(owner, "marketplace_categories", to, null);
    expect(saved.value).toEqual(to);
    expect(saved.version).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/);
    expect(await versionOf(owner, "marketplace_categories")).toBe(saved.version);
    expect(await readSetting("marketplace_categories")).toEqual(to);
    expect((await storedRow("marketplace_categories"))?.updatedBy).toBe(owner.userId);
    expect(await auditsBy(owner.userId, "content.setting_update")).toEqual([
      {
        entityId: "marketplace_categories",
        meta: {
          from: [...MARKETPLACE_CATEGORIES_DEFAULT],
          to,
          fromUpdatedAt: null,
          toUpdatedAt: saved.version,
        },
      },
    ]);

    // The old base (no row) is now stale; the new one saves.
    const stale = await refusal(() => save(owner, "marketplace_categories", to, null));
    expect(stale).toMatchObject({ code: "CONFLICT", message: CONTENT_SETTING_MESSAGES.conflict });
    const relabelled = to.map((c) => (c.label === "Bikes" ? { ...c, label: "Bicycles" } : c));
    const again = await save(owner, "marketplace_categories", relabelled, saved.version);
    expect(again.version).not.toBe(saved.version);
    expect(await auditsBy(owner.userId, "content.setting_update")).toHaveLength(2);
  });

  it("[P4-09] an invalid save leaves the row, its updated_at and the audit log untouched (VALIDATION per key)", async () => {
    const owner = await admin();
    const keywords = [...CONTENT_SETTING_DEFAULTS.prohibited_keywords, "zorbicycle"];
    const first = await save(owner, "prohibited_keywords", keywords, null);
    const before = await storedRow("prohibited_keywords");

    const invalid: [ContentSettingKey, unknown][] = [
      ["marketplace_categories", []],
      [
        "marketplace_categories",
        [
          { slug: "a", label: "A" },
          { slug: "a", label: "B" },
        ],
      ],
      ["prohibited_keywords", Array.from({ length: 2_001 }, (_, i) => `term ${String(i)}`)],
      ["prohibited_keywords", ["Vape", "v4pe"]],
      ["allowed_keyword_exceptions", ["  "]],
      ["review_chips", [{ label: "5 stars" }]],
      ["review_chips", []],
      ["review_chips", [{ label: "Kind", minStars: 4 }]],
      [
        "banner_template_texts",
        {
          ...CONTENT_SETTING_DEFAULTS.banner_template_texts,
          molten: { name: "Molten", headline: "Hi 🎉" },
        },
      ],
    ];
    for (const [key, value] of invalid) {
      const base = key === "prohibited_keywords" ? first.version : null;
      expect(await refusal(() => save(owner, key, value, base)), key).toMatchObject({
        code: "VALIDATION",
      });
    }
    expect(await storedRow("prohibited_keywords")).toEqual(before);
    for (const key of CONTENT_SETTING_KEYS.filter((k) => k !== "prohibited_keywords")) {
      expect(await storedRow(key), key).toBeUndefined();
    }
    expect(await auditsBy(owner.userId, "content.setting_update")).toHaveLength(1);
  });

  it("[P4-09] roles per key: the owner and a moderator save content keys; support and finance are refused, nothing saved, no audit", async () => {
    const moderator = await admin("moderator");
    const texts = {
      ...CONTENT_SETTING_DEFAULTS.banner_template_texts,
      ribbon: { name: "Bow", headline: "A gift for you" },
    };
    const saved = await save(moderator, "banner_template_texts", texts, null);
    expect(await readSetting("banner_template_texts")).toEqual(texts);
    expect(await auditsBy(moderator.userId, "content.setting_update")).toEqual([
      {
        entityId: "banner_template_texts",
        meta: {
          from: CONTENT_SETTING_DEFAULTS.banner_template_texts,
          to: texts,
          fromUpdatedAt: null,
          toUpdatedAt: saved.version,
        },
      },
    ]);
    for (const role of ["support", "finance"] as const) {
      const other = await admin(role);
      expect(
        await refusal(() => save(other, "banner_template_texts", texts, saved.version)),
      ).toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await refusal(() => readContentSettingsEditor(other))).toMatchObject({
        code: "FORBIDDEN",
      });
      expect(await auditsBy(other.userId, "content.setting_update")).toEqual([]);
    }
    expect(await versionOf(moderator, "banner_template_texts")).toBe(saved.version);
  });

  it("[P4-09] two admins from the same base: the second is told it changed elsewhere (in turn and in parallel)", async () => {
    const [a, b] = [await admin(), await admin("moderator")];
    const listA = [...CONTENT_SETTING_DEFAULTS.allowed_keyword_exceptions, "vapour barrier strip"];
    const listB = [...CONTENT_SETTING_DEFAULTS.allowed_keyword_exceptions, "knife edge seal"];

    // In parallel from "no row": exactly one wins, the other is refused.
    const raced = await Promise.allSettled([
      save(a, "allowed_keyword_exceptions", listA, null),
      save(b, "allowed_keyword_exceptions", listB, null),
    ]);
    expect(raced.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const lost = raced.find((r) => r.status === "rejected");
    expect((lost as PromiseRejectedResult).reason).toMatchObject({
      code: "CONFLICT",
      message: CONTENT_SETTING_MESSAGES.conflict,
    });

    // In turn from the same version.
    const base = await versionOf(a, "allowed_keyword_exceptions");
    await save(a, "allowed_keyword_exceptions", listA, base);
    expect(await refusal(() => save(b, "allowed_keyword_exceptions", listB, base))).toMatchObject({
      code: "CONFLICT",
      message: CONTENT_SETTING_MESSAGES.conflict,
    });
    expect(await readSetting("allowed_keyword_exceptions")).toEqual(listA);
  });
});

describe("[P4-09] content settings editor: categories and keywords (decisions 1, 2)", () => {
  async function seededListing(category: string, status: "active" | "pending_review" | "ended") {
    const u = await makeUser();
    await makeCustomerProfile(u.id);
    await db()
      .insert(listings)
      .values({
        id: newId(),
        sellerId: u.id,
        status,
        title: "Seeded",
        description: "Seeded listing",
        pricePence: 0,
        category,
        areaLabel: "Leeds",
        sellerType: "private",
        expiresAt: new Date(Date.now() + 30 * 86_400_000),
        endedAt: status === "ended" ? new Date() : null,
      });
  }

  it("[P4-09] a removed category a pending or live listing uses → CONFLICT naming it with its count; an unused one is removed", async () => {
    const owner = await admin();
    const prams = { slug: `prams_${rand()}`, label: "Prams" };
    const unused = { slug: `kites_${rand()}`, label: "Kites" };
    const all = [...MARKETPLACE_CATEGORIES_DEFAULT, prams, unused];
    const v1 = (await save(owner, "marketplace_categories", all, null)).version;
    await seededListing(prams.slug, "active");
    await seededListing(prams.slug, "pending_review");
    await seededListing(unused.slug, "ended");
    expect((await readContentSettingsEditor(owner)).categoryUse).toMatchObject({
      [prams.slug]: 2,
      [unused.slug]: 0,
    });

    const refused = await refusal(() =>
      save(owner, "marketplace_categories", [...MARKETPLACE_CATEGORIES_DEFAULT], v1),
    );
    expect(refused).toMatchObject({
      code: "CONFLICT",
      message: CONTENT_SETTING_MESSAGES.categoryInUse([{ label: "Prams", n: 2 }]),
    });
    expect(await versionOf(owner, "marketplace_categories")).toBe(v1);

    const kept = [...MARKETPLACE_CATEGORIES_DEFAULT, prams];
    await save(owner, "marketplace_categories", kept, v1);
    expect(await readSetting("marketplace_categories")).toEqual(kept);
  });

  it("[P4-09] a keyword added that a live listing contains leaves it active; its next edit of the text is held", async () => {
    const owner = await admin();
    const u = await makeUser({ password: null });
    await makeCustomerProfile(u.id, { isAdultConfirmed: true, adultConfirmedAt: new Date() });
    await db().execute(
      sql`INSERT INTO marketplace_sellers (user_id, seller_code, listings_posted) VALUES (${u.id}, ${sellerCode()}, 3)`,
    );
    const seller = mintCustomerScope({ userId: u.id });
    const base = {
      title: "Zorbicycle, barely used",
      description: "Collection only.",
      pricePence: 9_000,
      category: "sports",
      area: "Leeds",
      sellerType: "private",
      photoIds: [],
      rulesAccepted: true,
    };
    const live = await createListing(
      seller,
      listingInput.parse({ ...base, phone: "07911 123456" }),
    );
    expect(live.status).toBe("active");

    await save(
      owner,
      "prohibited_keywords",
      [...CONTENT_SETTING_DEFAULTS.prohibited_keywords, "zorbicycle"],
      null,
    );
    const [row] = await db().select().from(listings).where(eq(listings.id, live.listingId));
    expect(row).toMatchObject({ status: "active", heldTerms: null });

    const edited = await editListing(
      seller,
      listingEditInput.parse({
        ...base,
        description: "Collection only, Leeds.",
        listingId: live.listingId,
        version: live.version,
      }),
    );
    expect(edited.status).toBe("pending_review");
  });

  it("[P4-09] keyword lists audit the capped diff with sha-256 fingerprints; fromUpdatedAt/toUpdatedAt recorded (SHOULD 13)", async () => {
    const owner = await admin();
    const from = [...CONTENT_SETTING_DEFAULTS.prohibited_keywords];
    const to = [...from.slice(1), "zorbicycle", "flimflam kit"];
    const v1 = (await save(owner, "prohibited_keywords", from, null)).version;
    const v2 = (await save(owner, "prohibited_keywords", to, v1)).version;
    const rows = await auditsBy(owner.userId, "content.setting_update");
    expect(rows[1]).toEqual({
      entityId: "prohibited_keywords",
      meta: {
        added: ["zorbicycle", "flimflam kit"],
        removed: [from[0]],
        truncated: false,
        fromCount: from.length,
        toCount: to.length,
        fromSha256: listFingerprint(from),
        toSha256: listFingerprint(to),
        fromUpdatedAt: v1,
        toUpdatedAt: v2,
      },
    });
  });

  it("[P4-09] 1,000 keywords save; the saved list checks a 2 KB listing in < 50 ms (matcherFor)", async () => {
    const owner = await admin();
    const terms = Array.from({ length: 1_000 }, (_, i) => `term${String(i)}x`);
    await save(owner, "prohibited_keywords", terms, null);
    const stored = await readSetting("prohibited_keywords");
    expect(stored).toHaveLength(1_000);
    const allowed = await readSetting("allowed_keyword_exceptions");
    const base =
      "Lovely solid oak dining table with six chairs, a few marks on the top, collection only. ";
    const text = listingText("Oak table", `${base.repeat(30).slice(0, 2_000)} term999x`);
    expect(text.length).toBeGreaterThan(2_000);
    expect(matcherFor(stored, allowed).match(text)).toEqual(["term999x"]);
    const times: number[] = [];
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      matcherFor(stored, allowed).match(text);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    expect(times[10]!).toBeLessThan(50);
  });

  it("[P4-09] chips: the editor's list is merged (removed → retired, relabelled → retired + new id) and audited from/to", async () => {
    const owner = await admin();
    const [first, second, ...rest] = activeChips(FEEDBACK_CHIPS);
    const saved = await save(
      owner,
      "review_chips",
      [{ id: first!.id, label: "Really friendly" }, ...rest, { label: "Lovely music" }],
      null,
    );
    const stored = await readSetting("review_chips");
    expect(stored).toEqual(saved.value);
    expect(stored.filter((c) => c.retired === true).map((c) => c.id)).toEqual([
      first!.id,
      second!.id,
    ]);
    const byLabel = (label: string) => stored.find((c) => "label" in c && c.label === label);
    expect(byLabel("Lovely music")).toMatchObject({ id: "lovely-music" });
    expect(byLabel("Really friendly")?.id).not.toBe(first!.id);
    const [audit] = await auditsBy(owner.userId, "content.setting_update");
    expect(audit?.meta).toMatchObject({ from: CONTENT_SETTING_DEFAULTS.review_chips, to: stored });
  });
  it("[P4-09] chips at the 200-entry cap: the next rewording saves, the oldest retired keeps only its reserved id, never minted again (P4-C close L1)", async () => {
    const owner = await admin();
    // Letters, not numbers: the oldest one's words come back as an active chip below (no digits on the sheet).
    const tag = (i: number) =>
      String.fromCharCode(97 + Math.floor(i / 26)) + String.fromCharCode(97 + (i % 26));
    const retired = Array.from({ length: CHIPS_TOTAL_MAX - 1 }, (_, i) => ({
      id: `old-${tag(i)}`,
      label: `Old ${tag(i)}`,
      retired: true as const,
    }));
    const full = [{ id: "kind", label: "Kind" }, ...retired];
    await db().insert(contentSettings).values({ key: "review_chips", value: full });
    const base = await versionOf(owner, "review_chips");
    const saved = await save(owner, "review_chips", [{ id: "kind", label: "Kind words" }], base);
    const stored = await readSetting("review_chips");
    expect(stored).toEqual(saved.value);
    expect(stored.filter((c) => "label" in c)).toHaveLength(CHIPS_TOTAL_MAX);
    const oldest = retired.at(-1)!;
    expect(stored.at(-1)).toEqual({ id: oldest.id, retired: true });
    expect(activeChips(stored)).toEqual([{ id: "kind-words", label: "Kind words" }]);
    // The reserved id stays taken: a chip with that entry's words still gets a fresh id.
    const next = await save(
      owner,
      "review_chips",
      [{ id: "kind-words", label: "Kind words" }, { label: oldest.label }],
      saved.version,
    );
    const ids = (next.value as { id: string }[]).map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain(oldest.id);
    expect(activeChips(next.value as typeof stored)[1]).toEqual({
      id: `${oldest.id}-2`,
      label: oldest.label,
    });
  });
});

describe("[P4-09] content settings editor: cache across processes and Redis down (decision 6)", () => {
  let child: ChildProcess | undefined;
  afterEach(() => {
    child?.kill("SIGKILL");
    child = undefined;
  });

  it("[P4-09] a chip edit reaches a second process at its next read, without waiting for the 60 s TTL", async () => {
    const proc = spawn(
      process.execPath,
      [
        "--import",
        "./tests/support/exit-with-parent.mjs",
        "--import",
        "tsx",
        "--import",
        "./scripts/server-only-hook.mjs",
        "tests/support/read-setting-child.ts",
      ],
      { env: { ...process.env }, stdio: ["pipe", "pipe", "pipe"] },
    );
    child = proc;
    let out = "";
    const waiters: (() => void)[] = [];
    const onData = (c: Buffer) => {
      out += c.toString();
      for (const w of waiters.splice(0)) w();
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", onData);
    const until = (pred: () => boolean) =>
      new Promise<void>((resolve, reject) => {
        const check = (): void => {
          if (pred()) resolve();
          else waiters.push(check);
        };
        proc.once("exit", (code) => {
          reject(new Error(`child exited (${String(code)}):\n${out.slice(-2000)}`));
        });
        check();
      });
    const values = () =>
      [...out.matchAll(/^VALUE (.*)$/gm)].map((m) => JSON.parse(m[1]!) as unknown);
    const read = async () => {
      const n = values().length;
      proc.stdin.write("review_chips\n");
      await until(() => values().length > n);
      return values().at(-1);
    };

    await until(() => out.includes("READY"));
    const started = Date.now();
    expect(await read()).toEqual(CONTENT_SETTING_DEFAULTS.review_chips);
    // The second process filled the shared cache (its write-back isn't awaited before it answers).
    await vi.waitFor(async () => {
      expect(await cacheRedis().ttl(cacheKey("cs:review_chips"))).toBeGreaterThan(50);
    });

    const owner = await admin();
    const saved = await save(owner, "review_chips", [{ label: "Warm welcome" }], null);
    expect(await read()).toEqual(saved.value);
    expect(Date.now() - started).toBeLessThan(60_000);
    proc.stdin.write("exit\n");
  }, 90_000);

  it("[P4-09] redis-cache down: readSetting serves the database, the save commits, the failed bump warns", async () => {
    const owner = await admin();
    const redis = cacheRedis();
    vi.spyOn(redis, "get").mockRejectedValue(new Error("redis down"));
    vi.spyOn(redis, "del").mockRejectedValue(new Error("redis down"));
    const warn = vi.spyOn(log(), "warn");
    const texts = {
      ...CONTENT_SETTING_DEFAULTS.banner_template_texts,
      crown: { name: "Crown", headline: "Royal treatment" },
    };
    const saved = await save(owner, "banner_template_texts", texts, null);
    expect(await versionOf(owner, "banner_template_texts")).toBe(saved.version);
    expect(await readSetting("banner_template_texts")).toEqual(texts);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ key: "banner_template_texts" }),
      expect.stringContaining("cache bump failed"),
    );
  });
});

describe("[P4-09] game platform settings card (owner only)", () => {
  const setRewardsFlag = (enabled: boolean) =>
    db()
      .insert(featureFlags)
      .values({ key: "game_rewards", enabled, description: "test" })
      .onConflictDoUpdate({ target: featureFlags.key, set: { enabled } });
  afterEach(() => setRewardsFlag(false));
  // The platform row 0121 inserts (each test file starts from emptied tables), at its defaults.
  beforeEach(() =>
    db()
      .insert(gamePlatformSettings)
      .values({ id: true, ...GAME_PLATFORM_DEFAULTS })
      .onConflictDoUpdate({ target: gamePlatformSettings.id, set: { ...GAME_PLATFORM_DEFAULTS } }),
  );

  it("[P4-09] the owner saves from the version, audited from/to; a moderator reads but is refused; a stale base and min > max save nothing", async () => {
    const owner = await admin();
    const moderator = await admin("moderator");
    const card = await readGamePlatformSettingsCard(moderator);
    expect(card).toMatchObject({ ...GAME_PLATFORM_DEFAULTS, editable: false });
    expect((await readGamePlatformSettingsCard(owner)).editable).toBe(true);

    const next = { eligiblePlaysPerDay: 4, bonusMaxGold: 20, thresholdMin: 10, thresholdMax: 100 };
    const asMod = await refusal(() =>
      saveGamePlatformSettings(moderator, { settings: next, baseUpdatedAt: card.version, ip: IP }),
    );
    expect(asMod).toMatchObject({ code: "FORBIDDEN" });
    const support = await admin("support");
    expect(await refusal(() => readGamePlatformSettingsCard(support))).toMatchObject({
      code: "FORBIDDEN",
    });

    const bad = await refusal(() =>
      saveGamePlatformSettings(owner, {
        settings: { ...next, thresholdMin: 150 },
        baseUpdatedAt: card.version,
        ip: IP,
      }),
    );
    expect(bad).toMatchObject({
      code: "VALIDATION",
      fieldErrors: { thresholdMax: [expect.any(String)] },
    });
    expect((await readGamePlatformSettingsCard(owner)).version).toBe(card.version);

    const saved = await saveGamePlatformSettings(owner, {
      settings: next,
      baseUpdatedAt: card.version,
      ip: IP,
    });
    expect(saved).toMatchObject(next);
    expect(await auditsBy(owner.userId, "game.platform_settings_update")).toEqual([
      {
        entityId: null,
        meta: {
          from: GAME_PLATFORM_DEFAULTS,
          to: next,
          fromUpdatedAt: card.version,
          toUpdatedAt: saved.version,
        },
      },
    ]);
    const stale = await refusal(() =>
      saveGamePlatformSettings(owner, { settings: next, baseUpdatedAt: card.version, ip: IP }),
    );
    expect(stale).toMatchObject({ code: "CONFLICT", message: CONTENT_SETTING_MESSAGES.conflict });
    expect(await auditsBy(moderator.userId, "game.platform_settings_update")).toEqual([]);
  });

  it("[P4-09] RLS: a moderator's direct write to game_platform_settings changes nothing", async () => {
    const moderator = await admin("moderator");
    const written = await transaction(moderator, (tx) =>
      updateGamePlatformSettings(
        moderator,
        { ...GAME_PLATFORM_DEFAULTS, eligiblePlaysPerDay: 1 },
        tx,
      ),
    );
    expect(written).toBeUndefined();
    const [row] = await db().select().from(gamePlatformSettings);
    expect(row?.eligiblePlaysPerDay).toBe(GAME_PLATFORM_DEFAULTS.eligiblePlaysPerDay);
  });

  it("[P4-09] applies at the next loadGameStart without a deploy; a shop's settings outside the new bounds are clamped; 'off' still saves", async () => {
    await setRewardsFlag(true);
    const shop = await makeShop();
    await makeProgramme(shop.id, 1_000);
    await db()
      .insert(gameRewardSettings)
      .values({ shopId: shop.id, enabled: true, threshold: 150, bonusGold: 40 });
    const u = await makeUser();
    await makeCustomerProfile(u.id);
    await makeMembership(u.id, shop.id);
    const player = mintCustomerScope({ userId: u.id });

    const before = await loadGameStart(player, []);
    expect(before.playsLeftToday).toBe(GAME_PLATFORM_DEFAULTS.eligiblePlaysPerDay);
    expect(before.shops[0]?.offer).toEqual({ threshold: 150, bonusGold: 40 });

    const owner = await admin();
    const card = await readGamePlatformSettingsCard(owner);
    await saveGamePlatformSettings(owner, {
      settings: { eligiblePlaysPerDay: 3, bonusMaxGold: 20, thresholdMin: 5, thresholdMax: 100 },
      baseUpdatedAt: card.version,
      ip: IP,
    });
    const after = await loadGameStart(player, []);
    expect(after.playsLeftToday).toBe(3);
    expect(after.shops[0]?.offer).toEqual({ threshold: 100, bonusGold: 20 });

    // The shop's owner can still save "off" with values outside the new bounds (static bounds only).
    const ownerUser = await makeUser();
    await makeStaff(shop.id, ownerUser.id, "owner");
    const shopOwner = mintShopScope({ userId: ownerUser.id, shopId: shop.id, role: "owner" });
    await expect(
      transaction(shopOwner, (tx) =>
        saveGameRewardSettings(shopOwner, { enabled: false, threshold: 150, bonusGold: 40 }, tx),
      ),
    ).resolves.toEqual({ enabled: false, threshold: 150, bonusGold: 40 });
    await expect(
      transaction(shopOwner, (tx) =>
        saveGameRewardSettings(shopOwner, { enabled: true, threshold: 150, bonusGold: 40 }, tx),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION" });
  });
});
