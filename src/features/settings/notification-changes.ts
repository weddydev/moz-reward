/** The four notification switches on Settings (PRODUCT §14). */
export type NotificationSwitches = {
  notifyRequests: boolean;
  notifyOwnerApprovals: boolean;
  notifyFeedback: boolean;
  weeklyEmail: boolean;
};

const KEYS = ["notifyRequests", "notifyOwnerApprovals", "notifyFeedback", "weeklyEmail"] as const;

/**
 * The switches that differ from the last save (P3-D close QA Q1). The card sends only these, so a tab opened before a
 * one-click unsubscribe (or a change in another tab) can't write back a value the owner never touched.
 */
export function changedNotifications(
  saved: NotificationSwitches,
  current: NotificationSwitches,
): Partial<NotificationSwitches> {
  const out: Partial<NotificationSwitches> = {};
  for (const key of KEYS) if (current[key] !== saved[key]) out[key] = current[key];
  return out;
}
