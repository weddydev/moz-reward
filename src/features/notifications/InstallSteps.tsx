import { IOS_ADD, IOS_KEEP, IOS_OPEN, IOS_SHARE } from "@/features/install/ios-words";
import { isIosSafari } from "@/lib/install-mode";

/**
 * iOS shows web notifications only for the installed app (DESIGN §11): in a browser tab the push screens show these
 * steps instead of a switch (P3-07), in the install guide's words. They name Safari's own toolbar, so another browser
 * on the iPhone is sent to Safari first. Shown only once the push state is known, so never by the server.
 */
export function InstallSteps(): React.JSX.Element {
  return (
    <ol
      className="text-body text-ink-2 [&_strong]:text-ink flex list-decimal flex-col gap-1 pl-5"
      data-testid="push-install-steps"
    >
      {isIosSafari(navigator) ? null : (
        <li>
          Open this page in <strong>Safari</strong>.
        </li>
      )}
      <li>{IOS_SHARE}</li>
      <li>{IOS_ADD}</li>
      <li>{IOS_KEEP}</li>
      <li>{IOS_OPEN} and turn notifications on there.</li>
    </ol>
  );
}
