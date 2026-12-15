"use client";

import { useEffect } from "react";
import { holdUpdates, type UpdateHoldReason } from "./update-hold";

/** Holds back the update toast and its reload while `active` (P5-02). */
export function useUpdateHold(reason: UpdateHoldReason, active: boolean): void {
  useEffect(() => (active ? holdUpdates(reason) : undefined), [reason, active]);
}
