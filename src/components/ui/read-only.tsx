"use client";

import { createContext, useContext } from "react";

/**
 * An admin's read-only view of a shop (P2-12 plan §3): links in it don't prefetch, because each page view is
 * audited and only pages the admin opens may be read [17]. (The page's controls are off through a disabled
 * `<fieldset>` in the shell; the view's server actions are refused anyway.)
 */
const NoPrefetchContext = createContext(false);

export function NoPrefetchScope({ children }: { children: React.ReactNode }): React.JSX.Element {
  return <NoPrefetchContext value>{children}</NoPrefetchContext>;
}

export const useNoPrefetch = (): boolean => useContext(NoPrefetchContext);
