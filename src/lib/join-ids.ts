/** Space-separated id list without blanks; undefined when empty (so no empty attribute is rendered). */
export const joinIds = (
  ...ids: ReadonlyArray<string | null | undefined | false>
): string | undefined =>
  ids
    .filter((x): x is string => typeof x === "string" && x.trim() !== "")
    .map((x) => x.trim())
    .join(" ") || undefined;
