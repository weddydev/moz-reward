/** The path without its trailing slashes (`/` gives ""). One pass from the end: the time grows with the length only. */
export function trimTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && path[end - 1] === "/") end -= 1;
  return path.slice(0, end);
}
