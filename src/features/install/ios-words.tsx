/**
 * How to add the app on iPhone and iPad, in words: the install guide (`IosSteps`) and the push screens
 * (`features/notifications/InstallSteps`) say the same. Newer iPhones keep Share behind •••, and with "Open as Web App"
 * off the icon opens Safari, where notifications can't be on.
 */
export const IOS_SHARE = (
  <>
    Tap <strong>Share</strong> in Safari&apos;s toolbar. Can&apos;t see it? Tap <strong>•••</strong>{" "}
    first.
  </>
);
export const IOS_ADD = (
  <>
    Scroll down and tap <strong>Add to Home Screen</strong>.
  </>
);
export const IOS_KEEP = (
  <>
    Keep <strong>Open as Web App</strong> on if you see it, then tap <strong>Add</strong>.
  </>
);
/** Without its full stop: the push screens go on. */
export const IOS_OPEN = (
  <>
    Open <strong>Moz Rewards</strong> from your home screen
  </>
);
