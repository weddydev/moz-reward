"use client";

import { useCallback, useState } from "react";

type Decidable = { id: string; status: string };

/**
 * Requests decided on this screen leave the list at once, before the refreshed page arrives (human, 23 Dec 2026): on a
 * slow connection a request just approved stayed in the list for a second or two, was tapped again and refused, and the
 * next amount went to somebody else's request. A row is hidden only while the page still shows it as it was when it
 * was decided: once the server's answer has it in its new state (approved, or waiting for the owner), it shows again.
 */
export function useDecided<T extends Decidable>(
  rows: readonly T[],
): { open: readonly T[]; decided: (row: Decidable) => void } {
  const [left, setLeft] = useState<ReadonlyMap<string, string>>(new Map());
  const decided = useCallback((row: Decidable): void => {
    setLeft((was) => new Map(was).set(row.id, row.status));
  }, []);
  return {
    open: left.size === 0 ? rows : rows.filter((r) => left.get(r.id) !== r.status),
    decided,
  };
}
