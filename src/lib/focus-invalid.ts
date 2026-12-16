/**
 * After a failed submit, focus goes to the first field that needs fixing (WCAG 3.3.1; DESIGN §13), so a keyboard or
 * screen reader user lands on it and hears its error. One listener for every form rather than a line in each: the
 * fields mark themselves `aria-invalid`, whether the form checked them itself or the server answered later. A form
 * that places focus on its own, or a person who typed or moved on while the server worked, is left alone.
 */

/** How long a submitted form may take to show its errors (a slow server) and still move focus. */
const WAIT_MS = 15_000;

const INVALID = '[aria-invalid="true"]';
/** A choice group carries the error itself; its stop is the chosen option, or the first. */
const IN_GROUP = [":checked", '[tabindex="0"]', "input, button"];

let cancel: () => void = () => undefined;

/** Focuses the first invalid field inside `root` once there is one. The next call, or the user, ends the wait. */
export function focusInvalid(root: HTMLElement): void {
  cancel();
  const attempt = (): void => {
    const bad = root.querySelector<HTMLElement>(INVALID);
    if (!bad) return;
    const field = bad.matches("input, select, textarea, button")
      ? bad
      : IN_GROUP.map((s) => bad.querySelector<HTMLElement>(s)).find(Boolean);
    field?.focus();
    // Still disabled while the form is busy: the observer sees it come back.
    if (document.activeElement === field) cancel();
  };
  const seen = new MutationObserver(attempt);
  seen.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["aria-invalid", "disabled"],
  });
  // An error left from the last try shows no change; React has the new state on screen by the next task.
  const now = setTimeout(attempt);
  const end = setTimeout(() => {
    cancel();
  }, WAIT_MS);
  const leave = (): void => {
    cancel();
  };
  document.addEventListener("input", leave);
  document.addEventListener("focusin", leave);
  cancel = () => {
    cancel = () => undefined;
    seen.disconnect();
    clearTimeout(now);
    clearTimeout(end);
    document.removeEventListener("input", leave);
    document.removeEventListener("focusin", leave);
  };
}

/** Does it for every form that is submitted; returns the function that stops. */
export function watchForms(): () => void {
  const onSubmit = (e: SubmitEvent): void => {
    if (e.target instanceof HTMLElement) focusInvalid(e.target);
  };
  document.addEventListener("submit", onSubmit, true);
  return () => {
    document.removeEventListener("submit", onSubmit, true);
  };
}
