import { createCanvas } from "@napi-rs/canvas";
import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "@/lib/id";
import { londonDate } from "@/lib/time";
import { loadPrincipal, runAsPrincipal } from "@/server/authz/principal";
import { mintAdminScope, mintShopScope, publicScope } from "@/server/authz/scope";
import { testOwnerDb as db } from "@/server/db/client";
import { adminTasks, auditLogs, nfcTags, outbox, shops } from "@/server/db/schema";
import { env } from "@/server/env";
import { isAppError } from "@/server/errors";
import { publicImageUrl } from "@/server/images/cdn";
import { privateStorage, storage } from "@/server/integrations/storage";
import { renderKitJob } from "@/server/jobs/kit-pdf-job";
import { withScope } from "@/server/repos/_base";
import { readKitShop } from "@/server/repos/shops";
import { limiterRedis, ratelimitRedis } from "@/server/security/rate-limit";
import { FILE_RETRY_MAX } from "@/server/services/file-jobs";
import { downloadKitFile } from "@/server/services/kit-download";
import {
  kitDisplayName,
  kitDownloadUrl,
  kitFileKey,
  noteNfcArrival,
  prepareKitFiles,
  readKitPage,
  requestTagReplacement,
  retryKitFile,
} from "@/server/services/shop-kit";
import { makeAdmin, makeShop, makeStaff, makeUser } from "@/server/testing/factories";
import { decodeQr, pdfPageText, renderPdfPage } from "../support/pdf-render";
import { ensureBucket } from "../support/storage";

// Outside a request: no headers (the route's principal comes from runAsPrincipal) and an empty cookie store.
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
  cookies: () => Promise.resolve({ get: () => undefined, set: () => undefined }),
}));

/**
 * P2-06 QR & NFC kit (PRODUCT §14) against the real database, roles and storage: the owner's replacement request
 * (one open admin task per tag, "already requested" after), its walls in the database, the `src=nfc` arrival
 * stamp, and the kit files from the outbox request through the worker's render to the signed download.
 */

async function pgCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    const e = err as { code?: string; cause?: { code?: string } };
    return e.cause?.code ?? e.code;
  }
  return undefined;
}

async function appCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (err) {
    if (isAppError(err)) return err.code;
    throw err;
  }
  return undefined;
}

let seq = 0;
/** A fresh 7-byte tag UID (hex), unique per test run. */
const uid = (): string =>
  `04${(Date.now() % 0xffffffff).toString(16).padStart(8, "0")}${(seq++ % 0xffff).toString(16).padStart(4, "0")}`.toUpperCase();

async function makeTag(shopId: string, status: "active" | "replaced" = "active") {
  const [row] = await db().insert(nfcTags).values({ shopId, tagUid: uid() }).returning();
  if (!row) throw new Error("no tag");
  if (status === "replaced") {
    const [next] = await db().insert(nfcTags).values({ shopId, tagUid: uid() }).returning();
    await db()
      .update(nfcTags)
      .set({ status: "replaced", replacedBy: next?.id })
      .where(eq(nfcTags.id, row.id));
  }
  return row;
}

async function world() {
  const [shopA, shopB] = await Promise.all([
    makeShop({ status: "active", name: "Bean There", tradingName: "Bean There Café" }),
    makeShop({ status: "active", name: "Other Shop" }),
  ]);
  const [ownerA, staffA, ownerB, adminSupport, adminModerator] = await Promise.all([
    makeUser(),
    makeUser(),
    makeUser(),
    makeUser(),
    makeUser(),
  ]);
  await Promise.all([
    makeStaff(shopA.id, ownerA.id, "owner"),
    makeStaff(shopA.id, staffA.id, "staff"),
    makeStaff(shopB.id, ownerB.id, "owner"),
    makeAdmin(adminSupport.id, "support"),
    makeAdmin(adminModerator.id, "moderator"),
  ]);
  return {
    shopA,
    shopB,
    owner: mintShopScope({ userId: ownerA.id, shopId: shopA.id, role: "owner" }),
    staff: mintShopScope({ userId: staffA.id, shopId: shopA.id, role: "staff" }),
    ownerB: mintShopScope({ userId: ownerB.id, shopId: shopB.id, role: "owner" }),
    support: mintAdminScope({ userId: adminSupport.id, role: "support" }),
    moderator: mintAdminScope({ userId: adminModerator.id, role: "moderator" }),
  };
}

const openTasks = (tagId: string) =>
  db()
    .select({ id: adminTasks.id, requestedBy: adminTasks.requestedBy })
    .from(adminTasks)
    .where(and(eq(adminTasks.nfcTagId, tagId), eq(adminTasks.status, "open")));

const tagStatus = async (tagId: string) =>
  (await db().select({ s: nfcTags.status }).from(nfcTags).where(eq(nfcTags.id, tagId)))[0]?.s;

beforeAll(async () => {
  await ensureBucket();
});

describe("[P2-06] request a replacement NFC tag", () => {
  let w: Awaited<ReturnType<typeof world>>;
  beforeEach(async () => {
    w = await world();
  });

  it("the owner's request opens exactly one admin task, marks the tag and is audited; a second says 'already requested'", async () => {
    const tag = await makeTag(w.shopA.id);
    expect(await requestTagReplacement(w.owner, tag.id, "203.0.113.9")).toBe("requested");
    expect(await tagStatus(tag.id)).toBe("replacement_requested");
    const tasks = await openTasks(tag.id);
    expect(tasks).toEqual([{ id: expect.any(String) as string, requestedBy: w.owner.userId }]);
    const audits = await db()
      .select({ meta: auditLogs.meta })
      .from(auditLogs)
      .where(
        and(eq(auditLogs.action, "nfc_tag.replacement_requested"), eq(auditLogs.entityId, tag.id)),
      );
    expect(audits).toEqual([{ meta: { taskId: tasks[0]?.id } }]);

    expect(await requestTagReplacement(w.owner, tag.id, "203.0.113.9")).toBe("already-requested");
    expect(await openTasks(tag.id)).toHaveLength(1);
  });

  it("two requests at once: one opens the task, the other is told it's already requested", async () => {
    const tag = await makeTag(w.shopA.id);
    const results = await Promise.all([
      requestTagReplacement(w.owner, tag.id, "203.0.113.9"),
      requestTagReplacement(w.owner, tag.id, "203.0.113.9"),
    ]);
    expect(results.sort()).toEqual(["already-requested", "requested"]);
    expect(await openTasks(tag.id)).toHaveLength(1);
  });

  it("a tag already marked sent counts as requested; a replaced tag, another shop's tag or a random id is NOT_FOUND", async () => {
    const sent = await makeTag(w.shopA.id);
    await db().update(nfcTags).set({ status: "replacement_sent" }).where(eq(nfcTags.id, sent.id));
    expect(await requestTagReplacement(w.owner, sent.id, "203.0.113.9")).toBe("already-requested");
    expect(await openTasks(sent.id)).toHaveLength(0);

    const replaced = await makeTag(w.shopA.id, "replaced");
    const other = await makeTag(w.shopB.id);
    for (const id of [replaced.id, other.id, newId()]) {
      expect(await appCode(() => requestTagReplacement(w.owner, id, "203.0.113.9"))).toBe(
        "NOT_FOUND",
      );
    }
    expect(await tagStatus(other.id)).toBe("active");
    expect(await openTasks(other.id)).toHaveLength(0);
  });

  it("staff are refused by the service and by the database (RLS: no tag update, no task insert)", async () => {
    const tag = await makeTag(w.shopA.id);
    expect(await appCode(() => requestTagReplacement(w.staff, tag.id, "203.0.113.9"))).toBe(
      "FORBIDDEN",
    );
    const updated = await withScope(w.staff, (q) =>
      q
        .update(nfcTags)
        .set({ status: "replacement_requested" })
        .where(eq(nfcTags.id, tag.id))
        .returning({ id: nfcTags.id }),
    );
    expect(updated).toEqual([]);
    expect(
      await pgCode(() =>
        withScope(w.staff, (q) =>
          q.insert(adminTasks).values({
            kind: "nfc_replacement",
            shopId: w.shopA.id,
            nfcTagId: tag.id,
            requestedBy: w.staff.userId,
          }),
        ),
      ),
    ).toBe("42501");
    expect(await tagStatus(tag.id)).toBe("active");
  });

  it("the database walls: an owner can change nothing else on a tag, nor open a task for another shop's tag or as someone else", async () => {
    const tag = await makeTag(w.shopA.id);
    const other = await makeTag(w.shopB.id);
    expect(
      await pgCode(() =>
        withScope(w.owner, (q) =>
          q
            .update(nfcTags)
            .set({ status: "replacement_requested", tagUid: uid() })
            .where(eq(nfcTags.id, tag.id)),
        ),
      ),
    ).toBe("42501");
    // Another shop's tag named under this shop: the guard refuses (the tag must be the task's shop's).
    expect(
      await pgCode(() =>
        withScope(w.owner, (q) =>
          q.insert(adminTasks).values({
            kind: "nfc_replacement",
            shopId: w.shopA.id,
            nfcTagId: other.id,
            requestedBy: w.owner.userId,
          }),
        ),
      ),
    ).toBe("23514");
    // Requested by someone else, or already closed: RLS / the guard refuse.
    expect(
      await pgCode(() =>
        withScope(w.owner, (q) =>
          q.insert(adminTasks).values({
            kind: "nfc_replacement",
            shopId: w.shopA.id,
            nfcTagId: tag.id,
            requestedBy: w.staff.userId,
          }),
        ),
      ),
    ).toBe("42501");
    expect(
      await pgCode(() =>
        withScope(w.owner, (q) =>
          q.insert(adminTasks).values({
            kind: "nfc_replacement",
            status: "done",
            closedAt: new Date(),
            shopId: w.shopA.id,
            nfcTagId: tag.id,
            requestedBy: w.owner.userId,
          }),
        ),
      ),
    ).toBe("42501");
  });

  it("admins see the open task; admin support closes it as themself; a moderator can't; the shop's own team reads its own only", async () => {
    const tag = await makeTag(w.shopA.id);
    await requestTagReplacement(w.owner, tag.id, "203.0.113.9");
    const seen = await withScope(w.support, (q) =>
      q.select({ id: adminTasks.id }).from(adminTasks).where(eq(adminTasks.nfcTagId, tag.id)),
    );
    expect(seen).toHaveLength(1);
    const otherOwnerSees = await withScope(w.ownerB, (q) =>
      q.select({ id: adminTasks.id }).from(adminTasks).where(eq(adminTasks.nfcTagId, tag.id)),
    );
    expect(otherOwnerSees).toEqual([]);

    const closedByMod = await withScope(w.moderator, (q) =>
      q
        .update(adminTasks)
        .set({ status: "done", closedAt: sql`now()`, closedBy: w.moderator.userId })
        .where(eq(adminTasks.nfcTagId, tag.id))
        .returning({ id: adminTasks.id }),
    );
    expect(closedByMod).toEqual([]);
    // Closing as someone else is refused by the guard; as themself it works.
    expect(
      await pgCode(() =>
        withScope(w.support, (q) =>
          q
            .update(adminTasks)
            .set({ status: "done", closedAt: sql`now()`, closedBy: w.owner.userId })
            .where(eq(adminTasks.nfcTagId, tag.id)),
        ),
      ),
    ).toBe("42501");
    const closed = await withScope(w.support, (q) =>
      q
        .update(adminTasks)
        .set({ status: "done", closedAt: sql`now()`, closedBy: w.support.userId })
        .where(eq(adminTasks.nfcTagId, tag.id))
        .returning({ status: adminTasks.status }),
    );
    expect(closed).toEqual([{ status: "done" }]);
    expect(await openTasks(tag.id)).toHaveLength(0);
  });
});

describe("[P2-06] last arrival with src=nfc", () => {
  it("stamps today's UK date on the shop's current tags once per day; replaced tags and other shops are untouched", async () => {
    const w = await world();
    const current = await makeTag(w.shopA.id);
    const old = await makeTag(w.shopA.id, "replaced");
    const elsewhere = await makeTag(w.shopB.id);
    const now = new Date();
    await limiterRedis().del(
      `${env().REDIS_KEY_PREFIX}nfc-arrival:${w.shopA.id}:${londonDate(now)}`,
    );

    await noteNfcArrival(w.shopA.id, now);
    const dates = await db()
      .select({ id: nfcTags.id, on: nfcTags.lastArrivalOn })
      .from(nfcTags)
      .where(sql`${nfcTags.id} IN (${current.id}, ${old.id}, ${elsewhere.id})`);
    const on = Object.fromEntries(dates.map((d) => [d.id, d.on]));
    expect(on[current.id]).toBe(londonDate(now));
    expect(on[old.id]).toBeNull();
    expect(on[elsewhere.id]).toBeNull();

    // The second visit the same day doesn't reach the database (the Redis marker): a manual reset stays.
    await db().update(nfcTags).set({ lastArrivalOn: null }).where(eq(nfcTags.id, current.id));
    await noteNfcArrival(w.shopA.id, now);
    expect(
      (
        await db()
          .select({ on: nfcTags.lastArrivalOn })
          .from(nfcTags)
          .where(eq(nfcTags.id, current.id))
      )[0]?.on,
    ).toBeNull();

    // The kit page lists current tags only (the replaced one's successor is current too).
    const page = await readKitPage(w.owner);
    expect(page.tags.map((t) => t.id)).toContain(current.id);
    expect(page.tags.map((t) => t.id)).not.toContain(old.id);
  });

  it("a visitor's scope can stamp the date and nothing else (no direct tag writes)", async () => {
    const w = await world();
    const tag = await makeTag(w.shopA.id);
    const visitor = publicScope("test: a visitor's request on the landing page");
    const updated = await withScope(visitor, (q) =>
      q
        .update(nfcTags)
        .set({ lastArrivalOn: "2020-01-01" })
        .where(eq(nfcTags.id, tag.id))
        .returning({ id: nfcTags.id }),
    ).catch(() => []);
    expect(updated).toEqual([]);
    expect(await tagStatus(tag.id)).toBe("active");
  });
});

function webpLogo(): Buffer {
  const c = createCanvas(600, 600);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#2f7d5b";
  ctx.fillRect(0, 0, 600, 600);
  return c.toBuffer("image/webp");
}

describe("[P2-06] kit files: request, render, download", () => {
  it("prepare asks the worker for each missing file; the job renders it under the producer's scope; download is a 60 s signed URL", async () => {
    const w = await world();
    const before = await readKitPage(w.staff);
    expect(before.files).toEqual({ poster: "preparing", tent: "preparing" });
    expect(before.canRequestReplacement).toBe(false);
    expect(await kitDownloadUrl(w.staff, "poster")).toBeNull();

    expect(await prepareKitFiles(w.staff)).toEqual({ poster: "preparing", tent: "preparing" });
    const jobs = await db()
      .select({ name: outbox.jobName, payload: outbox.payload })
      .from(outbox)
      .where(and(eq(outbox.queue, "pdf"), eq(outbox.scopeShopId, w.shopA.id)));
    expect(jobs.map((j) => j.name).sort()).toEqual(["kit", "kit"]);
    // A second visit within the window asks again for nothing (no duplicate jobs while one is running).
    await prepareKitFiles(w.staff);
    expect(
      await db()
        .select({ n: sql<number>`count(*)::int` })
        .from(outbox)
        .where(and(eq(outbox.queue, "pdf"), eq(outbox.scopeShopId, w.shopA.id))),
    ).toEqual([{ n: 2 }]);

    const first = await renderKitJob({ kind: "poster" }, w.staff);
    expect(first).toMatchObject({ kind: "poster", removed: 0 });
    expect(await renderKitJob({ kind: "poster" }, w.staff)).toEqual({
      kind: "poster",
      skipped: "exists",
    });
    expect((await readKitPage(w.owner)).files).toEqual({ poster: "ready", tent: "preparing" });

    const url = await kitDownloadUrl(w.owner, "poster");
    expect(url).toMatch(/X-Amz-Expires=60/);
    const res = await fetch(url ?? "");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="moz-rewards-poster-a5.pdf"',
    );
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const bytes = Buffer.from(await res.arrayBuffer());
    const { raster } = await renderPdfPage(bytes, { scale: 2 });
    expect(decodeQr(raster)).toBe(`${new URL(env().APP_URL).origin}/s/${w.shopA.shopCode}?src=qr`);
    expect(await pdfPageText(bytes)).toContain("Bean There Café");
  });

  it("a rename makes a new file and the job removes the old one; a scope that no longer sees the shop renders nothing", async () => {
    const w = await world();
    await renderKitJob({ kind: "tent" }, w.owner);
    const shop = await readKitShop(w.owner);
    if (!shop) throw new Error("no shop");
    const oldKey = kitFileKey(shop, "tent");
    await db().update(shops).set({ tradingName: "Bean Here" }).where(eq(shops.id, w.shopA.id));
    expect((await readKitPage(w.owner)).files.tent).toBe("preparing");
    expect(await renderKitJob({ kind: "tent" }, w.owner)).toMatchObject({ removed: 1 });
    expect(await privateStorage.exists(oldKey)).toBe(false);
    expect((await readKitPage(w.owner)).files.tent).toBe("ready");

    expect(await renderKitJob({ kind: "poster" }, w.ownerB)).toMatchObject({ kind: "poster" });
    const removed = mintShopScope({ userId: newId(), shopId: w.shopA.id, role: "owner" });
    expect(await renderKitJob({ kind: "poster" }, removed)).toEqual({
      kind: "poster",
      skipped: "not-visible",
    });
  });

  it("prints the shop's own logo; a logo URL that isn't this shop's file prints the monogram", async () => {
    const w = await world();
    const key = `public/shops/${w.shopA.id}/${newId()}/abc-512.webp`;
    await storage.put(key, webpLogo(), "image/webp");
    await db()
      .update(shops)
      .set({ logoUrl: publicImageUrl(key) })
      .where(eq(shops.id, w.shopA.id));
    await renderKitJob({ kind: "poster" }, w.owner);
    const shop = await readKitShop(w.owner);
    const own = await privateStorage.get(kitFileKey(shop ?? w.shopA, "poster"));
    expect(own?.body.toString("latin1")).toMatch(/\/Subtype \/Image/);

    // Shop B pointing its logo at shop A's file: never followed.
    await db()
      .update(shops)
      .set({ logoUrl: publicImageUrl(key) })
      .where(eq(shops.id, w.shopB.id));
    await renderKitJob({ kind: "poster" }, w.ownerB);
    const shopB = await readKitShop(w.ownerB);
    const foreign = await privateStorage.get(kitFileKey(shopB ?? w.shopB, "poster"));
    expect(foreign?.body.toString("latin1")).not.toMatch(/\/Subtype \/Image/);
  });
});

describe("[P2-06] kit failure paths: storage or Redis down never breaks the page", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("storage unreachable: the files read as being prepared", async () => {
    const w = await world();
    vi.spyOn(privateStorage, "exists").mockRejectedValue(new Error("storage down"));
    expect((await readKitPage(w.owner)).files).toEqual({ poster: "preparing", tent: "preparing" });
  });

  it("Redis unreachable: prepare asks the worker for nothing (no outbox rows) and still answers", async () => {
    const w = await world();
    vi.spyOn(limiterRedis(), "set").mockRejectedValue(new Error("redis down"));
    expect(await prepareKitFiles(w.owner)).toEqual({ poster: "preparing", tent: "preparing" });
    expect(
      await db().select({ id: outbox.id }).from(outbox).where(eq(outbox.scopeShopId, w.shopA.id)),
    ).toEqual([]);
  });

  it("Redis unreachable: an nfc arrival writes nothing and doesn't throw", async () => {
    const w = await world();
    const tag = await makeTag(w.shopA.id);
    vi.spyOn(limiterRedis(), "set").mockRejectedValue(new Error("redis down"));
    await expect(noteNfcArrival(w.shopA.id)).resolves.toBeUndefined();
    expect(
      (
        await db().select({ on: nfcTags.lastArrivalOn }).from(nfcTags).where(eq(nfcTags.id, tag.id))
      )[0]?.on,
    ).toBeNull();
  });
});

describe("[P2-06] kit download route", () => {
  const get = (shopId: string, kind: string) =>
    downloadKitFile(
      new Request(`http://localhost:3100/api/shops/${shopId}/kit/${kind}`),
      shopId,
      kind,
    );

  it("a malformed shop id or an unknown kind is a 404; a ready file is a 303 to its signed URL; one being prepared goes back to the page", async () => {
    const w = await world();
    const principal = await loadPrincipal({
      userId: w.owner.userId,
      mfaVerified: true,
      sessionCreatedAt: new Date(),
    });
    expect((await get("not-a-shop", "poster")).status).toBe(404);
    await runAsPrincipal(principal, async () => {
      expect((await get(w.shopA.id, "flyer")).status).toBe(404);
      const preparing = await get(w.shopA.id, "poster");
      expect(preparing.status).toBe(303);
      expect(preparing.headers.get("location")).toBe("/dashboard/kit");
      await renderKitJob({ kind: "poster" }, w.owner);
      const ready = await get(w.shopA.id, "poster");
      expect(ready.status).toBe(303);
      expect(ready.headers.get("location")).toMatch(
        new RegExp(`/kits/${w.shopA.id}/poster-[0-9a-f]{20}\\.pdf\\?.*X-Amz-Expires=60`),
      );
      expect(ready.headers.get("cache-control")).toBe("private, no-store");
      // The other shop's id: the caller isn't on its team.
      expect((await get(w.shopB.id, "poster")).status).toBe(403);
      // Storage failing mid-download is a server error, not a quiet 404.
      vi.spyOn(privateStorage, "exists").mockRejectedValueOnce(new Error("storage down"));
      await expect(get(w.shopA.id, "tent")).rejects.toThrow("storage down");
    });
  });

  it("the printed name is the trading name when set, else the shop's name", () => {
    expect(kitDisplayName({ name: "Legal Ltd", tradingName: "Bean There" })).toBe("Bean There");
    expect(kitDisplayName({ name: "Legal Ltd", tradingName: "  " })).toBe("Legal Ltd");
    expect(kitDisplayName({ name: "Legal Ltd", tradingName: null })).toBe("Legal Ltd");
  });
});

describe("[P2-06] kit file failed for good: shown, Try again (fix-qa-1212 M6)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Dead-letters the shop's newest kit row for `kind`, as the worker's closeFailedOutboxRow does. */
  async function failNewest(shopId: string, kind: string): Promise<void> {
    await db().execute(sql`
      UPDATE outbox SET failed_at = now()
      WHERE id = (SELECT id FROM outbox WHERE queue = 'pdf' AND job_name = 'kit' AND scope_shop_id = ${shopId}
                    AND payload -> 'data' ->> 'kind' = ${kind}
                  ORDER BY created_at DESC, id DESC LIMIT 1)`);
  }

  const kitRows = async (shopId: string) =>
    (
      await db()
        .select({ n: sql<number>`count(*)::int` })
        .from(outbox)
        .where(
          and(eq(outbox.queue, "pdf"), eq(outbox.jobName, "kit"), eq(outbox.scopeShopId, shopId)),
        )
    )[0]?.n;

  it("a file whose job failed for good reads as failed (never 'being prepared'); the other shop's team sees its own only", async () => {
    const w = await world();
    await prepareKitFiles(w.owner);
    await failNewest(w.shopA.id, "poster");
    expect(await prepareKitFiles(w.staff)).toEqual({ poster: "failed", tent: "preparing" });
    expect((await prepareKitFiles(w.ownerB)).poster).not.toBe("failed");
    // A ready file is ready, whatever an older row says.
    await renderKitJob({ kind: "poster" }, w.owner);
    expect((await prepareKitFiles(w.owner)).poster).toBe("ready");
  });

  it("Try again asks the worker once for a failed file; a second press before the new job fails asks for nothing", async () => {
    const w = await world();
    await prepareKitFiles(w.owner);
    await failNewest(w.shopA.id, "tent");
    expect(await kitRows(w.shopA.id)).toBe(2);
    expect(await retryKitFile(w.staff, "tent")).toEqual({ poster: "preparing", tent: "preparing" });
    expect(await kitRows(w.shopA.id)).toBe(3);
    // The newest row is no longer failed: Try again is refused by the server, not just hidden.
    expect(await retryKitFile(w.staff, "tent")).toEqual({ poster: "preparing", tent: "preparing" });
    expect(await kitRows(w.shopA.id)).toBe(3);
    // The page's own polling doesn't ask again inside the window either.
    await prepareKitFiles(w.owner);
    expect(await kitRows(w.shopA.id)).toBe(3);
  });

  it("Try again on a file that isn't failed (preparing or ready) asks for nothing", async () => {
    const w = await world();
    await prepareKitFiles(w.owner);
    expect(await retryKitFile(w.owner, "poster")).toEqual({
      poster: "preparing",
      tent: "preparing",
    });
    await renderKitJob({ kind: "tent" }, w.owner);
    expect((await retryKitFile(w.owner, "tent")).tent).toBe("ready");
    expect(await kitRows(w.shopA.id)).toBe(2);
  });

  it("two presses at once write one job", async () => {
    const w = await world();
    await prepareKitFiles(w.owner);
    await failNewest(w.shopA.id, "poster");
    await Promise.all([retryKitFile(w.owner, "poster"), retryKitFile(w.staff, "poster")]);
    expect(await kitRows(w.shopA.id)).toBe(3);
  });

  it("Try again has its own limit per user and per shop (10 / 10 min), and fails closed when Redis is down", async () => {
    const w = await world();
    for (let i = 0; i < FILE_RETRY_MAX; i++) await retryKitFile(w.owner, "poster");
    expect(await appCode(() => retryKitFile(w.owner, "poster"))).toBe("RATE_LIMITED");
    // The staff member's own bucket has room, but the shop's is full.
    expect(await appCode(() => retryKitFile(w.staff, "poster"))).toBe("RATE_LIMITED");
    const w2 = await world();
    vi.spyOn(ratelimitRedis(), "eval").mockRejectedValue(new Error("redis down"));
    expect(await appCode(() => retryKitFile(w2.owner, "poster"))).toBe("UNAVAILABLE");
  });
});
