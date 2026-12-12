import "server-only";
import { createHash } from "node:crypto";
import {
  CONTENT_SETTING_DESCRIPTIONS,
  CONTENT_SETTING_EDITORS,
  CONTENT_SETTING_INPUTS,
  CONTENT_SETTING_KEYS,
  CONTENT_SETTING_MESSAGES,
  CONTENT_SETTING_SCHEMAS,
  type ContentSettingKey,
  type ContentSettingValue,
  contentSettingValue,
  type MarketplaceCategory,
} from "@/lib/content-settings";
import { mergeChips, type ReviewChip } from "@/lib/feedback";
import type { AdminScope } from "@/server/authz/scope";
import { AppError, validationError } from "@/server/errors";
import { transaction } from "@/server/repos/_base";
import {
  categoryUseCounts,
  lockSettingForEdit,
  readSettingsForEdit,
  writeSettingForEdit,
} from "@/server/repos/content-settings";
import { limitOrThrow } from "@/server/security/rate-limit";
import { audit } from "./audit";
import { bumpContentSetting } from "./content-settings";

/*
 * The Content settings editor's saves (P4-09 plan §4; PRODUCT §15 "Content settings"). Walls, outermost first: the
 * action's requireAdminRole (owner, moderator), the per-key editors here (`CONTENT_SETTING_EDITORS`), the key's
 * schema (VALIDATION, nothing saved), 60 saves an hour per admin across every Content settings save (fails closed),
 * the row lock and the version check (two admins from the same version: the second is told it changed elsewhere),
 * then RLS (0011: owner and moderator write content keys; 0029/0090: `award_cap` and `review_help_daily_per_user` the
 * owner alone, and the action's key enum refuses those two for everyone, NOTE 15). One audit row per save in the same
 * transaction. The cache is dropped after the commit (decision 6: a reader's write-back of the old value is bounded by
 * the 60 s TTL); a failed drop is logged, never thrown.
 */

export const CONTENT_SETTINGS_LIMIT = { max: 60, windowSec: 60 * 60 } as const;

/** The 60-an-hour limit every Content settings save shares (content keys and the game settings). */
export const limitContentSettingsSave = (scope: AdminScope): Promise<unknown> =>
  limitOrThrow({
    key: `content-settings:${scope.userId}`,
    ...CONTENT_SETTINGS_LIMIT,
    onError: "closed",
  });

const KEYWORD_KEYS = new Set<ContentSettingKey>([
  "prohibited_keywords",
  "allowed_keyword_exceptions",
]);

/** Most entries of a keyword list's `added` / `removed` an audit row carries (SHOULD 13). */
export const AUDIT_DIFF_MAX = 200;

/**
 * A keyword list's fingerprint for the audit row (decision 8, SHOULD 13): sha-256 of the canonical JSON of the list
 * sorted by code unit (the stored, trimmed phrases), written as colon-separated hex bytes (`3f:a0:…`) so the audit
 * scrubber's digit-run rule (phone numbers) can never cut it. Computed before `scrubAuditMeta`.
 */
export function listFingerprint(list: readonly string[]): string {
  const canonical = JSON.stringify([...list].sort());
  return (createHash("sha256").update(canonical).digest("hex").match(/../g) ?? []).join(":");
}

/** The keyword audit's diff: what was added and removed (each capped), the counts and both fingerprints. */
export function keywordAuditDiff(
  from: readonly string[],
  to: readonly string[],
): {
  added: string[];
  removed: string[];
  truncated: boolean;
  fromCount: number;
  toCount: number;
  fromSha256: string;
  toSha256: string;
} {
  const before = new Set(from);
  const after = new Set(to);
  const added = to.filter((p) => !before.has(p));
  const removed = from.filter((p) => !after.has(p));
  return {
    added: added.slice(0, AUDIT_DIFF_MAX),
    removed: removed.slice(0, AUDIT_DIFF_MAX),
    truncated: added.length > AUDIT_DIFF_MAX || removed.length > AUDIT_DIFF_MAX,
    fromCount: from.length,
    toCount: to.length,
    fromSha256: listFingerprint(from),
    toSha256: listFingerprint(to),
  };
}

export type ContentSettingEdit<K extends ContentSettingKey = ContentSettingKey> = {
  key: K;
  /** The value in force (the default when none is stored or the stored one is invalid). */
  value: ContentSettingValue<K>;
  /** The base for the next save; null: no row yet. */
  version: string | null;
  editable: boolean;
};

export type ContentSettingsEditor = {
  settings: { [K in ContentSettingKey]: ContentSettingEdit<K> };
  /** Pending and live listings per category slug in force (the editor's "in use" count). */
  categoryUse: Record<string, number>;
};

const READERS = new Set(["owner", "moderator"]);

/** The editor's values: every content key in force with its version, plus each category's live count. */
// admin-scope: global configuration and per-category counts; no person or shop data
export async function readContentSettingsEditor(scope: AdminScope): Promise<ContentSettingsEditor> {
  if (!READERS.has(scope.role)) throw new AppError("FORBIDDEN");
  const rows = await readSettingsForEdit(scope, CONTENT_SETTING_KEYS);
  const edit = <K extends ContentSettingKey>(key: K): ContentSettingEdit<K> => {
    const row = rows.get(key);
    return {
      key,
      value: contentSettingValue(key, row?.stored),
      version: row?.version ?? null,
      editable: (CONTENT_SETTING_EDITORS[key] as readonly string[]).includes(scope.role),
    };
  };
  const settings = {
    marketplace_categories: edit("marketplace_categories"),
    prohibited_keywords: edit("prohibited_keywords"),
    allowed_keyword_exceptions: edit("allowed_keyword_exceptions"),
    review_chips: edit("review_chips"),
    banner_template_texts: edit("banner_template_texts"),
  };
  const slugs = settings.marketplace_categories.value.map((c) => c.slug);
  const use = await transaction(scope, (tx) => categoryUseCounts(scope, slugs, tx));
  return { settings, categoryUse: Object.fromEntries(use) };
}

/** Removed categories still used by pending or live listings → CONFLICT naming each with its count (decision 1). */
async function refuseCategoriesInUse(
  scope: AdminScope,
  from: readonly MarketplaceCategory[],
  to: readonly MarketplaceCategory[],
  tx: Parameters<typeof categoryUseCounts>[2],
): Promise<void> {
  const kept = new Set(to.map((c) => c.slug));
  const removed = from.filter((c) => !kept.has(c.slug));
  if (removed.length === 0) return;
  const counts = await categoryUseCounts(
    scope,
    removed.map((c) => c.slug),
    tx,
  );
  const inUse = removed
    .map((c) => ({ label: c.label, n: counts.get(c.slug) ?? 0 }))
    .filter((c) => c.n > 0);
  if (inUse.length > 0) {
    throw new AppError("CONFLICT", CONTENT_SETTING_MESSAGES.categoryInUse(inUse));
  }
}

/** The audit meta: full from/to, or for keyword lists the capped diff and fingerprints (decision 8). */
function auditMeta(
  key: ContentSettingKey,
  from: unknown,
  to: unknown,
  versions: { fromUpdatedAt: string | null; toUpdatedAt: string },
): Record<string, unknown> {
  if (KEYWORD_KEYS.has(key)) {
    return { ...keywordAuditDiff(from as string[], to as string[]), ...versions };
  }
  return { from, to, ...versions };
}

/**
 * Saves one content key from the version the editor read (`baseUpdatedAt`; null when no row was stored). Refusals
 * save nothing and write no audit row: another role's key → FORBIDDEN; a value its schema refuses → VALIDATION; over
 * the limit → RATE_LIMITED (Redis down: UNAVAILABLE); a different version → CONFLICT "Changed elsewhere"; a removed
 * category live listings use → CONFLICT naming them. Chips: the editor's active list is merged into the stored one
 * (`mergeChips`: a removed chip is retired, a relabelled one retired and a new id minted, COMPLIANCE §1) and the result
 * is checked against the stored schema. New keywords apply to new and edited listings only (decision 2).
 */
// admin-scope: an audited change of one global setting (owner, moderator), no shop or person data
export async function saveContentSetting(
  scope: AdminScope,
  input: { key: ContentSettingKey; value: unknown; baseUpdatedAt: string | null; ip: string },
): Promise<{ key: ContentSettingKey; value: unknown; version: string }> {
  const { key } = input;
  if (!(CONTENT_SETTING_EDITORS[key] as readonly string[]).includes(scope.role)) {
    throw new AppError("FORBIDDEN");
  }
  const parsed = CONTENT_SETTING_INPUTS[key].safeParse(input.value);
  if (!parsed.success) throw validationError(parsed.error);
  await limitContentSettingsSave(scope);

  const saved = await transaction(scope, async (tx) => {
    const row = await lockSettingForEdit(scope, key, tx);
    if ((row?.version ?? null) !== input.baseUpdatedAt) {
      throw new AppError("CONFLICT", CONTENT_SETTING_MESSAGES.conflict);
    }
    const from = contentSettingValue(key, row?.stored);
    let to: unknown = parsed.data;
    if (key === "review_chips") {
      const merged = mergeChips(
        from as ReviewChip[],
        parsed.data as { id?: string; label: string }[],
      );
      const checked = CONTENT_SETTING_SCHEMAS.review_chips.safeParse(merged);
      if (!checked.success) throw validationError(checked.error);
      to = checked.data;
    }
    if (key === "marketplace_categories") {
      await refuseCategoriesInUse(
        scope,
        from as MarketplaceCategory[],
        to as MarketplaceCategory[],
        tx,
      );
    }
    const version = await writeSettingForEdit(
      scope,
      {
        key,
        value: to,
        description: CONTENT_SETTING_DESCRIPTIONS[key],
        existed: row !== undefined,
      },
      tx,
    );
    // No row came back: another save created the key after our read (its base is newer than ours).
    if (version === undefined) throw new AppError("CONFLICT", CONTENT_SETTING_MESSAGES.conflict);
    await audit(tx, {
      actor: scope,
      action: "content.setting_update",
      entity: "content_setting",
      entityId: key,
      meta: auditMeta(key, from, to, {
        fromUpdatedAt: row?.version ?? null,
        toUpdatedAt: version,
      }),
      ip: input.ip,
    });
    return { key, value: to, version };
  });
  await bumpContentSetting(key);
  return saved;
}
