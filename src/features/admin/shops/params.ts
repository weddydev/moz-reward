import { normaliseCode, SHOP_CODE_LENGTH } from "@/lib/codes";
import type { ShopStatus } from "@/lib/loyalty/redeem";
import type { AdminShopCursor, AdminShopFilters } from "@/server/repos/admin-shops";
import { escapeLike } from "@/server/services/customer-search";
import { SHOP_STATUS_FILTERS } from "./view";

/**
 * URL parameters of the admin Shops page (P2-12, plan §4). They arrive as untrusted text, so each parses to a known
 * value and anything else is dropped (the unfiltered first page), never an error. Server-only in practice (the
 * cursor uses Buffer).
 */

type Param = string | string[] | undefined;
const first = (v: Param): string | undefined => (Array.isArray(v) ? v[0] : v);

/** Search text past this is cut (a name or code never needs more). */
export const SHOP_SEARCH_MAX = 80;
const CATEGORY_MAX = 60;
const CURSOR_MAX = 400;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type ShopsQuery = {
  filters: AdminShopFilters;
  /** The raw values, to fill the form back in and build the next page's link. */
  form: { status: string; plan: string; region: string; category: string; q: string };
  after: AdminShopCursor | null;
};

export function parseShopsQuery(query: Record<string, Param>): ShopsQuery {
  const statusRaw = first(query["status"]) ?? "";
  const status = (SHOP_STATUS_FILTERS as readonly string[]).includes(statusRaw)
    ? (statusRaw as ShopStatus)
    : null;
  const planRaw = first(query["plan"]) ?? "";
  const plan = planRaw === "monthly" || planRaw === "lifetime" ? planRaw : null;
  // A UK postcode area: one or two letters (M, SW).
  const regionRaw = (first(query["region"]) ?? "").trim().toUpperCase();
  const region = /^[A-Z]{1,2}$/.test(regionRaw) ? regionRaw : null;
  const categoryRaw = (first(query["category"]) ?? "").trim();
  const category = categoryRaw && categoryRaw.length <= CATEGORY_MAX ? categoryRaw : null;
  const q = (first(query["q"]) ?? "").trim().slice(0, SHOP_SEARCH_MAX);
  return {
    filters: {
      status,
      plan,
      region,
      category,
      namePattern: q ? `%${escapeLike(q)}%` : null,
      code: q ? normaliseCode(q, SHOP_CODE_LENGTH) : null,
    },
    form: {
      status: status ?? "",
      plan: plan ?? "",
      region: region ?? "",
      category: category ?? "",
      q,
    },
    after: decodeShopCursor(first(query["after"])),
  };
}

/** The keyset cursor (name + id) as JSON in base64url: a shop's name may hold any character. */
export const encodeShopCursor = (c: AdminShopCursor): string =>
  Buffer.from(JSON.stringify([c.name, c.id]), "utf8").toString("base64url");

export function decodeShopCursor(value: string | undefined): AdminShopCursor | null {
  if (!value || value.length > CURSOR_MAX || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [name, id] = parsed as unknown[];
    return typeof name === "string" && typeof id === "string" && UUID.test(id)
      ? { name, id }
      : null;
  } catch {
    return null;
  }
}

/** The list's URL with these filters (empty ones left out) and an optional cursor. */
export function shopsHref(form: ShopsQuery["form"], after?: string): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(form)) if (value) params.set(key, value);
  if (after) params.set("after", after);
  const s = params.toString();
  return s ? `/admin/shops?${s}` : "/admin/shops";
}
