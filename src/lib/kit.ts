/**
 * The QR & NFC kit's print files (P2-06, PRODUCT §14): shared by the page, its route and the worker.
 */
export const KIT_KINDS = ["poster", "tent"] as const;
export type KitKind = (typeof KIT_KINDS)[number];

export const isKitKind = (v: unknown): v is KitKind =>
  typeof v === "string" && (KIT_KINDS as readonly string[]).includes(v);

export const KIT_LABELS: Record<KitKind, { title: string; detail: string }> = {
  poster: { title: "A5 poster", detail: "For a wall or window. A5 with 3 mm bleed." },
  tent: {
    title: "Table tent",
    detail: "Print on A5, fold across the middle and stand it on a counter or table.",
  },
};

/** The downloaded file's name (also checked by the storage presigner). */
export const KIT_FILENAMES: Record<KitKind, string> = {
  poster: "moz-rewards-poster-a5.pdf",
  tent: "moz-rewards-table-tent-a5.pdf",
};

/** `failed`: the file's newest job failed for good (fix-qa-1212): the page offers Try again, never a spinner. */
export type KitFileState = "ready" | "preparing" | "failed";
