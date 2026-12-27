import "server-only";
import { type CountryCode, phoneHomeOf } from "@/lib/countries";
import {
  type CustomerCursor,
  type CustomerSegment,
  type CustomerSort,
  MEMBER_NOTE_MAX,
} from "@/lib/customers";
import { newId } from "@/lib/id";
import type { ShopScope } from "@/server/authz/scope";
import { pgError } from "@/server/db/pg-error";
import { AppError } from "@/server/errors";
import { log } from "@/server/log";
import { transaction } from "@/server/repos/_base";
import {
  type DirectoryPage,
  readCustomer,
  canRevealPhones,
  readCustomerDirectory,
  revealPhoneSealed,
  writeMemberNote,
} from "@/server/repos/customers";
import { readShopCountry } from "@/server/repos/shop-settings";
import { openField } from "@/server/security/field-crypto";
import { fieldKeyring, phoneBlindIndex, profilePhoneContext } from "@/server/security/field-keys";
import { limitOrThrow } from "@/server/security/rate-limit";
import { audit, auditAs } from "@/server/services/audit";
import { parseCustomerSearch } from "@/server/services/customer-search";
import { formatRevealed } from "@/server/services/phone";
import { assertPlanAllows } from "@/server/services/plan-guard";

/**
 * The Customers page's server side (P2-03, PRODUCT §14; design check 29 Nov in the P2-03 brief). Reads go through
 * the 0040/0041 definers under the session's shop scope. Phone material is touched in two places only:
 * - a phone search: the number becomes its blind-index hash here, the definer matches it exactly; limited per
 *   team member (fail closed) and audited without the number;
 * - a reveal: owners, or staff the owner allowed; limited per team member and per shop (fail closed, every
 *   attempt counts, also one that finds nobody); the definer logs it (`phone_reveals`) in the same transaction
 *   that hands back the sealed number, which is opened only here.
 */

export const PHONE_SEARCH_LIMIT = { max: 30, windowSec: 60 * 60 } as const;
export const REVEAL_LIMITS = {
  member: { max: 20, windowSec: 60 * 60 },
  shop: { max: 100, windowSec: 24 * 60 * 60 },
} as const;
const INSUFFICIENT_PRIVILEGE = "42501";
const REVEAL_FORBIDDEN = "Only the owner, or staff they allow, can see phone numbers.";

function pgCode(err: unknown): string | undefined {
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  const code = e.cause?.code ?? e.code;
  return typeof code === "string" ? code : undefined;
}

export type DirectoryRequest = {
  now: Date;
  segment: CustomerSegment;
  sort: CustomerSort;
  q: string;
  after: CustomerCursor | null;
  limit: number;
  ip: string;
  /** DI-02: the countries whose mobiles this request may use; the action reads the switch (demo mode). */
  phoneCountries: readonly CountryCode[];
};

export type DirectoryResult = DirectoryPage & {
  /** The search asked for more characters (fewer than 3 and not a phone number): nothing was searched. */
  searchTooShort: boolean;
};

export async function listCustomers(
  scope: ShopScope,
  req: DirectoryRequest,
): Promise<DirectoryResult> {
  const allowed = req.phoneCountries;
  // A number without a country code is read as the shop row's country (never the caller's word). UK only: no read.
  const shopCountry = allowed.length > 1 && req.q.trim() ? await readShopCountry(scope) : "GB";
  const search = parseCustomerSearch(req.q, phoneBlindIndex, {
    defaultCountry: phoneHomeOf(shopCountry, allowed),
    allowed,
  });
  if (search?.kind === "phone") {
    await limitOrThrow({
      key: `customers:phone-search:${scope.shopId}:${scope.userId}`,
      ...PHONE_SEARCH_LIMIT,
      onError: "closed",
    });
  }
  let page: DirectoryPage;
  try {
    page = await readCustomerDirectory(scope, {
      now: req.now,
      segment: req.segment,
      sort: req.sort,
      search,
      after: req.after,
      limit: req.limit,
    });
  } catch (err) {
    // A rare letter the app counts and the database doesn't: it refuses the term, so ask for more, as for a short one.
    if (search?.kind !== "text" || pgError(err).code !== "22023") throw err;
    // The code covers any bad argument, so leave a trace; the term is a name and stays out of it.
    log().warn(
      { sqlstate: "22023", sort: req.sort, segment: req.segment, length: search.term.length },
      "customer search refused by the database",
    );
    return { rows: [], next: null, searchTooShort: true };
  }
  if (search?.kind === "phone") {
    // Every call, later pages too (the cursor is client input; a phone search has at most a few hits anyway).
    // Never the number or its hash.
    await auditAs(scope, {
      action: "customer.phone_search",
      entity: "shop",
      entityId: scope.shopId,
      meta: { found: page.rows.length },
      ip: req.ip,
    });
  }
  return { ...page, searchTooShort: search?.kind === "short" };
}

/** The revealed number: E.164 to dial, and as the page shows it (formatted here: the metadata is server only). */
export type RevealedPhone = { phoneE164: string; display: string };

export async function revealMemberPhone(
  scope: ShopScope,
  membershipId: string,
): Promise<RevealedPhone> {
  // Counted before anything is looked at: a miss costs the same as a hit, so the limit can't be probed around.
  await limitOrThrow({
    key: `customers:reveal:${scope.shopId}:${scope.userId}`,
    ...REVEAL_LIMITS.member,
    onError: "closed",
  });
  // Permission before the shop's budget: a team member who may not reveal can't use it up for everyone else.
  if (!(await canRevealPhones(scope))) throw new AppError("FORBIDDEN", REVEAL_FORBIDDEN);
  await limitOrThrow({
    key: `customers:reveal-shop:${scope.shopId}`,
    ...REVEAL_LIMITS.shop,
    onError: "closed",
  });
  let sealed: Awaited<ReturnType<typeof revealPhoneSealed>>;
  try {
    sealed = await transaction(scope, (tx) => revealPhoneSealed(scope, newId(), membershipId, tx));
  } catch (err) {
    if (pgCode(err) === INSUFFICIENT_PRIVILEGE) {
      throw new AppError("FORBIDDEN", REVEAL_FORBIDDEN);
    }
    throw err;
  }
  if (!sealed?.phoneEnc || !sealed.phoneKeyId) throw new AppError("NOT_FOUND");
  const phoneE164 = openField(
    fieldKeyring(),
    { keyId: sealed.phoneKeyId, ciphertext: sealed.phoneEnc },
    profilePhoneContext(sealed.memberUserId),
  );
  return { phoneE164, display: formatRevealed(phoneE164) };
}

/**
 * The team's note on a member (owner and staff). An empty note removes it. An erased member's note can't be
 * written (no personal data about a former member); a member who left keeps theirs.
 */
export async function saveMemberNote(
  scope: ShopScope,
  input: { membershipId: string; body: string; ip: string; now?: Date },
): Promise<{ saved: boolean }> {
  const body = input.body.trim();
  if (Array.from(body).length > MEMBER_NOTE_MAX) {
    throw new AppError("VALIDATION", undefined, {
      body: [`Keep the note to ${String(MEMBER_NOTE_MAX)} characters.`],
    });
  }
  const member = await readCustomer(scope, input.membershipId, input.now ?? new Date());
  if (!member || member.erased) throw new AppError("NOT_FOUND");
  await transaction(scope, async (tx) => {
    await assertPlanAllows(scope, tx, "dashboard-edit"); // P2-10: read-only while restricted
    await writeMemberNote(scope, member.memberUserId, body, tx);
    // The length only: the note itself is the team's words about a person, kept out of the audit log.
    await audit(tx, {
      actor: scope,
      action: body === "" ? "customer.note_removed" : "customer.note_saved",
      entity: "membership",
      entityId: member.membershipId,
      meta: { length: Array.from(body).length },
      ip: input.ip,
    });
  });
  return { saved: body !== "" };
}
