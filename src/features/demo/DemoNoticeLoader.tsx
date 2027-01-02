"use client";

import dynamic from "next/dynamic";

/**
 * The demo's badge and notice (`DemoNotice`), its code only on pages that show it: the root layout renders this while
 * `DEMO_MODE` is on, so with it off no page ships the notice, its dialog or its words (P5-14). Rendered on the server
 * and with no Suspense boundary of its own (`next/dynamic` without `loading`), so the badge is in the first HTML.
 */
export const DemoNoticeLoader = dynamic(() => import("./DemoNotice").then((m) => m.DemoNotice));
