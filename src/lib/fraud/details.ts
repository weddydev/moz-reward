import { z } from "zod";
import { GAME_FLAG_REASONS } from "@/lib/game/sessions";
import { FRAUD_RULES, type FraudRule } from "./rules";

/**
 * Flag details allow-list (P4-08 plan §2 "Flag details", PII minimisation): per rule, a strict object of fixed keys
 * whose values are a uuid, a whole number, a 0.1-step number, a date or a short enum. Anything else (a name, an
 * email, a phone number, an IP, a hash, a coordinate, nested data, an extra key) throws before the insert.
 */

const uuid = z.uuid();
const count = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
/** A non-negative number with at most one decimal place (a rounded distance or ratio). */
const tenth = z
  .number()
  .min(0)
  .max(1_000_000)
  .refine((n) => Math.round(n * 10) / 10 === n);
const day = z.iso.date();
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
/** How two accounts were matched: P1-12/P3-11 sessions (`ip+ua`), or P4-08 device signals (C-102, H1). */
const signal = z.enum(["ip+ua", "browser+ip", "fp+ip"]);

const SCHEMAS = {
  [FRAUD_RULES.awardOverShopAverage]: {
    shopId: uuid,
    requestId: uuid,
    gold: count,
    windowAwards: count,
    windowGold: count,
    ratio: tenth.optional(),
  },
  [FRAUD_RULES.customerDailyAwards]: {
    userId: uuid,
    shopId: uuid,
    requestId: uuid,
    ukDay: day,
    awards: count,
  },
  [FRAUD_RULES.staffCustomerWeekly]: {
    staffUserId: uuid,
    userId: uuid,
    shopId: uuid,
    requestId: uuid,
    weekStart: day,
    awards: count,
    party: z.enum(["approver", "router"]),
  },
  [FRAUD_RULES.awardSameDevice]: {
    shopId: uuid,
    requestId: uuid,
    membershipId: uuid,
    signal,
    party: z.enum(["approver", "router", "approver+router"]),
    matches: count,
    /** Shared keys seen outside the shop (S2); absent on P1-12's session-based flags. */
    outsideShop: count.optional(),
  },
  [FRAUD_RULES.awardToTeamMember]: {
    shopId: uuid,
    requestId: uuid,
    membershipId: uuid,
    teamRole: z.enum(["owner", "staff"]),
  },
  [FRAUD_RULES.deviceManyAccounts]: {
    keyKind: z.enum(["browser", "fp"]),
    accounts: count,
    ukMonth: month,
  },
  [FRAUD_RULES.deviceSignalCap]: { userId: uuid, ukDay: day, rows: count },
  [FRAUD_RULES.gameScoreImplausible]: {
    userId: uuid,
    ukDay: day,
    reason: z.enum(GAME_FLAG_REASONS),
    score: count,
    gameMs: count,
    drops: count,
    sessionId: uuid.optional(),
  },
  [FRAUD_RULES.gameScorePattern]: {
    userId: uuid,
    ukDay: day,
    sessionId: uuid,
    perfects: count,
    drops: count,
    score: count,
  },
  [FRAUD_RULES.referralUnknownCode]: { shopId: uuid, membershipId: uuid },
  [FRAUD_RULES.referralOtherShop]: { shopId: uuid, membershipId: uuid },
  [FRAUD_RULES.referralSelf]: { shopId: uuid, membershipId: uuid },
  [FRAUD_RULES.referralSameDevice]: { shopId: uuid, referralId: uuid, signal, matches: count },
  [FRAUD_RULES.referralAwardReversed]: { shopId: uuid, referralId: uuid, receiptId: uuid },
  [FRAUD_RULES.referralVelocity]: { userId: uuid, shopId: uuid, ukDay: day, qualified: count },
  [FRAUD_RULES.requestFarFromShop]: { shopId: uuid, requestId: uuid, distanceKm: tenth },
} as const satisfies Record<FraudRule, z.ZodRawShape>;

const PARSERS = Object.fromEntries(
  Object.entries(SCHEMAS).map(([rule, shape]) => [rule, z.object(shape).strict()]),
) as { [R in FraudRule]: z.ZodObject<(typeof SCHEMAS)[R], z.core.$strict> };

/** The rules the allow-list knows (every `FRAUD_RULES` value). */
export const FLAG_DETAIL_RULES = Object.keys(SCHEMAS) as FraudRule[];

/** A rule with details that passed its allow-list. */
export type FraudFlagEvidence = {
  [R in FraudRule]: { rule: R; details: z.infer<(typeof PARSERS)[R]> };
}[FraudRule];

/** Refused details. The message names the rule and the offending keys, never a value (it may be personal data). */
export class FraudDetailsError extends Error {
  constructor(rule: string, problems: string[]) {
    super(
      `fraud flag details refused for ${JSON.stringify(rule).slice(0, 60)}: ${problems.join("; ")}`,
    );
    this.name = "FraudDetailsError";
  }
}

const isRule = (rule: string): rule is FraudRule => Object.hasOwn(SCHEMAS, rule);

/** Checks a flag's details against its rule's allow-list; throws `FraudDetailsError` on anything else. */
export function parseFlagEvidence(rule: string, details: unknown): FraudFlagEvidence {
  if (!isRule(rule)) throw new FraudDetailsError(rule, ["unknown rule"]);
  const result = PARSERS[rule].safeParse(details);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => {
      const keys =
        issue.code === "unrecognized_keys"
          ? issue.keys.join(",")
          : issue.path.join(".") || "(root)";
      return `${keys}: ${issue.code}`;
    });
    throw new FraudDetailsError(rule, problems);
  }
  return { rule, details: result.data } as FraudFlagEvidence;
}
