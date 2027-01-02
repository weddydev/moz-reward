"use client";

import dynamic from "next/dynamic";
import { reportUnlessChunkLoad } from "@/lib/chunk-load";

/**
 * What stands in for the notice when its code can't be fetched (offline, a deploy replaced the file): the badge as the
 * server sent it, without its dialog, so the page hydrates in place. Left to fail, the error would reach the global
 * error page from the root layout, and its "Try again" can't fetch the file either. Nothing where the server sent none.
 */
export function keepServerNotice(err: unknown): () => React.JSX.Element | null {
  reportUnlessChunkLoad(err);
  const html = document.querySelector(".demo-bar")?.innerHTML;
  return function ServerNotice() {
    return html === undefined ? null : (
      // eslint-disable-next-line react/no-danger -- this page's own markup, as our server rendered it; no request data
      <div className="demo-bar" dangerouslySetInnerHTML={{ __html: html }} />
    );
  };
}

/**
 * The demo's badge and notice (`DemoNotice`), its code only on pages that show it: the root layout renders this while
 * `DEMO_MODE` is on, so with it off no page ships the notice, its dialog or its words (P5-14). Rendered on the server
 * and with no Suspense boundary of its own (`next/dynamic` without `loading`), so the badge is in the first HTML.
 */
export const DemoNoticeLoader = dynamic(() =>
  import("./DemoNotice")
    .then((m): React.ComponentType => m.DemoNotice)
    .catch((err: unknown) => {
      if (typeof document === "undefined") throw err;
      return keepServerNotice(err);
    }),
);
