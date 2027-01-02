"use client";

import { type ComponentProps, lazy } from "react";

const Form = lazy(() => import("./SellForm").then((m) => ({ default: m.SellForm })));
const AgeGate = lazy(() =>
  import("@/features/age/SellAgeGate").then((m) => ({ default: m.SellAgeGate })),
);

/**
 * The sell form and the 18+ question, each its own chunk (P5-14): imported by the page, the bundler put their code
 * (photo upload, pickers, checkboxes) in the chunks every other Market page loads. Neither has a Suspense of its own:
 * the server sends their HTML complete, disabled until it hydrates (`data-hydrating`), a page opened from a link keeps
 * the route's loading screen until the code is there, and a chunk that can't be fetched shows the portal's error page.
 */
export function SellForm(props: ComponentProps<typeof Form>): React.JSX.Element {
  return <Form {...props} />;
}

export function SellAgeGate(props: ComponentProps<typeof AgeGate>): React.JSX.Element {
  return <AgeGate {...props} />;
}
