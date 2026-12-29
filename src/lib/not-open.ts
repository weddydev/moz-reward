import { safeReturnTo } from "./return-to";

/** The one page a signed-out visitor gets while production is private (W3, docs/plans/private-production.md §2). */
export const NOT_OPEN_PATH = "/not-open";

/** The closed page, with the way back its sign-in link carries (an internal page path, never another site). */
export const notOpenPath = (returnTo: string): string =>
  `${NOT_OPEN_PATH}?returnTo=${encodeURIComponent(safeReturnTo(returnTo))}`;
