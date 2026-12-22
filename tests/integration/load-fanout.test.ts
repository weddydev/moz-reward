import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { MARKETING_CONSENT_VERSION } from "@/lib/marketing-consent";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import {
  LOAD_FANOUT_OWNER_INDEX,
  LOAD_FANOUT_SHOP_INDEX,
  LOAD_ID_PREFIX,
  loadId,
  loadShopId,
  removeLoadSeed,
} from "@/server/db/load-seed";
import { outbox } from "@/server/db/schema";
import { closeQueues, getQueue } from "@/server/jobs/queues";
import { startRelay } from "@/server/jobs/relay";
import { startWorkers } from "@/server/jobs/worker";
import { loadSeedMain } from "../../scripts/lib/load-seed-main";

/**
 * P3-14 criterion 4 (DECISIONS 9 Dec "P3-14 fan-out seed" / "fan-out timer"): the load seed's fan-out shop and the
 * timer, through the CLI's own entry point (`loadSeedMain`: its gate, its commands, every line it prints). The fan-out
 * itself runs on the real relay and the real `notifications` worker, as on staging. 250 members = 3 send pages.
 */
const MEMBERS = 250;
const STAGING = { appEnv: "staging", flag: "1" } as const;
const SHOP = loadShopId(LOAD_FANOUT_SHOP_INDEX);
const OWNER = loadId("staff", LOAD_FANOUT_OWNER_INDEX);

type Lines = { log: string[]; error: string[] };
async function cli(
  argv: string[],
  env: { appEnv: string | undefined; flag: string | undefined } = STAGING,
): Promise<Lines & { rc: number }> {
  const lines: Lines = { log: [], error: [] };
  const rc = await loadSeedMain(
    argv,
    env,
    { log: (l) => lines.log.push(l), error: (l) => lines.error.push(l) },
    async () => {},
    undefined,
    { pollMs: 100, stopMs: 60_000 },
  );
  return { rc, ...lines };
}

async function one<T>(query: ReturnType<typeof sql>): Promise<T> {
  const [row] = [...((await db().execute(query)) as unknown as Iterable<T>)];
  return row as T;
}

const announcements = () =>
  one<{ n: number }>(
    sql`SELECT count(*)::int AS n FROM announcements WHERE shop_id = ${SHOP}::uuid`,
  ).then((r) => r.n);

const stop: (() => Promise<void>)[] = [];

beforeEach(async () => {
  // The relay below dispatches whatever is pending in this database: only this file's rows.
  await db().delete(outbox);
  await getQueue("notifications").obliterate({ force: true });
});

afterEach(async () => {
  await Promise.all(stop.splice(0).map((s) => s()));
  await db().execute(sql`DELETE FROM users WHERE id::text LIKE ${`${LOAD_ID_PREFIX}%`}`);
  await removeLoadSeed(dbAs("system"));
});

afterAll(async () => {
  await closeQueues();
});

describe("[P3-14] load seed: the fan-out shop (criterion 4)", () => {
  it("[P3-14] refused outside staging or without LOAD_SEED_ALLOWED=1; nothing written", async () => {
    for (const env of [
      { appEnv: "test", flag: "1" },
      { appEnv: "production", flag: "1" },
      { appEnv: "staging", flag: undefined },
    ]) {
      for (const argv of [["seed", "--fanout", "10"], ["fanout"]]) {
        const out = await cli(argv, env);
        expect(out.rc, `${argv.join(" ")} ${env.appEnv}`).toBe(2);
        expect(out.error[0]).toMatch(/refused/);
      }
    }
    expect(
      (await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM shops WHERE id = ${SHOP}::uuid`))
        .n,
    ).toBe(0);
  });

  it("[P3-14] seeds the shop, its owner and N opted-in members with their consent records; twice = same; no outbox row", async () => {
    const outboxBefore = await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM outbox`);
    const first = await cli(["seed", "--fanout", String(MEMBERS)]);
    expect(first.rc).toBe(0);
    expect(first.log).toEqual([
      `load-seed: fan-out shop seeded {"members":${String(MEMBERS)},"optedIn":${String(MEMBERS)},"consents":${String(MEMBERS)}}`,
    ]);
    expect((await cli(["seed", "--fanout", String(MEMBERS)])).log).toEqual(first.log);

    const shop = await one<{ status: string; code: string; slug: string; owners: number }>(sql`
      SELECT s.status, s.shop_code AS code, s.slug,
             (SELECT count(*)::int FROM shop_staff t WHERE t.shop_id = s.id AND t.role = 'owner' AND t.user_id = ${OWNER}::uuid) AS owners
        FROM shops s WHERE s.id = ${SHOP}::uuid`);
    expect(shop).toMatchObject({ status: "active", slug: "load-shop-900", owners: 1 });
    expect(shop.code).toMatch(/^ZZ/);
    // The record a join writes: the member as actor, the current wording, a hash, one per membership.
    const consents = await one<{ n: number; ok: number }>(sql`
      SELECT count(*)::int AS n,
             count(*) FILTER (WHERE c.opted_in AND c.source = 'join' AND c.actor_id = c.user_id
               AND c.wording_version = ${MARKETING_CONSENT_VERSION} AND c.user_id = m.user_id)::int AS ok
        FROM marketing_consents c JOIN memberships m ON m.id = c.membership_id
       WHERE c.shop_id = ${SHOP}::uuid`);
    expect(consents).toEqual({ n: MEMBERS, ok: MEMBERS });
    // Load accounts only, no credentials, no queued mail.
    const strays = await one<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.shop_id = ${SHOP}::uuid AND (u.email NOT LIKE '%@load.invalid' OR u.id::text NOT LIKE ${`${LOAD_ID_PREFIX}%`}
          OR EXISTS (SELECT 1 FROM accounts a WHERE a.user_id = u.id))`);
    expect(strays.n).toBe(0);
    expect(await one<{ n: number }>(sql`SELECT count(*)::int AS n FROM outbox`)).toEqual(
      outboxBefore,
    );
  });

  it("[P3-14] remove deletes the shop, its owner and members; consent records stay (append-only) and are counted", async () => {
    await cli(["seed", "--fanout", String(MEMBERS)]);
    const out = await cli(["remove"]);
    expect(out.rc).toBe(0);
    // P5-11: what is about to go is printed first.
    expect(out.log[0]).toMatch(/^load-seed: removing \{"users":251,"shops":1,/);
    expect(out.log[1]).toMatch(/^load-seed: removed; left \{"users":0,"shops":0,/);
    expect(out.log[1]).toMatch(/consent record\(s\) kept \(append-only\)/);
    const left = await one<{ shops: number; staff: number; members: number }>(sql`
      SELECT (SELECT count(*)::int FROM shops WHERE id = ${SHOP}::uuid) AS shops,
             (SELECT count(*)::int FROM users WHERE id = ${OWNER}::uuid) AS staff,
             (SELECT count(*)::int FROM memberships WHERE shop_id = ${SHOP}::uuid) AS members`);
    expect(left).toEqual({ shops: 0, staff: 0, members: 0 });
    // A new seed after a remove makes new memberships, never tied to the old records.
    await cli(["seed", "--fanout", "5"]);
    const tied = await one<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM marketing_consents c JOIN memberships m ON m.id = c.membership_id
       WHERE c.shop_id = ${SHOP}::uuid`);
    expect(tied.n).toBe(5);
  });
});

describe("[P3-14] fan-out timer (criterion 4)", () => {
  function runWorker(): void {
    const relay = startRelay({ intervalMs: 50 });
    const workers = startWorkers(["notifications"]);
    stop.push(
      () => relay.stop(),
      () => workers.close(),
    );
  }

  it(
    "[P3-14] sends as the owner through the service; the real relay and worker fan it out; PASS, every inbox row, 0 email rows",
    { timeout: 90_000 },
    async () => {
      await cli(["seed", "--fanout", String(MEMBERS)]);
      runWorker();
      const out = await cli(["fanout"]);
      expect(out.error).toEqual([]);
      expect(out.rc, out.log.join("\n")).toBe(0);
      expect(out.log[0]).toBe(
        `load-fanout: sending one announcement to ${String(MEMBERS)} members`,
      );
      expect(out.log).toContainEqual(
        expect.stringMatching(new RegExp(`^load-fanout: PASS ${String(MEMBERS)} members in `)),
      );
      expect(out.log.join("\n")).toMatch(/email outbox rows 0/);
      // Counts only: no id or email in anything it printed.
      expect(out.log.join("\n")).not.toMatch(/@|[0-9a-f]{8}-[0-9a-f]{4}-/);

      const a = await one<{ status: string; recipients: number; inbox: number; actor: string }>(sql`
        SELECT a.status, a.recipient_count AS recipients,
               (SELECT count(*)::int FROM notifications n WHERE n.type = 'announcement'
                  AND n.payload->>'announcementId' = a.id::text) AS inbox,
               (SELECT l.actor_id::text FROM audit_logs l WHERE l.action = 'announcement.scheduled'
                  AND l.entity_id = a.id::text) AS actor
          FROM announcements a WHERE a.shop_id = ${SHOP}::uuid`);
      expect(a).toEqual({ status: "sent", recipients: MEMBERS, inbox: MEMBERS, actor: OWNER });

      // The CLI's own cleanup after a real fan-out (inbox rows, push jobs, the announcement and its slot): all gone.
      const removed = await cli(["remove"]);
      expect(removed.rc).toBe(0);
      expect(removed.log[1]).toMatch(
        /^load-seed: removed; left \{"users":0,"shops":0,"customers":0,"staff":0,"memberships":0,"ledgerEntries":0\}; /,
      );
      expect(await announcements()).toBe(0);
      expect(
        (
          await one<{ n: number }>(
            sql`SELECT count(*)::int AS n FROM notifications WHERE shop_id = ${SHOP}::uuid`,
          )
        ).n,
      ).toBe(0);
    },
  );

  it("[P3-14] with no fan-out seed it sends nothing and fails", async () => {
    const out = await cli(["fanout"]);
    expect(out.rc).toBe(1);
    expect(out.error[0]).toMatch(/no opted-in member: run `seed --fanout/);
    expect(await announcements()).toBe(0);
  });

  it("[P3-14] the database re-checks the owner: with the owner's team row gone nothing is written", async () => {
    await cli(["seed", "--fanout", "3"]);
    // A shop must keep an owner (shop_staff_last_owner): another load account takes over, then the fan-out owner goes.
    const other = loadId("staff", LOAD_FANOUT_OWNER_INDEX + 1);
    await db().execute(sql`
      INSERT INTO users (id, name, email, email_verified) VALUES (${other}::uuid, 'Load Other', 'staff-901@load.invalid', true)`);
    await db().execute(sql`
      INSERT INTO shop_staff (id, shop_id, user_id, role) VALUES (${newId()}::uuid, ${SHOP}::uuid, ${other}::uuid, 'owner')`);
    await db().execute(sql`DELETE FROM shop_staff WHERE user_id = ${OWNER}::uuid`);
    await expect(cli(["fanout"])).rejects.toThrow();
    expect(await announcements()).toBe(0);
    expect(
      (
        await one<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM outbox WHERE queue = 'notifications'`,
        )
      ).n,
    ).toBe(0);
  });

  it("[P3-14] a send that never finishes stops at the hard stop with FAIL and its counts", async () => {
    // No relay or worker: the announcement stays queued.
    await cli(["seed", "--fanout", "3"]);
    const lines: string[] = [];
    let t = 0;
    const rc = await loadSeedMain(
      ["fanout"],
      STAGING,
      { log: (l) => lines.push(l), error: (l) => lines.push(l) },
      async () => {},
      undefined,
      {
        now: () => t,
        sleep: async (ms) => {
          t += ms;
        },
        pollMs: 5_000,
      },
    );
    expect(rc).toBe(1);
    expect(lines).toContainEqual(
      "load-fanout: FAIL 3 members in 15 min 0.0 s (limit 10 min 0.0 s)",
    );
    expect(lines).toContainEqual("load-fanout: FAIL: announcement scheduled, not sent");
    expect(lines.at(-1)).toBe("load-fanout: FAIL: not over after 15 min 0.0 s: stopped polling");
    // One progress line every 30 s of the 15 min, not every poll.
    expect(lines.filter((l) => / scheduled 0\/3 members/.test(l))).toHaveLength(30);
  });
});
