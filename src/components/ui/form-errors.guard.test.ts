import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * P5-09: every form component links its errors (DESIGN §13). The shared fields do it themselves (`field.tsx`; their
 * own tests), so what can go wrong is a message a component draws by hand. A line that shows one field's error
 * (`errors.x`, `problems.x`, a `…Error` of its own) needs an `id` that a control in the same file is described by; a
 * line about the whole form (signed out, refused, offline) has no field to name and is announced by its role.
 */
const ROOT = path.join(process.cwd(), "src");

/** Messages about the form as a whole, by the name that holds them. */
const WHOLE_FORM = /^(form|formError|moreError|leaveError|muteError)$/;
/** Hand-drawn messages still to be linked, each with its reason. Empty it, never grow it. */
const KNOWN: Readonly<Record<string, string>> = {
  "features/offers/BannerBuilder.tsx colour": "lane A's file until P5-08 lands (FOLLOWUPS [P5-09])",
};

const files = readdirSync(ROOT, { recursive: true, encoding: "utf8" })
  .map((f) => f.split(path.sep).join("/"))
  .filter((f) => f.endsWith(".tsx") && !f.endsWith(".test.tsx") && !f.includes("/dev/"));

/** `file name` of each message for one field that no control is described by. */
export function unlinked(file: string, source: string): string[] {
  const out: string[] = [];
  for (const [whole, tag, attrs, body] of source.matchAll(
    /<(p|span|div|ErrorLine)\b([^<]*?)>\s*\{([^{}]*?)\}\s*<\/\1>/g,
  )) {
    if (tag !== "ErrorLine" && !/role="alert"/.test(attrs ?? "")) continue;
    const name =
      /\b(?:errors|problems)(?:\.(\w+)|\["(\w+)"\])/
        .exec(body ?? "")
        ?.slice(1)
        .find(Boolean) ?? /^\s*(\w+Error)\s*$/.exec(body ?? "")?.[1];
    if (name === undefined || WHOLE_FORM.test(name)) continue;
    const id = /\bid=\{([^}]*(?:\{[^}]*\}[^}]*)*)\}/.exec(attrs ?? "")?.[1]?.trim();
    const rest = source.replace(whole, "");
    // The same expression in a control's `aria-describedby`, `describedBy` or `errorId`.
    const described =
      id !== undefined &&
      [...rest.matchAll(/(?:aria-describedby|describedBy|errorId)\W{1,3}([^\n]*)/g)].some((m) =>
        m[1]?.includes(id),
      );
    if (!described) out.push(`${file} ${name}`);
  }
  return out;
}

describe("[P5-09] form errors", () => {
  it("finds a message no control is described by", () => {
    const line = `<p role="alert" className="x">\n {errors["pin"]}\n </p>`;
    expect(unlinked("a.tsx", line)).toEqual(["a.tsx pin"]);
    expect(unlinked("a.tsx", line.replace("<p", "<p id={pinError}"))).toEqual(["a.tsx pin"]);
    expect(
      unlinked(
        "a.tsx",
        `<PinMap errorId={errors["pin"] ? pinError : undefined} />${line.replace("<p", "<p id={pinError}")}`,
      ),
    ).toEqual([]);
    expect(unlinked("a.tsx", `<p role="alert">{formError}</p>`)).toEqual([]);
  });

  it("every component links the messages it draws for one field", () => {
    const found = files.flatMap((f) => unlinked(f, readFileSync(path.join(ROOT, f), "utf8")));
    expect(found.sort()).toEqual(Object.keys(KNOWN).sort());
  });

  it("no component draws a native control of its own without the wiring", () => {
    const native = files.flatMap((f) =>
      [...readFileSync(path.join(ROOT, f), "utf8").matchAll(/<(input|textarea|select)\b([^>]*)/g)]
        .filter(
          ([, , attrs]) =>
            !/type="(hidden|file)"/.test(attrs ?? "") && !/aria-describedby=/.test(attrs ?? ""),
        )
        .map(() => f),
    );
    // A checkbox merges its ids (`joinIds`), radios are described as a group, and the slider has no error.
    expect([...new Set(native)].sort()).toEqual([
      "components/ui/Checkbox.tsx",
      "components/ui/Radio.tsx",
      "components/ui/Slider.tsx",
      "features/registration/PlanCards.tsx",
    ]);
  });
});
