import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import {
  saveSuggestionSettingsAction,
  sendSuggestionAction,
  skipSuggestionAction,
} from "@/features/suggestions/actions";
import { newId } from "@/lib/id";
import { runAsPrincipal } from "@/server/authz/principal";
import { systemScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { suggestions } from "@/server/db/schema";
import { createBirthdaySuggestions } from "@/server/services/suggestions-job";
import { makeCustomerProfile, makeMembership, makeUser } from "@/server/testing/factories";
import { authzMatrix, world } from "./harness";

/**
 * P3-10. Send, Edit and send, Skip and the settings: the shop's owner only (PRODUCT §10 "Owner chooses"); staff and
 * every other role are refused before the service. A random suggestion id is NOT_FOUND for the owner ("let through").
 */
authzMatrix("sendSuggestionAction", {
  allow: ["owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: (w) => sendSuggestionAction({ shopId: w.shopA.id, suggestionId: newId(), edit: null }),
});

authzMatrix("skipSuggestionAction", {
  allow: ["owner_own_shop"],
  allowCodes: ["NOT_FOUND"],
  run: (w) => skipSuggestionAction({ shopId: w.shopA.id, suggestionId: newId() }),
});

authzMatrix("saveSuggestionSettingsAction", {
  allow: ["owner_own_shop"],
  run: (w) =>
    saveSuggestionSettingsAction({
      shopId: w.shopA.id,
      winbackDays: 30,
      templates: { birthday: null, winback: null },
    }),
});

/** A shop A member with a birthday 7 days ahead, and the draft the job made for them. */
async function draftIn(shopId: string): Promise<string> {
  const u = await makeUser();
  const day = new Date(Date.now() + 7 * 86_400_000);
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(day);
  await makeCustomerProfile(u.id, {
    birthdayMonth: Number(iso.slice(5, 7)),
    birthdayDay: Number(iso.slice(8, 10)),
  });
  const m = await makeMembership(u.id, shopId, { marketingOptIn: true });
  await createBirthdaySuggestions(systemScope("suggestions authz"), new Date(), { shopId });
  const [row] = await db().select().from(suggestions).where(eq(suggestions.membershipId, m.id));
  if (!row) throw new Error("no draft");
  return row.id;
}

it("[P3-10] staff and another shop's team can't send or skip shop A's suggestion, even naming shop A", async () => {
  const w = await world();
  const id = await draftIn(w.shopA.id);
  for (const role of ["staff_own_shop", "staff_other_shop", "owner_other_shop"] as const) {
    for (const shopId of [w.shopA.id, w.shopB.id]) {
      const sent = await runAsPrincipal(w.principals[role], () =>
        sendSuggestionAction({ shopId, suggestionId: id, edit: null }),
      );
      const skipped = await runAsPrincipal(w.principals[role], () =>
        skipSuggestionAction({ shopId, suggestionId: id }),
      );
      for (const res of [sent, skipped]) {
        expect(res.ok, `${role} via ${shopId === w.shopA.id ? "A" : "B"}`).toBe(false);
        if (!res.ok) expect(["FORBIDDEN", "NOT_FOUND"]).toContain(res.error.code);
      }
    }
  }
  const [row] = await db().select().from(suggestions).where(eq(suggestions.id, id));
  expect(row?.status).toBe("open");
  const ok = await runAsPrincipal(w.principals.owner_own_shop, () =>
    skipSuggestionAction({ shopId: w.shopA.id, suggestionId: id }),
  );
  expect(ok).toMatchObject({ ok: true, data: { status: "skipped" } });
});

it("[P3-10] the inputs take no status, offer, member or decision time", async () => {
  const w = await world();
  for (const input of [
    { shopId: w.shopA.id, suggestionId: newId(), edit: null, status: "sent" },
    { shopId: w.shopA.id, suggestionId: newId(), edit: null, offerId: newId() },
    { shopId: w.shopA.id, suggestionId: newId(), membershipId: newId() },
    { shopId: w.shopA.id, suggestionId: "not-a-uuid", edit: null },
  ]) {
    const res = await runAsPrincipal(w.principals.owner_own_shop, () =>
      sendSuggestionAction(input as Parameters<typeof sendSuggestionAction>[0]),
    );
    expect(res, JSON.stringify(input)).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
  }
  const res = await runAsPrincipal(w.principals.owner_own_shop, () =>
    saveSuggestionSettingsAction({
      shopId: w.shopA.id,
      winbackDays: 45 as 30,
      templates: { birthday: null, winback: null },
    }),
  );
  expect(res).toMatchObject({ ok: false, error: { code: "VALIDATION" } });
});
