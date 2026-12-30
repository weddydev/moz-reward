/**
 * A button pressed again with the same outcome ("Link copied." twice): the line on screen doesn't change, so a screen
 * reader says nothing the second time. Said again here (`announce.ts` hears the event); nothing is drawn. A new text is
 * left to its own `role="status"`, or it would be heard twice. Returns the text to show.
 */
export function sayAgain(text: string, shown: string | null | undefined): string {
  if (text !== "" && text === shown)
    document.dispatchEvent(new CustomEvent("say", { detail: text }));
  return text;
}
