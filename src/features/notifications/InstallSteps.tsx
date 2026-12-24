/**
 * iOS shows web notifications only for the installed app (DESIGN §11): in a Safari tab the push screens show these
 * steps instead of a switch (P3-07). The same words as the install guide (`features/install/IosSteps.tsx`): newer iPhones
 * keep Share behind •••, and with "Open as Web App" off the icon opens Safari, where notifications can't be on.
 */
export function InstallSteps(): React.JSX.Element {
  return (
    <ol
      className="text-body text-ink-2 flex list-decimal flex-col gap-1 pl-5"
      data-testid="push-install-steps"
    >
      <li>
        Tap <strong className="text-ink">Share</strong> in Safari&apos;s toolbar. Can&apos;t see it?
        Tap <strong className="text-ink">•••</strong> first.
      </li>
      <li>
        Tap <strong className="text-ink">Add to Home Screen</strong>. Keep{" "}
        <strong className="text-ink">Open as Web App</strong> on if you see it, then tap{" "}
        <strong className="text-ink">Add</strong>.
      </li>
      <li>Open Moz Rewards from your Home Screen and turn notifications on there.</li>
    </ol>
  );
}
