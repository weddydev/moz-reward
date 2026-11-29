/**
 * The Customers page's segments and sorts (P2-03, PRODUCT §14). The rules live in the database
 * (`shop_customer_directory`, migration 0040); these names are the contract between the page, the repo and it.
 * Star rating is never a column, segment or filter (PRODUCT §14, COMPLIANCE §1).
 */

export const CUSTOMER_SEGMENTS = ["all", "lapsed", "close", "top", "new"] as const;
export type CustomerSegment = (typeof CUSTOMER_SEGMENTS)[number];

/** Last visit (default), joined, visits; each its own keyset index. Name is found by search, not sorted (DECISIONS). */
export const CUSTOMER_SORTS = ["recent", "joined", "visits"] as const;
export type CustomerSort = (typeof CUSTOMER_SORTS)[number];

/** Rows per page (the directory refuses more than 50). */
export const CUSTOMER_PAGE_SIZE = 25;
export const CUSTOMER_PAGE_MAX = 50;

/** Keyset position after a row: the sort's value (µs since the epoch, or visits) and the membership id. */
export type CustomerCursor = { num: string; id: string };

/** The team's one note per member (reference d16), at most this many characters (`member_notes_body_length`). */
export const MEMBER_NOTE_MAX = 300;
