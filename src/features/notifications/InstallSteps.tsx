/**
 * iOS shows web notifications only for the installed app (DESIGN §11): in a Safari tab the push screens show these
 * steps instead of a switch (P3-07).
 */
export function InstallSteps(): React.JSX.Element {
  return (
    <ol
      className="text-body text-ink-2 flex list-decimal flex-col gap-1 pl-5"
      data-testid="push-install-steps"
    >
      <li>
        Tap <strong className="text-ink">Share</strong> in Safari.
      </li>
      <li>
        Choose <strong className="text-ink">Add to Home Screen</strong>.
      </li>
      <li>Open Moz Rewards from your Home Screen and turn notifications on there.</li>
    </ol>
  );
}
