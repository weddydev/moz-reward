import { describe, expect, it } from "vitest";
import {
  contextLine,
  draftFromFields,
  fieldsOf,
  inboxGroups,
  memberLabel,
  outcomeOf,
  previewLines,
  runsText,
  sendToast,
} from "./view";

const at = (iso: string): Date => new Date(iso);
// 5 Dec 2026, 10:00 UK (GMT).
const NOW = at("2026-12-05T10:00:00Z");

describe("[P3-10] suggestion context line", () => {
  it("[P3-10] names the birthday and how far away it is (UK dates)", () => {
    const row = { lastVisitAt: null, joinedAt: at("2026-01-01T12:00:00Z") };
    expect(contextLine({ ...row, kind: "birthday", cycle: "2026-12-06" }, NOW)).toBe(
      "Birthday 6 Dec 2026, tomorrow",
    );
    expect(contextLine({ ...row, kind: "birthday", cycle: "2026-12-12" }, NOW)).toBe(
      "Birthday 12 Dec 2026, in 7 days",
    );
    expect(contextLine({ ...row, kind: "birthday", cycle: "2026-12-05" }, NOW)).toBe(
      "Birthday 5 Dec 2026, today",
    );
  });

  it("[P3-10] a win-back names the last visit in UK days, or the join when there was none", () => {
    // 23:30 UTC on 6 Oct is 00:30 on 7 Oct in London (BST): 59 UK days before 5 Dec.
    expect(
      contextLine(
        {
          kind: "winback",
          cycle: "2026-10-07",
          lastVisitAt: at("2026-10-06T23:30:00Z"),
          joinedAt: at("2026-01-01T12:00:00Z"),
        },
        NOW,
      ),
    ).toBe("Last visit 7 Oct 2026, 59 days ago");
    expect(
      contextLine(
        {
          kind: "winback",
          cycle: "2026-09-01",
          lastVisitAt: null,
          joinedAt: at("2026-09-01T12:00:00Z"),
        },
        NOW,
      ),
    ).toBe("Joined 1 Sep 2026, no visits since");
  });
});

describe("[P3-10] outcomes and messages", () => {
  it("[P3-10] every decided status has a plain label; not sent says why", () => {
    expect(outcomeOf("sent")).toMatchObject({ label: "Sent", tone: "open" });
    expect(outcomeOf("skipped")).toMatchObject({ label: "Skipped", tone: "neutral" });
    const notSent = outcomeOf("not_sent");
    expect(notSent.label).toBe("Not sent");
    expect(notSent.tone).toBe("warning");
    expect(notSent.text).toBe("This member no longer accepts offers from you.");
    expect(outcomeOf("withdrawn").text).toBe("They visited since, or left.");
    expect(outcomeOf("expired").text).toBe("The birthday passed.");
  });

  it("[P3-10] Send's toast: success only when sent", () => {
    expect(sendToast({ status: "sent", message: "Sent." })).toEqual({
      message: "Sent.",
      tone: "success",
    });
    expect(sendToast({ status: "not_sent", message: "Not sent: no." })).toEqual({
      message: "Not sent: no.",
      tone: "info",
    });
  });

  it("[P3-10] runs text and member label", () => {
    expect(runsText(1)).toBe("Runs for 1 day from sending");
    expect(runsText(14)).toBe("Runs for 14 days from sending");
    expect(memberLabel({ name: "Aisha Khan" })).toBe("Aisha Khan");
    expect(memberLabel(null)).toBe("Former member");
  });
});

describe("[P3-10] inbox groups and Overview preview", () => {
  const row = (kind: "birthday" | "winback", cycle: string, id: string) => ({ kind, cycle, id });

  it("[P3-10] birthdays soonest first, win-backs longest away first; empty groups kept", () => {
    const groups = inboxGroups([
      row("winback", "2026-10-01", "w2"),
      row("birthday", "2026-12-10", "b2"),
      row("winback", "2026-09-01", "w1"),
      row("birthday", "2026-12-07", "b1"),
    ]);
    expect(groups.birthday.map((r) => r.id)).toEqual(["b1", "b2"]);
    expect(groups.winback.map((r) => r.id)).toEqual(["w1", "w2"]);
    expect(inboxGroups([]).birthday).toEqual([]);
  });

  it("[P3-10] preview lines: one per kind waiting, singular and plural, threshold named", () => {
    expect(previewLines({ birthday: 0, winback: 0 }, 60)).toEqual([]);
    expect(previewLines({ birthday: 1, winback: 5 }, 30)).toEqual([
      {
        kind: "birthday",
        title: "1 birthday this week",
        text: "Surprise them with a special offer.",
        href: "/dashboard/suggestions#birthdays",
      },
      {
        kind: "winback",
        title: "5 win-back offers ready",
        text: "Re-engage customers who haven't visited in 30+ days.",
        href: "/dashboard/suggestions#winbacks",
      },
    ]);
    expect(previewLines({ birthday: 3, winback: 1 }, 90).map((l) => l.title)).toEqual([
      "3 birthdays this week",
      "1 win-back offer ready",
    ]);
  });
});

describe("[P3-10] draft form fields", () => {
  it("[P3-10] fields from a draft and the action's input back; days parse as a number", () => {
    const draft = { title: "Treat", description: "On us", terms: null, validDays: 14 };
    const fields = fieldsOf(draft);
    expect(fields).toEqual({ title: "Treat", description: "On us", terms: "", validDays: "14" });
    expect(draftFromFields(fields)).toEqual({ ...draft, terms: "" });
    expect(draftFromFields({ ...fields, terms: "One per visit", validDays: " 7 " })).toEqual({
      ...draft,
      terms: "One per visit",
      validDays: 7,
    });
  });

  it("[P3-10] a non-number of days goes to the server as 0 (its zod check answers)", () => {
    expect(
      draftFromFields({ title: "a", description: "b", terms: "", validDays: "" }).validDays,
    ).toBe(0);
    expect(
      draftFromFields({ title: "a", description: "b", terms: "", validDays: "2.5" }).validDays,
    ).toBe(0);
  });
});

describe("[P5-14] a non-UK shop's suggestions count its own days", () => {
  const now = at("2026-12-05T21:30:00Z"); // 6 Dec, 00:30 in Riyadh
  const row = { cycle: "2026-12-06", lastVisitAt: null, joinedAt: at("2026-09-01T22:00:00Z") };

  it("[P5-14] birthday, last visit and join; the UK as before", () => {
    const birthday = { ...row, kind: "birthday" as const };
    expect(contextLine(birthday, now, "SA")).toBe("Birthday 6 Dec 2026, today");
    expect(contextLine(birthday, now, "GB")).toBe("Birthday 6 Dec 2026, tomorrow");
    const winback = { ...row, kind: "winback" as const };
    expect(contextLine(winback, now, "SA")).toBe("Joined 2 Sep 2026, no visits since");
    const visited = { ...winback, lastVisitAt: at("2026-11-04T12:00:00Z") };
    expect(contextLine(visited, now, "SA")).toBe("Last visit 4 Nov 2026, 32 days ago");
    expect(contextLine(visited, now, "GB")).toBe("Last visit 4 Nov 2026, 31 days ago");
  });
});
