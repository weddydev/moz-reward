/**
 * Whether a fragment (`#main`, the root layout's skip link) names an element of the page, as the browser looks it up:
 * the text as it stands, then percent-decoded. Text that can't be decoded names nothing. Browser only.
 */
export function namesPagePart(hash: string): boolean {
  const name = hash.replace(/^#/, "");
  if (!name) return false;
  if (document.getElementById(name)) return true;
  try {
    return document.getElementById(decodeURIComponent(name)) !== null;
  } catch {
    return false;
  }
}
