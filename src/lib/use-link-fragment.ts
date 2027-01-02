import { useEffect, useEffectEvent, useState } from "react";
import { readLinkFragment, takeLinkFragment } from "@/lib/link-fragment";
import { useHydrated } from "@/lib/use-hydrated";

/** What an emailed link's fragment says; `replaced`: it was opened over the one the page came with. */
export type LinkRead<T> = { value: T; replaced: boolean };

/**
 * The fragment of an emailed link, for the page behind it: read once, in the browser only (a fragment reaches no
 * server, log or Referer), taken out of the address bar and kept in memory. A second link opened in the same tab
 * changes the fragment without a load, so that one is read too and takes the first one's place (`onAnother`).
 * Null in the server render and the hydration render, so both agree. `parse` gets "" when there is no fragment.
 */
export function useLinkFragment<T>(
  parse: (hash: string) => T,
  onAnother?: () => void,
): LinkRead<T> | null {
  const hydrated = useHydrated();
  // Read before the effect below drops the fragment.
  const [read, setRead] = useState<LinkRead<T> | null>(() =>
    typeof window === "undefined" ? null : { value: parse(readLinkFragment()), replaced: false },
  );
  const another = useEffectEvent((hash: string) => {
    setRead({ value: parse(hash), replaced: true });
    onAnother?.();
  });
  useEffect(
    () =>
      takeLinkFragment((hash) => {
        another(hash);
      }),
    [],
  );
  return hydrated ? read : null;
}
