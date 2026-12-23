"use server";

import { z } from "zod";
import { CONTENT_SETTING_KEYS, settingVersion } from "@/lib/content-settings";
import { gamePlatformSettingsSchema } from "@/lib/game/rewards";
import { defineAction } from "@/server/actionTemplate";
import { requireAdminRole } from "@/server/authz";
import { saveContentSetting } from "@/server/services/content-settings-admin";
import { saveGamePlatformSettings } from "@/server/services/game";

/**
 * Content settings editor saves (P4-09 plan §4). The key enum is the five content keys only: `award_cap` and
 * `review_help_daily_per_user` keep their own owner-only cards, so the enum refuses them for every role, the admin
 * owner included (NOTE 15). Walls: requireAdminRole here (MFA session, IP allowlist), the service's per-key editors,
 * the key's schema, the 60-an-hour limit (service, fails closed), the version check, RLS. The limit here only stops
 * a flood. Game settings: the admin owner alone (moderators read them, NOTE 14).
 */

const saveInput = z
  .object({
    key: z.enum(CONTENT_SETTING_KEYS),
    value: z.unknown(),
    baseUpdatedAt: settingVersion.nullable(),
  })
  .strict();

export const saveContentSettingAction = defineAction({
  name: "content.setting.save",
  input: saveInput,
  authorize: (_input, p) => requireAdminRole(["owner", "moderator"], p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => saveContentSetting(scope, { ...input, ip }),
});

const gameSettingsInput = z
  .object({
    // Each number's own range; the service checks them against each other.
    settings: z.object(gamePlatformSettingsSchema.shape).strict(),
    baseUpdatedAt: settingVersion,
  })
  .strict();

export const saveGamePlatformSettingsAction = defineAction({
  name: "content.game-settings.save",
  input: gameSettingsInput,
  authorize: (_input, p) => requireAdminRole(["owner"], p),
  rateLimit: { max: 20, windowSec: 60, failMode: "closed" },
  handler: (input, scope, { ip }) => saveGamePlatformSettings(scope, { ...input, ip }),
});
