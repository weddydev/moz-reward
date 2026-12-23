import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { newId } from "@/lib/id";
import { getAuth } from "@/server/auth/auth";
import { privilegedKind } from "@/server/auth/privileged";
import { sessionFromHeaders } from "@/server/auth/session";
import { dbAs, testOwnerDb as db } from "@/server/db/client";
import { privilegedTotpCheck } from "@/server/db/demo-seed";
import {
  LOAD_ID_PREFIX,
  type LoadSizes,
  loadId,
  loadShopId,
  removeLoadSeed,
  runLoadSeed,
} from "@/server/db/load-seed";
import { feedback, pointRequests } from "@/server/db/schema";
import { approvedVisit } from "@/server/testing/visits";
import { writeSecretFile } from "../../scripts/lib/load-seed-cli";
import { loadSeedMain } from "../../scripts/lib/load-seed-main";
import {
  LOAD_SESSION_HOURS,
  type LoadTokens,
  countLoadSessions,
  mintLoadSessions,
  staffRefusals,
} from "../../scripts/lib/load-sessions";
import { makeAdmin, makeMembership, makeShop, makeStaff, makeUser } from "../fixtures/factories";

/** Small sizes: every plan state (20 shops), a team with an owner, a few customers. */
const SIZES: LoadSizes = { shops: 20, customers: 60, staff: 4, owners: 1 };
const seed = () => runLoadSeed(dbAs("system"), SIZES);
const remove = () => removeLoadSeed(dbAs("system"));

const headersFor = (tokens: LoadTokens, cookie: string): Headers =>
  new Headers({ cookie: `${tokens.cookieName}=${cookie}`, origin: "http://localhost:3000" });

async function rows<T>(query: ReturnType<typeof sql>): Promise<T[]> {
  return [...((await db().execute(query)) as unknown as Iterable<T>)];
}

afterEach(async () => {
  // As the owner first: a case may plant a load-id account with a non-load email, which `remove` (rightly) keeps,
  // and the next case's seed would then inherit it (ON CONFLICT DO NOTHING).
  await db().execute(sql`DELETE FROM users WHERE id::text LIKE ${`${LOAD_ID_PREFIX}%`}`);
  await remove();
});

describe("[P2-16] load seed: data", () => {
  it("[P2-16] seeds every plan state, the team, members with opening ledger rows; twice = same counts", async () => {
    const first = await seed();
    expect(first).toEqual({
      users: 64,
      shops: 20,
      customers: 60,
      staff: 4,
      memberships: 60,
      ledgerEntries: 60,
      // P4-10 F: no `listings` in SIZES → no sellers, no listings (tests/integration/load-listings.test.ts).
      sellers: 0,
      listings: 0,
    });
    const states = await rows<{ status: string; n: number }>(sql`
      SELECT status, count(*)::int AS n FROM shops WHERE id::text LIKE ${`${LOAD_ID_PREFIX}%`} GROUP BY 1 ORDER BY 1`);
    expect(Object.fromEntries(states.map((s) => [s.status, s.n]))).toEqual({
      active: 15,
      closed: 1,
      expiring: 1,
      grace: 1,
      restricted: 1,
      suspended: 1,
    });
    expect(await seed()).toEqual(first);
  });

  it("[P2-16] load accounts have no password, second factor, passkey or admin role, and no outbox row is queued", async () => {
    const outboxBefore = await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM outbox`);
    await seed();
    const [creds] = await rows<{ n: number }>(sql`
      SELECT (SELECT count(*) FROM accounts WHERE user_id::text LIKE ${`${LOAD_ID_PREFIX}%`})
           + (SELECT count(*) FROM two_factors WHERE user_id::text LIKE ${`${LOAD_ID_PREFIX}%`})
           + (SELECT count(*) FROM passkeys WHERE user_id::text LIKE ${`${LOAD_ID_PREFIX}%`})
           + (SELECT count(*) FROM admin_members WHERE user_id::text LIKE ${`${LOAD_ID_PREFIX}%`}) AS n`);
    expect(Number(creds?.n)).toBe(0);
    const emails = await rows<{ email: string }>(sql`
      SELECT email FROM users WHERE id::text LIKE ${`${LOAD_ID_PREFIX}%`}`);
    expect(emails.every((e) => e.email.endsWith("@load.invalid"))).toBe(true);
    expect(await rows<{ n: number }>(sql`SELECT count(*)::int AS n FROM outbox`)).toEqual(
      outboxBefore,
    );
  });

  it("[P2-16] one load_seed.run audit row per run and per remove, counts only", async () => {
    const before = await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM audit_logs WHERE action = 'load_seed.run'`);
    await seed();
    await remove();
    const audits = await rows<{ meta: Record<string, unknown> }>(sql`
      SELECT meta FROM audit_logs WHERE action = 'load_seed.run' ORDER BY at DESC LIMIT 2`);
    expect(
      Number(
        (
          await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM audit_logs WHERE action = 'load_seed.run'`)
        )[0]?.n,
      ) - Number(before[0]?.n),
    ).toBe(2);
    for (const a of audits) {
      for (const [k, v] of Object.entries(a.meta)) {
        if (k !== "mode") expect(typeof v, k).toBe("number");
      }
    }
  });

  it("[P2-16] remove deletes every load row and their sessions, and nothing else", async () => {
    const other = await makeShop();
    const before = (await remove()).ledgerKept;
    await seed();
    await mintLoadSessions(5);
    const removal = await removeLoadSeed(dbAs("system"));
    // Ledger rows are append-only for every role: the 60 opening rows stay, orphaned.
    expect(removal.ledgerKept - before).toBe(60);
    expect(removal.left).toEqual({
      users: 0,
      shops: 0,
      customers: 0,
      staff: 0,
      memberships: 0,
      ledgerEntries: 0,
    });
    expect(removal.marketLeft).toEqual({ sellers: 0, listings: 0 });
    expect(await countLoadSessions()).toBe(0);
    expect(
      await rows<{ id: string }>(sql`SELECT id FROM shops WHERE id = ${other.id}`),
    ).toHaveLength(1);
  });
});

describe("[P2-16] load seed: after a load test", () => {
  it("[P2-16] an approved visit (ledger row + receipt) in a load shop doesn't block remove; a re-seed starts clean", async () => {
    const first = await seed();
    const [member] = await rows<{ id: string; user_id: string; shop_id: string }>(sql`
      SELECT id, user_id, shop_id FROM memberships WHERE user_id = ${loadId("customer", 0)}`);
    if (!member) throw new Error("no load membership");
    await approvedVisit({ id: member.id, userId: member.user_id, shopId: member.shop_id });
    const { left } = await remove();
    expect(Object.values(left).every((n) => n === 0)).toBe(true);
    // The kept rows belong to memberships that no longer exist: new ones get new ids, so nothing carries over.
    expect(await seed()).toEqual(first);
  });

  it("[P2-16] what a launch run leaves (open and decided requests, private feedback) doesn't block remove", async () => {
    // tests/load/launch.js sends "Request points" and "Send privately" from load customers; `remove` runs after
    // every run (step N's trap), so neither may stop it.
    const first = await seed();
    const members = await rows<{ id: string; user_id: string; shop_id: string }>(sql`
      SELECT id, user_id, shop_id FROM memberships
       WHERE user_id IN (${loadId("customer", 0)}, ${loadId("customer", 1)}) ORDER BY user_id`);
    const [a, b] = members;
    if (!a || !b) throw new Error("no load memberships");
    await db()
      .insert(pointRequests)
      .values([
        { membershipId: a.id, userId: a.user_id, shopId: a.shop_id, idempotencyKey: newId() },
        {
          membershipId: b.id,
          userId: b.user_id,
          shopId: b.shop_id,
          idempotencyKey: newId(),
          status: "rejected",
          rejectReason: "no_purchase",
          decidedAt: new Date(),
        },
      ]);
    await db()
      .insert(feedback)
      .values(
        [a, b].map((m, i) => ({
          shopId: m.shop_id,
          membershipId: m.id,
          stars: i === 0 ? 1 : 5,
          note: "Load test.",
          idempotencyKey: newId(),
        })),
      );
    const { left } = await remove();
    expect(Object.values(left).every((n) => n === 0)).toBe(true);
    const leftovers = await rows<{ requests: string; feedback: string }>(sql`
      SELECT (SELECT count(*) FROM point_requests WHERE shop_id::text LIKE ${`${LOAD_ID_PREFIX}%`}) AS requests,
             (SELECT count(*) FROM feedback WHERE shop_id::text LIKE ${`${LOAD_ID_PREFIX}%`}) AS feedback`);
    expect(leftovers[0]).toEqual({ requests: "0", feedback: "0" });
    expect(await seed()).toEqual(first);
  });
});

describe("[P2-16] load seed: sessions", () => {
  it("[P2-16] customers come scan shop first (the launch test's probes, scans and approvals need its members), then by id", async () => {
    await seed();
    // SIZES has 20 shops: customer g is in shop g % 20, so the scan shop (0) has customers 0, 20 and 40.
    const tokens = await mintLoadSessions(5, new Date(), { shops: SIZES.shops });
    expect(tokens.customers.map((c) => c.userId)).toEqual(
      [0, 20, 40, 1, 2].map((g) => loadId("customer", g)),
    );
  });

  it("[P2-16] a staff cookie is an MFA staff session; a customer cookie is a customer session, ≤ 4 h", async () => {
    await seed();
    const tokens = await mintLoadSessions(3);
    expect(tokens.staff).toHaveLength(4);
    expect(tokens.customers).toHaveLength(3);

    const staff = await sessionFromHeaders(headersFor(tokens, tokens.staff[0]?.cookie ?? ""));
    expect(staff?.session.mfaVerified).toBe(true);
    expect(await privilegedKind(staff?.user.id ?? "")).toBe("staff");

    const customer = await sessionFromHeaders(
      headersFor(tokens, tokens.customers[0]?.cookie ?? ""),
    );
    expect(customer?.user.id).toBe(loadId("customer", 0));
    expect(customer?.session.mfaVerified).toBe(false);
    expect(await privilegedKind(customer?.user.id ?? "")).toBeNull();

    const [fresh] = await rows<{ expires_at: Date }>(sql`
      SELECT s.expires_at FROM sessions s WHERE s.user_id = ${loadId("customer", 1)}`);
    expect(new Date(fresh?.expires_at ?? 0).getTime()).toBeLessThanOrEqual(
      Date.now() + LOAD_SESSION_HOURS * 3_600_000 + 1_000,
    );
  });

  it("[P2-16] a re-run kills the first run's tokens; equal counts", async () => {
    await seed();
    const first = await mintLoadSessions(3);
    const n = await countLoadSessions();
    const second = await mintLoadSessions(3);
    expect(await countLoadSessions()).toBe(n);
    expect(await sessionFromHeaders(headersFor(first, first.staff[0]?.cookie ?? ""))).toBeNull();
    expect(
      await sessionFromHeaders(headersFor(first, first.customers[0]?.cookie ?? "")),
    ).toBeNull();
    expect(
      await sessionFromHeaders(headersFor(second, second.staff[0]?.cookie ?? "")),
    ).not.toBeNull();
  });

  it("[P2-16] a failure while minting customers leaves no session at all (staff ones deleted too)", async () => {
    await seed();
    await expect(mintLoadSessions(SIZES.customers + 1)).rejects.toThrow(/only 60 load customer/);
    expect(await countLoadSessions()).toBe(0);
  });

  it("[P2-16] a staff session past the 12 h staff limit is refused", async () => {
    await seed();
    const tokens = await mintLoadSessions(1);
    await db().execute(sql`
      UPDATE sessions SET created_at = now() - interval '13 hours'
       WHERE user_id::text LIKE ${`${LOAD_ID_PREFIX}0002-%`}`);
    expect(await sessionFromHeaders(headersFor(tokens, tokens.staff[0]?.cookie ?? ""))).toBeNull();
  });

  it("[P2-16] after a refresh, remove still ends every load session", async () => {
    await seed();
    const tokens = await mintLoadSessions(1);
    // The refresh gap: an older session's expiry jumps to now + 30 days on its next getSession.
    await db().execute(sql`
      UPDATE sessions SET expires_at = now() + interval '1 hour'
       WHERE user_id = ${loadId("customer", 0)}`);
    const headers = headersFor(tokens, tokens.customers[0]?.cookie ?? "");
    expect(await getAuth().api.getSession({ headers })).not.toBeNull();
    const [refreshed] = await rows<{ expires_at: Date }>(sql`
      SELECT expires_at FROM sessions WHERE user_id = ${loadId("customer", 0)}`);
    // KI-329: the refresh happened (well past the 4 h it was minted with).
    expect(new Date(refreshed?.expires_at ?? 0).getTime()).toBeGreaterThan(
      Date.now() + 24 * 3_600_000,
    );
    await remove();
    expect(await countLoadSessions()).toBe(0);
    expect(await sessionFromHeaders(headers)).toBeNull();
  });

  describe("[P2-16] staff refusals: nothing is minted", () => {
    /** Plants one problem; exactly the account it names is refused (so each case proves its own cause). */
    const plant = async (change: (userId: string) => Promise<unknown>) => {
      await seed();
      const planted = await change(loadId("staff", 1));
      const refusedId = typeof planted === "string" ? planted : loadId("staff", 1);
      const team = await rows<{ user_id: string }>(sql`
        SELECT user_id FROM shop_staff WHERE shop_id = ${loadId("shop", 0)} AND active`);
      expect(
        await staffRefusals(
          dbAs("auth"),
          team.map((t) => t.user_id),
        ),
      ).toEqual([refusedId]);
      await expect(mintLoadSessions(1)).rejects.toThrow(/refused/);
      expect(await countLoadSessions()).toBe(0);
    };
    it("[P2-16] a non-load email", () =>
      plant((id) =>
        db().execute(sql`UPDATE users SET email = 'someone@example.com' WHERE id = ${id}`),
      ));
    it("[P2-16] a team row outside the load shops", () =>
      plant(async (id) => {
        const shop = await makeShop();
        await makeStaff(shop.id, id, "staff");
      }));
    it("[P2-16] an admin role", () => plant((id) => makeAdmin(id, "support")));
    it("[P2-16] a password", () =>
      plant((id) =>
        db().execute(sql`
          INSERT INTO accounts (id, user_id, provider_id, account_id, password) VALUES (gen_random_uuid(), ${id}, 'credential', ${id}, 'x')`),
      ));
    it("[P2-16] a second factor", () =>
      plant((id) =>
        db().execute(sql`
          INSERT INTO two_factors (id, user_id, secret, backup_codes, verified) VALUES (gen_random_uuid(), ${id}, 'x', 'x', true)`),
      ));
    it("[P2-16] a passkey", () =>
      plant((id) =>
        db().execute(sql`
          INSERT INTO passkeys (id, user_id, public_key, credential_id, counter, device_type, backed_up)
          VALUES (gen_random_uuid(), ${id}, 'x', ${`cred-${id}`}, 0, 'singleDevice', false)`),
      ));
    it("[P2-16] a blocked account", () =>
      plant((id) => db().execute(sql`UPDATE users SET blocked_at = now() WHERE id = ${id}`)));
    it("[P2-16] an erased account", () =>
      plant((id) => db().execute(sql`UPDATE users SET erased_at = now() WHERE id = ${id}`)));
    it("[P2-16] a non-load account in the load team", () =>
      plant(async () => {
        const outsider = await makeUser({ password: null });
        await makeStaff(loadId("shop", 0), outsider.id, "staff");
        return outsider.id;
      }));
  });
});

describe("[P2-16] load seed vs the demo seed's two-step check (C-07; step K, KI-336)", () => {
  const LOAD = `@load.invalid`;
  const check = (excludeLoadSeed?: boolean) =>
    privilegedTotpCheck(dbAs("system"), excludeLoadSeed === undefined ? {} : { excludeLoadSeed });
  /** Load-domain addresses flagged (other files' test users share this database: look at load ones only). */
  const loadFlagged = async (excludeLoadSeed?: boolean) =>
    (await check(excludeLoadSeed)).unprotected.filter((e) => e.endsWith(LOAD)).sort();
  const staffEmails = async () =>
    (
      await rows<{ email: string }>(sql`
        SELECT DISTINCT u.email FROM users u JOIN shop_staff t ON t.user_id = u.id
         WHERE u.id::text LIKE ${`${LOAD_ID_PREFIX}%`} AND t.active`)
    )
      .map((r) => r.email)
      .sort();

  it("[P2-16] load staff are flagged as before without the switch; with it they are left out and counted", async () => {
    await seed();
    const team = await staffEmails();
    expect(team).toHaveLength(SIZES.staff);
    expect(await loadFlagged()).toEqual(team);
    expect(await loadFlagged(false)).toEqual(team);
    expect(await loadFlagged(true)).toEqual([]);
    expect((await check(true)).loadSeedLeftOut).toBe(SIZES.staff);
    expect((await check()).loadSeedLeftOut).toBe(0);
  });

  /** Plants one problem on load staff 1: with the switch on, exactly that account is still flagged. */
  const stillFlagged = async (change: (userId: string) => Promise<unknown>) => {
    await seed();
    const id = loadId("staff", 1);
    const [{ email } = { email: "" }] = await rows<{ email: string }>(
      sql`SELECT email FROM users WHERE id = ${id}`,
    );
    await change(id);
    expect(await loadFlagged(true)).toEqual([email]);
    expect((await check(true)).loadSeedLeftOut).toBe(SIZES.staff - 1);
  };
  it("[P2-16] still flagged: a password", () =>
    stillFlagged((id) =>
      db().execute(sql`
        INSERT INTO accounts (id, user_id, provider_id, account_id, password) VALUES (gen_random_uuid(), ${id}, 'credential', ${id}, 'x')`),
    ));
  it("[P2-16] still flagged: a sign-in account of any other provider", () =>
    stillFlagged((id) =>
      db().execute(sql`
        INSERT INTO accounts (id, user_id, provider_id, account_id) VALUES (gen_random_uuid(), ${id}, 'google', ${`g-${id}`})`),
    ));
  it("[P2-16] still flagged: a passkey", () =>
    stillFlagged((id) =>
      db().execute(sql`
        INSERT INTO passkeys (id, user_id, public_key, credential_id, counter, device_type, backed_up)
        VALUES (gen_random_uuid(), ${id}, 'x', ${`cred-${id}`}, 0, 'singleDevice', false)`),
    ));
  it("[P2-16] still flagged: an admin row", () => stillFlagged((id) => makeAdmin(id, "support")));
  it("[P2-16] still flagged: a team row outside the load shops", () =>
    stillFlagged(async (id) => {
      const shop = await makeShop();
      await makeStaff(shop.id, id, "staff");
    }));
  it("[P2-16] still flagged: a load-domain address whose id isn't a load staff id", async () => {
    await seed();
    const outsider = await makeUser({ email: `outsider-${newId()}${LOAD}`, password: null });
    const shop = await makeShop();
    await makeStaff(shop.id, outsider.id, "staff");
    expect(await loadFlagged(true)).toEqual([outsider.email]);
    await db().execute(sql`DELETE FROM users WHERE id = ${outsider.id}`);
  });
  it("[P2-16] still flagged: a load staff id whose address isn't a load address", async () => {
    await seed();
    const id = loadId("staff", 1);
    const renamed = `someone-${id}@example.com`;
    await db().execute(sql`UPDATE users SET email = ${renamed} WHERE id = ${id}`);
    const report = await check(true);
    expect(report.unprotected).toContain(renamed);
    expect(report.loadSeedLeftOut).toBe(SIZES.staff - 1);
  });
});

describe("[P2-16] load seed: CLI", () => {
  const scratch = (): string => mkdtempSync(join(tmpdir(), "moz-load-test-"));

  it("[P2-16] the token file is 0600 and replaces an earlier token file", () => {
    const path = join(scratch(), "tokens.json");
    writeSecretFile(path, "one");
    writeSecretFile(path, "two");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8")).toBe("two");
  });

  it("[P2-16] a symlink or directory at --out is refused and its target left alone", () => {
    const dir = scratch();
    const target = join(dir, "target.txt");
    writeFileSync(target, "keep");
    const link = join(dir, "link.json");
    symlinkSync(target, link);
    expect(() => {
      writeSecretFile(link, "secret");
    }).toThrow(/not a regular file/);
    expect(readFileSync(target, "utf8")).toBe("keep");
    const sub = join(dir, "sub");
    mkdirSync(sub);
    expect(() => {
      writeSecretFile(sub, "secret");
    }).toThrow(/not a regular file/);
  });

  it("[P2-16] seed, sessions and remove print counts only: no token, cookie, cookie name or email; one audit row each", async () => {
    const lines: string[] = [];
    const io = { log: (l: string) => lines.push(l), error: (l: string) => lines.push(l) };
    const env = { appEnv: "staging", flag: "1" };
    const noop = async () => {};
    const out = join(scratch(), "tokens.json");
    const auditsBefore = await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM audit_logs WHERE action = 'load_seed.run'`);

    expect(await loadSeedMain(["seed"], env, io, noop, SIZES)).toBe(0);
    expect(await loadSeedMain(["sessions", "--out", out, "--customers", "3"], env, io, noop)).toBe(
      0,
    );
    const tokens = JSON.parse(readFileSync(out, "utf8")) as LoadTokens;
    const [sessionsAudit] = await rows<{ meta: Record<string, unknown> }>(sql`
      SELECT meta FROM audit_logs WHERE action = 'load_seed.run' ORDER BY at DESC LIMIT 1`);
    expect(sessionsAudit?.meta).toEqual({ mode: "sessions", staff: 4, customers: 3, hours: 4 });
    expect(await loadSeedMain(["remove"], env, io, noop)).toBe(0);

    const auditsAfter = await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM audit_logs WHERE action = 'load_seed.run'`);
    expect(Number(auditsAfter[0]?.n) - Number(auditsBefore[0]?.n)).toBe(3);
    const printed = lines.join("\n");
    // seed, sessions, then remove's two: what it is about to delete (P5-11), and what is left.
    expect(lines).toHaveLength(4);
    expect(lines[2]).toMatch(/^load-seed: removing \{"users":64,"shops":20,/);
    expect(printed).not.toContain(tokens.cookieName);
    expect(printed).not.toContain("@");
    for (const c of [...tokens.staff, ...tokens.customers]) {
      expect(printed).not.toContain(decodeURIComponent(c.cookie).split(".")[0] ?? "");
    }
  });

  it("[P5-11] remove --dry-run shows the counts, other accounts' memberships included, and deletes nothing", async () => {
    const lines: string[] = [];
    const io = { log: (l: string) => lines.push(l), error: (l: string) => lines.push(l) };
    const env = { appEnv: "staging", flag: "1" };
    await seed();
    // A real account that joined a load shop, and a real shop next to them.
    const [visitor, shop] = await Promise.all([makeUser(), makeShop({ status: "active" })]);
    await makeMembership(visitor.id, loadShopId(1));
    await makeMembership(visitor.id, shop.id);

    expect(await loadSeedMain(["remove", "--dry-run"], env, io, async () => {})).toBe(0);
    expect(lines).toEqual([
      `load-seed: would remove ${JSON.stringify({
        users: 64,
        shops: 20,
        customers: 60,
        staff: 4,
        memberships: 61,
        ledgerEntries: 60,
        sellers: 0,
        listings: 0,
        uploads: 0,
      })}; other accounts' memberships in load shops 1`,
    ]);
    const [still] = await rows<{ n: number }>(sql`
      SELECT count(*)::int AS n FROM users WHERE id::text LIKE ${`${LOAD_ID_PREFIX}%`}`);
    expect(still?.n).toBe(64);

    expect(await loadSeedMain(["remove"], env, io, async () => {})).toBe(0);
    // The visitor's account, their own shop and that membership are untouched.
    const [kept] = await rows<{ users: number; shops: number; memberships: number }>(sql`
      SELECT (SELECT count(*)::int FROM users WHERE id = ${visitor.id}::uuid) AS users,
             (SELECT count(*)::int FROM shops WHERE id = ${shop.id}::uuid) AS shops,
             (SELECT count(*)::int FROM memberships WHERE user_id = ${visitor.id}::uuid) AS memberships`);
    expect(kept).toEqual({ users: 1, shops: 1, memberships: 1 });
  });

  it("[P2-16] refused off staging or without the flag, before touching anything", async () => {
    const lines: string[] = [];
    const io = { log: (l: string) => lines.push(l), error: (l: string) => lines.push(l) };
    let prepared = false;
    const prepare = async () => {
      prepared = true;
    };
    expect(await loadSeedMain(["seed"], { appEnv: "test", flag: "1" }, io, prepare)).toBe(2);
    expect(await loadSeedMain(["remove"], { appEnv: "production", flag: "1" }, io, prepare)).toBe(
      2,
    );
    expect(await loadSeedMain(["seed"], { appEnv: "staging", flag: undefined }, io, prepare)).toBe(
      2,
    );
    expect(prepared).toBe(false);
    expect(lines.every((l) => l.includes("refused"))).toBe(true);
  });
});
